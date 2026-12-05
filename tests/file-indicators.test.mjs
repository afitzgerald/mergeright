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

test("a failed failure-log read is asked again after a pause, a successful one is kept", async () => {
  let clock = 0;
  let fail = true;
  const calls = [];
  const model = createFileIndicators({now: () => clock, onChange: () => {}, engine: async action => {
    calls.push(action);
    if (fail) throw "The pull request checks changed while reading the logs.";
    return [{excerpt: ["src/a.js:1"]}];
  }});
  const select = async () => { model.select({...pr, conflicted: false}, [failed]); await turn(); };
  await select();
  await select();
  assert.equal(calls.length, 1, "no retry storm on every render");
  clock += 30_000;
  fail = false;
  await select();
  assert.equal(calls.length, 2);
  assert.deepEqual(model.state().failures, [{excerpt: ["src/a.js:1"]}]);
  clock += 3_600_000;
  await select();
  assert.equal(calls.length, 2, "a successful read of the same failing checks is kept");
});

test("an unreadable log is read again after a pause", async () => {
  let clock = 0;
  let row = {retry: true, category: "unknown", excerpt: ["Could not read the log for this check."]};
  const calls = [];
  const model = createFileIndicators({now: () => clock, onChange: () => {}, engine: async action => {
    calls.push(action);
    return [{checkId: "job", ...row}];
  }});
  const select = async () => { model.select({...pr, conflicted: false}, [failed]); await turn(); };
  await select();
  await select();
  assert.equal(calls.length, 1);
  clock += 30_000;
  row = {category: "testFailure", excerpt: ["src/a.js:1"]};
  await select();
  assert.equal(calls.length, 2);
  clock += 3_600_000;
  await select();
  assert.equal(calls.length, 2, "a recognised excerpt is kept");
});

test("an unrecognised log is read again only while its check has just finished", async () => {
  let clock = Date.parse("2026-12-04T12:00:00Z");
  const calls = [];
  const model = createFileIndicators({now: () => clock, onChange: () => {}, engine: async action => {
    calls.push(action);
    return [{checkId: "job", category: "unknown", excerpt: []}];
  }});
  const check = {...failed, completedAt: "2026-12-04T11:59:30Z"};
  const select = async () => { model.select({...pr, conflicted: false}, [check]); await turn(); };
  await select();
  clock += 30_000;
  await select();
  assert.equal(calls.length, 2, "a log GitHub may still be writing is asked again");
  clock += 120_000;
  await select();
  clock += 3_600_000;
  await select();
  assert.equal(calls.length, 3, "an older unrecognised log stays as it is");
});
