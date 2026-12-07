// Applies the "Reduce transparency" preference (see ../chrome-pref.js) before first paint,
// and again when another window changes it. A classic script, so the page waits for it.
(() => {
  const key = "mergeright.solidChrome";
  const apply = () => {
    let on = false;
    try { on = localStorage.getItem(key) === "1"; } catch { /* Storage can be unavailable. */ }
    if (on) document.documentElement.dataset.chrome = "solid";
    else delete document.documentElement.dataset.chrome;
  };
  apply();
  addEventListener("storage", (event) => { if (event.key === key || event.key === null) apply(); });
})();
