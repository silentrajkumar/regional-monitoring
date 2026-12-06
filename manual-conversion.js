// Run local browser conversions every 10 seconds and matching server conversions every 20 seconds.

import { chromium, devices } from "playwright";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadEnv } from "vite";
import { REGION_PROFILES } from "./region-profiles.js";

const execFileAsync = promisify(execFile);

const fileEnv = loadEnv(process.env.NODE_ENV || "development", process.cwd(), "");
const configuredOutputDir = process.env.CONVERSION_OUTPUT_DIR
  || fileEnv.CONVERSION_OUTPUT_DIR
  || "C:\\Users\\rajku\\Documents\\conversion_files";
const configuredInputDir = process.env.CONVERSION_INPUT_DIR
  || fileEnv.CONVERSION_INPUT_DIR
  || "C:\\Users\\rajku\\Documents\\conversion_input";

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

const serverConverters = [
  { slug: "jpg-to-pdf", inputs: ["jpg", "jpeg"] },
  { slug: "png-to-pdf", inputs: ["png"] },
  { slug: "heic-to-jpg", inputs: ["heic", "heif"] },
  { slug: "avif-to-jpg", inputs: ["avif"] },
  { slug: "png-to-avif", inputs: ["png"] },
  { slug: "heic-to-png", inputs: ["heic", "heif"] },
  { slug: "pdf-to-jpg", inputs: ["pdf"] },
  { slug: "pdf-to-png", inputs: ["pdf"] },
  { slug: "pdf-to-excel", inputs: ["pdf"] },
  { slug: "mp3-to-wav", inputs: ["mp3"] },
  { slug: "wav-to-mp3", inputs: ["wav"] },
  { slug: "mp4-to-mp3", inputs: ["mp4"] },
  { slug: "m4a-to-mp3", inputs: ["m4a"] },
  { slug: "flac-to-mp3", inputs: ["flac"] },
  { slug: "mp4-to-webm", inputs: ["mp4"] },
  { slug: "mov-to-mp4", inputs: ["mov"] },
  { slug: "video-to-gif", inputs: ["mp4", "mov", "webm", "mkv"] },
  { slug: "webm-to-mp4", inputs: ["webm"] },
  { slug: "mkv-to-mp4", inputs: ["mkv"] },
  { slug: "docx-to-pdf", inputs: ["docx"] },
  { slug: "pdf-to-word", inputs: ["pdf"] },
  { slug: "compress-pdf", inputs: ["pdf"] },
];
const browserImageConverters = [
  { slug: "png-to-jpg", inputs: ["png"] },
  { slug: "jpg-to-png", inputs: ["jpg", "jpeg"] },
  { slug: "webp-to-png", inputs: ["webp"] },
  { slug: "webp-to-jpg", inputs: ["webp"] },
  { slug: "png-to-webp", inputs: ["png"] },
  { slug: "jpg-to-webp", inputs: ["jpg", "jpeg"] },
];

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
const BROWSER_INTERVAL_MS = 10 * 1000;
const SERVER_INTERVAL_MS = 20 * 1000;
let allowConversionApi = false;

function isBlockedRequest(value) {
  try {
    const requestHost = new URL(value).hostname.toLowerCase();
    if (requestHost === "api.opticonverter.com") return !allowConversionApi || new URL(value).pathname !== "/convert";
    return BLOCKED_TRACKERS.some((domain) => requestHost === domain || requestHost.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function collectInputFiles(directory) {
  const files = [];
  const pending = [directory];
  while (pending.length) {
    const currentDirectory = pending.pop();
    let entries;
    try {
      entries = await fs.readdir(currentDirectory, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const entryPath = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else if (entry.isFile() && !/^run-\d+(?:-|\.png$)/i.test(entry.name)) files.push(entryPath);
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

async function extractBrowserImagesFromArchives(files, extractionDirectory) {
  const archives = files.filter((filePath) => path.extname(filePath).toLowerCase() === ".zip");
  const extracted = [];
  for (const [index, archivePath] of archives.entries()) {
    const destination = path.join(extractionDirectory, String(index));
    await fs.mkdir(destination, { recursive: true });
    const script = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $root = [IO.Path]::GetFullPath($env:REGION_IMAGE_DEST) + [IO.Path]::DirectorySeparatorChar; $zip = [IO.Compression.ZipFile]::OpenRead($env:REGION_IMAGE_ARCHIVE); try { foreach ($entry in $zip.Entries) { if ([IO.Path]::GetExtension($entry.FullName).ToLowerInvariant() -notin @('.jpg','.jpeg','.png','.webp')) { continue }; $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $entry.FullName)); if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { continue }; [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null; $stream = $entry.Open(); try { $output = [IO.File]::Create($target); try { $stream.CopyTo($output) } finally { $output.Dispose() } } finally { $stream.Dispose() } } } finally { $zip.Dispose() }`;
    await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      env: { ...process.env, REGION_IMAGE_ARCHIVE: archivePath, REGION_IMAGE_DEST: destination },
      maxBuffer: 1024 * 1024,
    });
    extracted.push(...await collectInputFiles(destination));
  }
  return extracted;
}

function makeConversionTasks(files) {
  return files.flatMap((filePath) => {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    return serverConverters
      .filter(({ inputs }) => inputs.includes(extension))
      .map((converter) => ({ converter, sourcePath: filePath }));
  });
}

function makeBrowserTasks(files) {
  return files.flatMap((filePath) => {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    return browserImageConverters
      .filter(({ inputs }) => inputs.includes(extension))
      .map((converter) => ({ converter, sourcePath: filePath }));
  });
}

async function main() {
  await Promise.all([
    fs.mkdir(configuredInputDir, { recursive: true }),
    fs.mkdir(configuredOutputDir, { recursive: true }),
  ]);
  const initialFiles = process.env.INPUT_FILE
    ? [path.resolve(process.env.INPUT_FILE)]
    : await collectInputFiles(configuredInputDir);
  if (!makeConversionTasks(initialFiles).length) {
    throw new Error(`No supported conversion files were found in ${configuredInputDir}. Add supported files, then start again.`);
  }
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
  const outputDir = path.resolve(configuredOutputDir);
  const conversions = [];
  const consoleErrors = [];
  let context;
  const temporaryImagesDir = await fs.mkdtemp(path.join(os.tmpdir(), "regional-monitor-images-"));

  try {
    browser = await chromium.launch({ headless: false, channel: browserChannel });
    await fs.mkdir(outputDir, { recursive: true });

    context = await browser.newContext({ ...devices["Desktop Chrome"], acceptDownloads: true });
    await context.route("**/*", (route) => (
      isBlockedRequest(route.request().url()) ? route.abort() : route.continue()
    ));
    // Keep the visible Chrome window alive while each completed conversion tab is closed.
    await context.newPage();
    const startTime = Date.now();
    const browserDisconnected = new Promise((resolve) => browser.once("disconnected", resolve));
    let eventNumber = 0;
    let browserTaskCursor = 0;
    let serverTaskCursor = 0;
    let regionCursor = 0;
    let tick = 0;

    const refreshInputFiles = async () => {
      const files = process.env.INPUT_FILE
        ? [path.resolve(process.env.INPUT_FILE)]
        : await collectInputFiles(configuredInputDir);
      return [...files, ...await extractBrowserImagesFromArchives(files, temporaryImagesDir)];
    };

    const performConversion = async ({ converter, sourcePath, kind, index, profile }) => {
      const taskContext = await browser.newContext({
        ...devices["Desktop Chrome"],
        acceptDownloads: true,
        locale: profile.locale,
        timezoneId: profile.timezoneId,
        geolocation: profile.geolocation,
        permissions: ["geolocation"],
        extraHTTPHeaders: { "Accept-Language": profile.locale },
      });
      await taskContext.route("**/*", (route) => (
        isBlockedRequest(route.request().url()) ? route.abort() : route.continue()
      ));
      const page = await taskContext.newPage();
      try {
        page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
        page.on("pageerror", (error) => consoleErrors.push(error.message));
        const response = await page.goto(new URL(`/${converter.slug}`, baseUrl.origin).href, {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        const pageStatus = response?.status() ?? null;
        if (pageStatus && pageStatus >= 400) throw new Error(`Converter page returned HTTP ${pageStatus}`);
        await page.locator('input[type="file"][aria-label="Choose a file to convert"]').setInputFiles(sourcePath);
        allowConversionApi = kind === "server";
        await page.getByRole("button", { name: /^(Convert to|Compress)/ }).click();
        const downloadLink = page.locator("a.download-link");
        const errorStatus = page.getByRole("status").filter({ hasText: /\S/ }).first();
        const outcome = await Promise.race([
          downloadLink.waitFor({ state: "visible", timeout: 30000 }).then(() => "download"),
          errorStatus.waitFor({ state: "visible", timeout: 30000 }).then(() => "error"),
        ]);
        if (outcome === "error") throw new Error(await errorStatus.innerText());
        const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
        const outputName = path.basename(download.suggestedFilename()).replace(/[<>:"/\\|?*]/g, "_");
        if (!outputName || outputName === "." || outputName === "..") throw new Error("Invalid output filename from converter.");
        const outputPath = path.join(outputDir, `${kind}-${index}-${outputName}`);
        await download.saveAs(outputPath);
        const screenshotPath = path.join(outputDir, `${kind}-${index}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: true, animations: "disabled" });
        return { pageStatus, output: outputPath, screenshot: screenshotPath, region: profile.name };
      } finally {
        allowConversionApi = false;
        await page.close().catch(() => {});
        await taskContext.close().catch(() => {});
      }
    };

    while (!stopRequested && browser.isConnected()) {
      tick += 1;
      const scheduledAt = startTime + (tick - 1) * BROWSER_INTERVAL_MS;
      const delay = scheduledAt - Date.now();
      if (delay > 0) await Promise.race([wait(delay), browserDisconnected]);
      if (stopRequested || !browser.isConnected()) break;

      const runStartedAt = new Date().toISOString();
      const currentFiles = await refreshInputFiles();
      const browserTasks = makeBrowserTasks(currentFiles);
      const serverTasks = makeConversionTasks(currentFiles);

      if (browserTasks.length) {
        const task = browserTasks[browserTaskCursor % browserTasks.length];
        browserTaskCursor += 1;
        const { converter, sourcePath } = task;
        const profile = REGION_PROFILES[regionCursor % REGION_PROFILES.length];
        regionCursor += 1;
        try {
          const result = await performConversion({ converter, sourcePath, kind: "browser", index: tick, profile });
          conversions.push({ run: eventNumber + 1, startedAt: runStartedAt, conversion: converter.slug, inputFile: path.basename(sourcePath), kind: "browser", status: "completed", ...result });
          eventNumber += 1;
          console.log(`Run ${eventNumber}: completed browser conversion ${converter.slug} using ${path.basename(sourcePath)} [${result.region}]`);
        } catch (error) {
          if (!stopRequested) {
            conversions.push({ run: eventNumber + 1, startedAt: runStartedAt, conversion: converter.slug, inputFile: path.basename(sourcePath), kind: "browser", status: "failed", error: error.message });
            eventNumber += 1;
            console.error(`Run ${eventNumber}: failed browser conversion ${converter.slug} using ${path.basename(sourcePath)} - ${error.message}`);
          }
        }
      }

      if (tick % 2 === 1 && serverTasks.length && !stopRequested && browser.isConnected()) {
        const task = serverTasks[serverTaskCursor % serverTasks.length];
        serverTaskCursor += 1;
        const { converter, sourcePath } = task;
        const profile = REGION_PROFILES[regionCursor % REGION_PROFILES.length];
        regionCursor += 1;
        try {
          const result = await performConversion({ converter, sourcePath, kind: "server", index: tick, profile });
          conversions.push({ run: eventNumber + 1, startedAt: new Date().toISOString(), conversion: converter.slug, inputFile: path.basename(sourcePath), kind: "server", status: "completed", ...result });
          eventNumber += 1;
          console.log(`Run ${eventNumber}: completed server conversion ${converter.slug} using ${path.basename(sourcePath)} [${result.region}]`);
        } catch (error) {
          if (!stopRequested) {
            conversions.push({ run: eventNumber + 1, startedAt: new Date().toISOString(), conversion: converter.slug, inputFile: path.basename(sourcePath), kind: "server", status: "failed", error: error.message });
            eventNumber += 1;
            console.error(`Run ${eventNumber}: failed server conversion ${converter.slug} using ${path.basename(sourcePath)} - ${error.message}`);
          }
        }
      }

      if (!browserTasks.length && !serverTasks.length) {
        eventNumber += 1;
        conversions.push({ run: eventNumber, startedAt: runStartedAt, status: "skipped", error: "No supported input files currently found." });
        console.warn(`No supported input files found in ${configuredInputDir}; waiting for the next interval.`);
      }

      await fs.writeFile("manual-conversion-report.json", JSON.stringify({
        baseUrl: baseUrl.origin,
        conversion: "continuous-browser-and-server-converters-from-input-folder",
        browserConversionIntervalSeconds: BROWSER_INTERVAL_MS / 1000,
        serverConversionIntervalSeconds: SERVER_INTERVAL_MS / 1000,
        inputDirectory: configuredInputDir,
        conversions,
        consoleErrors,
        updatedAt: new Date().toISOString(),
      }, null, 2));
    }

    console.log(browser.isConnected()
      ? "Automation stopped by user."
      : "Chrome was closed; stopping the conversion run.");
  } finally {
    await closeBrowser();
    await fs.rm(temporaryImagesDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  if (process.connected) process.disconnect();
});
