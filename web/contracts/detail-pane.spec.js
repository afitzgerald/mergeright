import { expect, test } from "@playwright/test";

const origin = "http://detail.test";
// The Vite dev server (see playwright.config.js) serves the unbundled sources.
const dev = process.env.CONTRACT_ORIGIN;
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
  document.body.className = new URLSearchParams(location.search).get("platform") ?? "desktop";
  createApp(DetailPane).mount("#app");
  const stamp = "2026-01-01T00:00:00Z";
  const now = Math.floor(Date.now() / 1000);
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Cache the review queue between syncs",
    author: "ada", authorDisplayName: "Ada Lovelace", updated: now - 7200, headRef: "ada/queue-cache", baseRef: "main",
    state: "open", tier: 4, bucket: "needsMyReview", checks: "failure", updatedSha: "abc123", changedFiles: 3,
    additions: 120, deletions: 34, viewerDidAuthor: false, viewerCanReview: true };
  const checks = [
    { id: "lint", name: "lint", state: "success", workflow: "CI", kind: "checkRun", startedAt: stamp, completedAt: "2026-01-01T00:00:42Z" },
    { id: "unit", name: "unit tests", state: "failure", workflow: "CI", kind: "checkRun", producer: "github-actions", required: true, url: "https://ci.example.test/runs/7", startedAt: stamp, completedAt: "2026-01-01T00:01:15Z" },
    { id: "e2e", name: "e2e", state: "pending", workflow: "CI", kind: "checkRun" },
    { id: "docs", name: "docs preview", state: "success", workflow: "Docs" },
  ];
  const view = createDetail({
    element: document.querySelector("#detail"), host: document.querySelector(".detail-legacy"),
    state: detailStore, mountIslands: createIslands(detailStore), onUpdate: async () => {},
    async engine(action) {
      if (action === "detail") return { pr, checks, body: "Caches the queue so a sync does not reorder it.",
        preferences: { firstDetailTab: "conversation" }, teamApproval: { required: 2, approvals: 1, team: "backend" },
        labels: ["performance", "backend", "needs-docs", "risky"].map(name => ({ name, color: "1d76db" })),
        reviewers: [{ login: "kim", name: "Kim Park" }],
        reviews: [{ author: "dana", authorName: "Dana Cruz", state: "CHANGES_REQUESTED", body: "Please add a test.", createdAt: stamp }],
        threads: [{ id: "t1", resolved: false, path: "queue.rs", line: 3, comments: [{ author: "dana", body: "Why cache here?" }] }] };
      if (action === "fileFailures") return [{ checkId: "unit", checkName: "unit tests", headline: "queue_test failed", category: "testFailure",
        excerpt: ["assertion failed: left == right"], stepName: "cargo test", logUrl: "https://ci.example.test/runs/7" }];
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
      // Inline module scripts get no bare-import rewriting; reuse the optimized Vue URL a served module imports.
      const source = await (await route.fetch({ url: dev + "/detail-islands.js" })).text();
      const vue = source.match(/import \{ h, render \} from "([^"]+)"/)[1];
      return route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(vue)};` });
    }
    return route.fulfill({ response: await route.fetch({ url: dev + url.pathname + url.search }) });
  });
  await page.goto(`${origin}/?platform=${platform}`);
  await page.evaluate(() => window.opened);
}

test("the Vue header, tab strip and checks list render the open pull request", async ({ page }) => {
  await open(page);
  const header = page.locator("#detail .review-header");
  await expect(header.getByRole("heading", { name: /Cache the review queue between syncs/ })).toBeVisible();
  await expect(header.locator(".header-repo")).toHaveText("acme / widgets");
  await expect(header.locator(".review-rank")).toHaveText("Unresolved comments");
  await expect(header.locator(".branch-pill")).toHaveText("main ← ada/queue-cache");
  await expect(header.locator(".review-label-count")).toHaveText("+1");
  await expect(header.locator(".reviewer-chip")).toHaveCount(2);
  await expect(header.getByRole("button", { name: "Ask Dana Cruz again" })).toBeVisible();
  await expect(header.locator(".team-approval")).toContainText("1/2 backend");
  await expect(header.locator(".diff-stat")).toContainText("+120");

  const tabs = page.getByRole("tablist", { name: "Pull request" });
  await expect(tabs.getByRole("tab")).toHaveText(["Conversation 1", "Files (3)", "Checks"]);
  await expect(tabs.getByRole("tab", { name: /Conversation/ })).toHaveAttribute("aria-selected", "true");

  await tabs.getByRole("tab", { name: "Checks" }).click();
  await expect(tabs.getByRole("tab", { name: "Checks" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".check-summary")).toContainText("1 failing · 2 passing · 1 running");
  await expect(page.locator(".check-group h3")).toHaveText(["CI", "Docs"]);
  await expect(page.locator(".check-record")).toHaveCount(4);
  await expect(page.locator(".check-record").first().locator(".check-name")).toHaveText("unit tests");
  // The failing run opens its log excerpt, and the details toggle opens diagnostics in place.
  await expect(page.locator(".check-log")).toContainText("assertion failed");
  await page.getByRole("button", { name: "Hide log for unit tests" }).click();
  await expect(page.locator(".check-log")).toHaveCount(0);
  await page.getByRole("button", { name: "View log for unit tests" }).click();
  await expect(page.locator(".check-log")).toHaveCount(1);
  await page.getByRole("button", { name: /^Check details for lint/ }).click();
  await expect(page.locator(".check-diagnostics")).toHaveCount(1);

  if (process.env.DETAIL_SHOT) await page.locator("#app").screenshot({ path: process.env.DETAIL_SHOT });
});

test("the Vue review composer keeps a typed review across repaints and pull request switches", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Submit review" }).click();
  const composer = page.locator(".mac-review-composer");
  await expect(composer.getByRole("heading", { name: "Review" })).toBeVisible();
  await expect(composer.locator(".composer-ref")).toHaveText("acme/widgets#482");
  await expect(composer.locator(".composer-footer button")).toHaveText(["Cancel", "Comment", "Request changes", "Approve"]);
  await expect(composer.locator("button.primary")).toHaveText("Comment");

  const summary = composer.locator("textarea[name=body]");
  await summary.fill("Looks good, one nit");
  await composer.getByRole("switch", { name: "Preview" }).check();
  await expect(composer.locator(".composer-preview-body")).toContainText("Looks good, one nit");
  await expect(summary).toBeHidden();
  await composer.getByRole("switch", { name: "Preview" }).uncheck();

  // Mention suggestions come from the people on the pull request.
  await summary.fill("");
  await summary.pressSequentially("hi @ad");
  await expect(page.locator(".mention-suggestions button")).toHaveText(["@ada Ada Lovelace"]);
  await page.locator(".mention-suggestions button").click();
  await expect(summary).toHaveValue("hi @ada ");
  await summary.fill("Looks good, one nit");

  // A repaint (another tab) remounts the island; the draft is read back from the state.
  await page.getByRole("tab", { name: "Checks" }).click();
  await expect(page.locator(".mac-review-composer textarea[name=body]")).toHaveValue("Looks good, one nit");

  // Another pull request opens with an empty composer; coming back finds the draft.
  await page.evaluate(() => window.view.open("other", { ...window.view.state.summary, id: "other" }));
  await expect(page.locator(".mac-review-composer")).toHaveCount(0);
  await page.getByRole("button", { name: "Submit review" }).click();
  await expect(page.locator(".mac-review-composer textarea[name=body]")).toHaveValue("");
  await page.evaluate(() => window.view.open("pr", window.view.state.summary));
  await page.getByRole("button", { name: "Submit review" }).click();
  await expect(page.locator(".mac-review-composer textarea[name=body]")).toHaveValue("Looks good, one nit");
  await page.locator(".mac-review-composer").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".mac-review-composer")).toHaveCount(0);

  if (process.env.COMPOSER_SHOT) {
    await page.getByRole("button", { name: "Submit review" }).click();
    await page.locator("#app").screenshot({ path: process.env.COMPOSER_SHOT });
  }
});

test("the phone review sheet opens from the action bar, enables Post with text and expands by its handle", async ({ page }) => {
  await open(page, "mobile");
  await page.locator('[data-detail="compose"][data-value="review"], [data-detail="compose"][data-value="comment"]').first().click();
  const sheet = page.locator("dialog.phone-review-composer");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Comment" })).toBeVisible();
  const post = sheet.getByRole("button", { name: "Post" });
  await expect(post).toBeDisabled();
  await sheet.locator("textarea").fill("Say it");
  await expect(post).toBeEnabled();
  await sheet.getByRole("button", { name: "Expand review sheet" }).click();
  await expect(sheet).toHaveClass(/expanded/);
  await page.locator("dialog.phone-review-composer").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("dialog.phone-review-composer")).toHaveCount(0);
});
