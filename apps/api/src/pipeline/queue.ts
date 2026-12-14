import type { Database } from "bun:sqlite";
import type { CaddyAdapter } from "../adapters/caddy";
import { updateDeploymentStatus } from "../db/queries";
import { executeDeployment, type DeployJob } from "./deploy";
import type { LogHub } from "./logs";

export class DeployQueue {
  private readonly pending: DeployJob[] = [];
  private running = false;

  constructor(
    private readonly db: Database,
    private readonly logs: LogHub,
    private readonly caddy: CaddyAdapter,
    private readonly executor = executeDeployment,
  ) {}

  enqueue(job: DeployJob): void {
    this.pending.push(job);
    this.logs.write(
      job.deploymentId,
      "system",
      this.running
        ? `Deployment queued (position ${this.pending.length})`
        : "Deployment queued",
    );
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;

    while (this.pending.length > 0) {
      const job = this.pending.shift()!;
      try {
        await this.executor(this.db, this.logs, this.caddy, job);
        this.logs.notifyDone(job.deploymentId, "running", null);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logs.write(job.deploymentId, "stderr", `Deployment failed: ${message}`);
        updateDeploymentStatus(this.db, job.deploymentId, "failed", {
          error: message,
          finished: true,
        });
        this.logs.notifyDone(job.deploymentId, "failed", message);
      }
    }

    this.running = false;
  }
}
