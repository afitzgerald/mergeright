import { expect, test } from "@playwright/test";

const origin = "http://transparency.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

// WebKit has no prefers-reduced-transparency, so on the Mac and iPhone src-tauri/src/reduce_transparency.m
// sets <html data-transparency="reduce">. It makes the chrome solid over a lighter saved level, leaves that
// level as it is, and Settings says so under the Transparency picker.
const fixture = component => `
<meta charset="utf-8">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/settings.css">
<div id="app"></div>
<script type="module">
  import { createApp, h, reactive } from "/vue-shim.js";
  import Pane from "/components/${component}.vue";
  document.documentElement.dataset.chrome = "tinted";
  const ctx = reactive({ pane: "general", chromeLevel: "tinted", replaceLinear: false,
    state: { accounts: [], preferences: { appearance: "system", compactSidebar: false, diffFontSize: 12 }, notificationStatus: "authorized" } });
  createApp({ render: () => h(Pane, { ctx }) }).mount("#app");
  window.ready = true;
</script>`;

async function open(page, component) {
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture(component) });
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    if (url.pathname === "/vue-shim.js") {
      const source = await (await route.fetch({ maxRetries: 5, url: dev + "/detail-store.js" })).text();
      const vue = source.match(/import \{ shallowReactive \} from "([^"]+)"/)[1];
      return route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(vue)};` });
    }
    return route.fulfill({ response: await route.fetch({ maxRetries: 5, url: dev + url.pathname + url.search }) });
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.ready);
}

for (const [platform, component, note] of [
  ["Mac", "SettingsDesktopPane", "Transparency is solid while the system reduces transparency."],
  ["iPhone", "SettingsMobile", "Solid while the system reduces transparency."],
]) test.describe(platform, () => {
  if (platform === "iPhone") test.use({ userAgent: iphone, viewport: { width: 390, height: 844 } });

  test("the system setting makes the chrome solid and keeps the saved Transparency level", async ({ page, browserName }) => {
    // Chromium reads the host's own setting through the media query; start from glass so only the attribute
    // turns the chrome solid. WebKit has no such media feature.
    if (browserName === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] });
    }
    await open(page, component);
    const chrome = () => page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { mix: style.getPropertyValue("--chrome-mix").trim(), filter: style.getPropertyValue("--chrome-nofilter").trim(), level: document.documentElement.dataset.chrome };
    });
    const picker = page.getByRole("combobox", { name: "Transparency" });
    const before = await chrome();
    expect(before.mix).not.toBe("100%");
    await expect(page.getByText(note)).toHaveCount(0);

    await page.evaluate(() => { document.documentElement.dataset.transparency = "reduce"; });
    expect(await chrome()).toEqual({ mix: "100%", filter: "none", level: "tinted" });
    await expect(page.getByText(note)).toBeVisible();
    await expect(picker).toHaveValue("tinted");
    if (process.env.TRANSPARENCY_SHOTS) await page.screenshot({ path: `${process.env.TRANSPARENCY_SHOTS}/${platform}-${browserName}.png` });

    await page.evaluate(() => { delete document.documentElement.dataset.transparency; });
    await expect(page.getByText(note)).toHaveCount(0);
    expect(await chrome()).toEqual(before);
  });
});

// Chromium (WebView2, Android WebView) reports the system setting itself, so the note follows the media query.
test("Chromium: the media query alone shows the note", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit has no prefers-reduced-transparency");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] });
  await open(page, "SettingsMobile");
  const note = page.getByText("Solid while the system reduces transparency.");
  await expect(note).toHaveCount(0);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  await expect(note).toBeVisible();
});
