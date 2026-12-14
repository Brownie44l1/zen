import { describe, expect, it } from "bun:test";
import { CaddyAdapter } from "../src/adapters/caddy";
import { createApp } from "../src/app";
import { updateDeploymentRuntime, updateDeploymentStatus } from "../src/db/queries";
import { openDatabase } from "../src/db/schema";
import { LogHub } from "../src/pipeline/logs";
import { DeployQueue } from "../src/pipeline/queue";

describe("HTTP & SSE API routes", () => {
  it("handles health, create, list, SSE replay with Last-Event-ID, and redeploy", async () => {
    const db = openDatabase(":memory:");
    const logs = new LogHub(db);
    const caddy = new CaddyAdapter("http://127.0.0.1:2019");
    const queue = new DeployQueue(db, logs, caddy, async (d, l, _c, job) => {
      l.write(job.deploymentId, "stdout", "building...");
      updateDeploymentRuntime(d, job.deploymentId, {
        imageTag: "zen-test:v1",
        containerName: "zen-test-1",
      });
      updateDeploymentStatus(d, job.deploymentId, "running", { finished: true });
      l.write(job.deploymentId, "system", "ready");
    });

    const app = createApp({ db, logs, queue, caddy });

    const health = await app.request("/api/health");
    expect(health.status).toBe(200);

    // Reject invalid Git URL
    const bad = await app.request("/api/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl: "http://insecure.example/repo" }),
    });
    expect(bad.status).toBe(400);

    // Create valid Git deployment
    const createdRes = await app.request("/api/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl: "https://github.com/org/sample-app" }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { id: string; appName: string };
    expect(created.appName).toBe("sample-app");

    await Bun.sleep(50);

    // Replay logs after seq 1 using Last-Event-ID
    const sseRes = await app.request(`/api/deployments/${created.id}/logs`, {
      headers: { "Last-Event-ID": "1" },
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).not.toContain("id: 1\n");
    expect(sseText).toContain("building...");
    expect(sseText).toContain("event: done");

    // Redeploy existing image
    const redeployRes = await app.request(`/api/deployments/${created.id}/redeploy`, {
      method: "POST",
    });
    expect(redeployRes.status).toBe(201);
    const redeployed = (await redeployRes.json()) as { id: string; imageTag: string };
    expect(redeployed.id).not.toBe(created.id);
    expect(redeployed.imageTag).toBe("zen-test:v1");

    db.close();
  });
});
