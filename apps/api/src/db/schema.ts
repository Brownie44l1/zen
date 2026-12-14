import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type SourceType = "git" | "upload" | "image";
export type DeploymentStatus = "pending" | "building" | "deploying" | "running" | "failed";
export type LogStream = "system" | "stdout" | "stderr";

export interface ApplicationRow {
  id: string;
  name: string;
  hostname: string;
  current_deployment_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeploymentRow {
  id: string;
  application_id: string;
  source_type: SourceType;
  source: string;
  status: DeploymentStatus;
  image_tag: string | null;
  container_id: string | null;
  container_name: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface DeploymentWithApp extends DeploymentRow {
  app_name: string;
  hostname: string;
  is_current: number;
}

export interface LogLineRow {
  id: number;
  deployment_id: string;
  seq: number;
  stream: LogStream;
  text: string;
  timestamp: string;
}

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      hostname TEXT NOT NULL UNIQUE,
      current_deployment_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deployments (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      image_tag TEXT,
      container_id TEXT,
      container_name TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS deployment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deployment_id TEXT NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      stream TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      UNIQUE(deployment_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_deployments_app_created
      ON deployments(application_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_logs_deployment_seq
      ON deployment_logs(deployment_id, seq);
  `);

  return db;
}
