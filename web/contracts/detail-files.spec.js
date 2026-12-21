import { expect, test } from "@playwright/test";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

const fixture = `
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 640px; display: flex; } .mobile #app { height: 100dvh; } #app > .detail { flex: 1; }</style>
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
  const commits = [{ oid: "1111111aaaa", messageHeadline: "Add the cache" }, { oid: "2222222bbbb", messageHeadline: "Wire it in" }];
  const filesPending = new URLSearchParams(location.search).has("pending");
  const pendingFiles = new Promise(resolve => { window.finishFiles = () => resolve(files); });
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action, payload) {
      if (action === "detail") return { pr, ...(filesPending ? { filesPending } : { files }), commits, bookmarks: ["README.md"], body: "Body",
        preferences: { firstDetailTab: "files" },
        threads: [{ id: "t1", resolved: false, path: "src/queue.rs", line: 1, comments: [{ author: "dana", body: "Why cache here?" }] }] };
      if (action === "detailFiles") return filesPending ? pendingFiles : null;
      if (action === "write" && payload.kind === "commitFiles") return [files[1]];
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

test("the Vue files list renders the tree, scope menu, filter, commit picker and open file", async ({ page }) => {
  await open(page);
  const list = page.locator("#mac-files-pane");
  await expect(list.locator(".file-tools small")).toHaveText("4 files · +120 −39 · 1 bookmarked");
  await expect(list.locator(".file-directory")).toHaveText(["docs", "src", "cache"]);
  await expect(list.locator(".mac-file-row .file-name")).toHaveText(["notes.md", "lru.rs", "queue.rs", "README.md"]);
  await expect(list.locator(".old-file-name")).toHaveText("was docs/old.md");
  await expect(list.locator(".file-row-bookmark.marked")).toHaveCount(1);
  await expect(list.locator('.file-comment-count[data-value="src/queue.rs"]')).toContainText("1");
  await expect(page.locator(".file-commit-picker select option")).toHaveText(["All 2 commits", "1111111  Add the cache", "2222222  Wire it in"]);

  // A folder button collapses its rows, and the scope menu narrows the list to bookmarks.
  await page.locator('.file-directory[aria-expanded="true"]').first().click();
  await expect(page.locator('.file-directory[aria-expanded="false"]')).toHaveCount(1);
  await page.locator(".file-scope summary").click();
  await page.getByRole("button", { name: "Only bookmarked files" }).click();
  // The scope menu persists across the repaint, so choosing a scope closes it.
  await expect(page.locator(".file-scope")).not.toHaveAttribute("open", "");
  await expect(list.locator(".mac-file-row .file-name")).toHaveText(["README.md"]);
  await expect(list.locator(".file-scope summary")).toHaveClass(/active/);
  await page.locator(".file-scope summary").click();
  await page.getByRole("button", { name: "All files" }).click();

  // The path filter keeps focus while it narrows the list, and an empty result says why.
  const filter = page.getByLabel("Filter path");
  await filter.fill("queue");
  await expect(list.locator(".mac-file-row .file-name")).toHaveText(["queue.rs"]);
  await expect(filter).toBeFocused();
  await filter.fill("zzz");
  await expect(list.locator(".file-list-empty")).toContainText("Nothing matches “zzz”.");
  await page.getByRole("button", { name: "Clear filter" }).click();
  // The docs folder stays collapsed from above, which hides notes.md.
  await expect(list.locator(".mac-file-row")).toHaveCount(3);

  if (process.env.DETAIL_SHOT) await page.locator("#app").screenshot({ path: process.env.DETAIL_SHOT });

  // Choosing a file marks it current and opens the diff beside the list.
  await list.locator('[data-detail="file"][data-value="src/queue.rs"]').click();
  await expect(list.locator('[data-detail="file"][aria-current="true"]')).toHaveAttribute("data-value", "src/queue.rs");
  await expect(page.locator(".file-list-divider")).toBeVisible();
  await expect(page.locator(".diff-stream")).toBeVisible();

  // A single commit scopes the list to the files it changed; the picker keeps the choice.
  await page.locator(".file-commit-picker select").selectOption("1111111aaaa");
  await expect(list.locator(".mac-file-row .file-name")).toHaveText(["lru.rs"]);
  await expect(page.locator(".file-commit-picker select")).toHaveValue("1111111aaaa");
  await expect(list.locator(".file-tools small")).toHaveText("1 file · +70 −0");

});

test("the files summary stays above the filter at a large reading zoom in a narrow pane", async ({ page }) => {
  await open(page);
  const list = page.locator("#mac-files-pane");
  await list.evaluate(pane => { pane.style.width = "150px"; pane.closest(".detail").style.zoom = "1.4"; });
  const summary = await list.locator(".file-tools").boundingBox();
  const filter = await list.locator(".file-filter").boundingBox();
  expect(summary.y + summary.height).toBeLessThanOrEqual(filter.y + 0.5);
  const text = await list.locator(".file-tools small").boundingBox();
  expect(text.y + text.height).toBeLessThanOrEqual(filter.y + 0.5);
});

for (const platform of ["iPhone", "Android"]) test.describe(platform, () => {
  test.use(platforms[platform]);
  test("Files opens the first diff and Back opens the list", async ({ page, browserName }) => {
    await open(page, "mobile");
    await page.locator(".phone-files-link").click();
    const navigation = page.getByRole("navigation", { name: "Pull request navigation" });
    const back = navigation.getByRole("button", { name: "Files", exact: true });
    const list = page.locator("nav.file-list");
    await expect(navigation).toContainText("notes.md");
    await expect(page.locator('[data-stream-file="docs/notes.md"] .diff-row.added', { hasText: "new" })).toBeVisible();
    await expect(page.locator(".file-stepper small")).toHaveText("1 of 4");
    await expect(list).toHaveCount(0);

    if (process.env.PHONE_FILES_SHOTS && platform === "iPhone") {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `${process.env.PHONE_FILES_SHOTS}/files-${browserName}-${colorScheme}.png` });
      }
    }

    await back.click();
    await expect(list.locator(".phone-file-row .file-name")).toHaveText(["docs/notes.md", "src/cache/lru.rs", "src/queue.rs", "README.md"]);
    await expect(list.locator(".phone-file-row button.marked")).toHaveCount(1);
    await expect(list.locator(".phone-commit-picker span")).toHaveText("All 2 commits");
    await expect(page.locator(".file-stepper")).toHaveText("Done");

    await list.locator('[data-detail="file"][data-value="src/queue.rs"]').click();
    await expect(list).toHaveCount(0);
    await expect(page.locator(".file-stepper small")).toHaveText("3 of 4");
    await expect(page.locator('.file-stepper [data-detail="file"]')).toHaveText(["Previous file", "Next file"]);

    await back.click();
    await navigation.getByRole("button", { name: "Pull request", exact: true }).click();
    await expect(page.locator(".phone-files-link")).toBeVisible();
  });
});

test.describe("iPhone", () => {
  test.use(platforms.iPhone);
  test("Files opens the first diff when a pending file list arrives", async ({ page }) => {
    await open(page, "mobile", "&pending");
    await page.locator(".phone-files-link").click();
    await expect(page.getByText("Loading files…")).toBeVisible();
    await page.evaluate(() => window.finishFiles());
    await expect(page.locator(".phone-diff-navigation")).toContainText("notes.md");
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.locator(".phone-file-row")).toHaveCount(4);
  });
});
