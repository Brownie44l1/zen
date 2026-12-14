import http from "node:http";

const port = Number(process.env.PORT || 3000);
const startedAt = new Date().toISOString();

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", startedAt }));
    return;
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Zen Sample App</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 640px; margin: 4rem auto; padding: 0 1.5rem; color: #111827; }
      code { background: #f3f4f6; padding: 0.15rem 0.4rem; border-radius: 4px; }
      .badge { display: inline-block; background: #dcfce7; color: #166534; padding: 0.25rem 0.6rem; border-radius: 999px; font-size: 0.85rem; font-weight: 600; }
    </style>
  </head>
  <body>
    <span class="badge">Live on Zen</span>
    <h1>Hello from Zen Sample App</h1>
    <p>Built automatically with Railpack (no Dockerfile) and routed via Caddy.</p>
    <ul>
      <li><strong>Port:</strong> <code>${port}</code></li>
      <li><strong>Started:</strong> <code>${startedAt}</code></li>
      <li><strong>Host:</strong> <code>${req.headers.host || "unknown"}</code></li>
    </ul>
  </body>
</html>`);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Sample app listening on http://0.0.0.0:${port}`);
});
