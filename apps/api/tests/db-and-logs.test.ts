import { describe, expect, it } from "bun:test";
import { CaddyAdapter } from "../src/adapters/caddy";
import {
  createDeployment,
  getActiveRoutableDeployments,
  getDeploymentById,
  markInterruptedDeploymentsFailed,
  setApplicationCurrentDeployment,
  updateDeploymentRuntime,
  updateDeploymentStatus,
  upsertApplication,
} from "../src/db/queries";
import { openDatabase } from "../src/db/schema";
import { LogHub } from "../src/pipeline/logs";
import { DeployQueue } from "../src/pipeline/queue";

describe("SQLite state machine & recovery", () => {
  it("marks interrupted deployments as failed and returns active routable apps", () => {
    const db = openDatabase(":memory:");
    const app = upsertApplication(db, "demo", "demo.localhost");

    const live = createDeployment(db, {
      applicationId: app.id,
      sourceType: "git",
      source: "https://github.com/org/demo",
      imageTag: "zen-demo:1",
    });
    updateDeploymentRuntime(db, live.id, {
      containerId: "cid-1",
      containerName: "zen-demo-1",
    });
    updateDeploymentStatus(db, live.id, "running", { started: true, finished: true });
    setApplicationCurrentDeployment(db, app.id, live.id);

    const interrupted = createDeployment(db, {
      applicationId: app.id,
      sourceType: "git",
      source: "https://github.com/org/demo",
    });
    updateDeploymentStatus(db, interrupted.id, "building", { started: true });

    const count = markInterruptedDeploymentsFailed(db);
    expect(count).toBe(1);

    const updatedInterrupted = getDeploymentById(db, interrupted.id)!;
    expect(updatedInterrupted.status).toBe("failed");
    expect(updatedInterrupted.error).toContain("Interrupted");

    const routable = getActiveRoutableDeployments(db);
    expect(routable).toHaveLength(1);
    expect(routable[0]!.hostname).toBe("demo.localhost");
    expect(routable[0]!.container_name).toBe("zen-demo-1");

    db.close();
  });
});

describe("LogHub replay, live tailing, and deduplication", () => {
  it("replays after sequence number and streams new lines without duplicates", () => {
    const db = openDatabase(":memory:");
    const app = upsertApplication(db, "demo", "demo.localhost");
    const dep = createDeployment(db, {
      applicationId: app.id,
      sourceType: "git",
      source: "https://github.com/org/demo",
    });

    const hub = new LogHub(db);
    hub.write(dep.id, "system", "line 1");
    hub.write(dep.id, "stdout", "line 2");
    hub.write(dep.id, "stdout", "line 3");

    const received: number[] = [];
    const doneEvents: string[] = [];

    const unsub = hub.subscribe(dep.id, 1, {
      onLog: (line) => received.push(line.seq),
      onDone: (status) => {
        doneEvents.push(status);
      },
    });

    // Replayed seq 2 and 3
    expect(received).toEqual([2, 3]);

    // Live events
    hub.write(dep.id, "stdout", "line 4");
    hub.notifyDone(dep.id, "running", null);

    expect(received).toEqual([2, 3, 4]);
    expect(doneEvents).toEqual(["running"]);

    unsub();
    db.close();
  });
});

describe("DeployQueue", () => {
  it("processes jobs sequentially and marks errors as failed", async () => {
    const db = openDatabase(":memory:");
    const app = upsertApplication(db, "demo", "demo.localhost");
    const dep1 = createDeployment(db, {
      applicationId: app.id,
      sourceType: "image",
      source: "alpine:latest",
    });
    const dep2 = createDeployment(db, {
      applicationId: app.id,
      sourceType: "image",
      source: "broken:latest",
    });

    const hub = new LogHub(db);
    const caddy = new CaddyAdapter("http://127.0.0.1:2019");
    const order: string[] = [];

    const queue = new DeployQueue(db, hub, caddy, async (d, _l, _c, job) => {
      order.push(`start:${job.deploymentId}`);
      await Bun.sleep(20);
      if (job.deploymentId === dep2.id) {
        throw new Error("boom");
      }
      updateDeploymentStatus(d, job.deploymentId, "running", { finished: true });
      order.push(`end:${job.deploymentId}`);
    });

    queue.enqueue({ deploymentId: dep1.id });
    queue.enqueue({ deploymentId: dep2.id });

    await Bun.sleep(100);

    expect(order).toEqual([`start:${dep1.id}`, `end:${dep1.id}`, `start:${dep2.id}`]);
    expect(getDeploymentById(db, dep1.id)!.status).toBe("running");
    expect(getDeploymentById(db, dep2.id)!.status).toBe("failed");
    expect(getDeploymentById(db, dep2.id)!.error).toBe("boom");

    db.close();
  });
});
