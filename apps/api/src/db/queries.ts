import type { Database } from "bun:sqlite";
import type {
  ApplicationRow,
  DeploymentRow,
  DeploymentStatus,
  DeploymentWithApp,
  LogLineRow,
  LogStream,
  SourceType,
} from "./schema";

export function upsertApplication(
  db: Database,
  name: string,
  hostname: string,
): ApplicationRow {
  const existing = db
    .query<ApplicationRow, [string]>("SELECT * FROM applications WHERE name = ?")
    .get(name);
  if (existing) {
    return existing;
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  db.query(
    `INSERT INTO applications (id, name, hostname, current_deployment_id, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?)`,
  ).run(id, name, hostname, now, now);

  return db
    .query<ApplicationRow, [string]>("SELECT * FROM applications WHERE id = ?")
    .get(id)!;
}

export function getApplicationById(db: Database, id: string): ApplicationRow | null {
  return db
    .query<ApplicationRow, [string]>("SELECT * FROM applications WHERE id = ?")
    .get(id);
}

export function listApplications(db: Database): ApplicationRow[] {
  return db
    .query<ApplicationRow, []>("SELECT * FROM applications ORDER BY updated_at DESC")
    .all();
}

export function setApplicationCurrentDeployment(
  db: Database,
  applicationId: string,
  deploymentId: string | null,
): void {
  const now = new Date().toISOString();
  db.query(
    `UPDATE applications SET current_deployment_id = ?, updated_at = ? WHERE id = ?`,
  ).run(deploymentId, now, applicationId);
}

export function createDeployment(
  db: Database,
  params: {
    id?: string;
    applicationId: string;
    sourceType: SourceType;
    source: string;
    imageTag?: string | null;
  },
): DeploymentRow {
  const id = params.id || crypto.randomUUID();
  const now = new Date().toISOString();
  db.query(
    `INSERT INTO deployments (
       id, application_id, source_type, source, status, image_tag,
       container_id, container_name, error, created_at, updated_at, started_at, finished_at
     ) VALUES (?, ?, ?, ?, 'pending', ?, NULL, NULL, NULL, ?, ?, NULL, NULL)`,
  ).run(id, params.applicationId, params.sourceType, params.source, params.imageTag ?? null, now, now);

  return db
    .query<DeploymentRow, [string]>("SELECT * FROM deployments WHERE id = ?")
    .get(id)!;
}

export function getDeploymentById(db: Database, id: string): DeploymentWithApp | null {
  return db
    .query<DeploymentWithApp, [string]>(
      `SELECT d.*, a.name AS app_name, a.hostname AS hostname,
              CASE WHEN a.current_deployment_id = d.id THEN 1 ELSE 0 END AS is_current
       FROM deployments d
       JOIN applications a ON a.id = d.application_id
       WHERE d.id = ?`,
    )
    .get(id);
}

export function listDeployments(db: Database, limit = 100): DeploymentWithApp[] {
  return db
    .query<DeploymentWithApp, [number]>(
      `SELECT d.*, a.name AS app_name, a.hostname AS hostname,
              CASE WHEN a.current_deployment_id = d.id THEN 1 ELSE 0 END AS is_current
       FROM deployments d
       JOIN applications a ON a.id = d.application_id
       ORDER BY d.created_at DESC
       LIMIT ?`,
    )
    .all(limit);
}

export function updateDeploymentStatus(
  db: Database,
  id: string,
  status: DeploymentStatus,
  options?: { error?: string | null; started?: boolean; finished?: boolean },
): void {
  const now = new Date().toISOString();
  const startedAt = options?.started ? now : undefined;
  const finishedAt = options?.finished ? now : undefined;

  if (startedAt && finishedAt) {
    db.query(
      `UPDATE deployments SET status = ?, error = ?, updated_at = ?, started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?`,
    ).run(status, options?.error ?? null, now, startedAt, finishedAt, id);
  } else if (startedAt) {
    db.query(
      `UPDATE deployments SET status = ?, error = ?, updated_at = ?, started_at = COALESCE(started_at, ?) WHERE id = ?`,
    ).run(status, options?.error ?? null, now, startedAt, id);
  } else if (finishedAt) {
    db.query(
      `UPDATE deployments SET status = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?`,
    ).run(status, options?.error ?? null, now, finishedAt, id);
  } else {
    db.query(
      `UPDATE deployments SET status = ?, error = ?, updated_at = ? WHERE id = ?`,
    ).run(status, options?.error ?? null, now, id);
  }
}

export function updateDeploymentRuntime(
  db: Database,
  id: string,
  fields: { imageTag?: string; containerId?: string; containerName?: string },
): void {
  const now = new Date().toISOString();
  const current = db
    .query<DeploymentRow, [string]>("SELECT * FROM deployments WHERE id = ?")
    .get(id);
  if (!current) return;

  db.query(
    `UPDATE deployments
     SET image_tag = ?, container_id = ?, container_name = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    fields.imageTag ?? current.image_tag,
    fields.containerId ?? current.container_id,
    fields.containerName ?? current.container_name,
    now,
    id,
  );
}

export function deleteDeployment(db: Database, id: string): void {
  db.query("DELETE FROM deployments WHERE id = ?").run(id);
}

export function markInterruptedDeploymentsFailed(db: Database): number {
  const now = new Date().toISOString();
  const res = db
    .query(
      `UPDATE deployments
       SET status = 'failed',
           error = 'Interrupted by API restart before completion',
           updated_at = ?,
           finished_at = ?
       WHERE status IN ('pending', 'building', 'deploying')`,
    )
    .run(now, now);
  return res.changes;
}

export interface ActiveRouteRecord {
  app_name: string;
  hostname: string;
  container_name: string;
  deployment_id: string;
}

export function getActiveRoutableDeployments(db: Database): ActiveRouteRecord[] {
  return db
    .query<ActiveRouteRecord, []>(
      `SELECT a.name AS app_name, a.hostname AS hostname, d.container_name AS container_name, d.id AS deployment_id
       FROM applications a
       JOIN deployments d ON d.id = a.current_deployment_id
       WHERE d.status = 'running' AND d.container_name IS NOT NULL`,
    )
    .all();
}

export function getPrunableImagesForApp(
  db: Database,
  applicationId: string,
  keepCount: number,
): string[] {
  const rows = db
    .query<{ image_tag: string }, [string, string, number, string]>(
      `SELECT DISTINCT image_tag
       FROM deployments
       WHERE application_id = ?
         AND image_tag IS NOT NULL
         AND source_type != 'image'
         AND id NOT IN (
           SELECT id FROM deployments
           WHERE application_id = ? AND image_tag IS NOT NULL AND status = 'running'
           ORDER BY created_at DESC
           LIMIT ?
         )
         AND id != COALESCE((SELECT current_deployment_id FROM applications WHERE id = ?), '')`,
    )
    .all(applicationId, applicationId, keepCount, applicationId);

  return rows.map((r) => r.image_tag);
}

export function appendLog(
  db: Database,
  deploymentId: string,
  stream: LogStream,
  text: string,
): LogLineRow {
  const timestamp = new Date().toISOString();
  const nextSeqRow = db
    .query<{ next_seq: number }, [string]>(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM deployment_logs WHERE deployment_id = ?",
    )
    .get(deploymentId);
  const seq = nextSeqRow ? nextSeqRow.next_seq : 1;

  const info = db
    .query(
      `INSERT INTO deployment_logs (deployment_id, seq, stream, text, timestamp)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(deploymentId, seq, stream, text, timestamp);

  return {
    id: Number(info.lastInsertRowid),
    deployment_id: deploymentId,
    seq,
    stream,
    text,
    timestamp,
  };
}

export function getLogsAfterSeq(
  db: Database,
  deploymentId: string,
  afterSeq: number,
): LogLineRow[] {
  return db
    .query<LogLineRow, [string, number]>(
      `SELECT * FROM deployment_logs
       WHERE deployment_id = ? AND seq > ?
       ORDER BY seq ASC`,
    )
    .all(deploymentId, afterSeq);
}
