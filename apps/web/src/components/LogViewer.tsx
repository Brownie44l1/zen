import { useEffect, useRef, useState } from "react";
import type { Deployment, LogLine } from "../api";

interface LogViewerProps {
  deployment: Deployment | null;
  onStatusChange?: () => void;
}

export function LogViewer({ deployment, onStatusChange }: LogViewerProps) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [connected, setConnected] = useState(false);
  const [streamEnded, setStreamEnded] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const seenSeqRef = useRef<Set<number>>(new Set());

  const deploymentId = deployment?.id ?? null;

  useEffect(() => {
    setLines([]);
    setConnected(false);
    setStreamEnded(false);
    seenSeqRef.current = new Set();

    if (!deploymentId) return;

    const es = new EventSource(`/api/deployments/${encodeURIComponent(deploymentId)}/logs`);

    es.onopen = () => {
      setConnected(true);
    };

    es.addEventListener("log", (event) => {
      try {
        const line = JSON.parse((event as MessageEvent).data) as LogLine;
        if (seenSeqRef.current.has(line.seq)) return;
        seenSeqRef.current.add(line.seq);
        setLines((prev) => [...prev, line]);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener("done", () => {
      setStreamEnded(true);
      setConnected(false);
      es.close();
      onStatusChange?.();
    });

    es.onerror = () => {
      setConnected(false);
    };

    return () => {
      es.close();
    };
  }, [deploymentId, onStatusChange]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lines.length]);

  if (!deployment) {
    return (
      <div className="panel log-panel empty-logs">
        <p>Select a deployment to inspect its build and runtime logs.</p>
      </div>
    );
  }

  return (
    <div className="panel log-panel">
      <div className="log-header">
        <div>
          <h3>
            Logs: <span className="mono">{deployment.appName}</span>{" "}
            <span className="muted mono">({deployment.id.slice(0, 8)})</span>
          </h3>
          {deployment.imageTag && (
            <div className="muted small mono">Image: {deployment.imageTag}</div>
          )}
        </div>
        <div className="log-meta">
          <span className={`pill pill-${deployment.status}`}>{deployment.status}</span>
          {connected && !streamEnded && <span className="live-dot">LIVE</span>}
        </div>
      </div>

      {deployment.status === "failed" && deployment.error && (
        <div className="error-banner">
          <strong>Failure reason:</strong> {deployment.error}
        </div>
      )}

      <div className="log-body">
        {lines.length === 0 ? (
          <div className="muted">Waiting for log output...</div>
        ) : (
          lines.map((line) => (
            <div key={line.seq} className={`log-line log-${line.stream}`}>
              <span className="log-seq">{String(line.seq).padStart(3, " ")}</span>
              <span className="log-time">
                {new Date(line.timestamp).toLocaleTimeString()}
              </span>
              <span className="log-text">{line.text}</span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
