import assert from "node:assert/strict";
import test from "node:test";
import { createRebuiltPatch } from "../ui/rebuilt-patch.js";

const request = { id: "selected", updatedSha: "head", baseRef: "main" };
const file = { path: "db/schema.rb", additions: 2, deletions: 1 };
const settle = () => new Promise(resolve => setImmediate(resolve));

test("rebuilds the selected withheld patch once and skips supplied, binary, and commit patches", async () => {
  const calls = [];
  const controller = createRebuiltPatch({
    engine: async (action, payload) => {
      calls.push([action, payload]);
      return { patch: "@@ -1 +1 @@\n-a\n+b\n" };
    },
    onChange() {},
  });
  controller.select(request, { ...file, patch: "available" });
  controller.select(request, { ...file, binary: true });
  controller.select(request, { ...file, additions: 0, deletions: 0, status: "renamed" });
  controller.select(request, file, { commit: "commit" });
  await settle();
  assert.equal(calls.length, 0);
  controller.select(request, file);
  controller.select(request, file);
  assert.equal(controller.state(request, file).status, "loading");
  await settle();
  assert.deepEqual(calls, [["rebuiltPatch", { id:"selected", path:"db/schema.rb", headSha:"head", baseRef:"main" }]]);
  assert.equal(controller.state(request, file).status, "ready");
});

test("ignores stale publication and retries a transport error on the active revision", async () => {
  const requests = [];
  let updates = 0;
  const controller = createRebuiltPatch({
    engine: (action, payload) => new Promise((resolve, reject) => requests.push({ payload, resolve, reject })),
    onChange: () => updates++,
  });
  controller.select(request, file);
  const retargeted = { ...request, baseRef: "release" };
  controller.select(retargeted, file);
  await settle();
  requests[0].resolve({ patch: "old result" });
  requests[1].reject(new Error("offline"));
  await settle();
  assert.equal(updates, 1);
  assert.equal(controller.state(retargeted, file).status, "error");
  controller.retry(retargeted, file);
  await settle();
  assert.equal(requests[2].payload.baseRef, "release");
  controller.clear();
  requests[2].resolve({ patch: "late result" });
  await settle();
  assert.equal(updates, 1);
  assert.equal(controller.state(retargeted, file).status, "idle");
});

test("skips brief exposure and starts a retained withheld patch only once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const controller = createRebuiltPatch({
    engine: async (_action, payload) => { calls.push(payload.path); return {patch:"@@ -1 +1 @@\n-old\n+new"}; },
    onChange() {},
  });
  const retained = {...file, path:"retained.rb"};
  controller.select(request, file, undefined, 400);
  t.mock.timers.tick(100);
  controller.select(request, retained, undefined, 400);
  assert.equal(controller.state(request, file).status, "idle");
  t.mock.timers.tick(399);
  await settle();
  assert.deepEqual(calls, []);
  controller.select(request, retained, undefined, 400);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(calls, ["retained.rb"]);
  assert.equal(controller.state(request, retained).status, "ready");
});
