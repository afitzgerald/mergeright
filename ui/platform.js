// iPadOS reports a Macintosh user agent; touch points tell it apart from a Mac.
export const mac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
export const desktop = mac || !/iPhone|iPad|iPod|Macintosh|Android/.test(navigator.userAgent);
export const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && !mac);
// WebKit on Mac and iOS draws a native switch for <input type="checkbox" switch>. Elsewhere app CSS draws one.
export const nativeSwitch = mac || ios ? "" : undefined;
// WebView2 on Windows: the only desktop shell that draws a select as Chromium's unthemed popup.
export const windows = /Windows/.test(navigator.userAgent);
