import { expect, test } from "@playwright/test";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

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
  const now = Math.floor(Date.now() / 1000);
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Cache the review queue between syncs",
    author: "ada", updated: now - 7200, headRef: "ada/queue-cache", baseRef: "main", state: "open", tier: 4,
    bucket: "needsMyReview", updatedSha: "abc123", changedFiles: 4, additions: 120, deletions: 34, viewerCanReview: true };
  const patch = "@@ -1,2 +1,2 @@\\n keep\\n-old\\n+new";
  const files = [
    { path: "src/queue.rs", status: "modified", additions: 40, deletions: 10, patch },
    { path: "src/cache/lru.rs", status: "added", additions: 70, deletions: 0, patch },
    { path: "docs/notes.md", status: "renamed", previousPath: "docs/old.md", additions: 5, deletions: 5, patch },
    { path: "README.md", status: "modified", additions: 5, deletions: 24, patch },
  ];
  // ?binary=1 puts a binary file with an outdated thread (and no file comment) first.
  const binary = new URLSearchParams(location.search).has("binary");
  if (binary) files.unshift({ path: "assets/data.bin", status: "modified", additions: 0, deletions: 0, binary: true });
  // ?image=1 puts an added image, which has no text changes, first.
  if (new URLSearchParams(location.search).has("image")) files.unshift({ path: "assets/logo.png", status: "added", additions: 0, deletions: 0, binary: true });
  const commits = [{ oid: "1111111aaaa", messageHeadline: "Add the cache" }, { oid: "2222222bbbb", messageHeadline: "Wire it in" }];
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action, payload) {
      if (action === "detail") return { pr, files, commits, bookmarks: ["README.md"], body: "Body",
        preferences: { firstDetailTab: "files" },
        threads: [{ id: "t1", resolved: false, path: "src/queue.rs", line: 1, comments: [{ author: "dana", body: "Why cache here?" }] },
          { id: "t2", resolved: false, path: "src/queue.rs", line: null, outdated: true, comments: [{ author: "dana", body: "Old line remark" }] },
          ...(binary ? [{ id: "t3", resolved: false, path: "assets/data.bin", line: null, outdated: true, comments: [{ author: "dana", body: "Binary remark" }] }] : [])] };
      if (action === "write" && payload.kind === "commitFiles") return [files.find(file => file.path === "src/cache/lru.rs")];
      return null;
    },
  });
  window.view = view;
  window.opened = view.open("pr", pr);
</script>`;

async function open(page, platform = "desktop", query = "") {
  await openFixture(page, fixture, `?platform=${platform}${query}`);
  await page.evaluate(() => window.opened);
  // The pane repaints once more after the first file opens (a stream timer); wait it out so a
  // menu opened below is not closed by that repaint.
  await page.evaluate(() => new Promise(resolve => {
    let timer;
    const quiet = () => { clearTimeout(timer); timer = setTimeout(() => { observer.disconnect(); resolve(); }, 700); };
    const observer = new MutationObserver(quiet);
    observer.observe(document.querySelector("#detail"), { childList: true, subtree: true });
    quiet();
  }));
}

test("the Mac diff draws the change walk, options menu and search bar from Vue", async ({ page }) => {
  await open(page);
  const walk = page.locator(".diff-stream .diff-change-walk");
  await expect(walk.locator(".diff-file-count")).toHaveText("4 files");
  await expect(walk.locator('[data-detail="nextChange"]')).toBeVisible();
  await expect(page.locator(".diff-stream-scroll .diff-stream-item .file-heading").first()).toBeVisible();
  await expect(page.locator(".outdated-strip").first()).toContainText("1 comment on code that has since changed");
  await walk.locator(".pull-diff-options summary").click();
  await expect(walk.locator(".pull-diff-options .review-menu button")).toContainText(["Split", "Find in diff", "Wrap long lines"]);
  await walk.locator('.pull-diff-options [data-detail="find"]').click();
  const find = page.locator(".diff-find");
  await expect(find.locator("input[data-diff-find]")).toBeFocused();
  await find.locator("input").fill("new");
  await expect(find.locator(".diff-find-count")).not.toHaveText("");
  await find.locator('[data-detail="diffStep"][data-value="1"]').click();
  if (process.env.WAVE3_SHOT) await page.screenshot({ path: process.env.WAVE3_SHOT });
  await find.getByRole("button", { name: "Done" }).click();
  await expect(find).toHaveCount(0);
  await expect(walk.locator(".diff-file-count")).toHaveText("4 files");
});

test("a binary file's outdated comments show their strip without a file comment", async ({ page }) => {
  await open(page, "desktop", "&binary=1");
  const panel = page.locator(".diff-stream-item", { has: page.locator(".binary-diff") });
  await expect(panel.locator(".outdated-strip")).toContainText("1 comment on code that has since changed");
});

for (const name of ["Mac", "Windows", "Ubuntu"]) {
  test.describe(name, () => {
    test.use(platforms[name]);
    test("Next change leaves an added image for the first text change", async ({ page }) => {
      await open(page, "desktop", "&image=1");
      expect(await page.evaluate(() => window.view.state.path)).toBe("assets/logo.png");
      await page.evaluate(() => window.view.shortcut("nextChange"));
      await expect.poll(() => page.evaluate(() => window.view.state.path)).not.toBe("assets/logo.png");
      await expect(page.locator(".diff-change-status")).toContainText("1 of 1");
      await expect(page.locator(".diff-stream-scroll .current-change").first()).toBeInViewport();
      if (process.env.WALK_SHOT) await page.screenshot({ path: process.env.WALK_SHOT });
    });
  });
}

test("a repaint keeps the diff scroller and closes the options menu its command came from", async ({ page }) => {
  await open(page);
  const walk = page.locator(".diff-stream .diff-change-walk");
  await expect(page.locator(".diff-stream-scroll .diff-stream-item .file-heading").first()).toBeVisible();
  await page.evaluate(() => { window.scroller = document.querySelector(".diff-stream-scroll"); });
  await walk.locator(".pull-diff-options summary").click();
  await expect(walk.locator(".pull-diff-options")).toHaveAttribute("open", "");
  await walk.locator('.pull-diff-options [data-detail="wrap"]').click();
  // The menu belongs to a persistent component now: the command closes it, not a remount.
  await expect(walk.locator(".pull-diff-options")).not.toHaveAttribute("open", "");
  await expect(page.locator(".diff-stream-scroll .diff-stream-item .file-heading").first()).toBeVisible();
  expect(await page.evaluate(() => window.scroller === document.querySelector(".diff-stream-scroll"))).toBe(true);
  expect(await page.locator(".diff-stream-scroll .diff-stream-canvas").evaluate(canvas => canvas.children.length)).toBeGreaterThan(0);
});

test("the phone draws the diff options sheet, search bar and outdated comments from Vue", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, "mobile");
  await page.locator('.phone-page-link[data-value="files"]').click();
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await page.locator('[data-detail="file"][data-value="src/queue.rs"]').first().click();
  await expect(page.locator(".diff-stream-scroll")).toBeVisible();
  await page.locator('.phone-diff-navigation [data-detail="diffMenu"]').click();
  await expect(page.locator(".phone-diff-menu .diff-menu-panel button")).toContainText(["Wrap long lines", "Show whitespace-only changes"]);
  await page.locator(".phone-diff-menu-scrim").click({ force: true });
  await expect(page.locator(".phone-diff-menu")).toHaveCount(0);
  await page.locator('.phone-diff-navigation [data-detail="find"]').click();
  await expect(page.locator(".diff-find input[data-diff-find]")).toBeVisible();
  await page.locator(".diff-find").getByRole("button", { name: "Close find" }).click();
  await expect(page.locator(".diff-find")).toHaveCount(0);
  const bar = page.locator(".phone-outdated-slot .outdated-bar");
  await expect(bar).toContainText("1 comment on changed code");
  await bar.click();
  const sheet = page.locator("dialog.outdated-sheet[open]");
  await expect(sheet).toContainText("Old line remark");
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.locator("dialog.outdated-sheet")).toHaveCount(0);
  // bindDrawer: a tap on the dimmed backdrop above the sheet cancels it, and the pane drops its state.
  await bar.click();
  await expect(sheet).toBeVisible();
  await page.mouse.click(195, 8);
  await expect(page.locator("dialog.outdated-sheet")).toHaveCount(0);
  // Android Back (MainActivity → mergerightAndroidBack) cancels it the same way, then reports nothing open.
  await page.evaluate(async () => (await (await import("/controls.js")).loadControls()).installAndroidBack("mergerightAndroidBack"));
  await bar.click();
  await expect(sheet).toBeVisible();
  expect(await page.evaluate(() => window.mergerightAndroidBack())).toBe(true);
  await expect(page.locator("dialog.outdated-sheet")).toHaveCount(0);
  expect(await page.evaluate(() => window.mergerightAndroidBack())).toBe(false);
  if (process.env.WAVE3_SHOT_PHONE) await page.screenshot({ path: process.env.WAVE3_SHOT_PHONE });
});
