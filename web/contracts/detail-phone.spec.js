import { expect, test } from "@playwright/test";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

const iphone = {
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
};
const reviewHeading = "The plan price and the add-on list use different service filters when calculating the bill";
const reviewBody = `**${reviewHeading}**\n\nPlease add a test.`;

const fixture = (platform, overrides) => `
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 100vh; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  document.body.className = ${JSON.stringify(platform)};
  createApp(DetailPane).mount("#app");
  const stamp = "2026-01-01T00:00:00Z";
  const now = Math.floor(Date.now() / 1000);
  const base = { id: "base", number: 6, title: "Extract the queue", author: "kim", baseRef: "main", headRef: "kim/queue", checks: "success", reviewDecision: "approved", looksReadyToMerge: true };
  const pr = { id: "pr", repo: "acme/widgets", number: 7, title: "Cache the review queue between syncs",
    author: "ada", authorDisplayName: "Ada Lovelace", updated: now - 7200, headRef: "ada/queue-cache", baseRef: "kim/queue",
    state: "open", tier: 3, rerequested: true, viewerReviewState: "approved", bucket: "needsMyReview", checks: "failure", updatedSha: "abc123", changedFiles: 3,
    additions: 120, deletions: 34, viewerCanReview: true, stackPosition: 2, stackBase: { id: "base", number: 6 },
    mergeStatus: { reasons: ["Needs an approving review"], needsApproval: true, showInVerdict: true, verdictIcon: "lock" },
    ...${JSON.stringify(overrides)} };
  const checks = [
    { id: "lint", name: "lint", state: "success", workflow: "CI", kind: "checkRun", startedAt: stamp, completedAt: "2026-01-01T00:00:42Z" },
    { id: "unit", name: "unit tests", state: "failure", workflow: "CI", kind: "checkRun", startedAt: stamp, completedAt: "2026-01-01T00:01:15Z" },
  ];
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    onSelect: id => { (window.selected ??= []).push(id); },
    async engine(action) {
      if (action === "detail") return { pr, checks, body: "Caches the queue so a sync does not reorder it.",
        preferences: { firstDetailTab: "conversation" }, teamApproval: { required: 2, approvals: 1, team: "backend" },
        stack: [base, { ...pr, author: "ada" }],
        reviewers: [{ login: "kim", name: "Kim Park" }],
        reviews: [{ author: "dana", authorName: "Dana Cruz", state: "CHANGES_REQUESTED", body: ${JSON.stringify(reviewBody)}, createdAt: stamp }] };
      if (action === "fileFailures") return [{ checkId: "unit", checkName: "unit tests", headline: "queue_test failed", category: "testFailure",
        excerpt: ["assertion failed: left == right"], stepName: "cargo test", logUrl: "https://ci.example.test/runs/7" }];
      return null;
    },
  });
  window.view = view;
  window.opened = view.open("pr", pr, { id: "pr", overview: true });
</script>`;

async function open(page, platform, overrides = {}) {
  await openFixture(page, fixture(platform, overrides));
  await page.evaluate(() => window.opened);
}

test.describe("on an iPhone", () => {
  test.use(iphone);

  test("bold review text wraps within the comment", async ({ page }) => {
    await open(page, "mobile");
    const heading = page.locator(".timeline-comment .markdown strong").filter({ hasText: reviewHeading }).first();
    await expect(heading).toBeVisible();
    const lines = await heading.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const body = element.closest(".markdown").getBoundingClientRect();
      return Array.from(range.getClientRects(), line => line.left >= body.left && line.right <= body.right);
    });
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(Boolean)).toBe(true);
    if (process.env.COMMENT_WRAP_SHOT) {
      await heading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.COMMENT_WRAP_SHOT });
    }
  });

  test("the phone chrome, verdict, failures and reviewers render from the Vue sections", async ({ page }) => {
    await open(page, "mobile");
    expect(await page.evaluate(() => navigator.userAgent)).toContain("iPhone");

    const navigation = page.locator(".phone-navigation");
    await expect(navigation).toHaveClass(/phone-root-navigation/);
    await expect(navigation.getByRole("button", { name: "Inbox" })).toBeVisible();
    await expect(navigation.locator("> span")).toHaveText("Cache the review queue between syncs");
    await expect(navigation.getByRole("button", { name: "Open in browser" })).toBeVisible();

    await expect(page.locator('.phone-page-link[data-value="files"]')).toContainText("3 changed");
    const verdict = page.locator(".phone-verdict");
    await expect(verdict.locator(".phone-rerequested")).toHaveText("Re-review requested");
    await expect(verdict.locator('[data-detail="openPR"]')).toContainText("Merge #6 first");
    await expect(verdict.locator(".verdict-row:not(button)").last()).toContainText("Needs an approving review");
    // The request card carries the change request, so Reviews and Checks start behind the toggle.
    const toggle = verdict.locator(".quiet-verdict");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(verdict.locator('[data-value="reviewers"]')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(verdict.locator('[data-value="reviewers"] small')).toHaveText("1 requested changes, 1 waiting");
    await expect(verdict.locator(".team-approval")).toContainText("1/2 backend");
    await expect(verdict.locator('[data-value="checks"] small')).toHaveText("1 failing, 1 passed");

    const failure = page.locator(".phone-failures");
    await expect(failure.locator("h3")).toHaveText("Why it failed");
    await expect(failure.locator(".phone-failure strong")).toHaveText("queue_test failed");
    await expect(failure.locator(".check-log")).toHaveCount(0);
    await failure.getByRole("button", { name: "Show log" }).click();
    await expect(failure.locator(".check-log")).toContainText("assertion failed");
    await expect(failure.getByRole("button", { name: "Hide log" })).toHaveAttribute("aria-expanded", "true");
    await expect(failure.locator(".failure-category")).toHaveText("Test failure");

    await verdict.locator('[data-value="reviewers"]').click();
    await expect(page.locator(".phone-navigation > span")).toHaveText("Reviewers");
    await expect(page.locator(".phone-navigation")).not.toHaveClass(/phone-root-navigation/);
    await expect(page.locator(".reviewer-list-row")).toHaveCount(2);
    await expect(page.locator(".reviewer-list-row").filter({ hasText: "Dana Cruz" }).getByRole("button", { name: "Ask again" })).toBeVisible();
    await expect(page.locator(".reviewer-list-footer")).toHaveText("1 requested changes, 1 waiting");
    await expect(page.getByRole("button", { name: "Add reviewer" })).toBeVisible();

    if (process.env.PHONE_SHOT) {
      await page.locator('[data-detail="backDetail"]').click();
      await page.screenshot({ path: process.env.PHONE_SHOT });
    }
  });
});

test.describe("the stack on a phone", () => {
  for (const [platform, profile] of [["iPhone", iphone], ["Android", platforms.Android]]) test.describe(platform, () => {
    test.use(profile);

    test("the overview opens the stack page and comes back", async ({ page }) => {
      await open(page, "mobile");
      const link = page.locator('.phone-page-link[data-value="stack"]');
      await expect(link).toContainText("2 of 2");
      if (process.env.STACK_SHOT) await page.screenshot({ path: `${process.env.STACK_SHOT}-${platform}-link.png` });
      await link.tap();
      await expect(page.locator(".phone-navigation > span")).toHaveText("Stack");
      const stack = page.locator(".review-stack");
      await expect(stack.locator(".stack-card")).toHaveCount(2);
      const fits = await stack.evaluate(element => element.scrollWidth <= element.clientWidth);
      expect(fits).toBe(true);
      if (process.env.STACK_SHOT) await page.screenshot({ path: `${process.env.STACK_SHOT}-${platform}-page.png` });

      await stack.getByRole("button", { name: "Start at #6" }).tap();
      expect(await page.evaluate(() => window.selected)).toEqual(["base"]);
      await stack.locator(".stack-card").first().tap();
      expect(await page.evaluate(() => window.selected)).toEqual(["base", "base"]);

      await page.locator('[data-detail="backDetail"]').tap();
      await expect(link).toBeVisible();
    });
  });
});

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);

  for (const primary of profile.isMobile ? [true, false] : [false]) {
    test(`Approve only shows green for a current approval (${primary ? "primary" : "secondary"})`, async ({ page }) => {
      const mobile = profile.isMobile;
      const bar = page.locator(mobile ? ".phone-actions" : ".desktop-actions");
      const approve = bar.getByRole("button", { name: "Approve", exact: true });
      for (const current of [false, true]) {
        await open(page, mobile ? "mobile" : "desktop", {
          phonePrimary: primary ? "approve" : "comment", rerequested: !current, tier: current ? 5 : 3,
        });
        await expect(approve).toBeEnabled();
        if (!mobile) await expect(bar.locator(".review-rerequested")).toHaveCount(current ? 0 : 1);
        const expected = await approve.evaluate((el, token) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${token})`;
          el.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        }, current ? "--good" : "--text");
        await expect(approve).toHaveCSS("color", expected);
        if (process.env.REVIEW_SHOT) {
          const name = `${platform}-${primary ? "main" : "icon"}-${current ? "approved" : "pending"}`;
          await bar.screenshot({ path: `${process.env.REVIEW_SHOT}/${name}.png` });
        }
      }
    });
  }
});

for (const platform of ["Mac", "Windows", "Ubuntu"]) test.describe(platform, () => {
  test.use(platforms[platform]);

  test("the stack tab lists the chain and walks it", async ({ page }) => {
    await open(page, "desktop");
    await page.evaluate(() => window.view.shortcut("stack"));
    const stack = page.locator(".review-stack");
    await expect(stack.locator("h3")).toHaveText("This PR is #2 of 2 in a stack based on main");
    await expect(stack.locator(".stack-card")).toHaveCount(2);
    await expect(stack.locator(".stack-card.current .stack-title")).toContainText("#7");
    await expect(stack.locator(".stack-trunk code")).toHaveText("main");
    await expect(stack.getByRole("button", { name: "Start at #6" })).toBeVisible();
    if (process.env.STACK_SHOT) await page.screenshot({ path: `${process.env.STACK_SHOT}-mac.png` });
    await stack.locator(".stack-card").first().click();
    expect(await page.evaluate(() => window.selected)).toEqual(["base"]);
  });
});
