import type { Database } from "bun:sqlite";
import { appendLog, getDeploymentById, getLogsAfterSeq } from "../db/queries";
import type { DeploymentStatus, LogLineRow, LogStream } from "../db/schema";

type LogEvent =
  | { type: "log"; line: LogLineRow }
  | { type: "done"; status: DeploymentStatus; error: string | null };

type Subscriber = (event: LogEvent) => void;

export class LogHub {
  private readonly listeners = new Map<string, Set<Subscriber>>();

  constructor(private readonly db: Database) {}

  write(deploymentId: string, stream: LogStream, text: string): LogLineRow {
    const line = appendLog(this.db, deploymentId, stream, text);
    this.emit(deploymentId, { type: "log", line });
    return line;
  }

  notifyDone(deploymentId: string, status: DeploymentStatus, error: string | null = null): void {
    this.emit(deploymentId, { type: "done", status, error });
  }

  private emit(deploymentId: string, event: LogEvent): void {
    const subs = this.listeners.get(deploymentId);
    if (!subs) return;
    for (const sub of subs) {
      try {
        sub(event);
      } catch {
        // Ignore broken subscriber; cleanup happens on stream cancel
      }
    }
  }

  /**
   * Subscribe-first, buffer, replay from SQLite, then deduplicate by sequence number.
   * Prevents losing lines emitted between the SQLite query and live subscription.
   */
  subscribe(
    deploymentId: string,
    afterSeq: number,
    handlers: {
      onLog: (line: LogLineRow) => void;
      onDone: (status: DeploymentStatus, error: string | null) => void;
    },
  ): () => void {
    let replaying = true;
    let lastSentSeq = afterSeq;
    let closed = false;
    const buffer: LogEvent[] = [];

    const deliver = (event: LogEvent) => {
      if (closed) return;
      if (event.type === "log") {
        if (event.line.seq <= lastSentSeq) return;
        lastSentSeq = event.line.seq;
        handlers.onLog(event.line);
      } else {
        closed = true;
        unsubscribe();
        handlers.onDone(event.status, event.error);
      }
    };

    const listener: Subscriber = (event) => {
      if (replaying) {
        buffer.push(event);
      } else {
        deliver(event);
      }
    };

    // 1. Subscribe FIRST so no live events are missed while reading SQLite
    let subs = this.listeners.get(deploymentId);
    if (!subs) {
      subs = new Set();
      this.listeners.set(deploymentId, subs);
    }
    subs.add(listener);

    const unsubscribe = () => {
      const set = this.listeners.get(deploymentId);
      if (set) {
        set.delete(listener);
        if (set.size === 0) {
          this.listeners.delete(deploymentId);
        }
      }
    };

    // 2. Replay stored lines from SQLite
    const stored = getLogsAfterSeq(this.db, deploymentId, afterSeq);
    for (const line of stored) {
      deliver({ type: "log", line });
    }

    // 3. Flush buffered live events, skipping duplicates by seq
    replaying = false;
    for (const buffered of buffer) {
      deliver(buffered);
    }

    // 4. If deployment is already terminal, finish immediately
    if (!closed) {
      const current = getDeploymentById(this.db, deploymentId);
      if (current && (current.status === "running" || current.status === "failed")) {
        deliver({ type: "done", status: current.status, error: current.error });
      }
    }

    return () => {
      closed = true;
      unsubscribe();
    };
  }
}
