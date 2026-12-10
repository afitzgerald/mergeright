import { expect, test } from "@playwright/test";

const origin = "http://select.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
// A settings picker (draws its own glyph), a ticket menu (an invisible select over its text) and the commit picker.
const fixture = `
<meta charset="utf-8">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/ticket.css">
<link rel="stylesheet" href="/settings.css">
<style>body { margin: 0; padding: 16px; } .settings-row, .ticket-panel, .file-commit-picker { display: flex; margin-bottom: 16px; }</style>
<div id="app"></div>
<div class="review-block ticket-panel"><span class="ticket-menu"><span class="ticket-pill">Todo</span>
  <select aria-label="Status"><option value="todo" selected>Todo</option><option value="doing">In progress</option></select></span></div>
<label class="file-commit-picker"><select aria-label="Commit">
  <option value="" selected>All commits</option><option value="a1">Add the cache</option><option value="b2">Fix eviction</option>
</select></label>
<script type="module">
  import { createApp, h, reactive } from "/vue-shim.js";
  import SettingsPicker from "/components/SettingsPicker.vue";
  import { desktop } from "/platform.js";
  // app.js sets these classes the same way.
  document.body.classList.toggle("desktop", desktop);
  document.body.classList.toggle("mobile", !desktop);
  document.body.classList.toggle("glass-selects", desktop);
  const prefs = reactive({ theme: "system" });
  const values = [["system", "Match System"], ["light", "Light"], ["dark", "Dark"]];
  createApp({ render: () => h(SettingsPicker, { title: "Appearance", name: "theme", values, prefs }) }).mount("#app");
  window.ready = true;
</script>`;

test.use({ viewport: { width: 520, height: 420 } });

async function open(page, colorScheme) {
  await page.emulateMedia({ colorScheme });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture });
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

// Chromium 135+ (WebView2) and WebKit 27 both have base-select, so both engines open the popover.
for (const colorScheme of ["light", "dark"]) test(`a desktop select opens the glass popover (${colorScheme})`, async ({ page, browserName }) => {
  await open(page, colorScheme);
  // [name, option to pick, its value, draws the glass-controls chevron]
  for (const [name, pick, value, chevron] of [["Commit", "Fix eviction", "b2", true], ["Appearance", "Dark", "dark", false], ["Status", "In progress", "doing", false]]) {
    const select = page.getByRole("combobox", { name });
    await select.click();
    expect(await select.evaluate(s => s.matches(":open") && getComputedStyle(s).appearance === "base-select")).toBe(true);
    const popup = await select.evaluate(s => {
      const { borderTopLeftRadius, boxShadow, backdropFilter } = getComputedStyle(s, "::picker(select)");
      return { borderTopLeftRadius, shadow: boxShadow !== "none", blur: backdropFilter !== "none" };
    });
    expect(popup).toEqual({ borderTopLeftRadius: "10px", shadow: true, blur: true });
    // Rows show the popover fill: settings.css's option colours are only for the old popup.
    expect(await select.locator("option", { hasText: pick }).evaluate(o => getComputedStyle(o).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    // Never two arrows: the picker icon is hidden, and selects with their own indicator draw no chevron.
    expect(await select.evaluate(s => getComputedStyle(s, "::picker-icon").display)).toBe("none");
    expect(await select.evaluate(s => getComputedStyle(s).backgroundImage.startsWith("url("))).toBe(chevron);
    if (process.env.SELECT_SHOTS && name === "Commit") {
      await select.locator("option", { hasText: "Add the cache" }).hover();
      await page.screenshot({ path: `${process.env.SELECT_SHOTS}/select-${browserName}-${colorScheme}.png` });
    }
    await select.locator("option", { hasText: pick }).click();
    await expect(select).toHaveValue(value);
    expect(await select.evaluate(s => s.matches(":open"))).toBe(false);
  }
});

test.describe("phone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });
  test("a phone select keeps the native popup", async ({ page }) => {
    await open(page, "light");
    expect(await page.getByRole("combobox", { name: "Commit" }).evaluate(s => getComputedStyle(s).appearance)).not.toBe("base-select");
  });
});
