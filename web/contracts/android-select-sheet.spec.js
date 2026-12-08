import { expect, test } from "@playwright/test";

const origin = "http://android.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
// App.vue mounts SelectSheet on Android; app.js installs the Back bridge MainActivity calls.
const fixture = `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/settings.css">
<style>body { margin: 0; padding: 16px; } .settings-row { margin-bottom: 16px; }</style>
<div id="app"></div>
<label>Compare <select id="grouped">
  <optgroup label="Commits"><option value="a">Add the cache</option><option value="b" selected>Fix eviction</option></optgroup>
  <optgroup label="Branches"><option value="main">main</option><option value="old" disabled>old-release</option></optgroup>
</select></label>
<dialog id="busy" aria-label="Busy"><p>Saving</p></dialog>
<script type="module">
  import { createApp, h, reactive } from "/vue-shim.js";
  import SelectSheet from "/components/SelectSheet.vue";
  import SettingsPicker from "/components/SettingsPicker.vue";
  import { loadControls } from "/controls.js";
  document.body.className = "mobile";
  const prefs = reactive({ theme: "system" });
  const values = [["system", "Match System"], ["light", "Light"], ["dark", "Dark"]];
  createApp({ render: () => [h(SettingsPicker, { title: "Appearance", name: "theme", values, prefs }), h(SelectSheet)] }).mount("#app");
  window.events = [];
  for (const type of ["input", "change"]) document.addEventListener(type, event => window.events.push([type, event.target.value]));
  document.querySelector("#busy").addEventListener("cancel", event => event.preventDefault());
  (await loadControls()).installAndroidBack("mergerightAndroidBack");
  window.ready = true;
</script>`;

test.use({ viewport: { width: 412, height: 860 } });

async function open(page) {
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

test("a select opens MergeRight's sheet, and a pick updates the select like the native popup", async ({ page }, info) => {
  await open(page);
  await page.getByRole("combobox", { name: "Appearance" }).click();
  const sheet = page.getByRole("dialog", { name: "Appearance" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button")).toHaveText(["Match System", "Light", "Dark"]);
  await expect(sheet.getByRole("button", { name: "Match System" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet).toBeFocused();
  // It sits at the bottom of the screen.
  const box = await sheet.boundingBox();
  expect(Math.round(box.y + box.height)).toBe(860);
  if (process.env.ANDROID_SELECT_SHOT && info.project.name === "chromium") {
    await page.screenshot({ path: `${process.env.ANDROID_SELECT_SHOT}-light.png` });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${process.env.ANDROID_SELECT_SHOT}-dark.png` });
    await page.emulateMedia({ colorScheme: "light" });
  }
  await sheet.getByRole("button", { name: "Dark" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Appearance" })).toHaveValue("dark");
  expect(await page.evaluate(() => window.events)).toEqual([["input", "dark"], ["change", "dark"]]);
});

test("option groups get headers, and disabled choices cannot be picked", async ({ page }, info) => {
  await open(page);
  await page.getByRole("combobox", { name: "Compare" }).click();
  const sheet = page.getByRole("dialog", { name: "Compare" });
  await expect(sheet.locator("h3")).toHaveText(["Commits", "Branches"]);
  await expect(sheet.getByRole("button", { name: "Fix eviction" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("button", { name: "old-release" })).toBeDisabled();
  if (process.env.ANDROID_SELECT_SHOT && info.project.name === "chromium") {
    await page.screenshot({ path: `${process.env.ANDROID_SELECT_SHOT}-groups.png` });
  }
  // A tap on the dimmed backdrop dismisses it without a change.
  await page.mouse.click(200, 10);
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Compare" })).toHaveValue("b");
  expect(await page.evaluate(() => window.events)).toEqual([]);
});

test("Android Back closes the select sheet, keeps a sheet that refuses cancel, and reports when nothing is open", async ({ page }) => {
  await open(page);
  const back = () => page.evaluate(() => window.mergerightAndroidBack());
  expect(await back()).toBe(false);
  await page.getByRole("combobox", { name: "Appearance" }).click();
  const sheet = page.getByRole("dialog", { name: "Appearance" });
  await expect(sheet).toBeVisible();
  expect(await back()).toBe(true);
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Appearance" })).toHaveValue("system");
  // A sheet busy saving cancels "cancel" (like Settings during sign-in); Back is used up and it stays.
  await page.evaluate(() => document.querySelector("#busy").showModal());
  expect(await back()).toBe(true);
  await expect(page.getByRole("dialog", { name: "Busy" })).toBeVisible();
});
