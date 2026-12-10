import { expect, test } from "@playwright/test";

const origin = "http://windows.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
// A settings picker (draws its own glyph), a ticket menu (an invisible select over its pill) and the commit picker.
const fixture = `
<meta charset="utf-8">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/ticket.css">
<link rel="stylesheet" href="/settings.css">
<style>body { margin: 0; padding: 16px; } .settings-row, .ticket-panel, .file-commit-picker { display: flex; margin-bottom: 16px; }</style>
<div id="app"></div>
<div class="ticket-panel"><span class="ticket-menu"><span class="ticket-pill">Todo</span>
  <select aria-label="Status"><option value="todo" selected>Todo</option><option value="doing">In progress</option></select></span></div>
<label class="file-commit-picker"><select aria-label="Commit">
  <option value="" selected>All commits</option><option value="a1">Add the cache</option><option value="b2">Fix eviction</option>
</select></label>
<script type="module">
  import { createApp, h, reactive } from "/vue-shim.js";
  import SettingsPicker from "/components/SettingsPicker.vue";
  import { mac, windows } from "/platform.js";
  // app.js and settings-window.js set these classes the same way.
  document.body.classList.add("desktop");
  document.body.classList.toggle("mac", mac);
  document.body.classList.toggle("windows", windows);
  const prefs = reactive({ theme: "system" });
  const values = [["system", "Match System"], ["light", "Light"], ["dark", "Dark"]];
  createApp({ render: () => h(SettingsPicker, { title: "Appearance", name: "theme", values, prefs }) }).mount("#app");
  window.ready = true;
</script>`;

const windowsAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";
const macAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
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

test.describe("Mac", () => {
  test.use({ userAgent: macAgent });
  // WebKit 27 supports base-select too; the Mac still keeps its native menu.
  test("a Mac select keeps the native menu", async ({ page }) => {
    await open(page, "light");
    expect(await page.getByRole("combobox", { name: "Commit" }).evaluate(s => getComputedStyle(s).appearance)).not.toBe("base-select");
  });
});

test.describe("Windows", () => {
  test.use({ userAgent: windowsAgent });
  test.skip(({ browserName }) => browserName !== "chromium", "WebView2 is Chromium");
  for (const colorScheme of ["light", "dark"]) test(`a Windows select opens the glass popover, not Chromium's square popup (${colorScheme})`, async ({ page }) => {
    await open(page, colorScheme);
    for (const [name, pick, value, icon] of [["Commit", "Fix eviction", "b2", true], ["Appearance", "Dark", "dark", false], ["Status", "In progress", "doing", false]]) {
      const select = page.getByRole("combobox", { name });
      await select.click();
      expect(await select.evaluate(s => s.matches(":open") && getComputedStyle(s).appearance === "base-select")).toBe(true);
      const popup = await select.evaluate(s => {
        const { borderTopLeftRadius, boxShadow, backdropFilter } = getComputedStyle(s, "::picker(select)");
        return { borderTopLeftRadius, shadow: boxShadow !== "none", blur: backdropFilter !== "none" };
      });
      expect(popup).toEqual({ borderTopLeftRadius: "10px", shadow: true, blur: true });
      // Only selects without an indicator of their own show the picker icon: never two arrows.
      expect(await select.evaluate(s => getComputedStyle(s, "::picker-icon").display !== "none")).toBe(icon);
      if (process.env.SELECT_SHOTS && name === "Commit") {
        await select.locator("option", { hasText: "Add the cache" }).hover();
        await page.screenshot({ path: `${process.env.SELECT_SHOTS}/select-${colorScheme}.png` });
      }
      await select.locator("option", { hasText: pick }).click();
      await expect(select).toHaveValue(value);
      expect(await select.evaluate(s => s.matches(":open"))).toBe(false);
    }
  });
});
