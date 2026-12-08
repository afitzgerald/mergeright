import assert from "node:assert/strict";
import test from "node:test";
import { createDetailLabelPicker } from "../ui/pr-labels.js";

function nativePicker(t, invoke) {
  const events = new Map();
  const refreshed = [];
  let focused = 0;
  let selected = "pr";
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI__: {
    core: { invoke },
    event: { listen: async (name, callback) => events.set(name, callback) },
  } };
  t.after(() => { globalThis.window = originalWindow; });
  const view = createDetailLabelPicker({
    native: true,
    engine: async () => assert.fail("Expected the native label window"),
    refresh: async id => refreshed.push(id),
    selected: () => selected,
    trigger: () => ({
      getBoundingClientRect: () => ({ x: 500, y: 25, width: 21, height: 21 }),
      focus: () => focused++,
    }),
  });
  return {
    ...view, events, refreshed,
    get focused() { return focused; },
    select(id) { selected = id; },
  };
}

test("Mac labels use the anchored window and forward edits and focus to the selected pull request", async t => {
  const calls = [];
  const view = nativePicker(t, async (command, payload) => {
    calls.push([command, payload]);
    return 3;
  });
  await view.open("pr");
  assert.deepEqual(calls, [["desktop_label_open", { id: "pr", anchor: { x: 500, y: 25, width: 21, height: 21 } }]]);
  view.events.get("desktop://labels-updated")({ payload: "pr" });
  view.events.get("desktop://labels-closed")({ payload: { id: "other", serial: 2, restoreFocus: true } });
  assert.equal(view.focused, 0);
  view.events.get("desktop://labels-closed")({ payload: { id: "pr", serial: 4, restoreFocus: true } });
  assert.equal(view.focused, 1);
  assert.deepEqual(view.refreshed, ["pr"]);
});

test("navigation dismisses the pending Mac panel without moving focus to the next PR", async t => {
  const pending = Promise.withResolvers();
  const calls = [];
  const view = nativePicker(t, async (command, payload) => {
    calls.push([command, payload]);
    if (command === "desktop_label_open") return pending.promise;
  });
  const opening = view.open("pr");
  view.select("next");
  view.close();
  pending.resolve(5);
  await opening;
  assert.deepEqual(calls[1], ["desktop_label_close", { serial: 5 }]);
  view.events.get("desktop://labels-closed")({ payload: { id: "pr", serial: 6, restoreFocus: true } });
  assert.equal(view.focused, 0);
});
