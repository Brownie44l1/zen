import type { LogStream } from "../db/schema";
import { readLines } from "./utils";

export async function buildWithRailpack(
  sourceDir: string,
  imageTag: string,
  onLog: (stream: LogStream, line: string) => void,
): Promise<void> {
  const proc = Bun.spawn(["railpack", "build", "--name", imageTag, sourceDir], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });

  const stderrLines: string[] = [];
  await Promise.all([
    readLines(proc.stdout, (line) => onLog("stdout", line)),
    readLines(proc.stderr, (line) => {
      stderrLines.push(line);
      onLog("stderr", line);
    }),
  ]);

  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const tail = stderrLines.slice(-5).join(" | ");
    throw new Error(`Railpack build failed (exit ${exitCode})${tail ? `: ${tail}` : ""}`);
  }
}
