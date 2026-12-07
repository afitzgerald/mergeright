// iPadOS reports a Macintosh user agent; touch points tell it apart from a Mac.
export const mac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
export const desktop = mac || !/iPhone|iPad|iPod|Macintosh|Android/.test(navigator.userAgent);
