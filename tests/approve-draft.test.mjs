import assert from "node:assert/strict";
import test from "node:test";
import { createDetail } from "../ui/detail.js";
import { composerView } from "../ui/detail-model-drafts.js";

const path = "a.rs";
const pr = { id: "pr", author: "person", title: "Review", updatedSha: "head", baseRef: "main" };
const detail = { pr, preferences: { firstDetailTab: "files" },
  files: [{ path, patch: "@@ -5 +5 @@\n-old\n+new" }], threads: [] };
const tick = () => new Promise(resolve => setImmediate(resolve));

// Desktop screen whose engine holds the approval until the test settles it.
function screen(moves = []) {
  const classes = new Set(["desktop"]);
  const classList = { contains: name => classes.has(name), toggle() {}, remove() {} };
  globalThis.document = { body: { classList } };
  const handlers = new Map();
  const element = {
    innerHTML: "", classList, style: { setProperty() {} },
    querySelector: () => null, addEventListener: (type, handler) => handlers.set(type, handler),
  };
  let settle;
  let detailReads = 0;
  const view = createDetail({
    element, onUpdate: async () => {},
    onApprovalHeld: id => moves.push(["held", id]), onApprovalUndone: id => moves.push(["undone", id]),
    engine: async (action, payload) => {
      if (action === "write") return { approval: "a1" };
      if (action === "awaitApproval") return new Promise(resolve => { settle = resolve; });
      if (action === "detail") {
        detailReads++;
        return detail;
      }
      return null;
    },
  });
  const fire = async (type, event) => { handlers.get(type)(event); await tick(); return element.innerHTML; };
  return {
    detailReads: () => detailReads,
    open: () => view.open(pr.id),
    click: (detailName, value) => fire("click", { target: { closest: () => ({ dataset: { detail: detailName, value } }) } }),
    submit: (write, fields) => fire("submit", {
      preventDefault() {}, submitter: {},
      target: { closest: () => ({ dataset: { write }, fields }) },
    }),
    type: value => fire("input", {
      isComposing: true,
      target: { value, matches: query => query === "[data-write=review] textarea" },
    }),
    approve: async () => { await view.shortcut("approve"); await tick(); },
    settle: async outcome => { settle(outcome); await tick(); },
    composer: async () => { await fire("click", { target: { closest: () => ({ dataset: { detail: "compose", value: "APPROVE" } }) } }); return JSON.stringify(composerView(view.state)); },
  };
}

// Queues one line comment and a summary, then approves. Returns the screen with the hold pending.
async function held(moves, composer = false) {
  const nativeFormData = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(Object.entries(form.fields)); } };
  const s = screen(moves);
  await s.open();
  await s.click("inlineForm", "RIGHT:5");
  await s.submit("line", { body: "Queued question", mode: "queue" });
  await s.type("Approval note");
  if (composer) await s.submit("review", { event: "APPROVE", body: "Approval note" });
  else await s.approve();
  return { s, restore: () => { globalThis.FormData = nativeFormData; } };
}

for (const outcome of ["cancelled", "failed"]) {
  test("the review draft survives an approval that ends " + outcome, async () => {
    const { s, restore } = await held();
    try {
      await s.settle(outcome);
      const html = await s.composer();
      assert.match(html, /Queued question/);
      assert.match(html, /Approval note/);
    } finally { restore(); }
  });
}

test("a sent approval clears the draft", async () => {
  const { s, restore } = await held();
  try {
    await s.settle("sent");
    const html = await s.composer();
    assert.doesNotMatch(html, /Queued question/);
    assert.doesNotMatch(html, /Approval note/);
  } finally { restore(); }
});

test("text added during the hold survives a sent approval", async () => {
  const { s, restore } = await held();
  try {
    await s.type("Added while held");
    await s.click("inlineForm", "RIGHT:5");
    await s.submit("line", { body: "Second question", mode: "queue" });
    await s.settle("sent");
    const html = await s.composer();
    assert.match(html, /Added while held/);
    assert.match(html, /Second question/);
    assert.doesNotMatch(html, /Queued question/);
  } finally { restore(); }
});

for (const [outcome, expected] of [["cancelled", [["held", "pr"], ["undone", "pr"]]], ["sent", [["held", "pr"]]]]) {
  test("approving moves on at once and only Undo moves back: " + outcome, async () => {
    const moves = [];
    const { s, restore } = await held(moves);
    try {
      assert.deepEqual(moves, [["held", "pr"]]);
      assert.equal(s.detailReads(), 1, "moving on doesn't wait for another detail fetch");
      await s.settle(outcome);
      assert.deepEqual(moves, expected);
    } finally { restore(); }
  });
}

test("approving from the composer preserves the draft through Undo", async () => {
  const moves = [];
  const { s, restore } = await held(moves, true);
  try {
    await s.settle("cancelled");
    assert.deepEqual(moves, [["held", "pr"], ["undone", "pr"]]);
    const html = await s.composer();
    assert.match(html, /Queued question/);
    assert.match(html, /Approval note/);
  } finally { restore(); }
});
