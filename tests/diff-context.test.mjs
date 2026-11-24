import assert from "node:assert/strict";
import test from "node:test";
import { alignedFile } from "../ui/diff-alignment.js";
import { contextSections, createDiffContext, diffContextPlan, expandDiffContext } from "../ui/diff-context.js";
import { patchHighlighter } from "../ui/markup.js";

const patch = [
  "@@ -4,3 +4,3 @@", " line 4", "-old 5", "+line 5", " line 6",
  "@@ -11,3 +11,2 @@", " line 11", "-gone", " line 12",
  "@@ -20,2 +19,3 @@", " line 19", "+line 20", " line 21",
].join("\n");
const file = {path: "example.swift", status: "modified", patch};
const text = Array.from({length: 30}, (_, i) => `line ${i + 1}`).join("\n") + "\n";

test("context comes from the matching new revision with both side numbers", () => {
  const plan = diffContextPlan(file);
  assert.deepEqual(plan.gaps.map(gap => gap.count), [3, 4, 6, null]);
  const expansion = expandDiffContext(plan, text.replaceAll("\n", "\r\n"));
  assert.deepEqual(expansion.gaps.map(gap => gap.count), [3, 4, 6, 9]);
  assert.equal(expansion.gaps[2].offset, 1);
  assert.equal(expandDiffContext(plan, "inserted\n" + text), undefined);
  assert.equal(expandDiffContext(plan, text.replace("line 20", "changed line 20")), undefined);
  assert.equal(diffContextPlan({...file, patch: patch.slice(0, -8)}), undefined);
  assert.equal(diffContextPlan({...file, status: "added"}), undefined);
  assert.equal(diffContextPlan({...file, binary: true}), undefined);

  const thin = diffContextPlan({...file, patch: "@@ -5,2 +4,0 @@\n-a\n-b\n@@ -12,0 +11,1 @@\n+line 11"});
  assert.deepEqual(expandDiffContext(thin, text.split("\n").slice(0, 12).join("\n")).gaps.map(
    ({first, count, offset}) => [first, count, offset]
  ), [[1, 4, 0], [5, 6, 2], [12, 1, 1]]);
});

test("context ranges span omitted whitespace hunks without changing edit coordinates", () => {
  const filteredFile = {...file, patch:"@@ -3 +3 @@\n- line 3\n+line 3\n@@ -8 +8 @@\n-old\n+line 8"};
  const filtered = diffContextPlan(filteredFile, true);
  assert.deepEqual(diffContextPlan(filteredFile).gaps.map(gap=>gap.count), [2, 4, null]);
  assert.deepEqual(filtered.gaps.map(gap=>gap.count), [7, null]);
  const expansion = expandDiffContext(filtered, text);
  const state = {expansion, settled:true, reveals:new Map([[0,{top:7,bottom:0}]])};
  const rows = alignedFile(filteredFile, true).pairs;
  const sections = contextSections(filteredFile, rows, state, true);
  assert.deepEqual(sections[0].rows[2][0], {id:-3,type:"context",left:3,right:3,text:"line 3"});
  assert.equal(sections[1].rows.at(-1)[1].right, 8);
});

test("context reveal keeps patch row identities and carries syntax from above the gap", async () => {
  const file = {path: "example.swift", status: "modified", patch: "@@ -3 +3 @@\n-old\n+new"};
  const contents = "/* start\nstill inside\nnew\nend */\nlet done = 1\n";
  const pr = {id: "fixture", headSha: "head", baseRef: "main"};
  let ready;
  const settled = new Promise(resolve => { ready = resolve; });
  const context = createDiffContext({readText: async () => contents, onReady: ready});
  const patch = alignedFile(file, false);
  context.select("fixture", file, pr, 0);
  const pending = contextSections(file, patch.pairs, context.state("fixture", file));
  assert.deepEqual(pending.filter(section => section.gap).map(section => section.gap.live), [false, false]);
  await settled;
  assert.equal(context.reveal("fixture", file, 1, ""), true);
  const state = context.state("fixture", file);
  const sections = contextSections(file, patch.pairs, state);
  assert.deepEqual(sections[1].rows, patch.pairs);
  assert.equal(sections[2].anchor, 1);
  assert.deepEqual(sections[2].rows.map(([line]) => line.id), [-4, -5]);
  const color = patchHighlighter(patch.lines, file.path, state.expansion.lines);
  const [[end], [done]] = sections[2].rows;
  assert.match(color(done), /class="syntax-keyword">let/);
  assert.equal(color(end), '<span class="syntax-comment">end */</span>');
  assert.equal(context.reveal("fixture", file, 1, ""), false);
});

test("an obsolete context response does not repaint the next scope", async () => {
  const requests = [];
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  let changes = 0;
  const context = createDiffContext({readText: request => {
    requests.push(request);
    requestStarted();
    return pending;
  }, onReady: () => changes++});
  const pr = {id: "fixture", headSha: "head", baseRef: "main"};
  context.select("head", file, pr);
  context.select("commit", file, {...pr, commit: "second"}, 0);
  await started;
  assert.deepEqual(requests, [{...pr, commit: "second", path: file.path}]);
  context.select();
  complete(text);
  await pending;
  await Promise.resolve();
  assert.equal(changes, 0);
  assert.equal(context.state("commit", file).settled, true);
  assert.equal(context.state("head", file).settled, false);

  const longText = text + Array.from({length: 150}, (_, i) => `after ${i}`).join("\n");
  let loaded;
  const settled = new Promise(resolve => { loaded = resolve; });
  const next = createDiffContext({readText: async () => longText, onReady: loaded});
  next.select("head", file, pr, 0);
  await settled;
  assert.equal(next.reveal("head", file, 3, "top"), true);
  assert.equal(next.reveal("head", file, 3, ""), true);
  assert.deepEqual(next.state("head", file).reveals.get(3), {top: 120, bottom: 0});
});
