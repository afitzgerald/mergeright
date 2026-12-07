import assert from "node:assert/strict";
import test from "node:test";
import { createDetailState } from "../ui/detail-state.js";
import { clearSentDraft, composerView, hasQueuedDraft, resetDraft, selectDraft } from "../ui/detail-model-drafts.js";

const state = (extra = {}) => Object.assign(createDetailState(), { summary: { id: "a", number: 7, repo: "acme/x" }, ...extra });

test("a draft stays with its pull request while another is open", () => {
  const s = state({ selected: "a" });
  selectDraft(s, "a");
  s.queued.push({ path: "f.rs", line: 4, body: "q" });
  s.drafts.get("a").summary = "typed";
  s.composer = "review";
  selectDraft(s, "b");
  assert.deepEqual([s.queued, s.composer, hasQueuedDraft(s, "b")], [[], undefined, false]);
  selectDraft(s, "a");
  assert.equal(s.queued, s.drafts.get("a").lines, "queueing writes the draft");
  assert.deepEqual([hasQueuedDraft(s, "a"), s.drafts.get("a").summary], [true, "typed"]);
});

test("a sent approval clears only what it sent", () => {
  const s = state();
  selectDraft(s, "a");
  const sent = { summary: "one", lines: [...s.queued, { body: "x" }] };
  s.drafts.get("a").lines.push(sent.lines[0], { body: "later" });
  s.drafts.get("a").summary = "one";
  clearSentDraft(s, "a", sent);
  assert.deepEqual(s.drafts.get("a").lines.map(l => l.body), ["later"]);
  resetDraft(s, "a");
  assert.deepEqual([s.drafts.get("a").lines.length, s.drafts.get("a").summary], [0, ""]);
});

test("the phone sheet needs text or a queued line unless it approves", () => {
  const s = state({ selected: "a", mobile: true, composer: "REQUEST_CHANGES" });
  selectDraft(s, "a");
  s.composer = "REQUEST_CHANGES";
  assert.deepEqual([composerView(s).heading, composerView(s).submit, composerView(s).disabled], ["Request changes", "Request", true]);
  s.composer = "APPROVE";
  assert.equal(composerView(s).disabled, false);
  s.composer = "comment";
  s.draftQuote = "> quoted";
  assert.deepEqual([composerView(s).text, composerView(s).decision, composerView(s).disabled], ["> quoted", "COMMENT", false]);
});
