import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { platforms } from "./platforms.js";
import { openFixture } from "./open-fixture.js";

const detail = JSON.parse(readFileSync(new URL("../../tests/fixtures/conversation.json", import.meta.url), "utf8"));
const fixture = (platform, data) => `
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 900px; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  import { desktop, mac } from "/platform.js";
  document.body.className = ${JSON.stringify(platform)} ?? (mac ? "desktop mac" : desktop ? "desktop" : "mobile");
  createApp(DetailPane).mount("#app");
  const detail = ${JSON.stringify(data)};
  const view = createDetail({
    element: document.querySelector("#detail"),
    state: detailStore, flush: nextTick, onUpdate: async () => {},
    async engine(action, payload) {
      if (action === "attachment") return window.loadAttachment(payload);
      return action === "detail" ? detail : null;
    },
  });
  window.opened = view.open(detail.pr.id, detail.pr);
</script>`;

async function open(page, platform, data = detail) {
  await openFixture(page, fixture(platform, data));
  await page.evaluate(() => window.opened);
}

// Section order in the pane's text: blockers first, then the timeline.
const order = (text, markers) => markers.map(marker => text.indexOf(marker));
const ascending = indexes => indexes.every((index, at) => index >= 0 && (at === 0 || index > indexes[at - 1]));

test("the Mac conversation pins the standing request, then unresolved threads, then the timeline", async ({ page }) => {
  await open(page, "desktop");
  const pane = page.locator("#detail .review-content");
  await expect(pane.locator(".conversation-card h3").first()).toHaveText("Changes requested");
  await expect(pane.locator(".unresolved-threads h3")).toContainText("1 unresolved thread");
  await expect(pane.locator(".unresolved-threads .thread-group-path")).toHaveText("other.ts");
  // Own threads of the request sit inside it: one open, one resolved.
  await expect(pane.locator(".conversation-card .thread-card")).toHaveCount(2);
  await expect(pane.locator(".conversation-card .thread-card.resolved")).toHaveCount(1);
  await expect(pane.locator(".conversation-card .thread-card").first().locator(".thread-card-line")).toHaveText("Line 3");
  await expect(pane.locator(".conversation-card .activity")).toHaveCount(3);
  await expect(pane.locator(".timeline-panel > .opening-event").first()).toContainText("opened this pull request");
  await expect(pane.locator(".timeline-panel .commit-line")).toHaveCount(2);
  await expect(pane.locator(".timeline-panel details.commit-line summary")).toContainText("authored 2 commits");
  await expect(pane.locator(".timeline-panel .review-event")).toContainText("approved these changes");
  await expect(pane.locator(".timeline-event .pr-label-chip")).toHaveText("label-marker");
  const text = await pane.innerText();
  expect(ascending(order(text, ["Changes requested", "Validate the input marker first.", "First answer marker.", "Second answer marker.",
    "1 unresolved thread", "Other unresolved marker.", "opened this pull request", "Earlier quote stays chronological.", "Bot verdict marker.",
    "authored 2 commits", "Unrelated comment marker.", "converted this pull request to draft", "Later commit marker.", "approved these changes",
    "Later neutral review marker."]))).toBe(true);
  // The pinned replies stay out of the timeline.
  await expect(pane.locator(".timeline-panel")).not.toContainText("First answer marker.");
  await expect(page.locator(".desktop-comment textarea")).toBeVisible();
  await expect(page.locator(".desktop-comment button")).toBeDisabled();
  // A thread card discloses; the quote button is a delegated control.
  await expect(pane.locator(".activity-quote").first()).toHaveAttribute("data-detail", "quoteComment");
  if (process.env.CONVERSATION_SHOT) await page.locator("#app").screenshot({ path: process.env.CONVERSATION_SHOT });
});

test("the phone conversation lists blockers, the counted history and the folded description", async ({ page }) => {
  await open(page, "mobile");
  const pane = page.locator("#detail .review-content");
  await expect(pane.locator(".conversation-card h3")).toContainText(["Changes requested", "Unresolved threads (1)", "Conversation (10)"]);
  await expect(pane.locator(".phone-thread")).toHaveCount(3);
  await expect(pane.locator(".conversation-history .timeline-comment")).toHaveCount(6);
  await expect(pane.locator(".conversation-history .commit-line")).toHaveCount(2);
  await expect(pane.locator(".conversation-history .bot-tag")).toHaveCount(1);
  await expect(pane.locator(".timeline-comment .verdict").first()).toBeVisible();
  const text = await pane.textContent();
  expect(ascending(order(text, ["Changes requested", "First answer marker.", "Unresolved threads (1)", "Conversation (10)", "Later neutral review marker."]))).toBe(true);
  await expect(pane.locator(".timeline-comment.quote-reply")).toHaveCount(2);
});

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);

  test("mixed commits show the author count and individual attribution", async ({ page }) => {
    const names = ["Ada", "Grace", "Lin", "Kim", "Max", "Jo", "Ali", "Sam", "Lee", "Pat"];
    const commits = Array.from({ length: 84 }, (_, i) => ({
      author: { name: names[i % 10], user: { login: names[i % 10].toLowerCase() } },
      sha: `abc${1000 + i}`, createdAt: "2026-09-02T09:03:00Z",
      message: ["Cache the review queue", "Update dependencies", "Fix keyboard navigation"][i % 3],
    }));
    await open(page, profile.isMobile ? "mobile" : "desktop", { ...detail, commits });
    const group = page.locator("details.commit-line");
    await expect(group.locator("summary")).toContainText("84 commits by 10 authors");
    await expect(group.locator("summary")).not.toContainText(/ada|pushed/i);
    await group.locator("summary").click();
    await expect(group.locator("li")).toHaveCount(84);
    await expect(group.locator("li").nth(1)).toContainText(/grace\s+abc1001 Update dependencies/i);
    if (process.env.COMMITS_SHOT && platform === "Mac") {
      await group.evaluate(el => el.scrollIntoView());
      const box = await group.boundingBox();
      await page.screenshot({ path: process.env.COMMITS_SHOT, clip: { ...box, height: 173 } });
    }
  });

  test("the PR author's open comment stays in the conversation without a resolution blocker", async ({ page }) => {
    const own = { id: "author-note", resolved: false, path: "notes.md", line: 2,
      comments: [{ id: "note", author: "AUTHOR", body: "Follow-up work is planned." }] };
    await open(page, profile.isMobile ? "mobile" : "desktop", { ...detail, reviews: [], threads: [own] });
    const pane = page.locator("#detail .review-content");
    await expect(pane.locator(".unresolved-threads, .review-block:has(> h3:text-is('Unresolved threads (1)'))")).toHaveCount(0);
    await expect(pane.locator(".author-threads")).toContainText("Author comments");
    await expect(pane.locator(".author-comment .thread-status, .author-comment .thread-card-status")).toHaveText("Comment");
    if (profile.isMobile) await expect(pane.locator(".author-threads .thread-path")).toContainText("notes.md:2");
    else await expect(pane.locator(".author-threads .thread-card-line")).toHaveText("notes.md:2");
    await expect(page.locator(".tab-indicator")).toHaveCount(0);
    if (process.env.AUTHOR_COMMENT_SHOT && platform === "Mac") await pane.locator(".author-threads").screenshot({ path: process.env.AUTHOR_COMMENT_SHOT });
  });

  test("the conversation shows and enlarges screenshots in expandable tables", async ({ page }) => {
    const assets = "https://github.com/user-attachments/assets";
    const body = [
      "## Screenshots", "<details open><summary>Review</summary>", "",
      "Example | Before | After", "---|---|---",
      `Navigation | ![Inbox](${assets}/abc) | ![Files](${assets}/def)`, "", "</details>",
      "<details><summary>More examples</summary>", "",
      `| Check |\n| --- |\n| ![Checks](${assets}/fed) |`, "", "</details>",
    ].join("\n");
    const requests = [];
    await page.exposeFunction("loadAttachment", payload => {
      requests.push(payload);
      const name = { abc: "inbox", def: "files", fed: "checks" }[payload.url.split("/").pop()];
      return { mime: "image/png", base64: readFileSync(new URL(`../../docs/screenshots/${name}.png`, import.meta.url), "base64") };
    });
    await open(page, null, { pr: detail.pr, preferences: detail.preferences, body });
    if (profile.isMobile) await page.locator(".description-card .description-toggle").click();
    const groups = page.locator(".markdown .md-disclosure");
    await expect(groups.first()).toHaveJSProperty("open", true);
    await expect(groups.last()).toHaveJSProperty("open", false);
    const table = groups.first().locator(".md-table");
    await table.scrollIntoViewIfNeeded();
    await expect(table.getByRole("img", { name: "Inbox" })).toBeVisible();
    await expect(table.getByRole("img", { name: "Files" })).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests).toContainEqual({ id: detail.pr.id, kind: "image", url: `${assets}/def` });
    expect(await table.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

    const enlarge = table.getByRole("button", { name: "Enlarge Files" });
    if (profile.isMobile) await enlarge.tap();
    else await enlarge.click();
    const viewer = page.getByRole("dialog", { name: "Files" });
    await expect(viewer.getByRole("img")).toBeVisible();
    await expect(viewer.getByRole("link")).toHaveAttribute("href", `${assets}/def`);
    await viewer.getByRole("button", { name: "Done" }).click();
    await groups.first().locator("summary").click();
    await groups.last().locator("summary").click();
    await expect(groups.last().getByRole("img", { name: "Checks" })).toBeVisible();
    expect(requests).toHaveLength(3);
  });
});
