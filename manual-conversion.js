// Open visible tabs for browser-only conversions and read-only converter page checks.

import { chromium, devices } from "playwright";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";

const BASE_URL = process.env.BASE_URL;
if (!BASE_URL) {
  console.error("Set BASE_URL, e.g. BASE_URL=https://opticonverter.com");
  process.exit(1);
}

let baseUrl;
try {
  baseUrl = new URL(BASE_URL);
  if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) throw new Error();
} catch {
  console.error("BASE_URL must be a valid HTTP or HTTPS URL without embedded credentials.");
  process.exit(1);
}

const conversionSlug = process.env.CONVERSION_SLUG || "png-to-jpg";
if (!/^[a-z0-9-]+$/.test(conversionSlug)) {
  console.error("CONVERSION_SLUG must contain only lowercase letters, numbers, and hyphens.");
  process.exit(1);
}

const PRODUCTION_HOSTS = new Set(["opticonverter.com", "www.opticonverter.com"]);
const productionRun = PRODUCTION_HOSTS.has(baseUrl.hostname.toLowerCase());
const browserImageConverters = [
  { slug: "png-to-jpg", input: "png" },
  { slug: "jpg-to-png", input: "jpg" },
  { slug: "webp-to-png", input: "webp" },
  { slug: "webp-to-jpg", input: "webp" },
  { slug: "png-to-webp", input: "png" },
  { slug: "jpg-to-webp", input: "jpg" },
];
const readOnlyConverterPages = [
  "jpg-to-pdf", "png-to-pdf", "heic-to-jpg", "avif-to-jpg", "png-to-avif", "heic-to-png",
  "pdf-to-jpg", "pdf-to-png", "pdf-to-excel", "mp3-to-wav", "wav-to-mp3", "mp4-to-mp3",
  "m4a-to-mp3", "flac-to-mp3", "mp4-to-webm", "mov-to-mp4", "video-to-gif", "webm-to-mp4",
  "mkv-to-mp4", "docx-to-pdf", "pdf-to-word", "compress-pdf",
];
if (productionRun && process.env.INPUT_FILE) {
  console.error("Production automation only uses generated local image samples.");
  process.exit(1);
}

const BLOCKED_TRACKERS = [
  "google-analytics.com",
  "googletagmanager.com",
  "doubleclick.net",
  "googlesyndication.com",
  "adservice.google.com",
  "facebook.net",
  "hotjar.com",
  "clarity.ms",
];
const DURATION_MS = Number(process.env.MANUAL_DURATION_MS || 5 * 60 * 1000);
const INTERVAL_MS = Number(process.env.MANUAL_INTERVAL_MS || 10 * 1000);
const PAGE_CHECK_INTERVAL_MS = 20 * 1000;
if (!Number.isFinite(DURATION_MS) || !Number.isFinite(INTERVAL_MS) || DURATION_MS < 1000 || INTERVAL_MS < 1000) {
  console.error("MANUAL_DURATION_MS and MANUAL_INTERVAL_MS must be positive durations of at least one second.");
  process.exit(1);
}
const RUNS = Math.ceil(DURATION_MS / INTERVAL_MS);
const PAGE_CHECKS = productionRun ? Math.ceil(DURATION_MS / PAGE_CHECK_INTERVAL_MS) : 0;
const PLANNED_RUNS = RUNS + PAGE_CHECKS;

function isBlockedRequest(value) {
  try {
    const requestHost = new URL(value).hostname.toLowerCase();
    if (requestHost === "api.opticonverter.com") return true;
    return BLOCKED_TRACKERS.some((domain) => requestHost === domain || requestHost.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function pngCrc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(pngCrc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function makeSamplePng() {
  const width = 24;
  const height = 24;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = rowStart + 1 + x * 4;
      raw[pixel] = 50;
      raw[pixel + 1] = 120;
      raw[pixel + 2] = 198;
      raw[pixel + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const browserChannel = process.env.BROWSER_CHANNEL || "chrome";
  let browser;
  let browserClosePromise;
  let stopRequested = false;
  const closeBrowser = () => {
    if (!browser?.isConnected()) return Promise.resolve();
    if (!browserClosePromise) browserClosePromise = browser.close().catch(() => {});
    return browserClosePromise;
  };
  const requestStop = () => {
    stopRequested = true;
    void closeBrowser();
  };
  process.on("message", (message) => message?.type === "stop" && requestStop());
  process.once("SIGTERM", requestStop);
  process.once("SIGINT", requestStop);
  browser = await chromium.launch({ headless: false, channel: browserChannel });
  const outputDir = path.resolve("conversion-output");
  const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "regional-monitor-conversion-"));
  const inputPath = process.env.INPUT_FILE ? path.resolve(process.env.INPUT_FILE) : path.join(fixtureDir, "sample.png");
  const conversions = [];
  const consoleErrors = [];
  let context;

  try {
    await fs.mkdir(outputDir, { recursive: true });
    if (!process.env.INPUT_FILE) await fs.writeFile(inputPath, makeSamplePng());
    else await fs.access(inputPath);

    context = await browser.newContext({ ...devices["Desktop Chrome"], acceptDownloads: true });
    await context.route("**/*", (route) => (
      isBlockedRequest(route.request().url()) ? route.abort() : route.continue()
    ));
    const fixtures = { png: inputPath };
    if (productionRun) {
      const fixturePage = await context.newPage();
      const pngDataUrl = `data:image/png;base64,${(await fs.readFile(inputPath)).toString("base64")}`;
      for (const [format, mimeType] of [["jpg", "image/jpeg"], ["webp", "image/webp"]]) {
        const base64 = await fixturePage.evaluate(async ({ dataUrl, type }) => {
          const image = new Image();
          image.src = dataUrl;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          canvas.getContext("2d").drawImage(image, 0, 0);
          return canvas.toDataURL(type).split(",")[1];
        }, { dataUrl: pngDataUrl, type: mimeType });
        if (!base64) throw new Error(`Chrome cannot generate the local ${format.toUpperCase()} sample.`);
        fixtures[format] = path.join(fixtureDir, `sample.${format}`);
        await fs.writeFile(fixtures[format], Buffer.from(base64, "base64"));
      }
      await fixturePage.close();
    }
    const startTime = Date.now();
    const endTime = startTime + DURATION_MS;
    const browserDisconnected = new Promise((resolve) => browser.once("disconnected", resolve));
    let eventNumber = 0;
    let pageCheckIndex = 0;

    for (let run = 1; run <= RUNS; run += 1) {
      if (stopRequested) break;
      const scheduledAt = startTime + (run - 1) * INTERVAL_MS;
      const delay = scheduledAt - Date.now();
      if (delay > 0) await Promise.race([wait(delay), browserDisconnected]);
      if (Date.now() >= endTime || !browser.isConnected()) break;

      const runStartedAt = new Date().toISOString();
      const converter = productionRun
        ? browserImageConverters[(run - 1) % browserImageConverters.length]
        : { slug: conversionSlug, input: process.env.INPUT_FILE ? null : "png" };
      const currentInputPath = process.env.INPUT_FILE ? inputPath : fixtures[converter.input];
      const conversionUrl = new URL(`/${converter.slug}`, baseUrl.origin).href;
      let page;
      try {
        // Keep each run in its own visible Chrome tab.
        page = await context.newPage();
        page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
        page.on("pageerror", (error) => consoleErrors.push(error.message));
        const response = await page.goto(conversionUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        const pageStatus = response?.status() ?? null;
        if (pageStatus && pageStatus >= 400) throw new Error(`Converter page returned HTTP ${pageStatus}`);

        await page.locator('input[type="file"][aria-label="Choose a file to convert"]').setInputFiles(currentInputPath);
        await page.getByRole("button", { name: /^(Convert to|Compress)/ }).click();
        const downloadLink = page.locator("a.download-link");
        const errorStatus = page.locator(".status-message.status-error");
        const outcome = await Promise.race([
          downloadLink.waitFor({ state: "visible", timeout: 30000 }).then(() => "download"),
          errorStatus.waitFor({ state: "visible", timeout: 30000 }).then(() => "error"),
        ]);
        if (outcome === "error") throw new Error(await errorStatus.innerText());

        const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
        const outputName = path.basename(download.suggestedFilename()).replace(/[<>:"/\\|?*]/g, "_");
        if (!outputName || outputName === "." || outputName === "..") throw new Error("Invalid output filename from converter.");
        const outputPath = path.join(outputDir, `run-${run}-${outputName}`);
        await download.saveAs(outputPath);
        const screenshotPath = path.join(outputDir, `run-${run}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: true, animations: "disabled" });
        conversions.push({ run, startedAt: runStartedAt, conversion: converter.slug, status: "completed", pageStatus, output: outputPath, screenshot: screenshotPath });
        eventNumber += 1;
        console.log(`Run ${eventNumber}/${PLANNED_RUNS}: completed browser conversion ${converter.slug} → ${outputPath}`);
      } catch (error) {
        if (stopRequested) {
          console.log("Automation stopped by user.");
        } else {
          conversions.push({ run, startedAt: runStartedAt, conversion: converter.slug, status: "failed", error: error.message });
          eventNumber += 1;
          console.error(`Run ${eventNumber}/${PLANNED_RUNS}: failed browser conversion ${converter.slug} - ${error.message}`);
        }
      }

      if (productionRun && run % 2 === 1 && !stopRequested && browser.isConnected() && Date.now() < endTime) {
        const endpoint = readOnlyConverterPages[pageCheckIndex % readOnlyConverterPages.length];
        pageCheckIndex += 1;
        const checkStartedAt = new Date().toISOString();
        let checkPage;
        try {
          checkPage = await context.newPage();
          const response = await checkPage.goto(new URL(`/${endpoint}`, baseUrl.origin).href, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
          const pageStatus = response?.status() ?? null;
          if (pageStatus && pageStatus >= 400) throw new Error(`Converter page returned HTTP ${pageStatus}`);
          const title = await checkPage.title();
          conversions.push({ run: eventNumber + 1, startedAt: checkStartedAt, conversion: endpoint, kind: "read-only-page-check", status: "completed", pageStatus, title });
          eventNumber += 1;
          console.log(`Run ${eventNumber}/${PLANNED_RUNS}: completed read-only page check ${endpoint} (HTTP ${pageStatus ?? "unknown"})`);
        } catch (error) {
          if (!stopRequested) {
            conversions.push({ run: eventNumber + 1, startedAt: checkStartedAt, conversion: endpoint, kind: "read-only-page-check", status: "failed", error: error.message });
            eventNumber += 1;
            console.error(`Run ${eventNumber}/${PLANNED_RUNS}: failed read-only page check ${endpoint} - ${error.message}`);
          }
        }
      }

      await fs.writeFile("manual-conversion-report.json", JSON.stringify({
        baseUrl: baseUrl.origin,
        conversion: productionRun ? "rotating-browser-image-converters" : conversionSlug,
        durationMinutes: DURATION_MS / 60000,
        browserConversionIntervalSeconds: INTERVAL_MS / 1000,
        readOnlyPageCheckIntervalSeconds: PAGE_CHECK_INTERVAL_MS / 1000,
        conversions,
        consoleErrors,
        updatedAt: new Date().toISOString(),
      }, null, 2));
      if (stopRequested) break;
    }

    const remaining = endTime - Date.now();
    if (!stopRequested && remaining > 0 && browser.isConnected()) await Promise.race([wait(remaining), browserDisconnected]);
    console.log(browser.isConnected()
      ? stopRequested ? "Automation stopped by user." : `${Math.round(DURATION_MS / 60000)}-minute conversion window ended.`
      : "Chrome was closed; stopping the conversion run.");
  } finally {
    await closeBrowser();
    await fs.rm(fixtureDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  if (process.connected) process.disconnect();
});
