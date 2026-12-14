export async function readLines(
  readable: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) {
        onLine(line);
      }
    }
  }

  const tail = buffer + decoder.decode();
  if (tail.trim().length > 0) {
    onLine(tail);
  }
}

export function sanitizeAppName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\.git$/i, "")
    .replace(/\.(tar\.gz|tgz|tar|zip)$/i, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

  return cleaned || `app-${crypto.randomUUID().slice(0, 8)}`;
}

export function deriveAppName(sourceType: "git" | "upload" | "image", source: string): string {
  if (sourceType === "git") {
    try {
      const url = new URL(source);
      const parts = url.pathname.split("/").filter(Boolean);
      const repo = parts[parts.length - 1] || "app";
      return sanitizeAppName(repo);
    } catch {
      return sanitizeAppName(source);
    }
  }

  if (sourceType === "image") {
    const withoutTag = source.split(":")[0] || source;
    const parts = withoutTag.split("/").filter(Boolean);
    return sanitizeAppName(parts[parts.length - 1] || "app");
  }

  const base = source.split("/").pop() || "app";
  return sanitizeAppName(base);
}
