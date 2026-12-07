import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const origin = "http://labels.test";
const ui = new URL("../../ui/", import.meta.url);
const fixture = `
<link rel="stylesheet" href="/vendor/row-menu/tokens.css">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<button id="trigger" style="position:fixed;right:12px;bottom:12px">Manage labels</button>
<script type="module">
  import { createDetailLabelPicker } from "/pr-labels.js";
  const label = (id, name, applied = false) => ({ id, name, applied, color: "0e8a16" });
  const params = new URLSearchParams(location.search);
  const mobile = params.has("mobile");
  document.body.classList.toggle("mobile", mobile);
  const native = params.has("nativeFallback");
  const scenario = params.get("scenario");
  if (native) window.__TAURI__ = {
    core: { invoke: async () => { throw new Error("Window unavailable"); } },
    event: { listen: async () => {} },
  };
  let labels = scenario === "partial" ? [] : [label("10", "Priority 10"), label("2", "Priority 2", true)];
  const writes = window.writes = [];
  const refreshes = window.refreshes = [];
  const trigger = document.querySelector("#trigger");
  let unavailable = false;
  window.picker = createDetailLabelPicker({
    mobile, native, trigger: () => trigger, selected: () => "pr",
    refresh: async id => refreshes.push(id),
    engine: async (_, { kind, id, labelId, applied, name }) => {
      if (id === "current") return [label("current", "Current PR label")];
      if (scenario === "read" || (scenario === "write" && kind === "setLabel")) {
        return new Promise(resolve => { window.finish = () => resolve([label("old", "Old PR label")]); });
      }
      if (kind === "labelChoices") {
        if (unavailable) throw new Error("Cannot read labels.");
        return labels;
      }
      writes.push({ kind, labelId, applied, name });
      if (kind === "setLabel") {
        labels = labels.map(choice => choice.id === labelId ? { ...choice, applied } : choice);
        if (scenario === "ambiguous") {
          unavailable = true;
          window.reconnect = () => { unavailable = false; };
          throw new Error("Connection lost after updating labels.");
        }
      } else {
        labels = [...labels, label("new", name, scenario !== "partial")];
        if (scenario === "partial") throw new Error("Applying the label failed.");
      }
      return labels;
    },
  });
  trigger.onclick = () => window.picker.open("pr");
</script>`;

async function open(page, query = "") {
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: fixture });
    if (path === "/favicon.ico") return route.fulfill({ status: 204 });
    const file = new URL(path.slice(1), ui);
    return route.fulfill({ body: await readFile(file), contentType: path.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  await page.goto(origin + query);
  await page.waitForFunction(() => window.picker);
  await page.getByRole("button", { name: "Manage labels" }).click();
  return page.getByRole("dialog", { name: "PR labels" });
}

test("native fallback positions the picker, filters and edits labels, and returns keyboard focus", async ({ page }) => {
  const dialog = await open(page, "?nativeFallback");
  const search = dialog.getByRole("searchbox");
  await expect(search).toBeFocused();
  expect((await dialog.boundingBox()).y).toBeLessThan((await page.locator("#trigger").boundingBox()).y);
  await expect(dialog.locator(".pr-label-option")).toHaveText(["Priority 2", "Priority 10"]);
  await search.fill("  pRiOrItY 2  ");
  const label = dialog.getByRole("button", { name: "Priority 2" });
  await expect(label).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.locator(".pr-label-option")).toHaveCount(1);
  await expect(dialog.locator("[data-label-create]")).toHaveCount(0);
  await label.press("Enter");
  await expect(label).toHaveAttribute("aria-pressed", "false");
  await search.fill(" Needs QA ");
  await dialog.getByRole("button", { name: "Create and apply “Needs QA”" }).click();
  await expect(dialog.getByRole("button", { name: "Needs QA" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => ({ writes, refreshes }))).toEqual({
    writes: [{ kind: "setLabel", labelId: "2", applied: false }, { kind: "createAndApplyLabel", name: "Needs QA" }],
    refreshes: ["pr", "pr"],
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#trigger")).toBeFocused();
});

test("a partial creation recovers the label and allows retrying without recreating it", async ({ page }) => {
  const dialog = await open(page, "?scenario=partial");
  await expect(dialog.getByText("This repository has no labels.")).toBeVisible();
  await dialog.getByRole("searchbox").fill("Needs QA");
  await dialog.getByRole("button", { name: "Create and apply “Needs QA”" }).click();
  await expect(dialog.getByText("Select it to retry applying it.", { exact: false })).toBeVisible();
  const existing = dialog.getByRole("button", { name: "Needs QA" });
  await expect(existing).toHaveAttribute("aria-pressed", "false");
  await existing.click();
  await expect(existing).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => refreshes)).toEqual(["pr", "pr"]);
});

test("Reload labels verifies an ambiguous write when the first readback fails", async ({ page }) => {
  const dialog = await open(page, "?scenario=ambiguous");
  const label = dialog.getByRole("button", { name: "Priority 10" });
  await label.click();
  await expect(dialog.getByText("Connection lost after updating labels.", { exact: false })).toBeVisible();
  await expect(label).toBeHidden();
  await page.evaluate(() => window.reconnect());
  await dialog.getByRole("button", { name: "Reload labels" }).click();
  await expect(label).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => refreshes)).toEqual(["pr", "pr"]);
});

for (const scenario of ["read", "write"]) {
  test(`a stale label ${scenario} leaves the next PR’s picker intact`, async ({ page }) => {
    const dialog = await open(page, `?scenario=${scenario}`);
    if (scenario === "write") await dialog.getByRole("button", { name: "Priority 2" }).click();
    await page.waitForFunction(() => window.finish);
    await page.evaluate(async () => {
      window.picker.close();
      await window.picker.open("current");
      window.finish();
    });
    if (scenario === "write") await expect.poll(() => page.evaluate(() => refreshes)).toEqual(["pr"]);
    await expect(dialog.getByRole("button", { name: "Current PR label" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Old PR label" })).toBeHidden();
  });
}

test("phone detents respond to keyboard and drag, and dismiss without focusing search", async ({ page }) => {
  const dialog = await open(page, "?mobile");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("searchbox")).not.toBeFocused();
  const detent = dialog.locator(".pr-label-detent");
  await detent.press("Enter");
  await expect(detent).toHaveAttribute("aria-expanded", "true");
  for (const expected of ["false", null]) {
    const box = await detent.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 55);
    await page.mouse.up();
    if (expected) await expect(detent).toHaveAttribute("aria-expanded", expected);
    else await expect(dialog).toBeHidden();
  }
  await expect(page.locator("#trigger")).toBeFocused();
});
