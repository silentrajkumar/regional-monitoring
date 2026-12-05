import { chromium, devices } from "playwright";
import { REGION_PROFILES } from "./region-profiles.js";

const profileIndex = Number(process.env.WEB_VISIT_PROFILE_INDEX || 0);
const profile = REGION_PROFILES[((profileIndex % REGION_PROFILES.length) + REGION_PROFILES.length) % REGION_PROFILES.length];
let browser;
let context;
let page;

try {
  browser = await chromium.launch({ headless: false, channel: process.env.BROWSER_CHANNEL || "chrome" });
  context = await browser.newContext({
    ...devices["Desktop Chrome"],
    locale: profile.locale,
    timezoneId: profile.timezoneId,
    geolocation: profile.geolocation,
    permissions: ["geolocation"],
    extraHTTPHeaders: { "Accept-Language": profile.locale },
  });
  page = await context.newPage();
  await page.goto("https://www.google.com/", { waitUntil: "domcontentloaded", timeout: 30000 });
  const search = page.locator('textarea[name="q"], input[name="q"]').first();
  await search.waitFor({ state: "visible", timeout: 15000 });
  await search.fill("https://opticonverter.com/");
  await search.press("Enter");
  const targetLink = page.locator('a[href^="https://opticonverter.com/"]').first();
  await targetLink.waitFor({ state: "visible", timeout: 20000 });
  await targetLink.click();
  await page.waitForURL((url) => url.hostname === "opticonverter.com", { timeout: 20000 });
  console.log(`Visited https://opticonverter.com/ from Google with the ${profile.name} browser profile.`);
} finally {
  await page?.close().catch(() => {});
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
}
