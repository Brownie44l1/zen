import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CaddyAdapter } from "../adapters/caddy";
import { stopAndRemoveContainer } from "../adapters/docker";
import { validateGitUrl } from "../adapters/git";
import { deriveAppName, sanitizeAppName } from "../adapters/utils";
import { config } from "../config";
import {
  createDeployment,
  deleteDeployment,
  getDeploymentById,
  listApplications,
  listDeployments,
  setApplicationCurrentDeployment,
  upsertApplication,
} from "../db/queries";
import type { DeploymentWithApp } from "../db/schema";
import type { LogHub } from "../pipeline/logs";
import type { DeployQueue } from "../pipeline/queue";

function formatDeployment(row: DeploymentWithApp) {
  return {
    id: row.id,
    applicationId: row.application_id,
    appName: row.app_name,
    hostname: row.hostname,
    url: `http://${row.hostname}`,
    isCurrent: Boolean(row.is_current),
    sourceType: row.source_type,
    source: row.source,
    status: row.status,
    imageTag: row.image_tag,
    containerId: row.container_id,
    containerName: row.container_name,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export function createDeploymentRoutes(
  db: Database,
  logs: LogHub,
  queue: DeployQueue,
  caddy: CaddyAdapter,
): Hono {
  const routes = new Hono();

  routes.get("/applications", (c) => {
    const apps = listApplications(db).map((a) => ({
      id: a.id,
      name: a.name,
      hostname: a.hostname,
      url: `http://${a.hostname}`,
      currentDeploymentId: a.current_deployment_id,
      createdAt: a.created_at,
      updatedAt: a.updated_at,
    }));
    return c.json(apps);
  });

  routes.get("/deployments", (c) => {
    const rows = listDeployments(db);
    return c.json(rows.map(formatDeployment));
  });

  routes.get("/deployments/:id", (c) => {
    const row = getDeploymentById(db, c.req.param("id"));
    if (!row) {
      return c.json({ error: "Deployment not found" }, 404);
    }
    return c.json(formatDeployment(row));
  });

  routes.post("/deployments", async (c) => {
    const contentType = c.req.header("content-type") || "";
    let repoUrl = "";
    let image = "";
    let requestedName = "";
    let uploadedFile: File | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (file instanceof File && file.size > 0) {
        uploadedFile = file;
      }
      const formRepo = form.get("repoUrl");
      if (typeof formRepo === "string") repoUrl = formRepo.trim();
      const formImage = form.get("image");
      if (typeof formImage === "string") image = formImage.trim();
      const formName = form.get("name");
      if (typeof formName === "string") requestedName = formName.trim();
    } else {
      try {
        const body = (await c.req.json()) as Record<string, unknown>;
        if (typeof body.repoUrl === "string") repoUrl = body.repoUrl.trim();
        if (typeof body.image === "string") image = body.image.trim();
        if (typeof body.name === "string") requestedName = body.name.trim();
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }
    }

    if (!uploadedFile && !repoUrl && !image) {
      return c.json(
        { error: 'Provide a "repoUrl" (HTTPS Git URL), a "file" upload, or an "image".' },
        400,
      );
    }

    if (uploadedFile) {
      if (uploadedFile.size > config.maxUploadBytes) {
        return c.json(
          { error: `Upload exceeds maximum size of ${Math.round(config.maxUploadBytes / (1024 * 1024))}MB` },
          413,
        );
      }
      const lower = uploadedFile.name.toLowerCase();
      if (
        !lower.endsWith(".zip") &&
        !lower.endsWith(".tar.gz") &&
        !lower.endsWith(".tgz") &&
        !lower.endsWith(".tar")
      ) {
        return c.json(
          { error: "Unsupported archive format. Upload a .zip, .tar.gz, .tgz, or .tar file." },
          400,
        );
      }

      const appName = requestedName
        ? sanitizeAppName(requestedName)
        : deriveAppName("upload", uploadedFile.name);
      const hostname = `${appName}.${config.appDomain}`;
      const app = upsertApplication(db, appName, hostname);

      const uploadDir = join(config.workDir, "uploads");
      await mkdir(uploadDir, { recursive: true });
      const uploadId = crypto.randomUUID();
      const uploadPath = join(uploadDir, `${uploadId}-${uploadedFile.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`);
      await Bun.write(uploadPath, uploadedFile);

      const deployment = createDeployment(db, {
        applicationId: app.id,
        sourceType: "upload",
        source: uploadedFile.name,
      });

      queue.enqueue({
        deploymentId: deployment.id,
        uploadPath,
        uploadFilename: uploadedFile.name,
      });

      const full = getDeploymentById(db, deployment.id)!;
      return c.json(formatDeployment(full), 201);
    }

    if (image) {
      if (/[\s\x00-\x1f]/.test(image) || image.startsWith("-")) {
        return c.json({ error: "Invalid Docker image reference" }, 400);
      }

      const appName = requestedName
        ? sanitizeAppName(requestedName)
        : deriveAppName("image", image);
      const hostname = `${appName}.${config.appDomain}`;
      const app = upsertApplication(db, appName, hostname);

      const deployment = createDeployment(db, {
        applicationId: app.id,
        sourceType: "image",
        source: image,
        imageTag: image,
      });

      queue.enqueue({
        deploymentId: deployment.id,
        skipBuild: true,
      });

      const full = getDeploymentById(db, deployment.id)!;
      return c.json(formatDeployment(full), 201);
    }

    // Git URL
    try {
      validateGitUrl(repoUrl);
    } catch (err: unknown) {
      return c.json({ error: err instanceof Error ? err.message : "Invalid Git URL" }, 400);
    }

    const appName = requestedName
      ? sanitizeAppName(requestedName)
      : deriveAppName("git", repoUrl);
    const hostname = `${appName}.${config.appDomain}`;
    const app = upsertApplication(db, appName, hostname);

    const deployment = createDeployment(db, {
      applicationId: app.id,
      sourceType: "git",
      source: repoUrl,
    });

    queue.enqueue({ deploymentId: deployment.id });

    const full = getDeploymentById(db, deployment.id)!;
    return c.json(formatDeployment(full), 201);
  });

  routes.post("/deployments/:id/redeploy", (c) => {
    const existing = getDeploymentById(db, c.req.param("id"));
    if (!existing) {
      return c.json({ error: "Deployment not found" }, 404);
    }
    if (!existing.image_tag) {
      return c.json(
        { error: "Cannot redeploy: this deployment does not have a built image tag." },
        400,
      );
    }

    const next = createDeployment(db, {
      applicationId: existing.application_id,
      sourceType: "image",
      source: `redeploy:${existing.id.slice(0, 8)} (${existing.image_tag})`,
      imageTag: existing.image_tag,
    });

    queue.enqueue({
      deploymentId: next.id,
      skipBuild: true,
    });

    const full = getDeploymentById(db, next.id)!;
    return c.json(formatDeployment(full), 201);
  });

  routes.delete("/deployments/:id", async (c) => {
    const existing = getDeploymentById(db, c.req.param("id"));
    if (!existing) {
      return c.json({ error: "Deployment not found" }, 404);
    }

    if (existing.container_name) {
      await stopAndRemoveContainer(existing.container_name).catch(() => {});
    }

    if (existing.is_current) {
      await caddy.removeRoute(existing.app_name).catch(() => {});
      setApplicationCurrentDeployment(db, existing.application_id, null);
    }

    deleteDeployment(db, existing.id);
    return c.json({ success: true, id: existing.id });
  });

  routes.get("/deployments/:id/logs", (c) => {
    const id = c.req.param("id");
    const existing = getDeploymentById(db, id);
    if (!existing) {
      return c.json({ error: "Deployment not found" }, 404);
    }

    const lastEventIdHeader = c.req.header("last-event-id") || c.req.query("after") || "0";
    const parsedAfter = Number.parseInt(lastEventIdHeader, 10);
    const afterSeq = Number.isFinite(parsedAfter) && parsedAfter > 0 ? parsedAfter : 0;

    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        const send = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            // Stream already closed
          }
        };

        heartbeat = setInterval(() => {
          send(": keep-alive\n\n");
        }, 15000);

        unsubscribe = logs.subscribe(id, afterSeq, {
          onLog(line) {
            const payload = JSON.stringify({
              seq: line.seq,
              stream: line.stream,
              text: line.text,
              timestamp: line.timestamp,
            });
            send(`id: ${line.seq}\nevent: log\ndata: ${payload}\n\n`);
          },
          onDone(status, error) {
            if (heartbeat) clearInterval(heartbeat);
            const payload = JSON.stringify({ status, error });
            send(`event: done\ndata: ${payload}\n\n`);
            try {
              controller.close();
            } catch {
              // Already closed
            }
          },
        });
      },
      cancel() {
        if (heartbeat) clearInterval(heartbeat);
        if (unsubscribe) unsubscribe();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  return routes;
}
