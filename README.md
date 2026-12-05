# Waypoint Regional Monitor

A standalone React and Vite dashboard for on-demand availability and latency checks against an application you own or are authorized to monitor. It sends one check request to each configured regional probe agent when the user clicks **Run regional check**. It does not generate page views, ad impressions, or traffic intended to affect analytics.

## Start

From this directory, run `npm install` and then `npm run dev`. The app is available at the local URL printed by Vite. Run `npm run build` to create a production bundle.

## Configure probe agents

Add up to eight HTTPS probe agent URLs in the dashboard. Each agent needs to support browser CORS requests from the dashboard origin and expose `POST /api/check`.

Request:

```json
{ "targetUrl": "https://your-app.example/health", "timeoutMs": 10000 }
```

Success response:

```json
{ "statusCode": 200, "latencyMs": 84, "checkedAt": "2026-01-15T12:00:00Z" }
```

The agent should return a non-2xx HTTP response with `{ "error": "..." }` on failure. Treat `targetUrl` as untrusted input: only allow authorized public hosts, restrict ports and protocols, block private, loopback, and link-local IPv4/IPv6 ranges, and validate DNS both before and after connection to prevent SSRF and DNS rebinding. Apply per-user authentication, rate limits, and audit logging. Keep probe credentials on the agent; do not place secrets in this frontend.

The dashboard stores its target URL and agent list in local browser storage. Check results are held in memory and are not sent to analytics.
