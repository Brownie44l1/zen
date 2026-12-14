export class CaddyAdapter {
  constructor(private readonly adminUrl: string) {}

  private routeId(appName: string): string {
    return `zen-app-${appName}`;
  }

  private async request(
    path: string,
    init: RequestInit,
    options?: { allow404?: boolean; retries?: number },
  ): Promise<Response> {
    const retries = options?.retries ?? 5;
    let lastError: unknown;

    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const res = await fetch(`${this.adminUrl}${path}`, init);
        if (res.status === 404 && options?.allow404) {
          return res;
        }
        if (!res.ok) {
          const body = await res.text();
          throw new Error(`Caddy admin ${init.method || "GET"} ${path} failed (${res.status}): ${body}`);
        }
        return res;
      } catch (err) {
        lastError = err;
        if (attempt < retries - 1) {
          await Bun.sleep(500 * (attempt + 1));
        }
      }
    }

    throw lastError;
  }

  async upsertRoute(appName: string, hostname: string, upstream: string): Promise<void> {
    const id = this.routeId(appName);
    const routeConfig = {
      "@id": id,
      match: [{ host: [hostname] }],
      handle: [
        {
          handler: "reverse_proxy",
          upstreams: [{ dial: upstream }],
        },
      ],
      terminal: true,
    };

    // Try atomic in-place replacement first (zero-downtime switch for existing apps)
    const patchRes = await this.request(
      `/id/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(routeConfig),
      },
      { allow404: true, retries: 3 },
    );

    if (patchRes.status !== 404) {
      return;
    }

    // Route does not exist yet — append it to srv0's routes
    await this.request(`/config/apps/http/servers/srv0/routes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(routeConfig),
    });
  }

  async removeRoute(appName: string): Promise<void> {
    const id = this.routeId(appName);
    await this.request(
      `/id/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      { allow404: true, retries: 2 },
    );
  }
}
