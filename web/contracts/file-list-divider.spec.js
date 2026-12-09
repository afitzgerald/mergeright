import { expect, test } from "@playwright/test";

const origin = "http://files.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
const fixture = `
<style>
  body { margin: 0; }
  #detail { display: flex; height: 100vh; }
  .files { position: relative; flex: none; width: var(--file-list-width); }
  [data-pane-resize] { position: absolute; top: 0; right: -4px; width: 8px; height: 100%; }
</style>
<div id="detail"><div class="files"><div data-pane-resize="files" role="separator" tabindex="0" aria-label="File list width"></div></div></div>
<script type="module">
  import { installFileListResizing } from "/pane-resize.js";
  import { loadControls } from "/controls.js";
  // saveWidth waits on window.gate (when set) and throws for window.refuse.
  Object.assign(window, { stored: window.stored, writes: [], errors: [] });
  window.sync = installFileListResizing(document.getElementById("detail"), {
    getWidth: () => window.stored,
    async saveWidth(width) {
      window.writes.push(width);
      await window.gate?.[width];
      if (width === window.refuse) throw new Error("Disk is full.");
      window.stored = width;
    },
    reportError: error => window.errors.push(String(error.message)),
    loadControls,
  });
  await loadControls();
  window.sync();
  window.ready = true;
</script>`;

async function open(page, stored) {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.addInitScript(value => { window.stored = value; }, stored);
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: fixture });
    if (path === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.fulfill({ response: await route.fetch({ maxRetries: 5, url: dev + path + new URL(route.request().url()).search }) });
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.ready);
}

const width = page => page.evaluate(() => document.getElementById("detail").style.getPropertyValue("--file-list-width"));
const writes = page => page.evaluate(() => window.writes);
const send = (page, type, clientX) => page.evaluate(([type, clientX]) => {
  const handle = document.querySelector('[data-pane-resize="files"]');
  handle.setPointerCapture = () => {};
  handle.dispatchEvent(new PointerEvent(type, { pointerId: 7, isPrimary: true, button: 0, clientX }));
}, [type, clientX]);

test("the file divider shows a live width and saves only after a finished drag", async ({ page }) => {
  await open(page, undefined);
  const divider = page.getByRole("separator", { name: "File list width" });
  expect(await width(page)).toBe("360px");
  await expect(divider).toHaveAttribute("aria-valuemin", "128");
  await expect(divider).toHaveAttribute("aria-valuemax", "600");

  await send(page, "pointerdown", 0);
  await send(page, "pointermove", 84);
  expect(await width(page)).toBe("444px");
  await expect(divider).toHaveAttribute("aria-valuetext", "444 points");
  await expect(page.locator("body")).toHaveClass(/pane-resizing/);
  expect(await writes(page)).toEqual([]);
  await send(page, "pointerup", 84);
  await expect.poll(() => writes(page)).toEqual([444]);
  expect(await width(page)).toBe("444px");
  await expect(page.locator("body")).not.toHaveClass(/pane-resizing/);

  // A press without movement saves nothing; a cancelled drag puts back the saved width.
  await send(page, "pointerdown", 0);
  await send(page, "pointerup", 0);
  await send(page, "pointerdown", 0);
  await send(page, "pointermove", -500);
  expect(await width(page)).toBe("128px");
  await send(page, "pointercancel", -500);
  expect(await width(page)).toBe("444px");
  expect(await writes(page)).toEqual([444]);

  // Enter resets to the default width and saves it.
  await divider.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => writes(page)).toEqual([444, 360]);
});

test("keys step 20 points, saves run in order and a failed save puts back the width", async ({ page }) => {
  await open(page, 570);
  await page.evaluate(() => {
    const first = Promise.withResolvers();
    window.release = first.resolve;
    window.gate = { 590: first.promise };
    window.refuse = 580;
  });
  await page.getByRole("separator", { name: "File list width" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  expect(await width(page)).toBe("600px");
  expect(await writes(page)).toEqual([590]);
  await page.evaluate(() => window.release());
  await expect.poll(() => writes(page)).toEqual([590, 600]);
  expect(await width(page)).toBe("600px");

  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => page.evaluate(() => window.errors)).toEqual(["Disk is full."]);
  expect(await writes(page)).toEqual([590, 600, 580]);
  expect(await width(page)).toBe("600px");
});
