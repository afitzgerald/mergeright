// The "Reduce transparency" preference. It lives in localStorage, which every window shares
// (same origin), so no engine change is needed. ui/public/chrome-pref-boot.js applies it before
// first paint and on the `storage` event; keep the key in sync with that file.
const key = "mergeright.solidChrome";

export function solidChrome() {
  try { return localStorage.getItem(key) === "1"; }
  catch { return false; }
}

export function setSolidChrome(on) {
  try { on ? localStorage.setItem(key, "1") : localStorage.removeItem(key); }
  catch { /* Storage can be unavailable; the change still applies to this window. */ }
  if (typeof document !== "undefined") {
    if (on) document.documentElement.dataset.chrome = "solid";
    else delete document.documentElement.dataset.chrome;
  }
}
