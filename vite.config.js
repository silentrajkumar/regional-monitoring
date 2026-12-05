import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const SITE_ORIGIN = "https://opticonverter.com";
const SITEMAP_URL = `${SITE_ORIGIN}/sitemap.xml`;
const EXTRA_READ_ONLY_ENDPOINTS = ["/health", "/formats"];
const REQUEST_TIMEOUT_MS = 10000;
const MAX_URLS = 500;
const CONCURRENCY = 8;

function jsonResponse(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(value));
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
  };

  return {
    name: "read-only-opticonverter-monitor",
    configureServer: addMonitorRoute,
    configurePreviewServer: addMonitorRoute,
  };
}

export default defineConfig({ plugins: [react(), siteMonitorApi()] });
