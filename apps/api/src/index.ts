import { CaddyAdapter } from "./adapters/caddy";
import { createApp } from "./app";
import { config } from "./config";
import {
  getActiveRoutableDeployments,
  markInterruptedDeploymentsFailed,
} from "./db/queries";
import { openDatabase } from "./db/schema";
import { LogHub } from "./pipeline/logs";
import { DeployQueue } from "./pipeline/queue";

async function recoverOnStartup(
  db: ReturnType<typeof openDatabase>,
  caddy: CaddyAdapter,
): Promise<void> {
  const failedCount = markInterruptedDeploymentsFailed(db);
  if (failedCount > 0) {
    console.log(`[recovery] Marked ${failedCount} interrupted deployment(s) as failed`);
  }

  const active = getActiveRoutableDeployments(db);
  if (active.length === 0) {
    console.log("[recovery] No active routes to restore in Caddy");
    return;
  }

  console.log(`[recovery] Rebuilding ${active.length} active route(s) in Caddy...`);
  for (const record of active) {
    try {
      const upstream = `${record.container_name}:${config.appInternalPort}`;
      await caddy.upsertRoute(record.app_name, record.hostname, upstream);
      console.log(`[recovery] Restored http://${record.hostname} -> ${upstream}`);
    } catch (err) {
      console.error(`[recovery] Failed to restore route for ${record.hostname}:`, err);
    }
  }
}

const db = openDatabase(config.dbPath);
const caddy = new CaddyAdapter(config.caddyAdminUrl);
const logs = new LogHub(db);
const queue = new DeployQueue(db, logs, caddy);
const app = createApp({ db, logs, queue, caddy });

await recoverOnStartup(db, caddy);

const server = Bun.serve({
  hostname: config.bindHost,
  port: config.port,
  fetch: app.fetch,
  idleTimeout: 120,
});

console.log(`[zen-api] Listening on http://${config.bindHost}:${config.port}`);

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[zen-api] Received ${signal}, shutting down gracefully...`);
  server.stop(true);
  db.close();
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
