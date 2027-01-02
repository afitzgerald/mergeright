import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openFixture } from "./open-fixture.js";
import { platforms } from "./platforms.js";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const origin = "http://assignees.test";

const fixture = `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<button id="trigger" style="position:fixed;right:12px;bottom:12px">Manage assignees</button>
<script type="module">
  import { createAssigneePicker } from "/pr-assignees.js";
  const params = new URLSearchParams(location.search);
  const mobile = params.has("mobile");
  document.body.classList.toggle("mobile", mobile);
  const scenario = params.get("scenario");
  const roster = [
    { id: "u1", login: "octocat", name: "The Octocat", avatarUrl: "" },
    { id: "u2", login: "ada", name: "Ada", avatarUrl: "" },
    { id: "u3", login: "priya", name: "Priya", avatarUrl: "" },
    { id: "u4", login: "sam", name: "Sam", avatarUrl: "" },
  ];
  let assignees = [{ login: "priya", name: "Priya", avatarUrl: "" }];
  const writes = window.writes = [];
  const refreshes = window.refreshes = [];
  const trigger = document.querySelector("#trigger");
  let unavailable = false;
  window.picker = createAssigneePicker({
    mobile,
    trigger: () => trigger,
    getContext: (id) => ({
      assignees: id === "current" ? [{ login: "sam", name: "Sam", avatarUrl: "" }] : assignees,
      viewer: roster[0],
    }),
    refresh: async id => refreshes.push(id),
    engine: async (_, { kind, id, login, assigned }) => {
      if (id === "current" && kind === "searchAssignees") return [roster[3]];
      if (scenario === "read" && kind === "searchAssignees") {
        return new Promise(resolve => { window.finish = () => resolve([roster[1]]); });
      }
      if (kind === "searchAssignees") {
        window.searchCount = (window.searchCount ?? 0) + 1;
        if (unavailable) throw new Error("Cannot read assignable users.");
        return roster;
      }
      writes.push({ kind, login, assigned });
      if (scenario === "save") await new Promise(resolve => { window.finish = resolve; });
      if (scenario === "reject") throw new Error("Rejected @" + login);
      if (scenario === "fail") {
        unavailable = true;
        window.reconnect = () => { unavailable = false; };
        throw new Error("Could not assign @" + login + ".");
      }
      if (assigned) {
        const match = roster.find(u => u.login === login) ?? { login, name: login, avatarUrl: "" };
        if (!assignees.some(u => u.login === login)) assignees = [...assignees, match];
      } else {
        assignees = assignees.filter(u => u.login !== login);
      }
      return assignees;
    },
  });
  trigger.onclick = () => window.picker.open("pr");
</script>`;

async function open(page, query = "") {
  await openFixture(page, fixture, query);
  await page.waitForFunction(() => window.picker);
  await page.getByRole("button", { name: "Manage assignees" }).click();
  return page.getByRole("dialog", { name: "Assignees" });
}

test("positions the popover, self-assigns, toggles users, supports direct login, and returns focus", async ({ page }) => {
  const dialog = await open(page);
  const search = dialog.getByRole("searchbox");
  await expect(search).toBeFocused();
  expect((await dialog.boundingBox()).y).toBeLessThan((await page.locator("#trigger").boundingBox()).y);

  await expect(dialog.locator('[data-assignee-login="priya"]')).toHaveAttribute("aria-pressed", "true");
  await dialog.locator("[data-assignee-self]").click();
  await expect(dialog.locator("[data-assignee-self]")).toContainText("Unassign yourself");
  await expect(dialog.locator('[data-assignee-login="octocat"]')).toHaveAttribute("aria-pressed", "true");

  await dialog.locator('[data-assignee-login="priya"]').click();
  await expect(dialog.locator('[data-assignee-login="priya"]')).toHaveAttribute("aria-pressed", "false");

  await search.fill("@newperson");
  await dialog.locator("[data-assignee-direct]").click();
  await expect(dialog.locator('[data-assignee-login="newperson"]')).toHaveAttribute("aria-pressed", "true");

  expect(await page.evaluate(() => ({ writes, refreshes }))).toEqual({
    writes: [
      { kind: "setAssignee", login: "octocat", assigned: true },
      { kind: "setAssignee", login: "priya", assigned: false },
      { kind: "setAssignee", login: "newperson", assigned: true },
    ],
    refreshes: ["pr", "pr", "pr"],
  });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#trigger")).toBeFocused();
});

test("reports rejected assignee writes and allows reloading users", async ({ page }) => {
  const dialog = await open(page, "?scenario=fail");
  await dialog.locator('[data-assignee-login="ada"]').click();
  await expect(dialog.getByText("Could not assign @ada.", { exact: false })).toBeVisible();
  await page.evaluate(() => window.reconnect());
  await dialog.getByRole("button", { name: "Reload users" }).click();
  await expect(dialog.locator('[data-assignee-login="ada"]')).toBeVisible();
});

test("closing during the first import cancels the previous PR's picker", async ({ page }) => {
  await openFixture(page, fixture);
  await page.waitForFunction(() => window.picker);
  await page.evaluate(async () => {
    const stale = window.picker.open("pr");
    window.picker.close();
    await Promise.all([stale, window.picker.open("current")]);
  });
  await expect(page.locator(".pr-assignee-picker[open]")).toHaveCount(1);
  await expect(page.locator('[data-assignee-login="sam"]')).toHaveAttribute("aria-pressed", "true");
  await page.locator("[data-assignee-self]").click();
  await expect.poll(() => page.evaluate(() => window.refreshes)).toEqual(["current"]);
});

test("reopening the same PR follows the pending assignment", async ({ page }) => {
  const dialog = await open(page, "?scenario=save");
  const self = dialog.locator("[data-assignee-self]");
  await self.click();
  await page.waitForFunction(() => window.finish);
  await dialog.locator("[data-assignee-done]").click();
  await page.locator("#trigger").click();
  await expect(self).toBeDisabled();
  await page.evaluate(() => window.finish());
  await expect(self).toBeEnabled();
  await expect(self).toContainText("Unassign yourself");
  await expect(dialog.locator('[data-assignee-login="octocat"]')).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.writes)).toHaveLength(1);
});

test("a delayed user search preserves a rejected direct assignment", async ({ page }) => {
  const dialog = await open(page, "?scenario=reject");
  await page.waitForFunction(() => window.searchCount === 1);
  await dialog.getByRole("searchbox").evaluate(input => {
    input.value = "@invalid";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    queueMicrotask(() => document.querySelector("[data-assignee-direct]").click());
  });
  await page.waitForFunction(() => window.searchCount === 2);
  await expect(dialog.locator(".pr-label-error")).toContainText("Rejected @invalid");
});

test("stale assignee search leaves the next PR picker intact", async ({ page }) => {
  const dialog = await open(page, "?scenario=read");
  await page.waitForFunction(() => window.finish);
  await page.evaluate(async () => {
    window.picker.close();
    await window.picker.open("current");
    window.finish();
  });
  await expect(dialog.locator('[data-assignee-login="sam"]')).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.locator('[data-assignee-login="ada"]')).toHaveCount(0);
});

test("phone assignee sheet supports detents without stealing search focus", async ({ page }) => {
  const dialog = await open(page, "?mobile");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("searchbox")).not.toBeFocused();
  const detent = dialog.locator(".pr-label-detent");
  await detent.press("Enter");
  await expect(detent).toHaveAttribute("aria-expanded", "true");
  for (const expected of ["false", null]) {
    const box = await detent.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 55);
    await page.mouse.up();
    if (expected) await expect(detent).toHaveAttribute("aria-expanded", expected);
    else await expect(dialog).toBeHidden();
  }
  await expect(page.locator("#trigger")).toBeFocused();
});

for (const [platform, profile] of Object.entries(platforms)) test.describe(`${platform} built app`, () => {
  test.use(profile);

  test("shows non-author assignees on rows and manages assignees in the detail header", async ({ page }, info) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
      return route.fulfill({ path: join(dist, url.pathname === "/" ? "index.html" : url.pathname) });
    });
    await page.addInitScript(() => {
      const state = {
        selected: undefined,
        bucket: "needsMyReview",
        assignees: [{ login: "priya", name: "Priya", avatarUrl: "" }],
        roster: [
          { id: "u1", login: "octocat", name: "The Octocat", avatarUrl: "" },
          { id: "u2", login: "priya", name: "Priya", avatarUrl: "" },
          { id: "u3", login: "sam", name: "Sam", avatarUrl: "" },
        ],
      };
      const botRow = () => ({
        id: "demo:104", accountId: "demo", number: 104, repo: "acme/infra", owner: "acme",
        title: "Bump aws-sdk from 3.590.0 to 3.601.0",
        author: "dependabot[bot]", authorDisplayName: "Dependabot", authorAvatarUrl: "",
        updated: 1700000000, lastActivityAt: 1700000000, created: 1699950000,
        checks: "success", state: "open", reviewDecision: "review_required",
        hasApprovedReview: false, unresolvedThreads: 0, conflicted: false, draft: false,
        labels: [{ name: "dependencies", color: "0366d6" }],
        assignees: state.assignees,
        mine: false, viewerDidAuthor: false, viewerCanReview: true,
        assignedToViewer: state.assignees.some(a => a.login === "octocat"),
        additions: 6, deletions: 6, changedFiles: 1,
        updatedSha: "sha104", headRef: "dependabot/npm/aws-sdk", baseRef: "main",
        bucket: "needsMyReview", tier: 6, reason: "Waiting 14 hours for your review",
        rankExplanation: ["Needs my review: your review is requested."],
        ready: false, looksReadyToMerge: false, mergeStatus: { reasons: ["Needs an approving review"] },
        phonePrimary: "approve",
      });
      const selfRow = () => ({
        id: "demo:201", accountId: "demo", number: 201, repo: "acme/platform", owner: "acme",
        title: "Introduce the retry budget type",
        author: "octocat", authorDisplayName: "The Octocat", authorAvatarUrl: "",
        updated: 1700000000, lastActivityAt: 1700000000, created: 1699900000,
        checks: "success", state: "open", reviewDecision: "approved",
        hasApprovedReview: true, unresolvedThreads: 0, conflicted: false, draft: false,
        labels: [],
        assignees: [{ login: "octocat", name: "The Octocat", avatarUrl: "" }],
        mine: true, viewerDidAuthor: true, viewerCanReview: false, assignedToViewer: true,
        additions: 120, deletions: 14, changedFiles: 5,
        updatedSha: "sha201", headRef: "octocat/retry-budget", baseRef: "main",
        bucket: "mine", tier: 0, reason: "Yours, approved and mergeable",
        rankExplanation: ["My pull requests: you opened it."],
        ready: true, looksReadyToMerge: true, mergeStatus: { reasons: [] },
        phonePrimary: "merge",
      });
      window.__TAURI__ = {
        event: { listen: async () => {} },
        core: {
          async invoke(command, args) {
            if (command === "desktop_take_links") return [];
            if (command === "desktop_system_symbols") return {};
            if (command !== "mergeright") return;
            if (args.action === "select") {
              state.selected = args.payload?.id;
              return true;
            }
            if (args.action === "detail") {
              if (!window.finishDetail) await new Promise(resolve => { window.finishDetail = resolve; });
              const pr = args.payload?.id === "demo:201" ? selfRow() : botRow();
              return {
                pr, ranked: pr, body: "Bumps aws-sdk.", state: "open", draft: false,
                canUpdate: true, baseRef: pr.baseRef, headRef: pr.headRef,
                additions: pr.additions, deletions: pr.deletions,
                labels: pr.labels, assignees: state.cachedAssignees ?? pr.assignees,
                errors: state.cachedAssignees ? { detail: "Offline" } : {},
                comments: [], reviews: [], reviewers: [], commits: [], files: [],
                checks: [], threads: [], timeline: [], mergeMethods: ["merge"],
              };
            }
            if (args.action === "write") {
              if (args.payload?.kind === "searchAssignees") return state.roster;
              if (args.payload?.kind === "setAssignee") {
                const { login, assigned } = args.payload;
                if (assigned) {
                  const found = state.roster.find(u => u.login === login) ?? { login, name: login, avatarUrl: "" };
                  if (!state.assignees.some(u => u.login === login)) state.assignees = [...state.assignees, found];
                } else {
                  state.cachedAssignees = state.assignees;
                  state.assignees = state.assignees.filter(u => u.login !== login);
                }
                return state.assignees;
              }
            }
            if (args.action === "snapshot") {
              const b = botRow();
              const s = selfRow();
              const selectedRow = state.selected === "demo:201" ? s : state.selected === "demo:104" ? b : undefined;
              return {
                accounts: 2, enabledAccounts: 2,
                accountRows: [
                  { id: "other", login: "sam", enabled: true },
                  { id: "demo", host: "https://github.com", login: "octocat", displayName: "The Octocat", avatarUrl: "", enabled: true },
                ],
                selected: state.selected, selectedRow,
                sections: {
                  needsMyReview: [{ id: "6", title: "Review overdue", rows: [b] }],
                  mine: [{ id: "0", title: "Ready to merge", rows: [s] }],
                },
                filters: [], tray: { attentionCount: 1 },
                buckets: [
                  { id: "needsMyReview", title: "Needs my review", total: 1, shown: 1 },
                  { id: "mine", title: "Mine", total: 1, shown: 1 },
                ],
              };
            }
          },
        },
      };
    });

    await page.goto(origin);
    const botItem = page.locator('button.row[data-pr="demo:104"]');
    await expect(botItem.locator(".row-assignee")).toContainText("Priya");

    // Author-only assignee does not clutter the authored PR row in Mine.
    const nav = page.locator(profile.isMobile ? "#bottom-tabs" : "#buckets");
    const mineButton = nav.getByRole("button", { name: /Mine/ });
    if (profile.isMobile) await mineButton.tap();
    else await mineButton.click();
    const selfItem = page.locator('button.row[data-pr="demo:201"]');
    await expect(selfItem).toBeVisible();
    await expect(selfItem.locator(".row-assignee")).toHaveCount(0);

    // Return to Review, open the Dependabot PR, verify header assignee, and self-assign.
    const reviewButton = nav.getByRole("button", { name: /Review|Needs my review/ });
    if (profile.isMobile) await reviewButton.tap();
    else await reviewButton.click();
    if (profile.isMobile) await botItem.tap();
    else await botItem.click();

    await expect(page.locator(".assignee-chip")).toContainText("Priya");
    const manage = page.locator('[data-detail="manageAssignees"]');
    if (profile.isMobile) await manage.tap();
    else await manage.click();

    const dialog = page.getByRole("dialog", { name: "Assignees" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-assignee-self]")).toContainText("@octocat");
    await page.evaluate(() => window.finishDetail());
    await dialog.locator("[data-assignee-self]").click();
    await expect(dialog.locator("[data-assignee-self]")).toContainText("Unassign yourself");

    if (process.env.ASSIGNEE_SHOTS && (platform === "Mac" || platform === "iPhone")) {
      for (const scheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.screenshot({ path: join(process.env.ASSIGNEE_SHOTS, `${platform.toLowerCase()}-${info.project.name}-${scheme}.png`) });
      }
    }

    await expect(page.locator(".assignee-chip")).toHaveCount(2);
    // The write succeeds, then the detail request falls back to the old conversation.
    const priya = dialog.locator('[data-assignee-login="priya"]');
    await priya.click();
    await expect(priya).toBeEnabled();
    await expect(priya).toHaveAttribute("aria-pressed", "false");
    await dialog.locator("[data-assignee-done]").click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".assignee-chip")).toHaveCount(1);
    await expect(page.locator(".assignee-chip")).toContainText("The Octocat");
    expect(errors).toEqual([]);
  });
});
