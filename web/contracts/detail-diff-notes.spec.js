import { expect, test } from "@playwright/test";

// The diff stream mounts Vue into the items that hold interactive UI: threads, the inline composer
// and the context gaps (ui/diff-mount.js). These run the real stream in a browser.
const origin = "http://detail.test";
const dev = process.env.CONTRACT_ORIGIN;
const fixture = `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 640px; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  document.body.className = new URLSearchParams(location.search).get("platform") ?? "desktop";
  createApp(DetailPane).mount("#app");
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Cache the review queue", author: "ada",
    updated: Math.floor(Date.now() / 1000) - 7200, headRef: "ada/cache", baseRef: "main", state: "open", tier: 4,
    bucket: "needsMyReview", updatedSha: "abc123", changedFiles: 2, additions: 2004, deletions: 2, viewerCanReview: true };
  // app.js: 300 lines, changed at 101 and 201, so two hunks leave gaps to expand.
  const lines = Array.from({ length: 300 }, (_, index) => "line " + (index + 1));
  const hunk = at => "@@ -" + (at - 1) + ",3 +" + (at - 1) + ",3 @@\\n line " + (at - 1) + "\\n-line " + at + "\\n+LINE " + at + "\\n line " + (at + 1);
  const app = { path: "app.js", status: "modified", additions: 2, deletions: 2, patch: hunk(101) + "\\n" + hunk(201) };
  const text = lines.map((line, index) => index === 100 || index === 200 ? line.toUpperCase() : line).join("\\n");
  // Two added files of 1,000 lines: 2,000 rows to scroll past (a diff over 1,500 lines starts folded).
  const added = path => ({ path, status: "added", additions: 1000, deletions: 0,
    patch: "@@ -0,0 +1,1000 @@\\n" + Array.from({ length: 1000 }, (_, index) => "+const value" + index + " = " + index + ";").join("\\n") });
  const big = added("big1.js");
  const more = added("big2.js");
  window.writes = [];
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action, payload) {
      if (action === "detail") return { pr, files: [app, big, more], commits: [], bookmarks: [], body: "Body",
        preferences: { firstDetailTab: "files" },
        threads: [{ id: "t1", resolved: false, path: "app.js", line: 101, side: "RIGHT", comments: [{ author: "dana", body: "Why **cache** here?" }] },
          { id: "t2", resolved: true, path: "app.js", line: 201, side: "RIGHT", comments: [{ author: "ada-login", authorName: "Ada Lovelace", body: "Fixed" }] }] };
      if (action === "fileText") return payload.path === "app.js" ? text : undefined;
      if (action === "write") { window.writes.push(payload); return true; }
      return null;
    },
  });
  window.view = view;
  window.opened = view.open("pr", pr);
</script>`;

async function open(page, platform = "desktop") {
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
  await page.goto(`${origin}/?platform=${platform}`);
  await page.evaluate(() => window.opened);
  if (platform === "desktop") await expect(page.locator(".diff-stream-item .file-heading").first()).toBeVisible();
  // The pane repaints once more after the first file opens (the context read); wait it out.
  await page.evaluate(() => new Promise(resolve => {
    let timer;
    const quiet = () => { clearTimeout(timer); timer = setTimeout(() => { observer.disconnect(); resolve(); }, 700); };
    const observer = new MutationObserver(quiet);
    observer.observe(document.querySelector("#detail"), { childList: true, subtree: true });
    quiet();
  }));
}

const scroller = page => page.locator(".diff-stream-scroll");
const scrollTo = (page, position) => scroller(page).evaluate((element, where) => {
  element.scrollTop = where === "end" ? element.scrollHeight : 0;
}, position);

test("a thread card inside a diff renders from Vue and its reply box keeps and sends the draft", async ({ page }) => {
  await open(page);
  const card = page.locator(".diff-slot article.diff-thread", { hasText: "Why cache here?" });
  await expect(card).toBeVisible();
  await expect(card.locator(".markdown strong")).toHaveText("cache");
  // Vue mounted it: the element carries a vnode, and the stream node holds a placeholder, not markup.
  expect(await card.evaluate(element => "__vnode" in element)).toBe(true);
  const reply = card.locator(".diff-thread-reply");
  const send = reply.locator('button[type="submit"]');
  await expect(send).toBeDisabled();
  await reply.locator("textarea").fill("Because the queue is hot");
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => window.view.state.replyDraft("t1").body)).toBe("Because the queue is hot");
  // The resolved thread draws folded, with the display name in its summary.
  await expect(page.locator(".diff-slot details.diff-thread .resolved-summary")).toHaveText("Resolved — Ada Lovelace: Fixed");
  await send.click();
  await expect.poll(() => page.evaluate(() => window.writes.find(write => write.kind === "reply"))).toMatchObject({ threadId: "t1", body: "Because the queue is hot" });
});

test("an inline comment survives scrolling its file away and back, and a repaint", async ({ page }) => {
  await open(page);
  await page.locator('[data-detail="inlineForm"][data-value="RIGHT:102"]').first().click({ force: true });
  const composer = page.locator(".mac-inline-composer textarea");
  await expect(composer).toBeFocused();
  await composer.fill("Needs a test");
  await expect(page.locator(".mac-inline-composer button.primary")).toBeEnabled();
  await composer.evaluate(field => field.blur());
  // Scroll past it: the stream drops the item and runs the Vue cleanup.
  await scrollTo(page, "end");
  await expect(page.locator('.diff-stream-item[data-stream-file="big2.js"] .diff-row').last()).toBeVisible();
  await expect(composer).toHaveCount(0);
  await scrollTo(page, "start");
  await expect(composer).toHaveValue("Needs a test");
  expect(await page.evaluate(() => window.view.state.inlineTarget.body)).toBe("Needs a test");
  // A repaint (the wrap option) rebuilds every item; the draft comes back from the state.
  await page.locator(".pull-diff-options summary").click();
  await page.locator('.pull-diff-options [data-detail="wrap"]').click();
  await expect(composer).toHaveValue("Needs a test");
  await page.locator(".mac-inline-composer button.primary").click();
  await expect(page.locator(".pending-line")).toContainText("Needs a test");
  await expect(composer).toHaveCount(0);
});

test("context expansion reveals the hidden lines through the Vue gap", async ({ page }) => {
  await open(page);
  const gap = page.locator('.diff-stream-item[data-stream-key*="gap"] .diff-context-gap button[data-detail="revealContext"]').first();
  await expect(gap).toBeEnabled();
  expect(await gap.evaluate(element => "__vnode" in element)).toBe(true);
  await expect(page.locator(".diff-code", { hasText: "line 50" })).toHaveCount(0);
  await page.locator('.diff-context-gap [data-detail="revealContext"][data-value="0:"]').first().click();
  await expect(page.locator(".diff-code", { hasText: "line 50" })).toHaveCount(1);
});

test("the phone's line sheet and threads draw from Vue", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, "mobile");
  await page.locator(".phone-files-link").click();
  await page.locator('[data-detail="file"][data-value="app.js"]').first().click();
  await expect(page.locator(".diff-slot article.diff-thread, .diff-slot details.diff-thread").first()).toBeVisible();
  await page.locator(".diff-row", { hasText: "line 102" }).locator(".diff-code").click();
  const sheet = page.locator("dialog.iphone-inline-sheet[open]");
  await expect(sheet).toBeVisible();
  await sheet.locator("textarea").fill("From the phone");
  await expect(sheet.locator('button[name="mode"][value="queue"]')).toBeEnabled();
  expect(await page.evaluate(() => window.view.state.inlineTarget.body)).toBe("From the phone");
});

// Opens the phone's line sheet on "line 102", fills it with a long note and selects a caret range.
async function openLineSheet(page) {
  await page.setViewportSize({ width: 390, height: 340 });
  await open(page, "mobile");
  await page.locator(".phone-files-link").click();
  await page.locator('[data-detail="file"][data-value="app.js"]').first().click();
  await page.locator(".diff-row", { hasText: "line 102" }).locator(".diff-code").click();
  const sheet = page.locator("dialog.iphone-inline-sheet[open]");
  const field = sheet.locator("textarea");
  await field.fill(Array.from({ length: 40 }, (_, index) => "note " + index).join("\n"));
  await expect(sheet).toHaveClass(/expanded/);
  await field.evaluate(element => element.setSelectionRange(7, 12));
  const scroll = await sheet.locator(".iphone-inline-scroll").evaluate(element => {
    element.scrollTop = 60;
    return element.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  // Marks the sheet so a test can tell when the repaint has replaced it with a reopened one.
  await sheet.evaluate(element => { window.oldSheet = element; });
  return { sheet, field, scroll };
}

// Waits for the pane to patch and reopen the sheet: the old element is gone, a new one is open.
const sheetReopened = page => page.waitForFunction(() => {
  const next = document.querySelector("dialog.iphone-inline-sheet[open]");
  return next && next !== window.oldSheet;
});

async function expectSheetRestored(page, { sheet, field, scroll }) {
  await expect(sheet).toHaveClass(/expanded/);
  await expect(field).toBeFocused();
  expect(await field.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([7, 12]);
  expect(await sheet.locator(".iphone-inline-scroll").evaluate(element => element.scrollTop)).toBe(scroll);
}

test("a repaint keeps the phone line sheet's detent, scroll and caret", async ({ page }) => {
  const opened = await openLineSheet(page);
  // A repaint (the font size) suspends the stream, which unmounts the sheet at once; the capture
  // taken first is what the reopened sheet restores.
  await page.evaluate(() => window.view.setDiffPreferences({ diffFontSize: 15 }));
  await sheetReopened(page);
  await expectSheetRestored(page, opened);
});

test("two repaints in one tick keep the phone line sheet's capture", async ({ page }) => {
  const opened = await openLineSheet(page);
  // The second repaint runs against an already-suspended pane, so only the first capture is real.
  await page.evaluate(() => {
    window.view.setDiffPreferences({ diffFontSize: 15 });
    window.view.setDiffPreferences({ diffFontSize: 16 });
  });
  await sheetReopened(page);
  await expectSheetRestored(page, opened);
});

test("the phone line sheet's handle switches the detent with a tap and a swipe", async ({ page }) => {
  const { sheet } = await openLineSheet(page);
  const handle = sheet.locator(".iphone-inline-handle");
  await handle.click();
  await expect(sheet).not.toHaveClass(/expanded/);
  await handle.click();
  await expect(sheet).toHaveClass(/expanded/);
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60);
  await page.mouse.up();
  await expect(sheet).not.toHaveClass(/expanded/);
});
