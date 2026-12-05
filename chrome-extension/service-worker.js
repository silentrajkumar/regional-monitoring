importScripts("country-profiles.js");

const SESSION_PREFIX = "regionalMonitorWebVisit:";
const TAB_PREFIX = "regionalMonitorWebVisitTab:";
const SEARCH_URL = "https://www.google.com/search?q=https://opticonverter.com/";
const OPTICONVERTER_URL = "https://opticonverter.com/";
const CONVERTER_PATHS = [
  "jpg-to-png", "png-to-jpg", "jpg-to-webp", "png-to-webp", "webp-to-jpg", "webp-to-png",
  "heic-to-jpg", "heic-to-png", "avif-to-jpg", "pdf-to-word", "pdf-to-jpg", "pdf-to-png",
  "pdf-to-excel", "docx-to-pdf", "jpg-to-pdf", "png-to-pdf", "compress-pdf", "mp3-to-wav",
  "wav-to-mp3", "mp4-to-mp3", "mp4-to-webm",
];

function isAllowedDashboard(url = "") {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
}

async function readSession(id) {
  const key = `${SESSION_PREFIX}${id}`;
  const data = await chrome.storage.session.get(key);
  return data[key];
}

async function writeSession(session) {
  await chrome.storage.session.set({ [`${SESSION_PREFIX}${session.id}`]: session });
}

async function applyCountryProfile(tabId, profile) {
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    const language = profile.locale.split("-")[0];
    await chrome.debugger.sendCommand(target, "Network.setExtraHTTPHeaders", {
      headers: { "Accept-Language": `${profile.locale},${language};q=0.9` },
    });
  } catch (error) {
    await chrome.debugger.detach(target).catch(() => {});
    throw error;
  }
}

async function sendStatus(session, state, extra = {}) {
  const updated = {
    ...session,
    state,
    locked: !["stopped", "failed"].includes(state),
    ...extra,
  };
  await writeSession(updated);
  try {
    await chrome.tabs.sendMessage(updated.dashboardTabId, {
      type: updated.incognito ? "PRIVATE_WEB_VISIT_STATUS" : "WEB_VISIT_STATUS",
      job: updated,
    });
  } catch {
    // Keep the search run active if the dashboard tab was reloaded or closed.
  }
  return updated;
}

async function createSearchTab(sessionId) {
  let session = await readSession(sessionId);
  if (!session?.active || session.currentTabId != null) return;
  let tab;
  let windowId = session.currentWindowId;
  if (session.incognito || windowId == null) {
    if (session.incognito) {
      const incognitoWindow = await chrome.windows.create({ url: "about:blank", incognito: true, focused: true });
      windowId = incognitoWindow.id;
      tab = incognitoWindow.tabs?.[0];
    } else {
      tab = await chrome.tabs.create({ url: "about:blank", active: true });
    }
  } else {
    tab = await chrome.tabs.create({ url: "about:blank", active: true, windowId });
  }
  if (!tab?.id) throw new Error(session.incognito
    ? "Chrome created an Incognito window without a tab. Check that the extension is allowed in Incognito mode."
    : "Chrome did not create a search tab.");
  session = await readSession(sessionId);
  if (!session?.active) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    return;
  }
  session = {
    ...session,
    currentTabId: tab.id,
    currentWindowId: windowId,
    cycles: session.cycles + 1,
    countryProfile: COUNTRY_PROFILES[session.cycles % COUNTRY_PROFILES.length],
    converterPath: CONVERTER_PATHS[session.cycles % CONVERTER_PATHS.length],
    converterPageOpened: false,
    closeScheduled: false,
    state: "searching",
    locked: true,
  };
  await writeSession(session);
  await chrome.storage.session.set({ [`${TAB_PREFIX}${tab.id}`]: session.id });
  try {
    await applyCountryProfile(tab.id, session.countryProfile);
  } catch (error) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    await chrome.storage.session.remove(`${TAB_PREFIX}${tab.id}`);
    await sendStatus({ ...session, active: false, currentTabId: null }, "failed", {
      note: `Could not apply the ${session.countryProfile.name} browser profile: ${error.message}`,
    });
    return;
  }
  await chrome.tabs.update(tab.id, { url: SEARCH_URL });
  await sendStatus(session, "searching");
  try {
    await chrome.tabs.sendMessage(session.dashboardTabId, {
      type: "COUNTRY_PROBE_REQUEST",
      probe: {
        id: `${session.id}:${session.cycles}`,
        cycle: session.cycles,
        countryCode: session.countryProfile.code,
        countryName: session.countryProfile.name,
        path: `/${session.converterPath}`,
      },
    });
  } catch {
    // The browser search still runs if the dashboard bridge is temporarily unavailable.
  }
}

async function finishCycle(tabId, sessionId) {
  let session = await readSession(sessionId);
  if (!session?.active || session.currentTabId !== tabId) return;
  session = { ...session, currentTabId: null };
  await writeSession(session);
  await chrome.storage.session.remove(`${TAB_PREFIX}${tabId}`);
  await chrome.tabs.remove(tabId).catch(() => {});
  session = await readSession(session.id);
  if (session?.active) {
    await sendStatus(session, "starting-next");
    await createSearchTab(session.id);
  }
}

async function cancelSession(sessionId) {
  const session = await readSession(sessionId);
  if (!session) return null;
  const tabId = session.currentTabId;
  const stopped = { ...session, active: false, currentTabId: null, locked: false, state: "stopped" };
  await writeSession(stopped);
  if (tabId != null) {
    await chrome.storage.session.remove(`${TAB_PREFIX}${tabId}`);
    await chrome.tabs.remove(tabId).catch(() => {});
  }
  return sendStatus(stopped, "stopped", { active: false, currentTabId: null, locked: false });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_WEB_VISIT_STATUS") {
    (async () => {
      if (!sender.tab?.id || !isAllowedDashboard(sender.tab.url)) return sendResponse({ ok: false });
      const all = await chrome.storage.session.get(null);
      const active = Object.values(all).find((session) => session?.dashboardTabId === sender.tab.id && session.active);
      sendResponse({ ok: true, job: active || null });
    })();
    return true;
  }

  if (message.type === "GET_PRIVATE_WEB_VISIT_STATUS") {
    (async () => {
      if (!sender.tab?.id || !isAllowedDashboard(sender.tab.url)) return sendResponse({ ok: false });
      const all = await chrome.storage.session.get(null);
      const active = Object.values(all).find((session) => session?.dashboardTabId === sender.tab.id && session.active && session.incognito);
      sendResponse({ ok: true, job: active || null });
    })();
    return true;
  }

  if (message.type === "START_WEB_VISIT" || message.type === "START_PRIVATE_WEB_VISIT") {
    if (!sender.tab?.id || !isAllowedDashboard(sender.tab.url)) {
      sendResponse({ ok: false, error: "Start this action from the local Regional Monitor dashboard." });
      return;
    }
    (async () => {
      const incognito = message.type === "START_PRIVATE_WEB_VISIT";
      if (incognito) {
        const incognitoAllowed = await chrome.extension.isAllowedIncognitoAccess();
        if (!incognitoAllowed) {
          sendResponse({ ok: false, error: "Enable Allow in Incognito for Regional Monitor Web Visit in chrome://extensions, then try again." });
          return;
        }
      }
      const all = await chrome.storage.session.get(null);
      const existing = Object.values(all).find((session) => session?.dashboardTabId === sender.tab.id && session.active && Boolean(session.incognito) === incognito);
      if (existing) {
        sendResponse({ ok: false, error: "A web search run is already active. Use Cancel web search to stop it." });
        return;
      }
      const session = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        dashboardTabId: sender.tab.id,
        active: true,
        locked: true,
        currentTabId: null,
        cycles: 0,
        incognito,
      converterPageOpened: false,
        closeScheduled: false,
        state: "starting",
      };
      await writeSession(session);
      try {
        await createSearchTab(session.id);
        const started = await readSession(session.id);
        if (!started?.active) {
          sendResponse({ ok: false, error: started?.note || "Chrome could not start the private search." });
          return;
        }
        sendResponse({ ok: true, job: started });
      } catch (error) {
        const failed = { ...session, active: false, currentTabId: null };
        await sendStatus(failed, "failed", { note: error.message });
        sendResponse({ ok: false, error: error.message });
      }
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "CANCEL_WEB_VISIT" || message.type === "CANCEL_PRIVATE_WEB_VISIT") {
    (async () => {
      if (!sender.tab?.id || !isAllowedDashboard(sender.tab.url)) {
        sendResponse({ ok: false, error: "Cancel the run from the local Regional Monitor dashboard." });
        return;
      }
      const session = message.jobId ? await readSession(message.jobId) : null;
      const incognito = message.type === "CANCEL_PRIVATE_WEB_VISIT";
      if (!session || session.dashboardTabId !== sender.tab.id || !session.active || Boolean(session.incognito) !== incognito) {
        sendResponse({ ok: false, error: "There is no active web search run to cancel." });
        return;
      }
      const job = await cancelSession(session.id);
      sendResponse({ ok: true, job });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "GOOGLE_VISIT_STATE" && sender.tab?.id) {
    (async () => {
      const key = `${TAB_PREFIX}${sender.tab.id}`;
      const mapping = await chrome.storage.session.get(key);
      const sessionId = mapping[key];
      const session = sessionId ? await readSession(sessionId) : null;
      if (!session?.active || session.currentTabId !== sender.tab.id) return;
      if (message.state === "captcha-required") {
        await sendStatus(session, "captcha-required", { note: "Complete Google's CAPTCHA manually; the run will continue when results appear." });
      } else if (message.state === "result-clicked") {
        await sendStatus(session, "opening-site");
      } else if (message.state === "no-result") {
        if (session.incognito) {
          await sendStatus(session, "opening-site", { note: "Google had no usable OptiConverter result; opening the site after the search." });
          await chrome.tabs.update(sender.tab.id, { url: OPTICONVERTER_URL });
        } else {
          await sendStatus(session, "no-result", { note: "No visible OptiConverter result was found yet. Check the search tab." });
        }
      }
    })();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab.url) return;
  const hostname = new URL(tab.url).hostname.toLowerCase();
  if (hostname !== "opticonverter.com" && hostname !== "www.opticonverter.com") return;
  (async () => {
    const key = `${TAB_PREFIX}${tabId}`;
    const mapping = await chrome.storage.session.get(key);
    const sessionId = mapping[key];
    const session = sessionId ? await readSession(sessionId) : null;
    if (!session?.active || session.currentTabId !== tabId) return;
    const pathname = new URL(tab.url).pathname.replace(/\/+$/, "").toLowerCase() || "/";
    const converterPath = `/${session.converterPath}`;
    if (pathname !== converterPath && !session.converterPageOpened) {
      const updated = { ...session, converterPageOpened: true };
      await sendStatus(updated, "opening-converter");
      await chrome.tabs.update(tabId, { url: `https://opticonverter.com${converterPath}` });
      return;
    }
    if (pathname === converterPath) {
      if (session.closeScheduled) return;
      const closing = { ...session, converterPageOpened: true, closeScheduled: true };
      await sendStatus(closing, "waiting-five-seconds");
      setTimeout(() => finishCycle(tabId, session.id), 5000);
    }
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  (async () => {
    const key = `${TAB_PREFIX}${tabId}`;
    const mapping = await chrome.storage.session.get(key);
    const sessionId = mapping[key];
    if (!sessionId) return;
    await chrome.storage.session.remove(key);
    const session = await readSession(sessionId);
    if (!session?.active || session.currentTabId !== tabId) return;
    const updated = { ...session, currentTabId: null };
    await writeSession(updated);
    await sendStatus(updated, "starting-next");
    await createSearchTab(sessionId);
  })();
});
