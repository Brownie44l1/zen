import { mkdir, readdir, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import type { LogStream } from "../db/schema";
import { readLines } from "./utils";

export function validateGitUrl(repoUrl: string): URL {
  const trimmed = repoUrl.trim();
  if (!trimmed || trimmed.startsWith("-")) {
    throw new Error("Invalid Git URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Git URL is not a valid URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS Git URLs are allowed");
  }

  if (!parsed.hostname || parsed.pathname === "/" || parsed.pathname.length < 2) {
    throw new Error("Git URL must include a repository path");
  }

  if (/[\x00-\x1f\s]/.test(trimmed)) {
    throw new Error("Git URL contains invalid whitespace or control characters");
  }

  return parsed;
}

export function assertSafeArchiveEntries(entries: string[]): void {
  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) continue;

    // Normalize backslashes for Windows-created zips
    const normalized = entry.replace(/\\/g, "/");
    if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
      throw new Error(`Unsafe archive entry (absolute path): ${entry}`);
    }

    const parts = normalized.split("/");
    if (parts.includes("..")) {
      throw new Error(`Unsafe archive entry (path traversal): ${entry}`);
    }

    const resolved = posix.normalize(normalized);
    if (resolved === ".." || resolved.startsWith("../")) {
      throw new Error(`Unsafe archive entry (escapes root): ${entry}`);
    }
  }
}

export async function cloneRepository(
  repoUrl: string,
  targetDir: string,
  onLog: (stream: LogStream, line: string) => void,
): Promise<string> {
  validateGitUrl(repoUrl);
  await mkdir(targetDir, { recursive: true });

  const proc = Bun.spawn(
    ["git", "clone", "--depth", "1", "--progress", "--", repoUrl, targetDir],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  );

  const errLines: string[] = [];
  await Promise.all([
    readLines(proc.stdout, (line) => onLog("stdout", line)),
    readLines(proc.stderr, (line) => {
      errLines.push(line);
      onLog("stderr", line);
    }),
  ]);

  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`Git clone failed (exit ${exitCode}): ${errLines.slice(-3).join(" | ")}`);
  }

  return targetDir;
}

async function resolveProjectRoot(extractDir: string): Promise<string> {
  const entries = (await readdir(extractDir)).filter(
    (name) => name !== "__MACOSX" && name !== ".DS_Store",
  );
  if (entries.length === 1) {
    const candidate = join(extractDir, entries[0]!);
    const info = await stat(candidate);
    if (info.isDirectory()) {
      return candidate;
    }
  }
  return extractDir;
}

export async function extractArchive(
  archivePath: string,
  originalFilename: string,
  targetDir: string,
  onLog: (stream: LogStream, line: string) => void,
): Promise<string> {
  await mkdir(targetDir, { recursive: true });
  const lower = originalFilename.toLowerCase();

  let listCmd: string[];
  let extractCmd: string[];

  if (lower.endsWith(".zip")) {
    listCmd = ["unzip", "-Z1", archivePath];
    extractCmd = ["unzip", "-q", "-o", archivePath, "-d", targetDir];
  } else if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    listCmd = ["tar", "-tzf", archivePath];
    extractCmd = ["tar", "-xzf", archivePath, "-C", targetDir];
  } else if (lower.endsWith(".tar")) {
    listCmd = ["tar", "-tf", archivePath];
    extractCmd = ["tar", "-xf", archivePath, "-C", targetDir];
  } else {
    throw new Error("Unsupported archive format. Upload a .zip, .tar.gz, .tgz, or .tar file.");
  }

  // 1. Inspect entries first to block path traversal (zip-slip)
  const listProc = Bun.spawn(listCmd, { stdout: "pipe", stderr: "pipe" });
  const listOut = await new Response(listProc.stdout).text();
  const listErr = await new Response(listProc.stderr).text();
  const listCode = await listProc.exited;
  if (listCode !== 0) {
    throw new Error(`Failed to inspect archive: ${listErr.trim() || `exit ${listCode}`}`);
  }

  const entries = listOut.split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) {
    throw new Error("Uploaded archive is empty");
  }
  assertSafeArchiveEntries(entries);
  onLog("system", `Verified ${entries.length} archive entries (no path traversal detected)`);

  // 2. Extract safely
  const extractProc = Bun.spawn(extractCmd, { stdout: "pipe", stderr: "pipe" });
  const errLines: string[] = [];
  await Promise.all([
    readLines(extractProc.stdout, (line) => onLog("stdout", line)),
    readLines(extractProc.stderr, (line) => {
      errLines.push(line);
      onLog("stderr", line);
    }),
  ]);

  const extractCode = await extractProc.exited;
  if (extractCode !== 0) {
    throw new Error(
      `Archive extraction failed (exit ${extractCode}): ${errLines.slice(-3).join(" | ")}`,
    );
  }

  return resolveProjectRoot(targetDir);
}
