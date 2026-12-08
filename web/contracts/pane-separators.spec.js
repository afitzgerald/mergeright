import { expect, test } from "@playwright/test";

const origin = "http://panes.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
const fixture = `
<style>
  body { margin: 0; display: flex; height: 100vh; }
  .pane { position: relative; flex: none; }
  .sidebar { width: clamp(200px, var(--sidebar-width-choice, 240px), 320px); }
  .list { width: max(320px, var(--list-width-choice, 360px)); }
  .compact .list { width: max(320px, var(--compact-list-width-choice, 330px)); }
  [data-pane-resize] { position: absolute; z-index: 1; top: 0; right: -4px; width: 8px; height: 100%; }
</style>
<div class="pane sidebar"><div data-pane-resize="sidebar" role="separator" tabindex="0" aria-label="Resize sidebar"></div></div>
<div class="pane list"><div data-pane-resize="list" role="separator" tabindex="0" aria-label="Resize list"></div></div>
<main></main>
<script type="module">
  import { installPaneResizing } from "/pane-separators.js";
  window.sync = installPaneResizing(document.body);
</script>`;

async function open(page) {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: fixture });
    if (path === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.fulfill({ response: await route.fetch({ maxRetries: 5, url: dev + path + new URL(route.request().url()).search }) });
  });

  await page.goto(origin);
  await page.waitForFunction(() => window.sync);
}

const choice = (page, name) => page.evaluate(name => document.body.style.getPropertyValue(name), name);

test("the sidebar divider drags, steps, resets and keeps the list's bounds current", async ({ page }) => {
  await open(page);
  const sidebar = page.getByRole("separator", { name: "Resize sidebar" });
  const list = page.getByRole("separator", { name: "Resize list" });
  await expect(sidebar).toHaveAttribute("aria-valuenow", "240");
  await expect(sidebar).toHaveAttribute("aria-valuemin", "200");
  await expect(sidebar).toHaveAttribute("aria-valuemax", "320");
  // The list may take what the sidebar leaves, minus 140 for the detail.
  await expect(list).toHaveAttribute("aria-valuemax", String(1200 - 240 - 140));

  const box = await sidebar.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 100);
  await page.mouse.down();
  await expect(page.locator("body")).toHaveClass(/pane-resizing/);
  await page.mouse.move(box.x + 44, box.y + 100);
  await page.mouse.up();
  await expect(page.locator("body")).not.toHaveClass(/pane-resizing/);
  expect(await choice(page, "--sidebar-width-choice")).toBe("280px");
  await expect(list).toHaveAttribute("aria-valuemax", String(1200 - 280 - 140));
  // The press focuses the handle, so the arrows resize straight after a drag. Both engines call
  // that focus :focus-visible, so data-pointer hides the highlight until a key brings it back.
  await expect(sidebar).toBeFocused();
  await expect(sidebar).toHaveAttribute("data-pointer", "");

  await page.keyboard.press("ArrowLeft");
  expect(await choice(page, "--sidebar-width-choice")).toBe("270px");
  await expect(sidebar).not.toHaveAttribute("data-pointer");
  await page.keyboard.press("Shift+ArrowRight");
  expect(await choice(page, "--sidebar-width-choice")).toBe("310px");
  await expect(list).toHaveAttribute("aria-valuemax", String(1200 - 310 - 140));
  await page.keyboard.press("Enter");
  expect(await choice(page, "--sidebar-width-choice")).toBe("");
  await expect(sidebar).toHaveAttribute("aria-valuenow", "240");
});

test("a cancelled drag puts back the choice it started with, and compact mode has its own list width", async ({ page }) => {
  await open(page);
  const list = page.getByRole("separator", { name: "Resize list" });
  await list.focus();
  await page.keyboard.press("ArrowRight");
  expect(await choice(page, "--list-width-choice")).toBe("370px");

  // A pointercancel (the system took the touch) can't come from the mouse, so drive it with events.
  await page.evaluate(() => {
    const handle = document.querySelector('[data-pane-resize="list"]');
    handle.setPointerCapture = () => {};
    const send = (type, clientX) => handle.dispatchEvent(new PointerEvent(type, { pointerId: 7, isPrimary: true, button: 0, clientX }));
    send("pointerdown", 610);
    send("pointermove", 700);
  });
  expect(await choice(page, "--list-width-choice")).toBe("460px");
  await page.evaluate(() => document.querySelector('[data-pane-resize="list"]')
    .dispatchEvent(new PointerEvent("pointercancel", { pointerId: 7, isPrimary: true })));
  expect(await choice(page, "--list-width-choice")).toBe("370px");
  await expect(page.locator("body")).not.toHaveClass(/pane-resizing/);

  await page.evaluate(() => { document.body.classList.add("compact"); window.sync(); });
  await list.dblclick();
  expect(await choice(page, "--list-width-choice")).toBe("370px");
  await page.keyboard.press("Home");
  expect(await choice(page, "--compact-list-width-choice")).toBe("320px");
});
