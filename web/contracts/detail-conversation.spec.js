import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const origin = "http://conversation.test";
const dev = process.env.CONTRACT_ORIGIN;
const detail = JSON.parse(readFileSync(new URL("../../tests/fixtures/conversation.json", import.meta.url), "utf8"));
const fixture = platform => `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { height: 900px; display: flex; } #app > .detail { flex: 1; }</style>
<div id="app"></div>
<script type="module">
  import { createApp } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  import { createIslands } from "/detail-islands.js";
  document.body.className = ${JSON.stringify(platform)};
  createApp(DetailPane).mount("#app");
  const detail = ${JSON.stringify(detail)};
  const view = createDetail({
    element: document.querySelector("#detail"), host: document.querySelector(".detail-legacy"),
    state: detailStore, mountIslands: createIslands(detailStore), onUpdate: async () => {},
    async engine(action) { return action === "detail" ? detail : null; },
  });
  window.opened = view.open(detail.pr.id, detail.pr);
</script>`;

async function open(page, platform) {
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture(platform) });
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
  await expect(pane.locator(".timeline-panel details.commit-line summary")).toContainText("pushed 2 commits");
  await expect(pane.locator(".timeline-panel .review-event")).toContainText("approved these changes");
  await expect(pane.locator(".timeline-event .pr-label-chip")).toHaveText("label-marker");
  const text = await pane.innerText();
  expect(ascending(order(text, ["Changes requested", "Validate the input marker first.", "First answer marker.", "Second answer marker.",
    "1 unresolved thread", "Other unresolved marker.", "opened this pull request", "Earlier quote stays chronological.", "Bot verdict marker.",
    "pushed 2 commits", "Unrelated comment marker.", "converted this pull request to draft", "Later commit marker.", "approved these changes",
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
