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

## Timed conversion run

Set `CONVERSION_INPUT_DIR` and `CONVERSION_OUTPUT_DIR` in `.env`. The defaults are `C:/Users/rajku/Documents/conversion_input` and `C:/Users/rajku/Documents/conversion_files`.

The runner scans the input folder and its subfolders at each interval, then chooses a file and a server-side converter that supports its extension.

The **Start conversions** button runs continuously until **Cancel run** is clicked. Browser-only image conversions run every 10 seconds; server-side conversions run every 20 seconds. The runner dynamically selects files from the input folder and compatible converters. Converter tabs cycle through six browser locale, timezone, and geolocation profiles; these settings simulate regional browser behavior but do not change the machine's network location. Browser-only processing stays on the device; server-side conversions upload the selected file to OptiConverter. Each tab closes after its output is saved. Results appear in the dashboard with direct **Download** links. The original files remain in the input folder.

The **Web start conversion** button uses the Chrome extension in `chrome-extension/` to open a Google search for OptiConverter in a new tab in the current Chrome window. Each cycle rotates through 50 browser region profiles, then it clicks the first OptiConverter result, opens a converter page, closes that tab five seconds after the converter page loads, and starts the next search immediately. It repeats until **Cancel web search** is clicked. **Private web start conversion** runs the same independent loop in Chrome Incognito and is stopped with **Cancel private web search**. For each cycle, the app also requests a read-only HTTP HEAD measurement from one available Globalping probe in the selected country. The browser profile changes locale, timezone, geolocation, and `Accept-Language`; it does not change the browser's public IP. Globalping tests are capped locally at 200 per rolling hour to stay below the unauthenticated free limit, and some countries may have no available probe. If Google asks for CAPTCHA verification, complete it manually; the extension waits for results and does not bypass the challenge. The existing Chrome window stays open, and no conversion is submitted.

Load the extension once from `chrome://extensions`: enable **Developer mode**, choose **Load unpacked**, and select this project's `chrome-extension` folder. The extension uses Chrome's debugger permission to emulate per-tab region settings. To run **Private web start conversion**, open the extension's Details page and turn on **Allow in Incognito**. Refresh the dashboard after loading or reloading the extension.

To run the script directly, set `BASE_URL=https://opticonverter.com` and run `npm run convert:manual`. The local dashboard sets this automatically when you click Start.

PowerShell example:

```powershell
$env:BASE_URL = "https://opticonverter.com"
$env:CONVERSION_INPUT_DIR = "C:\Users\rajku\Documents\conversion_input"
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

## Local mock search fixture

With the Vite dev server running and the unpacked Chrome extension loaded, open `/mock-search.html` to use a local search-results fixture. The extension supplies the result-selection behavior only on this fixture route. **Select result 3** and the result cards only update local page state; they do not contact a search engine or navigate to external sites.
