# Zen — Mini Deployment Platform

A self-hosted mini PaaS where you submit a Git URL, upload a project archive (`.zip` / `.tar.gz`), or specify a prebuilt Docker image, watch build and runtime logs stream live, and get a working URL routed through Caddy — started with a single `docker compose up --build`.

![Architecture](./docs/architecture.png)

## Quick Start

```bash
docker compose up --build
```

Open **http://localhost** for the Web UI. Caddy is the single public entry point on port `80`:
- `http://localhost` → Web UI (Vite + React + TanStack Query)
- `http://localhost/api/*` → API server (Bun + Hono + SQLite)
- `http://<app-name>.localhost` → Deployed user applications

### Try the included Sample App

1. Archive the sample app (no Dockerfile required — Railpack detects Node automatically):
   ```bash
   cd sample-app && zip -r ../sample-app.zip . && cd ..
   ```
2. Open `http://localhost`, switch to **Upload Archive**, select `sample-app.zip`, and click **Deploy** — or use `curl`:
   ```bash
   curl -X POST -F "file=@sample-app.zip" -F "name=sample" http://localhost/api/deployments
   ```
3. Visit `http://sample.localhost` (or test via `curl -H "Host: sample.localhost" http://127.0.0.1/`).

## Deployment Lifecycle

![Deployment States](./docs/deployment-states.png)

`pending` → `building` → `deploying` → `running` (or `failed` with a clear reason).

- **Zero-downtime redeploys:** New containers are started and health-checked on `PORT=3000` before Caddy atomically switches traffic (`PATCH /id/zen-app-<name>`). If anything fails before cutover, the previous container stays live.
- **Crash recovery:** On API startup, interrupted `pending`/`building`/`deploying` jobs are marked `failed`, and Caddy routes are rebuilt from SQLite.
- **Persistent live logs:** Logs are stored in SQLite with monotonic sequence numbers. SSE streams subscribe first, buffer, replay from SQLite (honoring `Last-Event-ID`), and deduplicate by sequence number.
- **Automatic cleanup:** Temporary build folders and uploaded archives are always removed; failed containers are removed immediately; the last 3 built images per app are kept for instant rollback/redeploy while older ones are pruned.

## Project Structure

```
apps/
  web/                    Vite + React + TanStack Query UI
  api/
    src/
      routes/             HTTP and SSE endpoints
      pipeline/           Single-concurrency queue, deploy steps, log hub
      adapters/           Git/archive, Railpack, Docker, Caddy
      db/                 SQLite schema and queries
    tests/                Bun unit and route tests
infra/
  caddy.json              Caddy reverse proxy & control-plane config
sample-app/               Zero-Dockerfile Node sample app
docs/                     PRD (prd.md) and architecture diagrams
docker-compose.yml        Full stack (Caddy, Web, API, BuildKit)
```

## API Reference

| Method & Path | Purpose |
| --- | --- |
| `GET /api/health` | Health check |
| `POST /api/deployments` | Deploy from `repoUrl` (HTTPS Git), `file` upload (`.zip`/`.tar.gz`), or `image` |
| `GET /api/deployments` | List deployments with status, image tag, and URL |
| `GET /api/deployments/:id` | Get a single deployment |
| `GET /api/deployments/:id/logs` | SSE log stream (supports `Last-Event-ID`) |
| `POST /api/deployments/:id/redeploy` | Redeploy / roll back to an existing image without rebuilding |
| `DELETE /api/deployments/:id` | Stop container, remove route if active, delete record |
| `GET /api/applications` | List applications and their current live deployment |

### CLI Examples

```bash
# Deploy from Git
curl -X POST http://localhost/api/deployments \
  -H "Content-Type: application/json" \
  -d '{"repoUrl": "https://github.com/user/repo", "name": "my-app"}'

# Deploy a prebuilt image
curl -X POST http://localhost/api/deployments \
  -H "Content-Type: application/json" \
  -d '{"image": "hashicorp/http-echo", "name": "echo"}'

# Stream logs over SSE
curl -N http://localhost/api/deployments/<id>/logs

# Query an app if your local resolver doesn't resolve *.localhost
curl -H "Host: my-app.localhost" http://127.0.0.1/
```

## Security & Networking Notes

- **Network separation:** `zen-control-net` (`172.30.0.0/24`) isolates internal control traffic (`caddy-control:2019`, `api-control:3000`, `web`, `buildkit`). Both Caddy's Admin API (`172.30.0.10:2019`) and the API server (`172.30.0.11:3000`) bind strictly to their control-network IPs. Deployed user containers only join `zen-app-net`, so they cannot call the API or Caddy's admin interface.
- **Input hardening:** Only `https://` Git URLs are accepted, no shell strings are built, and archive entries are inspected before extraction to block path traversal (`zip-slip`).
- **Docker socket caveat:** Mounting `/var/run/docker.sock` gives the API container root-equivalent access on the host. This is acceptable for local development and single-user self-hosting, but multi-tenant production deployments should move builds to isolated worker machines and use a container scheduler (e.g., Nomad or Kubernetes).

## Running Tests

```bash
cd apps/api && bun install && bun test
```
