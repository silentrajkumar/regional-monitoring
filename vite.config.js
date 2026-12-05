import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { MONITOR_COUNTRIES } from "./src/countries.js";

const SITE_ORIGIN = "https://opticonverter.com";
const SITEMAP_URL = `${SITE_ORIGIN}/sitemap.xml`;
const EXTRA_READ_ONLY_ENDPOINTS = ["/health", "/formats"];
const REQUEST_TIMEOUT_MS = 10000;
const MAX_URLS = 500;
const CONCURRENCY = 8;
const GLOBALPING_API = "https://api.globalping.io/v1";
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const fileEnv = loadEnv("development", PROJECT_ROOT, "");
const CONVERSION_OUTPUT_DIR = path.resolve(
  process.env.CONVERSION_OUTPUT_DIR || fileEnv.CONVERSION_OUTPUT_DIR || "C:/Users/rajku/Documents/conversion_files",
);
let manualConversionJob = null;
let manualConversionStarting = false;
const MAX_MANUAL_FILE_BYTES = 50 * 1024 * 1024;
const ALLOWED_MANUAL_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".heic", ".heif", ".avif", ".webp", ".pdf", ".mp3", ".wav",
  ".mp4", ".m4a", ".flac", ".mov", ".mkv", ".docx",
]);

function jsonResponse(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(value));
}

async function saveManualInput(request) {
  let fileName;
  try {
    fileName = decodeURIComponent(String(request.headers["x-file-name"] || ""));
  } catch {
    request.resume();
    throw new Error("Choose a valid local file.");
  }
  const extension = path.extname(path.basename(fileName)).toLowerCase();
  if (!ALLOWED_MANUAL_EXTENSIONS.has(extension)) {
    request.resume();
    throw new Error("Choose a supported image, PDF, audio, video, or DOCX file.");
  }
  const declaredLength = Number(request.headers["content-length"] || 0);
  if (declaredLength > MAX_MANUAL_FILE_BYTES) {
    request.resume();
    throw new Error("The selected file must be 50 MB or smaller.");
  }

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "regional-monitor-input-"));
  const filePath = path.join(directory, `selected${extension}`);
  let bytes = 0;
  const limit = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_MANUAL_FILE_BYTES) callback(new Error("The selected file must be 50 MB or smaller."));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(request, limit, createWriteStream(filePath, { flags: "wx" }));
    if (bytes === 0) throw new Error("The selected file is empty.");
    return { directory, filePath };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function readSitemapUrls() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(SITEMAP_URL, { signal: controller.signal });
    if (!response.ok) throw new Error(`Sitemap returned HTTP ${response.status}`);
    const xml = await response.text();
    const urls = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)]
      .map((match) => match[1].trim())
      .filter((value) => {
        try {
          return new URL(value).origin === SITE_ORIGIN;
        } catch {
          return false;
        }
      });
    if (!urls.length || urls.length > MAX_URLS) {
      throw new Error(`Expected 1-${MAX_URLS} site URLs, found ${urls.length}`);
    }
    return [...new Set([
      ...urls,
      ...EXTRA_READ_ONLY_ENDPOINTS.map((path) => new URL(path, SITE_ORIGIN).href),
    ])];
  } finally {
    clearTimeout(timeout);
  }
}

async function checkUrl(url) {
  const started = performance.now();
  const isApiEndpoint = EXTRA_READ_ONLY_ENDPOINTS.some((path) => new URL(url).pathname === path);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let currentUrl = url;
    let response;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      response = await fetch(currentUrl, {
        method: isApiEndpoint ? "GET" : "HEAD",
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "RegionalMonitor/1.0 (read-only site health check)" },
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) break;
      if (redirects === 5) throw new Error("Too many redirects");
      const redirectedUrl = new URL(location, currentUrl);
      if (redirectedUrl.origin !== SITE_ORIGIN) {
        throw new Error("Redirected outside opticonverter.com; check stopped");
      }
      currentUrl = redirectedUrl.href;
    }
    await response.body?.cancel().catch(() => {});
    return {
      url,
      path: new URL(url).pathname,
      statusCode: response.status,
      ok: response.ok,
      latencyMs: Math.round(performance.now() - started),
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      url,
      path: new URL(url).pathname,
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      checkedAt: new Date().toISOString(),
      error: error.name === "AbortError" ? "Request timed out" : error.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function runPool(items, worker, limit) {
  const results = new Array(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]);
    }
  }));
  return results;
}

async function globalpingRequest(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
        "User-Agent": "RegionalMonitor/1.0 (read-only OptiConverter country checks)",
        ...options.headers,
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error?.message || data.message || `Globalping returned HTTP ${response.status}`);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

async function runCountryMonitor() {
  const measurement = await globalpingRequest(`${GLOBALPING_API}/measurements`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "http",
      target: "opticonverter.com",
      inProgressUpdates: true,
      timeout: 15,
      locations: MONITOR_COUNTRIES.map(({ code }) => ({ country: code, limit: 1 })),
      measurementOptions: {
        protocol: "HTTPS",
        request: { method: "HEAD", path: "/" },
      },
    }),
  });

  if (!measurement.id) throw new Error("Globalping did not return a measurement ID.");
  const deadline = Date.now() + 75000;
  let result;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await globalpingRequest(`${GLOBALPING_API}/measurements/${encodeURIComponent(measurement.id)}`);
    if (result.status !== "in-progress") break;
  }
  if (!result || result.status === "in-progress") throw new Error("Country checks are still running. Please try again shortly.");

  const resultsByCountry = new Map();
  for (const item of result.results || []) {
    const code = item.probe?.country;
    if (!code) continue;
    const probeResult = item.result || {};
    const statusCode = probeResult.statusCode;
    resultsByCountry.set(code, {
      code,
      city: item.probe?.city || "",
      statusCode: typeof statusCode === "number" ? statusCode : null,
      latencyMs: typeof probeResult.timings?.total === "number" ? Math.round(probeResult.timings.total) : null,
      ok: probeResult.status === "finished" && typeof statusCode === "number" && statusCode >= 200 && statusCode < 400,
      error: probeResult.status === "finished" ? "" : probeResult.rawOutput || probeResult.status || "Probe failed",
    });
  }

  const results = MONITOR_COUNTRIES.map((country) => resultsByCountry.get(country.code) || {
    code: country.code,
    city: "",
    statusCode: null,
    latencyMs: null,
    ok: false,
    unavailable: true,
    error: "No probe available in this country",
  });
  return {
    site: "https://opticonverter.com/",
    checkedAt: result.updatedAt || new Date().toISOString(),
    measurementId: measurement.id,
    probesCount: result.probesCount || resultsByCountry.size,
    total: MONITOR_COUNTRIES.length,
    results,
  };
}

function siteMonitorApi() {
  const addMonitorRoute = (server) => {
    server.middlewares.use("/api/site-monitor/run", async (request, response) => {
      if (request.method !== "POST") {
        jsonResponse(response, 405, { error: "Use POST to start a read-only check." });
        return;
      }
      try {
        const urls = await readSitemapUrls();
        const results = await runPool(urls, checkUrl, CONCURRENCY);
        jsonResponse(response, 200, {
          site: SITE_ORIGIN,
          checkedAt: new Date().toISOString(),
          total: results.length,
          results,
        });
      } catch (error) {
        jsonResponse(response, 502, { error: error.message || "Unable to read the site sitemap." });
      }
    });
    server.middlewares.use("/api/country-monitor/run", async (request, response) => {
      if (request.method !== "POST") {
        jsonResponse(response, 405, { error: "Use POST to start a country check." });
        return;
      }
      try {
        jsonResponse(response, 200, await runCountryMonitor());
      } catch (error) {
        const status = error.name === "AbortError" ? 504 : 502;
        jsonResponse(response, status, { error: error.message || "Unable to run country checks." });
      }
    });
  };

  return {
    name: "read-only-opticonverter-monitor",
    configureServer: addMonitorRoute,
    configurePreviewServer: addMonitorRoute,
  };
}

function manualConversionApi() {
  const handler = async (request, response, next) => {
    const pathname = new URL(request.url || "/", "http://vite.local").pathname;
    if (!["/api/manual-conversion/start", "/api/manual-conversion/status", "/api/manual-conversion/stop", "/api/manual-conversion/files", "/api/manual-conversion/download"].includes(pathname)) {
      next();
      return;
    }

    if (pathname.endsWith("/files")) {
      if (request.method !== "GET") {
        jsonResponse(response, 405, { error: "Use GET to list saved conversion files." });
        return;
      }
      try {
        const entries = await fs.readdir(CONVERSION_OUTPUT_DIR, { withFileTypes: true }).catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        const files = await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
          const filePath = path.join(CONVERSION_OUTPUT_DIR, entry.name);
          const details = await fs.stat(filePath);
          return { name: entry.name, size: details.size, modifiedAt: details.mtime.toISOString() };
        }));
        files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        jsonResponse(response, 200, { directory: CONVERSION_OUTPUT_DIR, files: files.slice(0, 200) });
      } catch (error) {
        jsonResponse(response, 500, { error: error.message || "Unable to list conversion downloads." });
      }
      return;
    }

    if (pathname.endsWith("/download")) {
      if (request.method !== "GET") {
        jsonResponse(response, 405, { error: "Use GET to download a saved conversion file." });
        return;
      }
      const fileName = new URL(request.url || "/", "http://vite.local").searchParams.get("name") || "";
      const filePath = path.resolve(CONVERSION_OUTPUT_DIR, fileName);
      if (!fileName || path.basename(fileName) !== fileName || path.dirname(filePath) !== CONVERSION_OUTPUT_DIR) {
        jsonResponse(response, 400, { error: "Invalid conversion download name." });
        return;
      }
      try {
        const details = await fs.stat(filePath);
        if (!details.isFile()) throw new Error("Download is not a file.");
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/octet-stream");
        response.setHeader("Content-Length", details.size);
        response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
        response.setHeader("Cache-Control", "no-store");
        createReadStream(filePath).pipe(response);
      } catch {
        jsonResponse(response, 404, { error: "Conversion download was not found." });
      }
      return;
    }

    if (pathname.endsWith("/stop")) {
      if (request.method !== "POST") {
        jsonResponse(response, 405, { error: "Use POST to stop the conversion run." });
        return;
      }
      const child = manualConversionJob?.child;
      if (!child || child.exitCode !== null || !child.connected) {
        jsonResponse(response, 409, { error: "There is no active conversion run to stop." });
        return;
      }
      manualConversionJob.state = "stopping";
      child.send({ type: "stop" }, (error) => {
        if (error) {
          manualConversionJob.state = "failed";
          manualConversionJob.logs.push(`Unable to stop automation: ${error.message}`);
        }
      });
      const forceStopTimer = setTimeout(() => {
        if (child.exitCode !== null) return;
        if (child.connected) child.disconnect();
        const killTimer = setTimeout(() => {
          if (child.exitCode === null) child.kill();
        }, 2000);
        killTimer.unref();
      }, 5000);
      forceStopTimer.unref();
      child.once("close", () => clearTimeout(forceStopTimer));
      jsonResponse(response, 202, {
        id: manualConversionJob.id,
        state: manualConversionJob.state,
        attemptedRuns: manualConversionJob.attemptedRuns,
        completedRuns: manualConversionJob.completedRuns,
        plannedRuns: manualConversionJob.plannedRuns,
        startedAt: manualConversionJob.startedAt,
        locked: true,
      });
      return;
    }

    if (pathname.endsWith("/status")) {
      if (request.method !== "GET") {
        jsonResponse(response, 405, { error: "Use GET to read the conversion run status." });
        return;
      }
      jsonResponse(response, 200, manualConversionJob ? {
        id: manualConversionJob.id,
        state: manualConversionJob.state,
        attemptedRuns: manualConversionJob.attemptedRuns,
        completedRuns: manualConversionJob.completedRuns,
        plannedRuns: manualConversionJob.plannedRuns,
        startedAt: manualConversionJob.startedAt,
        finishedAt: manualConversionJob.finishedAt,
        logs: manualConversionJob.logs,
        locked: Boolean(manualConversionJob.child && manualConversionJob.child.exitCode === null),
      } : { state: "idle", attemptedRuns: 0, completedRuns: 0, plannedRuns: 45, logs: [], locked: false });
      return;
    }

    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to start manual conversion automation." });
      return;
    }
    if (manualConversionStarting || (manualConversionJob?.child && manualConversionJob.child.exitCode === null)) {
      request.resume();
      jsonResponse(response, 409, { error: "A five-minute conversion run is already active." });
      return;
    }

    manualConversionStarting = true;
    let uploadedInput;
    try {
      uploadedInput = await saveManualInput(request);
    } catch (error) {
      manualConversionStarting = false;
      jsonResponse(response, error.message.includes("50 MB") ? 413 : 400, { error: error.message });
      return;
    }

    const job = {
      id: `${Date.now()}`,
      state: "running",
      attemptedRuns: 0,
      completedRuns: 0,
      plannedRuns: 45,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: [],
      pendingOutput: "",
      child: null,
      inputDirectory: uploadedInput.directory,
    };
    const addOutput = (chunk) => {
      const lines = `${job.pendingOutput}${chunk.toString()}`.split(/\r?\n/);
      job.pendingOutput = lines.pop() || "";
      for (const line of lines) {
        if (!line) continue;
        job.logs.push(line);
        if (job.logs.length > 30) job.logs.shift();
        const runOutput = line.match(/Run (\d+)\/(\d+): (completed|failed)/);
        if (runOutput) {
          job.attemptedRuns = Number(runOutput[1]);
          if (runOutput[3] === "completed") job.completedRuns += 1;
        }
        if (line.includes("conversion window ended")) job.state = "complete";
        if (line.includes("Chrome was closed") || line.includes("Automation stopped by user")) job.state = "stopped";
      }
    };

    try {
      job.child = spawn(process.execPath, [path.join(PROJECT_ROOT, "manual-conversion.js")], {
        cwd: PROJECT_ROOT,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...process.env,
          BASE_URL: "https://opticonverter.com",
          CONVERSION_SLUG: "png-to-jpg",
          INPUT_FILE: uploadedInput.filePath,
          BROWSER_CHANNEL: "chrome",
          MANUAL_DURATION_MS: "300000",
          MANUAL_INTERVAL_MS: "10000",
        },
      });
      job.child.stdout.on("data", addOutput);
      job.child.stderr.on("data", addOutput);
      job.child.on("error", (error) => {
        job.state = "failed";
        job.logs.push(error.message);
        job.finishedAt = new Date().toISOString();
      });
      job.child.on("close", (code) => {
        if (job.state === "stopping") job.state = "stopped";
        else if (job.state === "running") job.state = code === 0 ? "complete" : "failed";
        job.finishedAt = new Date().toISOString();
        void fs.rm(job.inputDirectory, { recursive: true, force: true });
      });
      manualConversionJob = job;
      manualConversionStarting = false;
      jsonResponse(response, 202, {
        id: job.id,
        state: job.state,
        attemptedRuns: job.attemptedRuns,
        completedRuns: job.completedRuns,
        plannedRuns: job.plannedRuns,
        startedAt: job.startedAt,
        locked: true,
      });
    } catch (error) {
      manualConversionStarting = false;
      await fs.rm(uploadedInput.directory, { recursive: true, force: true });
      jsonResponse(response, 500, { error: error.message || "Unable to start Chrome automation." });
    }
  };

  return {
    name: "manual-conversion-automation",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({ plugins: [react(), siteMonitorApi(), manualConversionApi()] });
