import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MONITOR_COUNTRIES } from "./countries.js";
import "./style.css";

const DEFAULT_AGENTS = [];
const TIMEOUT_MS = 15000;
const COUNTRY_NAMES = new Map(MONITOR_COUNTRIES.map(({ code, name }) => [code, name]));

function readStored(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

function App() {
  const [target, setTarget] = useState(() => readStored("waypoint-target", ""));
  const [agents, setAgents] = useState(() => readStored("waypoint-agents", DEFAULT_AGENTS));
  const [results, setResults] = useState([]);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState({ region: "", endpoint: "" });
  const [siteResults, setSiteResults] = useState([]);
  const [siteRunning, setSiteRunning] = useState(false);
  const [siteNotice, setSiteNotice] = useState("");
  const [siteLastRun, setSiteLastRun] = useState("");
  const [countryResults, setCountryResults] = useState([]);
  const [countryRunning, setCountryRunning] = useState(false);
  const [countryNotice, setCountryNotice] = useState("");
  const [countryLastRun, setCountryLastRun] = useState("");
  const [manualJob, setManualJob] = useState(null);
  const [webVisitJob, setWebVisitJob] = useState(null);
  const [privateWebVisitJob, setPrivateWebVisitJob] = useState(null);
  const [webCountryProbe, setWebCountryProbe] = useState(null);
  const [manualNotice, setManualNotice] = useState("");
  const [manualFiles, setManualFiles] = useState([]);
  const [outputDirectory, setOutputDirectory] = useState("");
  const [inputFiles, setInputFiles] = useState([]);
  const [inputDirectory, setInputDirectory] = useState("");
  const [inputDirectoryDraft, setInputDirectoryDraft] = useState("");
  const [outputDirectoryDraft, setOutputDirectoryDraft] = useState("");
  const [savingDirectories, setSavingDirectories] = useState(false);
  const directoryDraftsLoaded = useRef({ input: false, output: false });

  useEffect(() => localStorage.setItem("waypoint-target", JSON.stringify(target)), [target]);
  useEffect(() => localStorage.setItem("waypoint-agents", JSON.stringify(agents)), [agents]);

  useEffect(() => {
    let active = true;
    const pollStatus = async () => {
      try {
        const response = await fetch("/api/manual-conversion/status");
        const data = await response.json().catch(() => ({}));
        if (active && response.ok) setManualJob(data);
      } catch {
        // Keep the last received state if the local runner restarts.
      }
      try {
        const response = await fetch("/api/manual-conversion/files");
        const data = await response.json().catch(() => ({}));
        if (active && response.ok) {
          setManualFiles(data.files || []);
          setOutputDirectory(data.directory || "");
          if (!directoryDraftsLoaded.current.output) {
            setOutputDirectoryDraft(data.directory || "");
            directoryDraftsLoaded.current.output = true;
          }
        }
      } catch {
        // Downloads can still be reached from the configured output folder.
      }
      try {
        const response = await fetch("/api/manual-conversion/input-files");
        const data = await response.json().catch(() => ({}));
        if (active && response.ok) {
          setInputFiles(data.files || []);
          setInputDirectory(data.directory || "");
          if (!directoryDraftsLoaded.current.input) {
            setInputDirectoryDraft(data.directory || "");
            directoryDraftsLoaded.current.input = true;
          }
        }
      } catch {
        // The runner reports input folder errors when Start is clicked.
      }
    };
    pollStatus();
    const interval = setInterval(pollStatus, manualJob?.locked ? 2000 : 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [manualJob?.id, manualJob?.locked]);

  useEffect(() => {
    const onExtensionMessage = (event) => {
      if (event.source !== window || event.data?.source !== "regional-monitor-extension") return;
      if (event.data.type === "WEB_VISIT_STATUS") setWebVisitJob(event.data.job);
      if (event.data.type === "PRIVATE_WEB_VISIT_STATUS") setPrivateWebVisitJob(event.data.job);
      if (event.data.type === "WEB_VISIT_RESPONSE" && event.data.response?.ok) setWebVisitJob(event.data.response.job);
      if (event.data.type === "COUNTRY_PROBE_REQUEST") {
        const probe = event.data.probe;
        setWebCountryProbe({ ...probe, state: "checking" });
        fetch("/api/web-search-country-probe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ countryCode: probe.countryCode, path: probe.path }),
        }).then(async (response) => {
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || `Globalping returned HTTP ${response.status}`);
          setWebCountryProbe({ ...probe, state: "completed", result });
        }).catch((error) => setWebCountryProbe({ ...probe, state: "failed", error: error.message }));
      }
    };
    window.addEventListener("message", onExtensionMessage);
    return () => window.removeEventListener("message", onExtensionMessage);
  }, []);

  const addAgent = (event) => {
    event.preventDefault();
    const region = draft.region.trim();
    const endpoint = draft.endpoint.trim().replace(/\/$/, "");
    if (!region || !validHttpUrl(endpoint)) {
      setNotice("Enter a region name and an HTTPS probe agent URL.");
      return;
    }
    if (agents.length >= 8) {
      setNotice("You can configure up to 8 regions.");
      return;
    }
    if (agents.some((agent) => agent.endpoint === endpoint)) {
      setNotice("That probe agent is already configured.");
      return;
    }
    setAgents((current) => [...current, { id: crypto.randomUUID(), region, endpoint }]);
    setDraft({ region: "", endpoint: "" });
    setNotice("");
  };

  const runChecks = async (event) => {
    event.preventDefault();
    if (!validHttpUrl(target)) {
      setNotice("Enter a valid HTTPS URL for an application you own or are authorized to monitor.");
      return;
    }
    if (!agents.length) {
      setNotice("Add at least one regional probe agent before running checks.");
      return;
    }
    setRunning(true);
    setNotice("");
    setResults(agents.map((agent) => ({ ...agent, state: "checking" })));
    const checks = agents.map(async (agent) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const started = performance.now();
      try {
        const response = await fetch(`${agent.endpoint}/api/check`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetUrl: target, timeoutMs: 10000 }),
          signal: controller.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Agent returned HTTP ${response.status}`);
        if (typeof data.statusCode !== "number" || typeof data.latencyMs !== "number") {
          throw new Error("Agent response is missing statusCode or latencyMs.");
        }
        return { ...agent, state: data.statusCode >= 200 && data.statusCode < 400 ? "up" : "down", statusCode: data.statusCode, latencyMs: data.latencyMs, checkedAt: data.checkedAt || new Date().toISOString() };
      } catch (error) {
        return { ...agent, state: "error", latencyMs: Math.round(performance.now() - started), error: error.name === "AbortError" ? "Probe timed out" : error.message };
      } finally {
        clearTimeout(timeout);
      }
    });
    const completed = await Promise.all(checks);
    setResults(completed);
    setRunning(false);
  };

  const runSiteMonitor = async () => {
    setSiteRunning(true);
    setSiteNotice("");
    try {
      const response = await fetch("/api/site-monitor/run", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Monitor returned HTTP ${response.status}`);
      setSiteResults(data.results || []);
      setSiteLastRun(data.checkedAt || new Date().toISOString());
    } catch (error) {
      setSiteNotice(error.message || "Unable to run the site monitor.");
    } finally {
      setSiteRunning(false);
    }
  };

  const runCountryMonitor = async () => {
    setCountryRunning(true);
    setCountryNotice("");
    try {
      const response = await fetch("/api/country-monitor/run", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Country monitor returned HTTP ${response.status}`);
      setCountryResults(data.results || []);
      setCountryLastRun(data.checkedAt || new Date().toISOString());
    } catch (error) {
      setCountryNotice(error.message || "Unable to run the country monitor.");
    } finally {
      setCountryRunning(false);
    }
  };

  const startManualRun = async () => {
    setManualNotice("");
    try {
      const response = await fetch("/api/manual-conversion/start", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Automation returned HTTP ${response.status}`);
      setManualJob(data);
    } catch (error) {
      setManualNotice(error.message || "Unable to start Chrome automation. Run this app with npm run dev.");
    }
  };

  const stopManualRun = async () => {
    setManualNotice("");
    try {
      const response = await fetch("/api/manual-conversion/stop", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Stop request returned HTTP ${response.status}`);
      setManualJob(data);
    } catch (error) {
      setManualNotice(error.message || "Unable to stop the conversion run.");
    }
  };

  const saveConversionDirectories = async () => {
    setSavingDirectories(true);
    setManualNotice("");
    try {
      const response = await fetch("/api/manual-conversion/directories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inputDirectory: inputDirectoryDraft, outputDirectory: outputDirectoryDraft }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Saving folders returned HTTP ${response.status}`);
      setInputDirectory(data.inputDirectory);
      setOutputDirectory(data.outputDirectory);
      setInputDirectoryDraft(data.inputDirectory);
      setOutputDirectoryDraft(data.outputDirectory);
      setInputFiles(data.inputFiles || []);
      directoryDraftsLoaded.current = { input: true, output: true };
      setManualNotice("Input and export folders saved. Missing folders were created.");
      fetch("/api/manual-conversion/files").then((result) => result.json()).then((files) => setManualFiles(files.files || [])).catch(() => {});
    } catch (error) {
      setManualNotice(error.message || "Unable to save conversion folders.");
    } finally {
      setSavingDirectories(false);
    }
  };

  const sendWebVisitCommand = (type, job, setJob, errorFallback) => {
    setManualNotice("");
    const requestId = crypto.randomUUID();
    const responseListener = (event) => {
      if (event.source !== window || event.data?.source !== "regional-monitor-extension" || event.data?.type !== "WEB_VISIT_RESPONSE" || event.data.requestId !== requestId) return;
      window.removeEventListener("message", responseListener);
      clearTimeout(timeoutId);
      if (event.data.response?.ok && event.data.response.job) setJob(event.data.response.job);
      else setManualNotice(event.data.response?.error || errorFallback);
    };
    const timeoutId = setTimeout(() => {
      window.removeEventListener("message", responseListener);
      setManualNotice("No reply from the Chrome extension. Confirm it is enabled in this Chrome profile, then refresh the dashboard and try again.");
    }, 10000);
    window.addEventListener("message", responseListener);
    window.postMessage({ source: "regional-monitor-app", type, requestId, ...(job?.id ? { jobId: job.id } : {}) }, location.origin);
  };

  const startWebVisit = () => sendWebVisitCommand("START_WEB_VISIT", null, setWebVisitJob, "Unable to start the Chrome web search.");
  const cancelWebVisit = () => sendWebVisitCommand("CANCEL_WEB_VISIT", webVisitJob, setWebVisitJob, "Unable to cancel the web search.");
  const startPrivateWebVisit = () => sendWebVisitCommand("START_PRIVATE_WEB_VISIT", null, setPrivateWebVisitJob, "Unable to start private Chrome search.");
  const cancelPrivateWebVisit = () => sendWebVisitCommand("CANCEL_PRIVATE_WEB_VISIT", privateWebVisitJob, setPrivateWebVisitJob, "Unable to cancel private web search.");

  const lastRun = results.find((result) => result.checkedAt)?.checkedAt;
  const onlineCount = results.filter((result) => result.state === "up").length;
  const webVisitStatusText = (job, isPrivate) => {
    const scope = isPrivate ? "Private web search" : "Web search";
    if (job.state === "starting" || job.state === "searching") return `${scope} ${job.cycles || 1} · ${job.countryProfile?.name || "regional profile"} · opening Google in ${isPrivate ? "Incognito" : "Chrome"}…`;
    if (job.state === "captcha-required") return `Complete Google's CAPTCHA in the ${isPrivate ? "Incognito" : "Chrome"} tab; the run will continue when results appear.`;
    if (job.state === "opening-site") return `Opening the first OptiConverter result · ${job.countryProfile?.name || ""}…`;
    if (job.state === "opening-converter") return `Opening OptiConverter's ${job.converterPath} page · ${job.countryProfile?.name || ""}…`;
    if (job.state === "waiting-five-seconds") return `${job.converterPath} is open · closing this tab in five seconds · ${job.cycles} searches completed`;
    if (job.state === "starting-next") return `${job.cycles} searches completed · starting the next search now`;
    if (job.state === "no-result") return `No OptiConverter result found yet · search ${job.cycles}. Check the Google tab.`;
    if (job.state === "region-error") return `Could not apply the ${job.countryProfile?.name || "country"} language header. Check the extension's debugger permission.`;
    if (job.state === "failed") return `${scope} could not start: ${job.note || "Chrome extension error."}`;
    if (job.state === "stopped") return `${scope} cancelled · ${job.cycles} searches completed`;
    return `${scope} is active.`;
  };

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Waypoint home"><span className="brand-mark">↗</span><span>waypoint</span></a>
        <span className="top-label"><i /> ON-DEMAND MONITORING</span>
      </header>

      <section className="intro" id="top">
        <div className="eyebrow">REGIONAL AVAILABILITY</div>
        <h1>Know how your app<br /><em>performs everywhere.</em></h1>
        <p>Run a lightweight, on-demand check of your application from probe agents you control in different regions.</p>
      </section>

      <section className="panel site-monitor" aria-labelledby="site-monitor-title">
        <div className="panel-heading">
          <div><span className="step">01</span><h2 id="site-monitor-title">OptiConverter production pages</h2></div>
          <span className="subtle">Read-only · sitemap + health APIs</span>
        </div>
        <div className="site-monitor-controls">
          <div>
            <strong>https://opticonverter.com</strong>
            <p>Each run checks every URL in the live sitemap, plus the read-only <code>/health</code> and <code>/formats</code> endpoints. Page checks use HEAD requests; nothing is submitted or changed on the site.</p>
          </div>
          <button className="run-button" type="button" onClick={runSiteMonitor} disabled={siteRunning}>
            {siteRunning ? <><span className="spinner" /> Checking pages</> : <>Run all endpoint checks <span>→</span></>}
          </button>
        </div>
        {siteNotice && <div className="notice" role="alert">{siteNotice}</div>}
        {siteResults.length > 0 && <>
          <div className="site-monitor-summary" role="status">
            <span><strong>{siteResults.filter((item) => item.ok).length}</strong> healthy</span>
            <span><strong>{siteResults.filter((item) => !item.ok).length}</strong> need attention</span>
            <span>{siteResults.length} checked</span>
            {siteLastRun && <span>Last run {new Date(siteLastRun).toLocaleString()}</span>}
          </div>
          <div className="site-results" aria-label="OptiConverter endpoint check results">
            {siteResults.map((item) => <div className="site-result" key={item.url}>
              <span className={`status-dot ${item.ok ? "up" : "down"}`} />
              <code title={item.url}>{item.path || "/"}</code>
              <span className={item.ok ? "site-status-ok" : "site-status-error"}>{item.statusCode ? `HTTP ${item.statusCode}` : item.error || "Failed"}</span>
              <span className="site-latency">{item.latencyMs} ms</span>
            </div>)}
          </div>
        </>}
        <div className="manual-run-control">
          <div>
            <strong>Continuous conversion automation</strong>
            <p>Browser-only image conversions run every 10 seconds; server-side conversions run every 20 seconds. Web search cycles through regional Accept-Language headers; this does not change your network location, timezone, or geolocation. Conversion automation selects matching files from <code>{inputDirectory || "C:\\Users\\rajku\\Documents\\conversion_input"}</code>, including images inside ZIP files. Server-side jobs upload the selected file to OptiConverter; browser-only jobs stay local. Each tab closes after its download is saved to <code>{outputDirectory || "C:\\Users\\rajku\\Documents\\conversion_files"}</code>. The run continues until you cancel it.</p>
            <small className="manual-input-summary">{inputFiles.length} supported input file{inputFiles.length === 1 ? "" : "s"} found{inputFiles.length > 0 ? `: ${inputFiles.slice(0, 5).join(", ")}` : ". Add supported files to the input folder before starting."}</small>
            <div className="manual-directory-settings">
              <label>Input folder
                <input type="text" value={inputDirectoryDraft} onChange={(event) => setInputDirectoryDraft(event.target.value)} placeholder="C:\\Users\\you\\Documents\\conversion_input" />
              </label>
              <label>Export location
                <input type="text" value={outputDirectoryDraft} onChange={(event) => setOutputDirectoryDraft(event.target.value)} placeholder="C:\\Users\\you\\Documents\\conversion_files" />
              </label>
              <button className="add-button" type="button" onClick={saveConversionDirectories} disabled={savingDirectories || Boolean(manualJob?.locked)}>
                {savingDirectories ? "Saving folders…" : "Save locations"}
              </button>
            </div>
          </div>
          <div className="manual-run-actions">
            <button className="add-button manual-start" type="button" onClick={startManualRun} disabled={Boolean(manualJob?.locked) || inputFiles.length === 0}>
              {manualJob?.locked ? "Conversion run active" : "Start conversions"}
            </button>
            <button className="manual-stop-button" type="button" onClick={stopManualRun} disabled={!manualJob?.locked || manualJob.state === "stopping"}>
              {manualJob?.state === "stopping" ? "Cancelling…" : "Cancel run"}
            </button>
            <button className="manual-web-button" type="button" onClick={startWebVisit} disabled={Boolean(webVisitJob?.locked)}>
              {webVisitJob?.locked ? "Web search active…" : "Web start conversion"}
            </button>
            <button className="manual-stop-button" type="button" onClick={cancelWebVisit} disabled={!webVisitJob?.locked}>
              Cancel web search
            </button>
            <button className="manual-private-button" type="button" onClick={startPrivateWebVisit} disabled={Boolean(privateWebVisitJob?.locked)}>
              {privateWebVisitJob?.locked ? "Private search active…" : "Private web start conversion"}
            </button>
            <button className="manual-stop-button" type="button" onClick={cancelPrivateWebVisit} disabled={!privateWebVisitJob?.locked}>
              Cancel private web search
            </button>
          </div>
        </div>
        <small className="manual-input-summary">Web search uses the Chrome extension in the <code>chrome-extension</code> folder. Load it from <code>chrome://extensions</code> → <strong>Load unpacked</strong>, allow its debugger permission, and enable <strong>Allow in Incognito</strong> for private searches. Each cycle also sends one read-only Globalping request from an available probe in that country. The browser's own IP does not change; country probes are capped locally at 200 tests per hour. Google CAPTCHA checks must be completed manually.</small>
        {manualNotice && <div className="notice" role="alert">{manualNotice}</div>}
        {webVisitJob && webVisitJob.state !== "idle" && <div className={`manual-run-status ${webVisitJob.state === "failed" ? "failed" : ""}`} role="status">
          <span>{webVisitStatusText(webVisitJob, false)}</span>
          {webVisitJob.countryProfile && <code>Search language: {webVisitJob.countryProfile.name} · Accept-Language header only; network location, timezone, and geolocation are unchanged.</code>}
          {webVisitJob.logs?.slice(-2).map((line, index) => <code key={`${webVisitJob.id}-${index}`}>{line}</code>)}
          {webCountryProbe && <code>{webCountryProbe.state === "checking" ? `Globalping checking ${webCountryProbe.countryName} · ${webCountryProbe.path}…` : webCountryProbe.state === "failed" ? `Globalping ${webCountryProbe.countryName}: ${webCountryProbe.error}` : `Globalping ${webCountryProbe.countryName} · ${webCountryProbe.path} · ${webCountryProbe.result?.statusCode ? `HTTP ${webCountryProbe.result.statusCode}` : webCountryProbe.result?.error || "no probe available"} · ${webCountryProbe.result?.latencyMs ?? "—"} ms`}</code>}
        </div>}
        {privateWebVisitJob && <div className={`manual-run-status ${privateWebVisitJob.state === "failed" ? "failed" : ""}`} role="status">
          <span>{webVisitStatusText(privateWebVisitJob, true)}</span>
          {privateWebVisitJob.countryProfile && <code>Incognito search language: {privateWebVisitJob.countryProfile.name} · Accept-Language header only; network location, timezone, and geolocation are unchanged.</code>}
          {webCountryProbe && <code>{webCountryProbe.state === "checking" ? `Globalping checking ${webCountryProbe.countryName} · ${webCountryProbe.path}…` : webCountryProbe.state === "failed" ? `Globalping ${webCountryProbe.countryName}: ${webCountryProbe.error}` : `Globalping ${webCountryProbe.countryName} · ${webCountryProbe.path} · ${webCountryProbe.result?.statusCode ? `HTTP ${webCountryProbe.result.statusCode}` : webCountryProbe.result?.error || "no probe available"} · ${webCountryProbe.result?.latencyMs ?? "—"} ms`}</code>}
        </div>}
        {manualJob && manualJob.state !== "idle" && <div className={`manual-run-status ${manualJob.state}`} role="status">
          <span>{manualJob.state === "running" ? `Running · ${manualJob.attemptedRuns} conversions · ${manualJob.completedRuns} succeeded` : manualJob.state === "stopping" ? "Cancelling and closing Chrome…" : manualJob.state === "complete" ? `Complete · ${manualJob.completedRuns} conversions succeeded` : manualJob.state === "stopped" ? "Cancelled" : manualJob.state === "failed" ? "Automation failed" : "Starting Chrome"}</span>
          {manualJob.logs?.slice(-3).map((line, index) => <code key={`${manualJob.id}-${index}`}>{line}</code>)}
        </div>}
        {manualFiles.length > 0 && <div className="manual-downloads">
          <div className="manual-downloads-heading">
            <div><strong>Saved files</strong><code>{outputDirectory}</code></div>
            <span>{manualFiles.length} available</span>
          </div>
          <ul>
            {manualFiles.slice(0, 10).map((file) => <li key={file.name}>
              <span title={file.name}>{file.name}</span>
              <small>{file.size >= 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`}</small>
              <a href={`/api/manual-conversion/download?name=${encodeURIComponent(file.name)}`}>Download</a>
            </li>)}
          </ul>
          {manualFiles.length > 10 && <p>Showing the 10 most recently saved files.</p>}
        </div>}
      </section>

      <section className="panel country-monitor" aria-labelledby="country-monitor-title">
        <div className="panel-heading">
          <div><span className="step">02</span><h2 id="country-monitor-title">Country availability</h2></div>
          <span className="subtle">50 countries · read-only HEAD</span>
        </div>
        <div className="site-monitor-controls">
          <div>
            <strong>https://opticonverter.com/</strong>
            <p>Runs one homepage check from an available Globalping probe in each selected country. Countries without an online probe are shown as unavailable. This is an on-demand check; it does not write to the website.</p>
          </div>
          <button className="run-button" type="button" onClick={runCountryMonitor} disabled={countryRunning}>
            {countryRunning ? <><span className="spinner" /> Checking countries</> : <>Check 50 countries <span>→</span></>}
          </button>
        </div>
        {countryNotice && <div className="notice" role="alert">{countryNotice}</div>}
        {countryResults.length > 0 && <>
          <div className="site-monitor-summary" role="status">
            <span><strong>{countryResults.filter((item) => item.ok).length}</strong> healthy</span>
            <span><strong>{countryResults.filter((item) => !item.ok && !item.unavailable).length}</strong> need attention</span>
            <span><strong>{countryResults.filter((item) => item.unavailable).length}</strong> no probe</span>
            <span>{countryResults.length} countries</span>
            {countryLastRun && <span>Last run {new Date(countryLastRun).toLocaleString()}</span>}
          </div>
          <div className="site-results country-results" aria-label="Country availability check results">
            {countryResults.map((item) => <div className="country-result" key={item.code}>
              <span className={`status-dot ${item.ok ? "up" : item.unavailable ? "idle" : "down"}`} />
              <strong>{COUNTRY_NAMES.get(item.code) || item.code}</strong>
              <span className="country-city">{item.city || (item.unavailable ? "No online probe" : "Probe check failed")}</span>
              <span className={item.ok ? "site-status-ok" : item.unavailable ? "country-status-idle" : "site-status-error"}>{item.statusCode ? `HTTP ${item.statusCode}` : item.unavailable ? "Unavailable" : item.error || "Failed"}</span>
              <span className="site-latency">{item.latencyMs == null ? "—" : `${item.latencyMs} ms`}</span>
            </div>)}
          </div>
          <p className="country-provider">Measurements run through <a href="https://globalping.io/" target="_blank" rel="noreferrer">Globalping</a> probes.</p>
        </>}
      </section>

      <section className="panel run-panel" aria-labelledby="check-title">
        <div className="panel-heading"><div><span className="step">03</span><h2 id="check-title">Choose a target</h2></div><span className="subtle">One request per configured region</span></div>
        <form onSubmit={runChecks} className="target-form">
          <label htmlFor="target-url">Application URL</label>
          <div className="target-row"><div className="url-input"><span>↗</span><input id="target-url" type="url" placeholder="https://your-app.com/health" value={target} onChange={(event) => setTarget(event.target.value)} required /></div><button className="run-button" disabled={running}>{running ? <><span className="spinner" /> Checking</> : <>Run regional check <span>→</span></>}</button></div>
          <div className="field-hint">Use a URL you own or have permission to monitor. Checks are initiated only when you click the button.</div>
        </form>
        {notice && <div className="notice" role="alert">{notice}</div>}
      </section>

      <section className="region-section">
        <div className="section-head"><div><span className="step">04</span><h2>Probe regions</h2></div><span className="count-pill">{agents.length} / 8 configured</span></div>
        {agents.length ? <div className="region-list">{agents.map((agent) => {
          const result = results.find((entry) => entry.id === agent.id);
          return <article className="region-card" key={agent.id}>
            <div className="region-icon">◎</div><div className="region-info"><strong>{agent.region}</strong><span>{new URL(agent.endpoint).host}</span></div>
            <div className="region-result">{result?.state === "checking" ? <><span className="status-dot checking" /> Checking</> : result?.state === "up" ? <><span className="status-dot up" /> Online</> : result?.state === "down" ? <><span className="status-dot down" /> HTTP {result.statusCode}</> : result?.state === "error" ? <><span className="status-dot down" /> Error</> : <><span className="status-dot idle" /> Ready</>}</div>
            <div className="latency">{result?.latencyMs != null ? `${Math.round(result.latencyMs)} ms` : "—"}</div>
            <button className="remove" onClick={() => { setAgents((current) => current.filter((item) => item.id !== agent.id)); setResults((current) => current.filter((item) => item.id !== agent.id)); }} aria-label={`Remove ${agent.region}`} title="Remove region">×</button>
            {result?.error && <div className="result-error">{result.error}</div>}
          </article>;
        })}</div> : <div className="empty-state"><div className="empty-symbol">◎</div><strong>No probe regions yet</strong><span>Add an agent running in a region you want to check.</span></div>}
      </section>

      <section className="panel add-panel">
        <div className="panel-heading"><div><span className="step">05</span><h2>Add a probe agent</h2></div><span className="subtle">Maximum 8 agents</span></div>
        <form className="agent-form" onSubmit={addAgent}>
          <label>Region name<input placeholder="e.g. Frankfurt, DE" value={draft.region} onChange={(event) => setDraft({ ...draft, region: event.target.value })} maxLength={48} required /></label>
          <label>Agent base URL<input placeholder="https://probe.example.com" type="url" value={draft.endpoint} onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })} required /></label>
          <button className="add-button" type="submit" disabled={agents.length >= 8}>Add region <span>+</span></button>
        </form>
        <details className="api-details"><summary>Probe agent API contract</summary><p>Each agent must allow browser requests from this app and implement <code>POST /api/check</code>. Accept <code>{'{ targetUrl, timeoutMs }'}</code>, validate that the destination is an authorized public host, apply rate limits, and return JSON:</p><pre>{'{ "statusCode": 200, "latencyMs": 84, "checkedAt": "2026-01-15T12:00:00Z" }'}</pre><p>Never expose an unrestricted URL fetch endpoint. The probe agent should block private, loopback, and link-local addresses and re-check DNS resolution to prevent SSRF.</p></details>
      </section>

      <footer><div><span className="footer-mark">↗</span> Waypoint <span className="footer-separator">/</span> Regional monitor</div><div className="footer-meta">{lastRun ? `Last check ${new Date(lastRun).toLocaleString()}` : "Results are synthetic availability checks"}{results.length > 0 && <span className="footer-summary"> · {onlineCount}/{results.length} healthy</span>}</div></footer>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<React.StrictMode><App /></React.StrictMode>);
