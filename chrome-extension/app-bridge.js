window.addEventListener("message", (event) => {
  if (event.source !== window || event.data?.source !== "regional-monitor-app" || !["START_WEB_VISIT", "CANCEL_WEB_VISIT", "START_PRIVATE_WEB_VISIT", "CANCEL_PRIVATE_WEB_VISIT"].includes(event.data?.type)) return;
  try {
    chrome.runtime.sendMessage({ type: event.data.type, requestId: event.data.requestId, jobId: event.data.jobId }, (response) => {
      let reply = response;
      try {
        if (!reply && chrome.runtime.lastError) reply = { ok: false, error: chrome.runtime.lastError.message };
      } catch {
        reply = { ok: false, error: "The extension was reloaded. Refresh this dashboard tab and try again." };
      }
      window.postMessage({
        source: "regional-monitor-extension",
        type: "WEB_VISIT_RESPONSE",
        requestId: event.data.requestId,
        response: reply || { ok: false, error: "Extension did not respond." },
      }, location.origin);
    });
  } catch {
    window.postMessage({
      source: "regional-monitor-extension",
      type: "WEB_VISIT_RESPONSE",
      requestId: event.data.requestId,
      response: { ok: false, error: "The extension was reloaded. Refresh this dashboard tab and try again." },
    }, location.origin);
  }
});

try {
  chrome.runtime.sendMessage({ type: "GET_WEB_VISIT_STATUS" }, (response) => {
    if (response?.job) {
      window.postMessage({ source: "regional-monitor-extension", type: "WEB_VISIT_STATUS", job: response.job }, location.origin);
    }
  });
  chrome.runtime.sendMessage({ type: "GET_PRIVATE_WEB_VISIT_STATUS" }, (response) => {
    if (response?.job) {
      window.postMessage({ source: "regional-monitor-extension", type: "PRIVATE_WEB_VISIT_STATUS", job: response.job }, location.origin);
    }
  });
} catch {
  // Refreshing the dashboard after an extension reload injects a fresh bridge.
}

try {
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "WEB_VISIT_STATUS") {
      window.postMessage({ source: "regional-monitor-extension", type: "WEB_VISIT_STATUS", job: message.job }, location.origin);
    } else if (message.type === "PRIVATE_WEB_VISIT_STATUS") {
      window.postMessage({ source: "regional-monitor-extension", type: "PRIVATE_WEB_VISIT_STATUS", job: message.job }, location.origin);
    } else if (message.type === "COUNTRY_PROBE_REQUEST") {
      window.postMessage({ source: "regional-monitor-extension", type: "COUNTRY_PROBE_REQUEST", probe: message.probe }, location.origin);
    }
  });
} catch {
  // Chrome invalidates old content scripts during extension reloads.
}
