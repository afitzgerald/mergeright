import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const origin = "http://conversation.test";
const dev = process.env.CONTRACT_ORIGIN;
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
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.protocol === "blob:") return route.continue();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: fixture(platform, data) });
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    if (url.pathname === "/vue-shim.js") {
      const source = await (await route.fetch({ maxRetries: 5, url: dev + "/detail-store.js" })).text();
      const vue = source.match(/import \{ shallowReactive \} from "([^"]+)"/)[1];
      return route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(vue)};` });
    }
    return route.fulfill({ response: await route.fetch({ maxRetries: 5, url: dev + url.pathname + url.search }) });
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

for (const [platform, agent, width] of [
  ["Mac", "Macintosh", 1024], ["Windows", "Windows NT 10.0", 960], ["Ubuntu", "X11; Linux x86_64", 900],
  ["iPhone", "iPhone", 390], ["Android", "Linux; Android", 412],
]) test.describe(platform, () => {
  const phone = platform === "iPhone" || platform === "Android";
  test.use({ userAgent: `Mozilla/5.0 (${agent})`, viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });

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
    if (phone) await page.locator(".description-card .description-toggle").click();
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
    if (phone) await enlarge.tap();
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
