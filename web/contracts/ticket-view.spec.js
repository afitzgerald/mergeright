import { expect, test } from "@playwright/test";
import { discussion } from "../../tests/fixtures/ticket.mjs";
import { openFixture } from "./open-fixture.js";

const fixture = `
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/review.css">
<link rel="stylesheet" href="/ticket.css">
<link rel="stylesheet" href="/markup.css">
<style>#app { display: flex; } #app > .detail { flex: 1; } .review-content { height: 320px; overflow: auto; }</style>
<div id="app"></div>
<script type="module">
  import { createApp, nextTick } from "/vue-shim.js";
  import DetailPane from "/components/DetailPane.vue";
  import { detailStore } from "/detail-store.js";
  import { createDetail } from "/detail.js";
  import { loadControls } from "/controls.js";
  (await loadControls()).markPointerSelects();
  const params = new URLSearchParams(location.search);
  const platform = params.get("platform") ?? "mac";
  document.body.className = platform === "mobile" ? platform : "desktop " + platform;
  createApp(DetailPane).mount("#app");
  const fixture = ${JSON.stringify(discussion)};
  let issue = structuredClone(fixture);
  if (params.has("wide")) issue.comments.nodes[0].body = "A paragraph long enough that it must wrap inside the card on a phone.\\n\\n| Setting (key) | Applies to | Another wide column | One more column |\\n| --- | --- | --- | --- |\\n| Rate limit (ratelimit) | web, mobile | long cell text here | more long cell text |";
  const writes = window.writes = [];
  window.reads = 0;
  window.copies = [];
  const summary = { ticketUrl: fixture.url, title: "Fixture PR" };
  const view = createDetail({
    element: document.querySelector("#detail"), state: detailStore, flush: nextTick, onUpdate: async () => {},
    async loadPilot() {
      if (window.holdMenu) await new Promise(resolve => { window.finishMenu = resolve; });
      return loadControls();
    },
    async engine(action, { id, ticketId, kind, input, userId, body, parentId, commentId, text } = {}) {
      if (action === "copyText") return window.copies.push(text);
      if (action === "detail") return { pr: { ...summary, id }, body: "Fixture conversation",
        ticketPending: true, preferences: { firstDetailTab: "ticket" } };
      if (action === "detailTicket") {
        window.reads++;
        if (window.holdRead) await new Promise(resolve => { window.finishRead = resolve; });
        if (window.failRead) throw new Error("Ticket unavailable");
        return structuredClone({ ...issue, id: id === "pr" ? issue.id : "other-ticket", title: id === "pr" ? issue.title : "Another issue" });
      }
      if (action !== "write") return null;
      writes.push({ kind, id, ticketId, input, userId, body, parentId, commentId });
      if (window.holdWrite) await new Promise(resolve => { window.finishWrite = resolve; });
      if (kind === "linear:comment") {
        if (window.failComment) throw new Error("Reply unavailable");
        issue.comments.nodes.push({ id: commentId, parentId, body, user: { name: "Pat Lee" } });
      } else if (kind === "linear:update") {
        if ("stateId" in input) issue.state = issue.teamChoices.states.nodes.find(state => state.id === input.stateId);
        if ("priority" in input) { issue.priority = input.priority; issue.title = "Refreshed issue"; }
        if ("assigneeId" in input) issue.assignee = issue.teamChoices.members.nodes.find(person => person.id === input.assigneeId);
        if ("dueDate" in input) issue.dueDate = input.dueDate;
        if (input.removedLabelIds) issue.labels.nodes = issue.labels.nodes.filter(label => !input.removedLabelIds.includes(label.id));
        if (input.addedLabelIds) issue.labels.nodes.push(...issue.teamChoices.labels.nodes.filter(label => input.addedLabelIds.includes(label.id)));
      } else if (kind === "linear:subscribe") {
        issue.subscribers.nodes.push(issue.teamChoices.members.nodes.find(person => person.id === userId));
      } else if (kind === "linear:unsubscribe") {
        issue.subscribers.nodes = issue.subscribers.nodes.filter(person => person.id !== userId);
      }
    },
  });
  window.holdRead = params.has("hold");
  window.failRead = params.has("error");
  window.showPR = (id = "pr") => view.open(id, summary, { ticket: true });
  window.showPR();
</script>`;

async function open(page, query = "") {
  await openFixture(page, fixture, query);
  return page.locator(".ticket-panel");
}

test("the ticket handles initial loading, fallback, and activity with safe markup", async ({ page }) => {
  const ticket = await open(page, "?hold&error");
  await expect(page.getByRole("status", { name: "", exact: true }).filter({ hasText: "Loading ticket…" })).toBeVisible();
  await page.evaluate(() => { window.holdRead = false; window.finishRead(); });
  await expect(ticket.getByText(/Ticket unavailable/)).toBeVisible();
  await expect(ticket.getByRole("link", { name: "Open in Linear" })).toHaveAttribute("href", discussion.url);
  await page.evaluate(() => { window.failRead = false; });
  await ticket.getByRole("button", { name: "Retry Linear ticket" }).click();
  await expect(ticket.getByRole("heading", { name: "Finish work", exact: true })).toBeVisible();
  await ticket.getByRole("button", { name: "Copy link to APP-101" }).click();
  await expect(ticket.getByRole("button", { name: "Copy link to APP-101" })).toHaveAttribute("data-copied", "");
  await expect.poll(() => page.evaluate(() => window.copies)).toEqual([discussion.url]);
  await expect(ticket.locator(".ticket-attachments [data-media-kind=image]")).toHaveAttribute("data-media-label", "Mockup.png");
  await expect(ticket.locator(".ticket-attachments img")).toHaveCount(0);
  await expect(ticket.locator('.ticket-comment [data-media-kind="video"]')).toHaveCount(1);
  await expect(ticket.getByRole("link", { name: "clip" })).toHaveAttribute("href", "https://example.test/y.mov");
  await expect(ticket.getByText("moved from Todo to In progress, then to In review", { exact: false })).toBeVisible();
  await expect(ticket.getByText("changed team from Ops to Engineering", { exact: false })).toBeVisible();
  const events = ticket.getByRole("button", { name: /Show 3 events/ });
  await events.click();
  await expect(ticket.locator("[data-ticket-expanded]")).toBeFocused();
  await expect(ticket.locator('[data-ticket-comment="reply"]')).toHaveCount(0);
});

test("a clicked native field shows no focus ring until a key is pressed", async ({ page }) => {
  const ticket = await open(page, "?platform=generic");
  const status = ticket.getByLabel("Status", { exact: true });
  const menu = status.locator("..");
  const outline = () => menu.evaluate(element => getComputedStyle(element).outlineStyle);
  await status.dispatchEvent("pointerdown");
  await status.focus();
  await status.selectOption("todo");
  await expect(status).toBeFocused();
  expect(await outline()).toBe("none");
  await status.press("Shift");
  expect(await outline()).toBe("solid");
  await page.keyboard.press("Shift+Tab");
  await status.dispatchEvent("pointerdown");
  await page.keyboard.press("Tab");
  await expect(status).toBeFocused();
  expect(await outline()).toBe("solid");
  // Any other select (settings, commit picker) uses the global app.css ring.
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<select id="plain"><option>a</option></select>'));
  const plain = page.locator("#plain");
  const ring = () => plain.evaluate(element => getComputedStyle(element).outlineStyle);
  await plain.dispatchEvent("pointerdown");
  await plain.focus();
  expect(await ring()).not.toBe("solid");
  await plain.press("Shift");
  expect(await ring()).toBe("solid");
});

test("native fields edit only the selected property and support completion and date entry", async ({ page }) => {
  const ticket = await open(page, "?platform=generic");
  await ticket.getByLabel("Status", { exact: true }).selectOption("todo");
  await expect(ticket.getByLabel("Status", { exact: true })).toHaveValue("todo");
  await ticket.getByRole("button", { name: "Mark complete" }).click();
  await ticket.getByRole("button", { name: "Reopen issue" }).click();
  await ticket.getByLabel("Assignee", { exact: true }).selectOption("c");
  await expect(ticket.getByLabel("Assignee", { exact: true })).toHaveValue("c");
  await ticket.getByLabel("Assignee", { exact: true }).selectOption("");
  await expect(ticket.getByLabel("Assignee", { exact: true })).toHaveValue("");
  await expect(ticket.locator("fieldset")).not.toHaveAttribute("disabled", "");
  await ticket.getByLabel("Add or remove subscribers").selectOption("c");
  await expect(ticket.getByLabel("Add or remove subscribers").locator('option[value="c"]')).toHaveText("✓ Cohen");
  await ticket.getByRole("button", { name: "Set a date" }).click();
  await ticket.getByLabel("Due date", { exact: true }).fill("2026-12-27");
  await expect.poll(() => page.evaluate(() => writes.at(-1)?.input)).toEqual({ dueDate: "2026-12-27" });
  await ticket.getByRole("button", { name: "Clear date" }).click();
  await expect(ticket.getByRole("button", { name: "Set a date" })).toBeVisible();
  expect(await page.evaluate(() => writes.map(write => write.input ?? [write.kind, write.userId]))).toEqual([
    { stateId: "todo" }, { stateId: "completed" }, { stateId: "todo" }, { assigneeId: "c" }, { assigneeId: null },
    ["linear:subscribe", "c"], { dueDate: "2026-12-27" }, { dueDate: null },
  ]);
});

test("a wide table scrolls inside a phone comment instead of widening the card", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ticket = await open(page, "?platform=mobile&wide");
  const table = ticket.locator(".ticket-comment .md-table").first();
  await expect(table).toBeVisible();
  const fits = await ticket.locator(".ticket-thread").first().evaluate(thread => {
    const limit = thread.getBoundingClientRect().right;
    return Array.from(thread.querySelectorAll(".markdown, .markdown p, .md-table"), node => node.getBoundingClientRect().right <= limit + 0.5);
  });
  expect(fits.every(Boolean)).toBe(true);
  expect(await table.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
});

for (const platform of ["mac", "mobile"]) {
  test(`${platform} keeps focus, selection, scroll and draft through a revalidated field edit`, async ({ page }) => {
    const ticket = await open(page, `?platform=${platform}`);
    const group = ticket.getByRole("button", { name: "Priority (label)" });
    await group.click();
    const external = page.getByRole("menuitem", { name: "External" });
    await external.click();
    await expect(group).toHaveText("External");
    await expect(group).toBeFocused();
    await page.evaluate(() => { window.holdRead = true; });
    await ticket.getByLabel("Priority", { exact: true }).selectOption("1");
    await expect(ticket.locator("fieldset")).toHaveAttribute("disabled", "");
    const draft = ticket.getByRole("textbox", { name: "Leave a comment…" });
    await draft.fill("A draft typed during revalidation");
    const before = await draft.evaluate(field => {
      field.focus();
      field.setSelectionRange(2, 7, "backward");
      window.editor = field;
      return field.closest(".review-content").scrollTop;
    });
    await page.evaluate(() => { window.holdRead = false; window.finishRead(); });
    await expect(ticket.getByRole("heading", { name: /Refreshed issue/ })).toBeVisible();
    await expect(ticket.locator("fieldset")).not.toHaveAttribute("disabled", "");
    expect(await draft.evaluate(field => ({
      identity: window.editor === field, focused: document.activeElement === field, selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
      scroll: field.closest(".review-content").scrollTop,
    }))).toEqual({ identity: true, focused: true, selection: [2, 7, "backward"], scroll: before });
  });
}

test("failed replies preserve the draft and retry with the same UUID until the text changes", async ({ page }) => {
  const ticket = await open(page);
  const thread = ticket.locator('.ticket-thread:has([data-ticket-comment="root"])');
  const draft = thread.getByRole("textbox");
  const send = thread.getByRole("button", { name: "Send reply" });
  await page.evaluate(() => { window.failComment = true; });
  await draft.fill("Ask @be");
  await thread.getByRole("button", { name: "Bea @bea" }).click();
  await expect(draft).toHaveValue("Ask @bea ");
  await send.click();
  await expect(thread.getByRole("status")).toHaveText(/Reply unavailable/);
  await expect(draft).toHaveValue("Ask @bea ");
  await send.click();
  await expect(thread.getByRole("status")).toHaveText(/Reply unavailable/);
  await draft.fill("Edited reply");
  await page.evaluate(() => { window.failComment = false; });
  await send.click();
  await expect(thread.getByText("Edited reply")).toBeVisible();
  await expect(draft).toHaveValue("");
  const [first, retry, edit] = await page.evaluate(() => writes);
  expect(first).toMatchObject({ kind: "linear:comment", body: "Ask https://linear.app/example/profiles/bea", parentId: "root" });
  expect(first.commentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(retry.commentId).toBe(first.commentId);
  expect(edit.commentId).not.toBe(first.commentId);
});

test("a delayed shared picker does not open for a superseded ticket", async ({ page }) => {
  const ticket = await open(page);
  const trigger = ticket.getByRole("button", { name: "Add or remove subscribers" });
  await page.evaluate(() => { window.holdMenu = true; });
  await trigger.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(async () => {
    await window.showPR("other");
    window.holdMenu = false;
    window.finishMenu();
  });
  await expect(ticket.getByRole("heading", { name: /Another issue/ })).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("menuitemcheckbox")).toHaveCount(0);
  await trigger.press("Enter");
  const bea = page.getByRole("menuitemcheckbox", { name: "Bea" });
  await expect(bea).toHaveAttribute("aria-checked", "true");
  await bea.click();
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => writes)).toEqual([{ kind: "linear:unsubscribe", id: "other", ticketId: "other-ticket", userId: "b" }]);
});

test("a late successful edit refreshes a reopened issue without replacing its new draft", async ({ page }) => {
  const ticket = await open(page);
  await page.evaluate(() => { window.holdWrite = true; });
  await ticket.getByLabel("Priority", { exact: true }).selectOption("1");
  await expect(ticket.locator("fieldset")).toHaveAttribute("disabled", "");
  await page.evaluate(() => window.showPR("other"));
  await expect(ticket.getByRole("heading", { name: /Another issue/ })).toBeVisible();
  await page.evaluate(() => window.showPR());
  await expect(ticket.getByRole("heading", { name: /Finish work/ })).toBeVisible();
  const draft = ticket.getByRole("textbox", { name: "Leave a comment…" });
  await draft.fill("New draft");
  await page.evaluate(() => window.finishWrite());
  await expect(ticket.getByRole("heading", { name: /Refreshed issue/ })).toBeVisible();
  await expect(draft).toHaveValue("New draft");
  await expect(draft).toBeFocused();
});

test("a ticket draft survives tab switches and a pull request round trip, without leaking across pull requests", async ({ page }) => {
  const ticket = await open(page);
  const draft = () => page.locator(".ticket-panel").getByRole("textbox", { name: "Leave a comment…" });
  await draft().fill("A half-typed comment");
  for (const tab of ["files", "checks", "conversation"]) {
    await page.locator(`.desktop-tabs [data-detail="tab"][data-value="${tab}"]`).click();
    await expect(page.locator(".ticket-panel")).toHaveCount(0);
    await page.locator('.desktop-tabs [data-detail="tab"][data-value="ticket"]').click();
    await expect(draft()).toHaveValue("A half-typed comment");
  }
  await page.evaluate(() => window.showPR("other"));
  await expect(draft()).toHaveValue("");
  await draft().fill("Another pull request's draft");
  await page.evaluate(() => window.showPR("pr"));
  await expect(draft()).toHaveValue("A half-typed comment");
  await page.evaluate(() => window.showPR("other"));
  await expect(draft()).toHaveValue("Another pull request's draft");
  await expect(ticket).toBeVisible();
});
