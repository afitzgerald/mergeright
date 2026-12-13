// The user agent selects the app's platform branch. Each Playwright project supplies an engine.
function profile(agent, width, phone = false) {
  return { userAgent: `Mozilla/5.0 (${agent})`, viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone };
}

export const platforms = {
  Mac: profile("Macintosh", 1024),
  Windows: profile("Windows NT 10.0", 960),
  Ubuntu: profile("X11; Linux x86_64", 900),
  iPhone: profile("iPhone", 390, true),
  Android: profile("Linux; Android", 412, true),
};
