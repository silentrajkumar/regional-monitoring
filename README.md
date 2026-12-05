# Waypoint Regional Monitor

A standalone React and Vite dashboard for on-demand availability and latency checks against an application you own or are authorized to monitor. It sends one check request to each configured regional probe agent when the user clicks **Run regional check**. It does not generate page views, ad impressions, or traffic intended to affect analytics.

## Start

From this directory, run `npm install` and then `npm run dev`. The app is available at the local URL printed by Vite. Run `npm run build` to create a production bundle.

## Read-only OptiConverter monitoring

While running `npm run dev` or `npm run preview`, use **Run all endpoint checks** to check every same-host URL listed by `https://opticonverter.com/sitemap.xml`, plus the read-only `/health` and `/formats` API endpoints. Page checks use `HEAD`; API checks use `GET`. Requests are limited to eight concurrent checks, follow only redirects that remain on `opticonverter.com`, and do not submit forms or create site data. A run starts only when you click the button.

The sitemap monitor is served by the local Vite server middleware, so it is available in development and local preview. A static production host needs a server-side endpoint for `/api/site-monitor/run` to provide this feature.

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
