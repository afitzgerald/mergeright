import { expect, test } from "@playwright/test";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

const rule = { name: "Migrations", color: "d73a4a", files: 2,
  include: ["^db/(?:.*/)?[^/]*\\.sql$"], exclude: ["^(?:.*/)?[^/]*_rollback\\.sql$"] };

const detail = `
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/review.css"><link rel="stylesheet" href="/markup.css">
<style>#app { height: 640px; display: flex; } .mobile #app { height: 100dvh; } #app > .detail { flex: 1; } #row { max-width: 320px; }</style>
<div id="row"></div><div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import InboxRow from "/components/InboxRow.vue";
  import { store } from "/store.js";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  const mobile = new URLSearchParams(location.search).get("platform") === "mobile";
  const deferred = new URLSearchParams(location.search).has("deferred");
  document.body.className = mobile ? "mobile" : "desktop";
  const now = Math.floor(Date.now() / 1000);
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Store the review queue", author: "ada", authorDisplayName: "Ada",
    updated: now - 7200, headRef: "ada/queue", baseRef: "main", state: "open", tier: 4, bucket: "needsMyReview", updatedSha: "abc123",
    changedFiles: 4, additions: 12, deletions: 4, viewerCanReview: true, pathRules: [${JSON.stringify(rule)}],
    labels: [{ name: "backend", color: "0e8a16" }] };
  store.snapshot = { accounts: 1, selected: undefined };
  createApp(InboxRow, { row: pr }).mount("#row");
  createApp(DetailPane).mount("#app");
  const patch = "@@ -1,2 +1,2 @@\\n keep\\n-old\\n+new";
  const files = ["db/main/release_1.sql", "db/main/release_1_rollback.sql", "db/release_2.sql", "src/queue.rs"]
    .map(path => ({ path, status: "modified", additions: 3, deletions: 1, patch }));
  const view = createDetail({ element: document.querySelector("#detail"), state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action) {
      if (action === "detail") return { pr, files, commits: [], bookmarks: [], body: "Body", threads: [], labels: pr.labels,
        preferences: { firstDetailTab: "conversation" } };
      return null;
    } });
  await view.open("pr", deferred ? { ...pr, pathRules: [] } : pr);
  window.publishRule = () => view.open("pr", { ...pr, pathRules: [${JSON.stringify(rule)}] });
  window.hideRule = () => view.open("pr", { ...pr, pathRules: [] });
  window.ready = true;
</script>`;

const settings = `
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/settings.css">
<dialog id="settings-dialog" open><div id="app"></div></dialog>
<script type="module">
  import { createApp, reactive } from "/vue-shim.js";
  import SettingsPathRules from "/components/SettingsPathRules.vue";
  const mobile = new URLSearchParams(location.search).get("platform") === "mobile";
  document.body.className = mobile ? "mobile" : "desktop";
  document.querySelector("#settings-dialog").className = mobile ? "settings-ios settings-main" : "settings-mac";
  const ctx = reactive({ state: { preferences: { pathRules: [] } } });
  ctx.savePathRules = async change => { ctx.state.preferences.pathRules = change(ctx.state.preferences.pathRules); };
  createApp(SettingsPathRules, { ctx }).mount("#app");
  window.rules = () => JSON.parse(JSON.stringify(ctx.state.preferences.pathRules));
  window.ready = true;
</script>`;

const open = async (page, html, mobile, deferred = false) => {
  await openFixture(page, html, `?platform=${mobile ? "mobile" : "desktop"}${deferred ? "&deferred=1" : ""}`);
  await page.waitForFunction(() => window.ready);
};
const shoot = async (page, name) => {
  if (!process.env.PATH_RULE_SHOTS) return;
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `${process.env.PATH_RULE_SHOTS}/${name}-${colorScheme}.png` });
  }
};

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);
  const mobile = Boolean(profile.isMobile);

  test("a path rule marks the row, the header and its files, and opens each match", async ({ page, browserName }) => {
    await open(page, detail, mobile);
    await expect(page.locator("#row .path-rule-chip")).toHaveText("Migrations2");
    const button = page.locator(".review-path-rules").getByRole("button", { name: "Migrations: show 2 matching files" });
    await expect(button).toBeVisible();
    await shoot(page, `${platform}-${browserName}-overview`);

    await button.click();
    if (!mobile) {
      const list = page.locator("#mac-files-pane");
      const marked = list.locator(".mac-file-row", { has: page.getByRole("img", { name: "Matches the path rule Migrations" }) });
      await expect(marked.locator(".file-name")).toHaveText(["release_1.sql", "release_2.sql"]);
      await expect(list.locator('[aria-current="true"]')).toHaveAttribute("title", "db/main/release_1.sql");
      await expect(page.locator(".file-heading .path-rule-chip:visible").first()).toBeVisible();
      await shoot(page, `${platform}-${browserName}-files`);
      await button.click();
      await expect(list.locator('[aria-current="true"]')).toHaveAttribute("title", "db/release_2.sql");
    } else {
      // The rollback file comes first in the diff, so the match shows only if the stream moved to it.
      await expect(page.getByRole("heading", { name: "db/main/release_1.sql" })).toBeInViewport();
      await expect(page.getByRole("heading", { name: "db/main/release_1_rollback.sql" })).not.toBeInViewport();
      await shoot(page, `${platform}-${browserName}-files`);
    }
  });

  test("an open review updates when background paths reveal a rule", async ({ page }) => {
    await open(page, detail, mobile, true);
    const button = page.getByRole("button", { name: "Migrations: show 2 matching files" });
    await expect(button).toHaveCount(0);
    await page.evaluate(() => window.publishRule());
    await expect(button).toBeVisible();
    await page.evaluate(() => window.hideRule());
    await expect(button).toHaveCount(0);
  });

  test("a path rule is added, refused, edited and removed", async ({ page, browserName }) => {
    await open(page, settings, mobile);
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(page.getByLabel("Name")).toBeFocused();
    await page.getByLabel("Name").fill("Migrations");
    await page.getByLabel("Files").fill("!old/**");
    await page.getByRole("button", { name: "Save Rule" }).click();
    await expect(page.getByRole("alert")).toContainText("Add at least one pattern");
    await page.getByLabel("Files").fill("db/**/*.sql\n!*_rollback.sql");
    await shoot(page, `${platform}-${browserName}-settings-edit`);
    await page.getByRole("button", { name: "Save Rule" }).click();
    expect(await page.evaluate(() => window.rules())).toEqual([
      { name: "Migrations", color: "bf8700", patterns: ["db/**/*.sql", "!*_rollback.sql"], repo: "" }]);
    await expect(page.getByRole("button", { name: "Add Rule" })).toBeFocused();
    await shoot(page, `${platform}-${browserName}-settings`);

    await page.getByRole("button", { name: "Edit Migrations" }).click();
    await page.getByLabel("Repository").fill("Acme/*");
    await page.getByRole("button", { name: "Save Rule" }).click();
    await expect(page.getByText("· acme/*")).toBeVisible();
    await page.getByRole("button", { name: "Remove Migrations" }).click();
    expect(await page.evaluate(() => window.rules())).toEqual([]);
  });
});
