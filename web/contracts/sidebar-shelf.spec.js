import { expect, test } from "@playwright/test";

const origin = "http://sidebar-shelf.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;

// The desktop sidebar's rail and hover shelf, wired by ui/sidebar-shelf.js the way app.js does: the snapshot's
// compactSidebar sets data-compact, a resting mouse opens data-shelf (and body.shelf-open), and the hover setting,
// focus mode and expanding all close it. app.js calls sync() after each snapshot and focus-mode change.
const fixture = `
<meta charset="utf-8">
<link rel="stylesheet" href="/app.css">
<style>body { margin: 0 } main { display: grid; grid-template-columns: 52px 1fr; height: 300px }</style>
<main>
  <aside class="sidebar chrome-sidebar" aria-label="Sidebar">
    <button class="chrome-sidebar-item" aria-current="page"><span class="chrome-sidebar-label">Review</span></button>
  </aside>
  <div id="content">Content</div>
</main>
<script type="module">
  import { store } from "/store.js";
  import { bindSidebar } from "/sidebar-shelf.js";
  window.store = store;
  store.snapshot = { compactSidebar: true };
  window.bound = bindSidebar(document.querySelector("aside"));
  window.ready = true;
</script>`;

const aside = page => page.locator("aside");
const shelfOpen = page => page.evaluate(() => document.body.classList.contains("shelf-open"));
// Edit the snapshot or focus mode the way a refresh does, then sync like render().
const change = (page, edit) => page.evaluate(edit => { eval(edit); window.bound.sync(); }, edit);

test.beforeEach(async ({ page }) => {
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture });
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.fulfill({ response: await route.fetch({ maxRetries: 5, url: dev + url.pathname + url.search }) });
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.ready);
  // Park the pointer outside the sidebar so the first move into it is a real pointerenter.
  await page.mouse.move(600, 200);
});

test("collapsed, a mouse resting on the rail opens the shelf, and leaving closes it", async ({ page }) => {
  await expect(aside(page)).toHaveAttribute("data-compact", "");
  await page.mouse.move(26, 40);
  await expect(aside(page)).toHaveAttribute("data-shelf", "");
  expect(await shelfOpen(page)).toBe(true);
  await page.mouse.move(600, 200);
  await expect(aside(page)).not.toHaveAttribute("data-shelf", /.*/);
  expect(await shelfOpen(page)).toBe(false);
});

test("the hover setting, focus mode and expanding each close an open shelf and keep it shut", async ({ page }) => {
  const open = async () => {
    await page.mouse.move(600, 200);
    await page.mouse.move(26, 40);
    await expect(aside(page)).toHaveAttribute("data-shelf", "");
  };
  const shut = async () => {
    await expect(aside(page)).not.toHaveAttribute("data-shelf", /.*/);
    expect(await shelfOpen(page)).toBe(false);
    await page.mouse.move(600, 200);
    await page.mouse.move(26, 40);
    await page.waitForTimeout(400);
    await expect(aside(page)).not.toHaveAttribute("data-shelf", /.*/);
  };

  await open();
  await change(page, "store.snapshot = { ...store.snapshot, sidebarShelf: false }");
  await shut();
  await change(page, "store.snapshot = { ...store.snapshot, sidebarShelf: true }");

  await open();
  await change(page, "store.focusMode = true");
  await shut();
  await change(page, "store.focusMode = false");

  await open();
  await change(page, "store.snapshot = { ...store.snapshot, compactSidebar: false }");
  await expect(aside(page)).not.toHaveAttribute("data-compact", /.*/);
  await shut();
});

test("the hover delay comes from the snapshot on each hover", async ({ page }) => {
  await change(page, "store.snapshot = { ...store.snapshot, shelfDelayMs: 600 }");
  await page.mouse.move(26, 40);
  await page.waitForTimeout(250);
  await expect(aside(page)).not.toHaveAttribute("data-shelf", /.*/);
  await expect(aside(page)).toHaveAttribute("data-shelf", "");
});
