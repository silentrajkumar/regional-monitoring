# Waypoint Regional Monitor

A standalone React and Vite dashboard for on-demand availability and latency checks against an application you own or are authorized to monitor. It sends one check request to each configured regional probe agent when the user clicks **Run regional check**. It does not generate page views, ad impressions, or traffic intended to affect analytics.

## Start

From this directory, run `npm install` and then `npm run dev`. The app is available at the local URL printed by Vite. Run `npm run build` to create a production bundle.

## Read-only OptiConverter monitoring

While running `npm run dev` or `npm run preview`, use **Run all endpoint checks** to check every same-host URL listed by `https://opticonverter.com/sitemap.xml`, plus the read-only `/health` and `/formats` API endpoints. Page checks use `HEAD`; API checks use `GET`. Requests are limited to eight concurrent checks, follow only redirects that remain on `opticonverter.com`, and do not submit forms or create site data. A run starts only when you click the button.

The sitemap and country monitors are served by the local Vite server middleware, so they are available in development and local preview. A static production host needs server-side endpoints for `/api/site-monitor/run` and `/api/country-monitor/run` to provide these features.

The country monitor uses Globalping HTTP HEAD probes to check the OptiConverter homepage from 50 selected countries. It runs only on click and reports countries without an available probe. Globalping's unauthenticated API allows up to 50 probes per measurement and 250 free tests per hour; repeated runs are subject to its rate limits.

## Browser locale checks

Install the Chromium browser once with `npx playwright install chromium`, then run `npm run test:regions` with `BASE_URL` set to a staging site or local build. The script visits the site using six locale, timezone, and geolocation profiles, blocks common analytics/ad hosts, and saves `region-report.json` plus screenshots under `screenshots/`. The browser network still comes from the machine running the script; these profiles do not provide real country-level network probes. The OptiConverter production host is blocked by the script.

PowerShell example:

```powershell
$env:BASE_URL = "http://localhost:5173"
npm run test:regions
```

## Manual one-conversion browser run

Set `CONVERSION_OUTPUT_DIR` in `.env` to choose where downloaded files and screenshots are saved. The default is `C:/Users/rajku/Documents/conversion_files`. Example: `CONVERSION_OUTPUT_DIR=C:/Users/rajku/Documents/conversion_files`.

Run `npm run convert:manual` with `BASE_URL` set to the site you want to use. It opens a visible Chrome window and a fresh tab for each conversion: one at the start, then once every 10 seconds for five minutes. Each tab closes after its output is saved. Chrome closes at the end. Closing Chrome early stops the run.

For `https://opticonverter.com`, the script rotates through PNG-to-JPG, JPG-to-PNG, WebP-to-PNG, WebP-to-JPG, PNG-to-WebP, and JPG-to-WebP every 10 seconds with generated local samples. Every 20 seconds it uses the selected local file for the next server-side converter that accepts that file type. Server-side conversions upload the selected file to OptiConverter. The script blocks analytics/ad hosts and permits the production conversion API only while submitting a scheduled server conversion. Other staging hosts can use `CONVERSION_SLUG` and `INPUT_FILE` to select a matching converter and fixture.

The **Start 5-minute run** button in the on-demand monitoring panel launches the visible Chrome automation locally. If no file is selected, Start opens the system file picker; choose one file up to 50 MB. Browser-side image conversions run every 10 seconds with generated samples; every 20 seconds the selected file is uploaded to the next compatible server-side converter. Each conversion tab closes after its output is saved. The dashboard lists the latest saved files with individual **Download** links. The selected file is temporarily staged outside the project folder and deleted when the run ends. **Cancel run** closes Chrome and ends remaining scheduled runs; outputs already saved remain available.

PowerShell example:

```powershell
$env:BASE_URL = "https://opticonverter.com"
$env:INPUT_FILE = "C:\fixtures\sample.png"
npm run convert:manual
```

For example, to run one JPG-to-PNG conversion with your own fixture:

```powershell
$env:BASE_URL = "http://localhost:5174"
$env:CONVERSION_SLUG = "jpg-to-png"
$env:INPUT_FILE = "C:\fixtures\sample.jpg"
npm run convert:manual
```

The script uses the installed stable Chrome by default. Set `BROWSER_CHANNEL=chromium` after running `npx playwright install chromium` if Chrome is unavailable.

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
