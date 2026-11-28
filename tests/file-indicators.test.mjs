import assert from "node:assert/strict";
import test from "node:test";
import { createFileIndicators } from "../ui/file-indicators.js";
import { filesConflictingWithBase } from "../ui/vendor/hunkwork/index.js";

const pr = {id: "one", updatedSha: "head", baseRef: "main", conflicted: true};
const failed = {id: "job", name: "tests", state: "failure", completedAt: "first"};
const revision = {id: "one", headSha: "head", baseRef: "main"};
const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
};
const turn = () => new Promise(resolve => setImmediate(resolve));

test("file indicators load separately, ignore old heads, and strip markers after the PR clears", async () => {
  const calls = [];
  const ready = [];
  const model = createFileIndicators({engine: (action, payload) => {
    const pending = defer();
    calls.push({action, payload, pending});
    return pending.promise;
  }, onChange: () => ready.push(model.state())});
  model.select(pr, [failed], 1);
  await turn();
  assert.deepEqual(calls.map(({action, payload}) => [action, payload]), [
    ["fileFailures", revision], ["baseChangedPaths", revision],
  ]);
  calls[1].pending.resolve(["src/previous.js"]);
  await turn();
  assert.equal(ready.length, 1);
  assert.deepEqual(model.state().basePaths, ["src/previous.js"]);
  assert.deepEqual([...filesConflictingWithBase([{path:"src/latest.js", previousPath:"src/previous.js"}, {path:"README.md"}],
    model.state().basePaths)], ["src/latest.js"]);

  model.select({...pr, updatedSha: "another", conflicted:false});
  calls[0].pending.resolve([{excerpt:["old.js:2"]}]);
  await turn();
  assert.equal(ready.length, 1);
  assert.deepEqual(model.state(), {failures: [], basePaths: []});
});

test("failure excerpts reuse a check snapshot and base paths expire after one minute", async () => {
  let clock = 0;
  const calls = [];
  const model = createFileIndicators({engine: async action => {
    calls.push(action);
    return action === "fileFailures" ? [{excerpt:["app.js:2"]}] : ["config.js"];
  }, now: () => clock, onChange() {}});

  model.select(pr, [failed], 1);
  await turn();
  model.select();
  clock = 59_999;
  model.select(pr, [failed], 1);
  await turn();
  assert.deepEqual(calls, ["fileFailures", "baseChangedPaths"]);
  assert.deepEqual(model.state(), {failures: [{excerpt:["app.js:2"]}], basePaths: ["config.js"]});

  clock = 60_000;
  model.select(pr, [{...failed, completedAt:"rerun"}], 1);
  assert.deepEqual(model.state(), {failures: [], basePaths: ["config.js"]});
  await turn();
  assert.deepEqual(calls, ["fileFailures", "baseChangedPaths", "fileFailures", "baseChangedPaths"]);
});
