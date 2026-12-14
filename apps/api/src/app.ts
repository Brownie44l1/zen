import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import type { CaddyAdapter } from "./adapters/caddy";
import type { LogHub } from "./pipeline/logs";
import type { DeployQueue } from "./pipeline/queue";
import { createDeploymentRoutes } from "./routes/deployments";

export function createApp(deps: {
  db: Database;
  logs: LogHub;
  queue: DeployQueue;
  caddy: CaddyAdapter;
}): Hono {
  const app = new Hono();

  app.get("/api/health", (c) => {
    return c.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.route("/api", createDeploymentRoutes(deps.db, deps.logs, deps.queue, deps.caddy));

  return app;
}
