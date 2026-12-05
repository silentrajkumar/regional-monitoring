let clickAttempted = false;
let captchaReported = false;
let noResultTimer;

function hasCaptcha() {
  const text = document.body?.innerText?.toLowerCase() || "";
  return location.pathname.startsWith("/sorry/")
    || text.includes("unusual traffic")
    || text.includes("our systems have detected");
}

function report(state) {
  chrome.runtime.sendMessage({ type: "GOOGLE_VISIT_STATE", state });
}

function optiConverterUrl(anchor) {
  try {
    let url = new URL(anchor.href);
    if (url.hostname === "www.google.com" || url.hostname === "google.com") {
      const redirectedUrl = url.searchParams.get("q") || url.searchParams.get("url");
      if (redirectedUrl) url = new URL(redirectedUrl, location.origin);
    }
    return ["opticonverter.com", "www.opticonverter.com"].includes(url.hostname.toLowerCase()) ? url.href : null;
  } catch {
    return null;
  }
}

function openFirstOptiConverterResult() {
  if (clickAttempted || !document.body) return;
  if (hasCaptcha()) {
    if (!captchaReported) {
      captchaReported = true;
      report("captcha-required");
    }
    return;
  }
  captchaReported = false;
  const anchors = [...document.querySelectorAll("a[href]")];
  const result = anchors.find((anchor) => anchor.querySelector("h3") && optiConverterUrl(anchor))
    || anchors.find((anchor) => {
      const label = `${anchor.innerText || ""} ${anchor.getAttribute("aria-label") || ""} ${anchor.title || ""}`;
      return /opti\s*converter/i.test(label) && optiConverterUrl(anchor);
    });
  const destination = result && optiConverterUrl(result);
  if (!destination) return;
  clickAttempted = true;
  clearTimeout(noResultTimer);
  report("result-clicked");
  result.target = "_self";
  result.click();
  setTimeout(() => {
    if (location.hostname === "www.google.com" || location.hostname === "google.com") {
      location.assign(destination);
    }
  }, 1500);
}

openFirstOptiConverterResult();
const observer = new MutationObserver(openFirstOptiConverterResult);
observer.observe(document.documentElement, { childList: true, subtree: true });
const resultPoll = setInterval(() => {
  if (clickAttempted) {
    clearInterval(resultPoll);
    return;
  }
  openFirstOptiConverterResult();
}, 1000);
noResultTimer = setTimeout(() => {
  if (!clickAttempted && !hasCaptcha()) report("no-result");
}, 30000);
