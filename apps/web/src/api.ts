export type DeploymentStatus = "pending" | "building" | "deploying" | "running" | "failed";
export type SourceType = "git" | "upload" | "image";
export type LogStream = "system" | "stdout" | "stderr";

export interface Deployment {
  id: string;
  applicationId: string;
  appName: string;
  hostname: string;
  url: string;
  isCurrent: boolean;
  sourceType: SourceType;
  source: string;
  status: DeploymentStatus;
  imageTag: string | null;
  containerId: string | null;
  containerName: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface LogLine {
  seq: number;
  stream: LogStream;
  text: string;
  timestamp: string;
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchHealth(): Promise<{ status: string; timestamp: string }> {
  const res = await fetch("/api/health");
  return handleJson(res);
}

export async function fetchDeployments(): Promise<Deployment[]> {
  const res = await fetch("/api/deployments");
  return handleJson(res);
}

export async function createGitDeployment(params: {
  repoUrl: string;
  name?: string;
}): Promise<Deployment> {
  const res = await fetch("/api/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return handleJson(res);
}

export async function createImageDeployment(params: {
  image: string;
  name?: string;
}): Promise<Deployment> {
  const res = await fetch("/api/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return handleJson(res);
}

export async function createUploadDeployment(params: {
  file: File;
  name?: string;
}): Promise<Deployment> {
  const form = new FormData();
  form.append("file", params.file);
  if (params.name) form.append("name", params.name);
  const res = await fetch("/api/deployments", {
    method: "POST",
    body: form,
  });
  return handleJson(res);
}

export async function redeployDeployment(id: string): Promise<Deployment> {
  const res = await fetch(`/api/deployments/${encodeURIComponent(id)}/redeploy`, {
    method: "POST",
  });
  return handleJson(res);
}

export async function deleteDeployment(id: string): Promise<void> {
  const res = await fetch(`/api/deployments/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await handleJson(res);
}
