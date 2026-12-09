// Classic script for <head>, before the CSS: on iOS, chrome text and touch sizes follow the system
// text size (glass-controls Dynamic Type). iPadOS reports a Macintosh user agent; touch points tell it apart.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) {
  document.documentElement.dataset.chromeType = "dynamic";
}
