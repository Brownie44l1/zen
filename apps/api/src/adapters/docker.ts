import type { LogStream } from "../db/schema";
import { readLines } from "./utils";

export interface StartContainerOptions {
  imageTag: string;
  containerName: string;
  network: string;
  internalPort: number;
  appName: string;
  deploymentId: string;
  memoryLimit?: string;
  cpuLimit?: string;
}

export async function ensureNetwork(network: string): Promise<void> {
  const inspect = Bun.spawn(["docker", "network", "inspect", network], {
    stdout: "ignore",
    stderr: "ignore",
  });
  if ((await inspect.exited) === 0) return;

  const create = Bun.spawn(["docker", "network", "create", network], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await create.exited;
  if (code !== 0) {
    const err = await new Response(create.stderr).text();
    throw new Error(`Failed to create Docker network ${network}: ${err.trim()}`);
  }
}

export async function imageExists(imageTag: string): Promise<boolean> {
  const proc = Bun.spawn(["docker", "image", "inspect", imageTag], {
    stdout: "ignore",
    stderr: "ignore",
  });
  return (await proc.exited) === 0;
}

export async function pullImage(
  imageTag: string,
  onLog: (stream: LogStream, line: string) => void,
): Promise<void> {
  const proc = Bun.spawn(["docker", "pull", imageTag], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const stderrLines: string[] = [];
  await Promise.all([
    readLines(proc.stdout, (line) => onLog("stdout", line)),
    readLines(proc.stderr, (line) => {
      stderrLines.push(line);
      onLog("stderr", line);
    }),
  ]);

  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`docker pull ${imageTag} failed (exit ${code}): ${stderrLines.slice(-3).join(" | ")}`);
  }
}

export async function startContainer(opts: StartContainerOptions): Promise<string> {
  await stopAndRemoveContainer(opts.containerName);

  const args = [
    "run",
    "-d",
    "--name",
    opts.containerName,
    "--network",
    opts.network,
    "--restart",
    "unless-stopped",
    "--memory",
    opts.memoryLimit || "512m",
    "--cpus",
    opts.cpuLimit || "1",
    "-e",
    `PORT=${opts.internalPort}`,
    "--label",
    "zen.managed=true",
    "--label",
    `zen.app=${opts.appName}`,
    "--label",
    `zen.deployment=${opts.deploymentId}`,
    opts.imageTag,
  ];

  const proc = Bun.spawn(["docker", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdout = (await new Response(proc.stdout).text()).trim();
  const stderr = (await new Response(proc.stderr).text()).trim();
  const code = await proc.exited;

  if (code !== 0) {
    throw new Error(`docker run failed (exit ${code}): ${stderr}`);
  }

  return stdout;
}

async function getContainerState(
  containerName: string,
): Promise<{ running: boolean; status: string; exitCode: number }> {
  const proc = Bun.spawn(
    ["docker", "inspect", "--format", "{{.State.Running}}|{{.State.Status}}|{{.State.ExitCode}}", containerName],
    { stdout: "pipe", stderr: "pipe" },
  );
  const out = (await new Response(proc.stdout).text()).trim();
  const code = await proc.exited;
  if (code !== 0) {
    return { running: false, status: "missing", exitCode: -1 };
  }
  const [running, status, exitCode] = out.split("|");
  return {
    running: running === "true",
    status: status || "unknown",
    exitCode: Number(exitCode || 0),
  };
}

export async function getContainerLogsTail(containerName: string, tail = 20): Promise<string> {
  const proc = Bun.spawn(["docker", "logs", "--tail", String(tail), containerName], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  await proc.exited;
  return `${out}\n${err}`.trim();
}

export async function waitForContainerReady(
  containerName: string,
  internalPort: number,
  timeoutMs: number,
  onLog: (stream: LogStream, line: string) => void,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const targetUrl = `http://${containerName}:${internalPort}/`;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt++;

    const state = await getContainerState(containerName);
    if (!state.running && state.status !== "created") {
      const logs = await getContainerLogsTail(containerName, 15);
      if (logs) {
        for (const line of logs.split(/\r?\n/).filter(Boolean)) {
          onLog("stderr", `[container] ${line}`);
        }
      }
      throw new Error(
        `Container exited unexpectedly (status=${state.status}, exit=${state.exitCode}) before becoming ready`,
      );
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(targetUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      clearTimeout(timer);
      // Any HTTP response confirms the app is listening on PORT and accepting traffic
      onLog("system", `Health check passed (HTTP ${res.status}) on ${containerName}:${internalPort}`);
      return;
    } catch {
      if (attempt % 5 === 0) {
        onLog("system", `Waiting for ${containerName}:${internalPort} to accept connections...`);
      }
      await Bun.sleep(1000);
    }
  }

  const logs = await getContainerLogsTail(containerName, 15);
  if (logs) {
    for (const line of logs.split(/\r?\n/).filter(Boolean)) {
      onLog("stderr", `[container] ${line}`);
    }
  }

  throw new Error(
    `Container did not respond on port ${internalPort} within ${Math.round(timeoutMs / 1000)}s. Ensure your app listens on 0.0.0.0:$PORT (PORT=${internalPort}).`,
  );
}

export async function stopAndRemoveContainer(containerName: string): Promise<void> {
  const proc = Bun.spawn(["docker", "rm", "-f", containerName], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await proc.exited;
}

export async function removeImage(imageTag: string): Promise<void> {
  const proc = Bun.spawn(["docker", "rmi", "-f", imageTag], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await proc.exited;
}
