import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { CaddyAdapter } from "../adapters/caddy";
import {
  ensureNetwork,
  imageExists,
  pullImage,
  removeImage,
  startContainer,
  stopAndRemoveContainer,
  waitForContainerReady,
} from "../adapters/docker";
import { cloneRepository, extractArchive } from "../adapters/git";
import { buildWithRailpack } from "../adapters/railpack";
import { config } from "../config";
import {
  getApplicationById,
  getDeploymentById,
  getPrunableImagesForApp,
  setApplicationCurrentDeployment,
  updateDeploymentRuntime,
  updateDeploymentStatus,
} from "../db/queries";
import type { LogHub } from "./logs";

export interface DeployJob {
  deploymentId: string;
  uploadPath?: string;
  uploadFilename?: string;
  skipBuild?: boolean;
}

export async function executeDeployment(
  db: Database,
  logs: LogHub,
  caddy: CaddyAdapter,
  job: DeployJob,
): Promise<void> {
  const deployment = getDeploymentById(db, job.deploymentId);
  if (!deployment) {
    throw new Error(`Deployment ${job.deploymentId} not found`);
  }

  const app = getApplicationById(db, deployment.application_id);
  if (!app) {
    throw new Error(`Application ${deployment.application_id} not found`);
  }

  const shortId = deployment.id.slice(0, 8);
  const workDir = join(config.workDir, deployment.id);
  const containerName = `zen-${app.name}-${shortId}`;
  let imageTag = deployment.image_tag || `zen-${app.name}:${shortId}`;
  let startedContainer = false;

  const log = (stream: "system" | "stdout" | "stderr", msg: string) => {
    logs.write(deployment.id, stream, msg);
  };

  // Remember the previously active deployment so we only stop it AFTER the new one is live
  const previousDeployment = app.current_deployment_id
    ? getDeploymentById(db, app.current_deployment_id)
    : null;

  try {
    // --- Stage 1: Building ---
    updateDeploymentStatus(db, deployment.id, "building", { started: true });
    log("system", `Starting deployment ${shortId} for "${app.name}" (${app.hostname})`);

    if (job.skipBuild || deployment.source_type === "image") {
      imageTag = deployment.image_tag || deployment.source;
      updateDeploymentRuntime(db, deployment.id, { imageTag });
      const exists = await imageExists(imageTag);
      if (exists) {
        log("system", `Using existing local image ${imageTag} (skipping build)`);
      } else {
        log("system", `Pulling prebuilt image ${imageTag}...`);
        await pullImage(imageTag, log);
      }
    } else {
      let sourceDir: string;
      if (deployment.source_type === "git") {
        log("system", `Cloning Git repository: ${deployment.source}`);
        sourceDir = await cloneRepository(deployment.source, workDir, log);
        log("system", `Cloned repository into ${sourceDir}`);
      } else {
        if (!job.uploadPath || !job.uploadFilename) {
          throw new Error("Uploaded archive path missing for upload deployment");
        }
        log("system", `Extracting uploaded archive: ${job.uploadFilename}`);
        sourceDir = await extractArchive(job.uploadPath, job.uploadFilename, workDir, log);
        log("system", `Extracted archive into ${sourceDir}`);
      }

      updateDeploymentRuntime(db, deployment.id, { imageTag });
      log("system", `Building image ${imageTag} with Railpack...`);
      await buildWithRailpack(sourceDir, imageTag, log);
      log("system", `Image ${imageTag} built successfully`);
    }

    // --- Stage 2: Deploying ---
    updateDeploymentStatus(db, deployment.id, "deploying");
    await ensureNetwork(config.appNetwork);

    log(
      "system",
      `Starting container ${containerName} on network ${config.appNetwork} (PORT=${config.appInternalPort})...`,
    );
    const containerId = await startContainer({
      imageTag,
      containerName,
      network: config.appNetwork,
      internalPort: config.appInternalPort,
      appName: app.name,
      deploymentId: deployment.id,
    });
    startedContainer = true;
    updateDeploymentRuntime(db, deployment.id, { containerId, containerName });

    log("system", `Waiting for ${containerName} to pass health check...`);
    await waitForContainerReady(
      containerName,
      config.appInternalPort,
      config.healthcheckTimeoutMs,
      log,
    );

    // --- Stage 3: Switch traffic & mark running ---
    const upstream = `${containerName}:${config.appInternalPort}`;
    log("system", `Routing http://${app.hostname} -> ${upstream} via Caddy...`);
    await caddy.upsertRoute(app.name, app.hostname, upstream);

    setApplicationCurrentDeployment(db, app.id, deployment.id);
    updateDeploymentStatus(db, deployment.id, "running", { finished: true });
    log("system", `Deployment is live at http://${app.hostname}`);

    // --- Stage 4: Stop old container & prune old images ---
    if (
      previousDeployment &&
      previousDeployment.id !== deployment.id &&
      previousDeployment.container_name &&
      previousDeployment.container_name !== containerName
    ) {
      log(
        "system",
        `Stopping previous container ${previousDeployment.container_name} (zero-downtime cutover complete)`,
      );
      await stopAndRemoveContainer(previousDeployment.container_name);
    }

    const oldImages = getPrunableImagesForApp(db, app.id, config.keepImagesPerApp);
    for (const oldImage of oldImages) {
      if (oldImage !== imageTag) {
        log("system", `Cleaning up old image ${oldImage}`);
        await removeImage(oldImage);
      }
    }
  } catch (err) {
    // Clean up failed container; leave previous deployment serving untouched
    if (startedContainer) {
      log("system", `Cleaning up failed container ${containerName}...`);
      await stopAndRemoveContainer(containerName);
    }
    throw err;
  } finally {
    // Always remove temporary build directory and uploaded archive
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (job.uploadPath) {
      await rm(job.uploadPath, { force: true }).catch(() => {});
    }
  }
}
