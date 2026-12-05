// Checks how a staging or local copy of your site behaves for visitors from
// different regions. Production OptiConverter hosts are blocked by design.
//
// Setup:
//   npm install
//   npx playwright install chromium
// Run:
//   BASE_URL=https://staging.your-site.com npm run test:regions
//   BASE_URL=http://localhost:5173 npm run test:regions

import { chromium, devices } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE_URL = process.env.BASE_URL;
if (!BASE_URL) {
  console.error("Set BASE_URL to a staging or local site, e.g. BASE_URL=https://staging.example.com");
  process.exit(1);
}

let baseUrl;
try {
  baseUrl = new URL(BASE_URL);
  if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new Error();
  }
} catch {
  console.error("BASE_URL must be a valid HTTP or HTTPS URL without embedded credentials.");
  process.exit(1);
}

const host = baseUrl.hostname.toLowerCase();
const PRODUCTION_HOSTS = new Set(["opticonverter.com", "www.opticonverter.com", "api.opticonverter.com"]);
if (PRODUCTION_HOSTS.has(host)) {
  console.error("Refusing to test the OptiConverter production host. Use a staging copy or a local build.");
  process.exit(1);
}

// Each profile simulates browser settings for one region. Geolocation changes
// browser APIs; it does not route network traffic through that country.
const PROFILES = [
  { name: "India", locale: "en-IN", timezoneId: "Asia/Kolkata", geolocation: { latitude: 11.0168, longitude: 76.9558 } },
  { name: "USA", locale: "en-US", timezoneId: "America/New_York", geolocation: { latitude: 40.7128, longitude: -74.006 } },
  { name: "UK", locale: "en-GB", timezoneId: "Europe/London", geolocation: { latitude: 51.5074, longitude: -0.1278 } },
  { name: "Germany", locale: "de-DE", timezoneId: "Europe/Berlin", geolocation: { latitude: 52.52, longitude: 13.405 } },
  { name: "Japan", locale: "ja-JP", timezoneId: "Asia/Tokyo", geolocation: { latitude: 35.6762, longitude: 139.6503 } },
  { name: "Brazil", locale: "pt-BR", timezoneId: "America/Sao_Paulo", geolocation: { latitude: -23.5505, longitude: -46.6333 } },
];

// Keep test runs out of common analytics and ad accounts.
const BLOCKED = [
  "google-analytics.com",
  "googletagmanager.com",
  "doubleclick.net",
  "googlesyndication.com",
  "adservice.google.com",
  "facebook.net",
  "hotjar.com",
  "clarity.ms",
];

function isBlockedUrl(value) {
  try {
    const requestHost = new URL(value).hostname.toLowerCase();
    return BLOCKED.some((domain) => requestHost === domain || requestHost.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

async function main() {
  const browser = await chromium.launch();
  const results = [];
  fs.mkdirSync("screenshots", { recursive: true });

  try {
    for (const profile of PROFILES) {
      const context = await browser.newContext({
        ...devices["Desktop Chrome"],
        locale: profile.locale,
        timezoneId: profile.timezoneId,
        geolocation: profile.geolocation,
        permissions: ["geolocation"],
        extraHTTPHeaders: { "Accept-Language": profile.locale },
      });

      try {
        await context.route("**/*", (route) => (
          isBlockedUrl(route.request().url()) ? route.abort() : route.continue()
        ));

        const page = await context.newPage();
        const consoleErrors = [];
        page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
        page.on("pageerror", (error) => consoleErrors.push(error.message));

        const startedAt = Date.now();
        let status = null;
        try {
          const response = await page.goto(baseUrl.href, { waitUntil: "load", timeout: 30000 });
          status = response ? response.status() : null;
        } catch (error) {
          consoleErrors.push(`Navigation failed: ${error.message}`);
        }
        const loadMs = Date.now() - startedAt;

        const info = await page.evaluate(() => ({
          title: document.title,
          htmlLang: document.documentElement.lang,
          navigatorLanguage: navigator.language,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          sampleDate: new Date().toLocaleDateString(),
          sampleCurrency: new Intl.NumberFormat(navigator.language, { style: "currency", currency: "USD" }).format(1234.5),
        })).catch(() => ({}));

        const screenshot = path.join("screenshots", `${profile.name}.png`);
        let screenshotSaved = false;
        try {
          await page.screenshot({ path: screenshot, fullPage: true, animations: "disabled" });
          screenshotSaved = true;
        } catch (error) {
          consoleErrors.push(`Screenshot failed: ${error.message}`);
        }

        results.push({ region: profile.name, status, loadMs, ...info, consoleErrors, screenshotSaved });
        console.log(`${profile.name}: status=${status} load=${loadMs}ms lang=${info.htmlLang || "unknown"} errors=${consoleErrors.length}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    fs.writeFileSync("region-report.json", JSON.stringify(results, null, 2));
  }

  console.log("\nSaved region-report.json and screenshots/");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
