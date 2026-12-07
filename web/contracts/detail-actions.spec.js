import { expect, test } from "@playwright/test";

const origin = "http://actions.test";
const dev = process.env.CONTRACT_ORIGIN;
// The pane with the action bar, security banner and merge sheet. The engine records writes and
// the confirmation prompts on window so the tests can check what ran.
const fixture = `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 640px; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  import { createIslands } from "/detail-islands.js";
  document.body.className = "desktop";
  createApp(DetailPane).mount("#app");
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Cache the review queue between syncs",
    author: "ada", mine: true, state: "open", tier: 0, bucket: "mine", checks: "success", updatedSha: "abc123", baseRef: "main",
    headRef: "ada/queue-cache", viewerDidAuthor: false, viewerCanReview: true, mergeStatus: { final: false, reasons: [] } };
  window.writes = [];
  window.prompts = [];
  window.answer = true;
  const view = createDetail({
    element: document.querySelector("#detail"), host: document.querySelector(".detail-legacy"),
    state: detailStore, mountIslands: createIslands(detailStore), onUpdate: async () => {},
    loadPilot: async () => ({ confirmAction: async options => { window.prompts.push(options.title); return window.answer; } }),
    async engine(action, payload) {
      if (action === "detail") return { pr, checks: [], body: "Caches the queue.", mergeMethods: ["squash", "merge"],
        preferences: { firstDetailTab: "conversation" },
        securityAlerts: [{ severity: "high", package: "qs", url: "https://git.example.test/acme/widgets/security/dependabot/3" }] };
      if (action === "mergeLaterOptions") return { autoMerge: true, methods: ["squash"] };
      if (action === "write") { window.writes.push(payload.kind); return {}; }
      return null;
    },
  });
  window.opened = view.open("pr", pr);
</script>`;

async function open(page) {
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture });
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    if (url.pathname === "/vue-shim.js") {
      const source = await (await route.fetch({ url: dev + "/detail-islands.js" })).text();
      const vue = source.match(/import \{ h, render \} from "([^"]+)"/)[1];
      return route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(vue)};` });
    }
    return route.fulfill({ response: await route.fetch({ url: dev + url.pathname + url.search }) });
  });
  await page.goto(origin);
  await page.evaluate(() => window.opened);
}

const writes = page => page.evaluate(() => window.writes);

test("the Vue action bar and banner render, and a cancelled merge sheet never merges", async ({ page }) => {
  await open(page);
  const bar = page.locator("#detail .review-actions");
  await expect(bar.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Submit review" })).toBeVisible();
  await expect(bar.locator("[data-detail=mergeForm]").first()).toBeEnabled();
  await expect(page.locator(".security-alert.high")).toContainText("Merging this pull request will resolve a high severity Dependabot alert on qs");
  await expect(page.locator(".security-alert")).toHaveAttribute("href", /dependabot\/3$/);

  await bar.locator("[data-detail=mergeForm]").first().click();
  const sheet = page.locator("dialog.merge-confirmation");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading")).toHaveText("Merge acme/widgets #482?");
  await expect(sheet.getByRole("button", { name: "Squash and merge" })).toBeVisible();
  if (process.env.ACTIONS_SHOT) await page.screenshot({ path: process.env.ACTIONS_SHOT });
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await writes(page)).toEqual([]);

  await bar.locator("[data-detail=mergeForm]").first().click();
  await page.locator("dialog.merge-confirmation").getByRole("button", { name: "Squash and merge" }).click();
  await expect.poll(() => writes(page)).toEqual(["merge"]);
  await page.waitForTimeout(200);
  expect(await writes(page)).toEqual(["merge"]);
});

test("Close and Merge when ready run only after the confirmation is accepted, once", async ({ page }) => {
  await open(page);
  const menu = page.locator("#detail .pr-action-menu");
  const choose = async name => {
    await menu.locator("summary").click();
    await menu.getByRole("button", { name }).click();
  };
  await page.evaluate(() => { window.answer = false; });
  await choose("Close pull request");
  await expect.poll(() => page.evaluate(() => window.prompts)).toEqual(["Close acme/widgets #482?"]);
  await choose("Merge when ready…");
  await expect.poll(() => page.evaluate(() => window.prompts.length)).toBe(2);
  await page.waitForTimeout(100);
  expect(await writes(page)).toEqual([]);

  await page.evaluate(() => { window.answer = true; });
  await choose("Merge when ready…");
  await expect.poll(() => writes(page)).toEqual(["autoMerge"]);
  await page.waitForTimeout(200);
  expect(await writes(page)).toEqual(["autoMerge"]);
});
