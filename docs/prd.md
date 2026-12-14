# PRD: Mini deployment platform

## Summary

A one-page app where a developer submits a Git URL or uploads a project, watches it build live, and gets a working URL. Railpack builds the image, Docker runs it and Caddy is the single entry point. The whole system starts with `docker compose up`.

## Goals

1. Run end to end on a clean machine with one command and no external accounts.
2. Show build and deploy logs live, and keep them for later.
3. Make every failure visible and explained.
4. Keep the code small and clear enough to defend line by line.

**Non-goals:** auth, multi-tenancy, billing, Kubernetes, Nomad, multiple servers, custom domains and visual polish.

## Users and stories

The user is a developer. The second audience is the reviewer running the project on a laptop.

| As a | I want to | Done when |
| --- | --- | --- |
| Developer | Deploy from a Git URL | A public repo reaches `running` with a URL that responds |
| Developer | Deploy an uploaded project | A zip or tarball goes through the same pipeline |
| Developer | Watch logs live | Lines appear while the build is still running |
| Developer | Read old logs | They survive a page refresh and an API restart |
| Developer | See what was built | Each deployment shows its image tag and status |
| Developer | Roll back (bonus) | A previous image redeploys without rebuilding |
| Reviewer | Start everything | `docker compose up` works with no manual steps |

## Requirements

**Must have**

- Create a deployment from a Git URL or an upload.
- Statuses: `pending → building → deploying → running`, or `failed` with a reason.
- Log streaming over server-sent events (SSE).
- Railpack builds with no handwritten Dockerfiles for deployed apps.
- Each app is reached only through Caddy.
- A sample app, a few meaningful tests and a README.

**Should have:** health check before traffic moves, zero-downtime redeploy, graceful shutdown.

**Could have:** rollback, build cache reuse.

## Architecture

```
Browser ──> Caddy ──> UI (Vite + TanStack)
              ├─────> API ──> SQLite
              │         ├──> Railpack ──> BuildKit
              │         └──> Docker ──> app containers
              └─────> app containers
```

| Choice | Reason |
| --- | --- |
| TypeScript API | Preferred by the brief and shares types with the UI |
| SQLite | No extra service; enough for one server |
| SSE | Logs only flow one way, and browsers reconnect automatically |
| One build at a time | Predictable on a reviewer’s laptop |
| Hostname routing (`app-name.localhost`) | Apps don’t break from path prefixes |

The pipeline lives inside the API process but in its own module, so it can become a separate worker later.

## Data model

- **Application:** id, name, hostname, current deployment id.
- **Deployment:** id, application id, source, status, image tag, container id, error, timestamps.
- **Log line:** deployment id, sequence number, stream, text, timestamp.

## API

| Method and path | Purpose |
| --- | --- |
| `POST /api/deployments` | Create from a Git URL or upload |
| `GET /api/deployments` | List with status, image tag and URL |
| `GET /api/deployments/:id` | Show one deployment |
| `GET /api/deployments/:id/logs` | SSE: replay stored lines, then follow live |
| `POST /api/deployments/:id/redeploy` | Redeploy an existing image (bonus) |

Each log event carries its sequence number. On reconnect, the server resumes after `Last-Event-ID`, so no lines are lost or repeated.

## Deployment flow

1. Save the deployment as `pending` and queue it.
2. Clone or unpack the source into a fresh directory.
3. Build with Railpack and tag the image with the deployment id.
4. Start the container with a `PORT` variable and resource limits.
5. Wait for it to accept requests, with a timeout.
6. Point the Caddy route at the new container.
7. Mark it `running`, then stop the old container.

If any step before 6 fails, the old version keeps serving.

## Recovery

On startup, the API marks interrupted builds as `failed` and rebuilds Caddy’s routes from the database. Containers use a restart policy.

## Risks

| Risk | Response |
| --- | --- |
| Railpack needs BuildKit | Run BuildKit as a Compose service and test from an empty Docker cache |
| Access to the Docker socket is effectively root on the host | Accept for local use and say so in the README |
| Deployed apps reaching Caddy’s admin API or internal services | Separate the networks and keep the admin API off the app network |
| Malicious uploads or Git URLs | Block path traversal, limit size, accept only HTTPS URLs and never build shell strings |
| `.localhost` names behave differently across tools | Test in the browser and document a `curl` alternative |
| App ignores `PORT` | Fail with a clear message in the logs |

## Milestones

1. Compose, Caddy and the API start cleanly.
2. A sample app builds with Railpack, runs and is routed.
3. Logs are stored and streamed.
4. The UI covers create, list, status and logs.
5. Failure handling, tests, then bonus items.
6. Clean-machine test, README and video.

## Submission checklist

- [ ] Public repo with `docker-compose.yml`
- [ ] README: choices, time spent, what to remove and what to do next
- [ ] Sample app
- [ ] Link to something deployed on Brimble
- [ ] Honest Brimble feedback from your own session
- [ ] Video walkthrough (optional, strongly preferred)

For the feedback, note each problem as it happens: what you tried, what you expected, what happened and what you’d change.
