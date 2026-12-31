import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

const fixture = `
<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 100dvh; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  import { desktop, mac } from "/platform.js";
  document.body.className = new URLSearchParams(location.search).get("platform") || (mac ? "desktop mac" : desktop ? "desktop" : "mobile");
  createApp(DetailPane).mount("#app");
  const stamp = "2026-01-01T00:00:00Z";
  const now = Math.floor(Date.now() / 1000);
  const pr = { id: "pr", repo: "acme/widgets", number: 482, title: "Cache the review queue between syncs",
    author: "ada", authorDisplayName: "Ada Lovelace", updated: now - 7200, headRef: "ada/queue-cache", baseRef: "main",
    state: "open", tier: 4, bucket: "needsMyReview", checks: "failure", updatedSha: "abc123", changedFiles: 3,
    additions: 120, deletions: 34, viewerDidAuthor: false, viewerCanReview: true, ...window.initialRow };
  const checks = [
    { id: "lint", name: "lint", state: "success", workflow: "CI", kind: "checkRun", startedAt: stamp, completedAt: "2026-01-01T00:00:42Z" },
    { id: "unit", name: "unit tests", state: "failure", workflow: "CI", kind: "checkRun", producer: "github-actions", required: true, url: "https://ci.example.test/runs/7", startedAt: stamp, completedAt: "2026-01-01T00:01:15Z" },
    { id: "e2e", name: "e2e", state: "pending", workflow: "CI", kind: "checkRun" },
    { id: "docs", name: "docs preview", state: "success", workflow: "Docs" },
  ];
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action, payload) {
      const result = await window.detailEngine?.(action, payload);
      if (result !== undefined) return result;
      if (action === "detail") return { pr, checks, body: "Caches the queue so a sync does not reorder it.",
        preferences: { firstDetailTab: "conversation" }, teamApproval: { required: 2, approvals: 1, team: "backend" },
        labels: ["performance", "backend", "needs-docs", "risky"].map(name => ({ name, color: "1d76db" })),
        reviewers: [{ login: "kim", name: "Kim Park" }],
        reviews: [{ author: "dana", authorName: "Dana Cruz", state: "CHANGES_REQUESTED", body: "Please add a test.", createdAt: stamp }],
        threads: [{ id: "t1", resolved: false, path: "queue.rs", line: 3, comments: [{ author: "dana", body: "Why cache here?" }] }] };
      if (action === "fileFailures") return [{ checkId: "unit", checkName: "unit tests", headline: "queue_test failed", category: "testFailure",
        excerpt: ["assertion failed: left == right"], stepName: "cargo test", logUrl: "https://ci.example.test/runs/7" }];
      if (action === "searchUsers") return window.searchUsers?.() ?? [
        { login: "morgan" }, { login: "molly", name: "Molly Chen" }, { login: "moira", name: "Moira Williams" },
        { login: "mona", name: "Mona Patel" }, { login: "morris", name: "Morris Alexander Harrison Rodriguez-Fernandez" }, "monroe",
      ];
      return null;
    },
  });
  window.view = view;
  window.opened = view.open("pr", pr);
</script>`;

async function open(page, platform = "") {
  await openFixture(page, fixture, `?platform=${platform}`);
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

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);

  test("ready pull requests warn about optional failures in the inbox and header", async ({ page, browserName }) => {
    await page.addInitScript(() => {
      window.initialRow = { tier: 0, mine: true, bucket: "mine", ready: true, looksReadyToMerge: true,
        viewerDidAuthor: true, viewerCanReview: false, optionalChecksFailing: true,
        reason: "Optional checks failing · 154 lines", labels: [] };
      window.detailEngine = action => action === "detail" ? { pr: window.view.state.summary,
        checks: [{ id: "ui", name: "ui", state: "failure", workflow: "CI", required: false }] } : undefined;
    });
    await open(page);
    await expect(page.locator(".review-rank")).toHaveText("Ready to merge");
    await page.evaluate(async () => {
      const { createApp } = await import("/vue-shim.js");
      const { default: InboxRow } = await import("/components/InboxRow.vue");
      const { store } = await import("/store.js");
      store.snapshot = { accounts: 1 };
      const container = document.createElement("div");
      container.style.width = "320px";
      document.body.prepend(container);
      createApp(InboxRow, { row: window.view.state.summary }).mount(container);
    });
    for (const parent of [".row", ".review-header"]) {
      const warning = page.locator(`${parent} .optional-check-warning`);
      await expect(warning).toBeVisible();
      await expect(warning).toHaveText("Optional checks failing");
    }
    if (process.env.OPTIONAL_SHOTS && platform === "Mac") {
      await page.getByRole("tab", { name: "Checks" }).click();
      await expect(page.locator(".check-summary")).toContainText("1 failing");
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: join(process.env.OPTIONAL_SHOTS, `${browserName}-${colorScheme}.png`),
          clip: { x: 0, y: 0, width: 1024, height: 460 } });
      }
    }
  });

  test("forward merge keeps the status and actual branch", async ({ page }) => {
    await page.addInitScript(() => {
      window.initialRow = { title: "Merge stable into next", tier: 2,
        headRef: "resolve-conflicts", baseRef: "next" };
      window.detailEngine = action => action === "detail" ? { pr: window.view.state.summary } : undefined;
    });
    await open(page);
    const header = page.locator(".review-header");
    await expect(header.locator(".forward-merge")).toHaveText("Forward merge");
    await expect(header.locator(".forward-merge")).toHaveAttribute("title", "stable → next");
    await expect(header.locator(".review-rank")).toHaveText("Checks failing");
    await expect(header.locator(".branch-pill")).toHaveText("next ← resolve-conflicts");
    await page.evaluate(async () => {
      const { createApp } = await import("/vue-shim.js");
      const { default: InboxRow } = await import("/components/InboxRow.vue");
      const { store } = await import("/store.js");
      store.snapshot = { accounts: 1 };
      const container = document.createElement("div");
      container.style.width = "320px";
      document.body.replaceChildren(container);
      createApp(InboxRow, { row: { ...window.view.state.summary, labels: [] } }).mount(container);
    });
    await expect(page.locator(".row .forward-merge")).toBeVisible();
  });

  test("a new approval refreshes the open reviewer list on the same commit", async ({ page }) => {
    await page.addInitScript(() => {
      window.initialRow = { reviewCount: 2, reviewerCount: 1, reviewDecision: "approved" };
      window.reads = 0;
      window.detailEngine = action => {
        if (action !== "detail") return;
        const approved = ++window.reads > 1;
        return {
          pr: window.view.state.summary,
          reviewers: approved ? [] : [{ slug: "owners", name: "Code owners" }],
          reviews: (approved ? ["Dana", "Kim", "Lee"] : ["Dana", "Kim"])
            .map(author => ({ author, state: "APPROVED" })),
        };
      };
    });
    await open(page);
    if (profile.isMobile) await page.evaluate(() => { window.view.state.tab = "reviewers"; });
    const people = page.locator(profile.isMobile ? ".reviewer-list-row" : ".reviewer-chip");
    await expect(people.filter({ hasText: "Code owners" })).toBeVisible();
    const reads = await page.evaluate(async () => {
      const row = { ...window.view.state.summary, reviewCount: 3, reviewerCount: 0 };
      await window.view.open("pr", row);
      await window.view.open("pr", row);
      return window.reads;
    });
    expect(reads).toBe(2);
    await expect(people.filter({ hasText: "Code owners" })).toHaveCount(0);
    await expect(people.filter({ hasText: "Lee" })).toBeVisible();
    if (process.env.ROSTER_SHOT && platform === "Mac") {
      await page.locator(".review-header").screenshot({ path: process.env.ROSTER_SHOT });
    }
  });

  test("Retry clears the pull request's pause before fetching conversation and files", async ({ page, browserName }) => {
    await page.addInitScript(() => {
      window.detailRequests = [];
      let paused = true;
      window.detailEngine = async (action, payload) => {
        if (action === "retryRateLimit") {
          window.detailRequests.push([action, payload.id]);
          paused = false;
          return true;
        }
        if (["detail", "detailFiles"].includes(action)) {
          window.detailRequests.push([action, payload.id]);
          if (paused) throw new Error("GitHub rate limited this account. Waiting to retry.");
        }
      };
    });
    await open(page);
    await expect(page.getByText("GitHub rate limited this account. Waiting to retry.")).toBeVisible();
    const retry = page.getByRole("button", { name: profile.isMobile ? "Try again" : "Retry", exact: true });
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(page.locator("#detail").getByText(/Caches the queue so a sync does not reorder it/)).toBeVisible();
    expect(await page.evaluate(() => window.detailRequests)).toEqual([
      ["detailFiles", "pr"], ["detail", "pr"],
      ["retryRateLimit", "pr"], ["detailFiles", "pr"], ["detail", "pr"],
    ]);

    if (process.env.RATE_LIMIT_SHOTS && platform === "iPhone") {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.locator("#detail").screenshot({ path: join(process.env.RATE_LIMIT_SHOTS, `retry-${browserName}-${colorScheme}.png`) });
      }
    }
  });

  test("mention suggestions leave the review editor and comment box in place", async ({ page, browserName }) => {
    await open(page);
    await page.locator(`.review-actions-row > [data-detail="compose"][data-value="${profile.isMobile ? "comment" : "review"}"]`).click();
    const composer = page.locator(".review-composer");
    const field = composer.locator("textarea");
    const suggestions = page.getByRole("group", { name: "Mention suggestions" });
    const draft = "The queue stays in order between syncs. Can you check the retry case?\n\n@mor";
    const original = await field.boundingBox();
    await field.fill(draft);
    await expect(suggestions.getByRole("button")).toHaveCount(2);
    expect(await field.boundingBox()).toEqual(original);
    await expect(suggestions).toBeInViewport({ ratio: 1 });
    expect(await suggestions.evaluate(list => list.scrollWidth <= list.clientWidth)).toBe(true);
    const popup = await suggestions.boundingBox();
    expect(popup.x).toBeGreaterThanOrEqual(original.x);
    expect(popup.y).toBeGreaterThan(original.y);
    expect(popup.y + popup.height).toBeLessThan(original.y + original.height);

    if (process.env.MENTION_SHOTS && platform === (browserName === "webkit" ? "Mac" : "Windows")) {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await composer.screenshot({ path: `${process.env.MENTION_SHOTS}/${browserName}-${colorScheme}.png` });
      }
    }
    await field.press("Backspace");
    await expect(suggestions.getByRole("button")).toHaveCount(6);
    expect(await field.boundingBox()).toEqual(original);
    const option = suggestions.getByRole("button", { name: "@monroe" });
    if (profile.isMobile) await option.tap();
    else await option.click();
    await expect(field).toHaveValue(draft.replace("@mor", "@monroe "));
    await expect(field).toBeFocused();
    await expect(suggestions).toHaveCount(0);

    if (profile.isMobile) return;
    await page.setViewportSize({ width: 520, height: 580 });
    await expect(composer.locator(".composer-footer")).toBeInViewport({ ratio: 1 });
    const editor = await field.boundingBox();
    expect(editor.x).toBeGreaterThan(0);
    expect(editor.x + editor.width).toBeLessThan(520);
    const comment = page.locator(".desktop-comment textarea");
    await expect(comment).toBeInViewport({ ratio: 1 });
    const bottomBox = await comment.boundingBox();
    await comment.fill("@mo");
    await expect(suggestions).toBeInViewport({ ratio: 1 });
    expect(await comment.boundingBox()).toEqual(bottomBox);
    expect((await suggestions.boundingBox()).y).toBeLessThan(bottomBox.y);
    await comment.press("Tab");
    await expect(suggestions.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(suggestions).toHaveCount(0);
    await expect(comment).toBeFocused();
    await expect(comment).toHaveValue("@mo");
  });
});

test("user search and check updates keep the keyboard choice in a scrolled review", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.searchUsers = () => new Promise(resolve => { window.finishSearch = resolve; });
  });
  await page.getByRole("button", { name: "Submit review" }).click();
  const field = page.getByRole("textbox", { name: "Review summary" });
  const draft = "Please cover this case in the tests.\n".repeat(20);
  await field.fill(draft);
  await field.pressSequentially("@ad");
  await page.waitForFunction(() => Boolean(window.finishSearch));
  const match = page.getByRole("button", { name: "@ada Ada Lovelace" });
  await expect(match).toBeInViewport({ ratio: 1 });
  await field.press("Tab");
  await expect(match).toBeFocused();
  await page.evaluate(() => window.finishSearch([{ login: "adam" }]));
  await expect(match).toBeFocused();
  await page.evaluate(() => {
    const { id, updatedSha, baseRef } = window.view.state.data.pr;
    window.view.applyChecks({ id, headSha: updatedSha, baseRef, revision: 1, checks: [], count: 0, state: "open" });
  });
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(draft + "@ada ");
});

test("a long review preview keeps the actions reachable in a narrow pane", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 560 });
  await open(page);
  await page.getByRole("button", { name: "Submit review" }).click();
  await page.evaluate(() => {
    window.view.state.queued = Array.from({ length: 8 }, (_, line) => ({ path: "queue.rs", line: line + 1, body: "Check this case." }));
  });
  const composer = page.locator(".desktop-review-composer");
  await composer.getByRole("textbox", { name: "Review summary" }).fill("Please cover the retry case.\n\n".repeat(40));
  const footer = composer.locator(".composer-footer");
  await expect(footer).toBeInViewport({ ratio: 1 });
  const before = await footer.boundingBox();
  await composer.getByRole("switch", { name: "Preview" }).check();
  const preview = composer.locator(".composer-preview-body");
  expect(await preview.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await footer.boundingBox()).toEqual(before);
  expect(await composer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const comment = page.locator(".desktop-comment");
  await comment.scrollIntoViewIfNeeded();
  await expect(comment).toBeInViewport({ ratio: 1 });
});

test("the Vue review composer keeps a typed review across repaints and pull request switches", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Submit review" }).click();
  const composer = page.locator(".desktop-review-composer");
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
  await expect(summary).toHaveValue("Looks good, one nit");

  // Another pull request opens with an empty composer; coming back finds the draft.
  await page.evaluate(() => window.view.open("other", { ...window.view.state.summary, id: "other" }));
  await expect(composer).toHaveCount(0);
  await page.getByRole("button", { name: "Submit review" }).click();
  await expect(summary).toHaveValue("");
  await page.evaluate(() => window.view.open("pr", window.view.state.summary));
  await page.getByRole("button", { name: "Submit review" }).click();
  await expect(summary).toHaveValue("Looks good, one nit");
  await composer.getByRole("button", { name: "Cancel" }).click();
  await expect(composer).toHaveCount(0);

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
