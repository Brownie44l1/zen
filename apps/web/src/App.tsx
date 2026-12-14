import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FormEvent, useCallback, useMemo, useState } from "react";
import {
  createGitDeployment,
  createImageDeployment,
  createUploadDeployment,
  deleteDeployment,
  fetchDeployments,
  fetchHealth,
  redeployDeployment,
  type Deployment,
} from "./api";
import { LogViewer } from "./components/LogViewer";

type Mode = "git" | "upload" | "image";

export function App() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>("git");
  const [repoUrl, setRepoUrl] = useState("");
  const [imageRef, setImageRef] = useState("");
  const [appName, setAppName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 15000,
    retry: false,
  });

  const deploymentsQuery = useQuery({
    queryKey: ["deployments"],
    queryFn: fetchDeployments,
    refetchInterval: (query) => {
      const list = query.state.data || [];
      const hasActive = list.some(
        (d) => d.status === "pending" || d.status === "building" || d.status === "deploying",
      );
      return hasActive ? 2000 : 5000;
    },
  });

  const deployments = deploymentsQuery.data ?? [];

  const selectedDeployment: Deployment | null = useMemo(() => {
    if (!selectedId) return deployments[0] ?? null;
    return deployments.find((d) => d.id === selectedId) ?? deployments[0] ?? null;
  }, [deployments, selectedId]);

  const refreshDeployments = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["deployments"] });
  }, [queryClient]);

  const deployMutation = useMutation({
    mutationFn: async () => {
      const name = appName.trim() || undefined;
      if (mode === "git") {
        if (!repoUrl.trim()) throw new Error("Enter an HTTPS Git repository URL.");
        return createGitDeployment({ repoUrl: repoUrl.trim(), name });
      }
      if (mode === "image") {
        if (!imageRef.trim()) throw new Error("Enter a Docker image reference (e.g. nginx:alpine).");
        return createImageDeployment({ image: imageRef.trim(), name });
      }
      if (!file) throw new Error("Choose a .zip or .tar.gz project archive.");
      return createUploadDeployment({ file, name });
    },
    onSuccess: (created) => {
      setFormError(null);
      setSelectedId(created.id);
      setRepoUrl("");
      setImageRef("");
      setFile(null);
      refreshDeployments();
    },
    onError: (err: Error) => {
      setFormError(err.message);
    },
  });

  const redeployMutation = useMutation({
    mutationFn: (id: string) => redeployDeployment(id),
    onSuccess: (created) => {
      setSelectedId(created.id);
      refreshDeployments();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteDeployment(id),
    onSuccess: () => {
      refreshDeployments();
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    deployMutation.mutate();
  };

  return (
    <div className="layout">
      <header className="topbar">
        <div className="brand">
          <h1>Zen</h1>
          <span className="subtitle">Mini Deployment Platform</span>
        </div>
        <div className="status-indicator">
          <span
            className={`dot ${healthQuery.isSuccess ? "dot-ok" : "dot-err"}`}
          />
          <span>{healthQuery.isSuccess ? "API Online" : "API Unreachable"}</span>
        </div>
      </header>

      <main className="main-grid">
        <section className="left-col">
          <form className="panel deploy-form" onSubmit={handleSubmit}>
            <h2>New Deployment</h2>

            <div className="tabs" role="tablist">
              <button
                type="button"
                className={mode === "git" ? "tab active" : "tab"}
                onClick={() => setMode("git")}
              >
                Git URL
              </button>
              <button
                type="button"
                className={mode === "upload" ? "tab active" : "tab"}
                onClick={() => setMode("upload")}
              >
                Upload Archive
              </button>
              <button
                type="button"
                className={mode === "image" ? "tab active" : "tab"}
                onClick={() => setMode("image")}
              >
                Prebuilt Image
              </button>
            </div>

            {mode === "git" && (
              <label className="field">
                <span>HTTPS Repository URL</span>
                <input
                  type="url"
                  placeholder="https://github.com/user/repo"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  required
                />
              </label>
            )}

            {mode === "upload" && (
              <label className="field">
                <span>Project Archive (.zip, .tar.gz, .tgz)</span>
                <input
                  type="file"
                  accept=".zip,.tar.gz,.tgz,.tar"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  required
                />
              </label>
            )}

            {mode === "image" && (
              <label className="field">
                <span>Docker Image</span>
                <input
                  type="text"
                  placeholder="e.g. kennethreitz/httpbin or zen-sample:latest"
                  value={imageRef}
                  onChange={(e) => setImageRef(e.target.value)}
                  required
                />
              </label>
            )}

            <label className="field">
              <span>App Name (optional — determines &lt;name&gt;.localhost)</span>
              <input
                type="text"
                placeholder="auto-derived from source if blank"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
              />
            </label>

            {formError && <div className="error-banner">{formError}</div>}

            <button
              type="submit"
              className="btn-primary"
              disabled={deployMutation.isPending}
            >
              {deployMutation.isPending ? "Queueing..." : "Deploy"}
            </button>
          </form>

          <div className="panel deployments-panel">
            <div className="panel-header">
              <h2>Deployments</h2>
              <span className="muted small">{deployments.length} total</span>
            </div>

            {deploymentsQuery.isLoading ? (
              <p className="muted">Loading deployments...</p>
            ) : deployments.length === 0 ? (
              <p className="muted">No deployments yet. Submit a Git URL, archive, or image above.</p>
            ) : (
              <ul className="deployment-list">
                {deployments.map((dep) => {
                  const isSelected = selectedDeployment?.id === dep.id;
                  return (
                    <li
                      key={dep.id}
                      className={`deployment-item ${isSelected ? "selected" : ""}`}
                      onClick={() => setSelectedId(dep.id)}
                    >
                      <div className="dep-row">
                        <div className="dep-title">
                          <strong>{dep.appName}</strong>
                          {dep.isCurrent && <span className="pill pill-live">live</span>}
                          <span className={`pill pill-${dep.status}`}>{dep.status}</span>
                        </div>
                        <span className="muted small">
                          {new Date(dep.createdAt).toLocaleTimeString()}
                        </span>
                      </div>

                      <div className="dep-meta">
                        <span className="mono small muted">{dep.source}</span>
                        {dep.imageTag && (
                          <span className="mono small muted">image: {dep.imageTag}</span>
                        )}
                      </div>

                      <div className="dep-actions" onClick={(e) => e.stopPropagation()}>
                        {dep.isCurrent && dep.status === "running" && (
                          <a
                            href={dep.url}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-link"
                          >
                            Open {dep.hostname} ↗
                          </a>
                        )}
                        {dep.imageTag && (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={redeployMutation.isPending}
                            onClick={() => redeployMutation.mutate(dep.id)}
                          >
                            Redeploy
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={deleteMutation.isPending}
                          onClick={() => deleteMutation.mutate(dep.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section className="right-col">
          <LogViewer
            deployment={selectedDeployment}
            onStatusChange={refreshDeployments}
          />
        </section>
      </main>
    </div>
  );
}
