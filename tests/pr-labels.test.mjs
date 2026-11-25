import assert from "node:assert/strict";
import test from "node:test";
import { createDetailLabelPicker, createLabelPicker } from "../ui/pr-labels.js";

const settle = () => new Promise(resolve => setImmediate(resolve));
const label = (id, name, applied = false) => ({id, name, applied, color: "0e8a16"});

function picker(engine, refresh, native) {
  function node() {
    const events = new Map();
    return {
      style: {}, innerHTML: "", focus() {}, setAttribute() {},
      addEventListener: (name, callback) => events.set(name, callback),
      fire: (name, event) => events.get(name)(event),
    };
  }
  const input = node();
  const list = node();
  const error = node();
  const dialog = Object.assign(node(), {
    querySelector: (selector) => ({input, ".pr-label-list": list, ".pr-label-error": error})[selector] ?? null,
    show() {}, close() {}, offsetWidth: 300, offsetHeight: 340,
  });
  globalThis.document = { createElement: () => dialog, body: { append() {} }, addEventListener() {}, removeEventListener() {} };
  globalThis.window = { innerWidth: 900, innerHeight: 700, addEventListener() {}, removeEventListener() {} };
  const trigger = () => ({
    getBoundingClientRect: () => ({x: 500, y: 25, left: 500, width: 21, height: 21, top: 25, bottom: 46}),
    focus() { native?.focus?.(); },
  });
  if (native) window.__TAURI__ = native.bridge;
  const create = native ? createDetailLabelPicker : createLabelPicker;
  const view = create({mobile: false, native: Boolean(native), engine, trigger, refresh, selected: () => native?.selected ?? "pr"});
  return {
    ...view, list, error,
    filter(value) { input.value = value; input.fire("input"); },
    click(attribute, id) {
      const button = { dataset: { labelId: id }, hasAttribute: (name) => name === attribute };
      dialog.fire("click", {target: {closest: () => button}});
    },
  };
}

test("Mac labels use the anchored window and forward edits and focus to the selected pull request", async () => {
  const calls = [];
  const events = new Map();
  let focused = 0;
  const native = {selected:"pr", focus:()=>focused++, bridge: {
    core:{invoke: async (command, payload) => calls.push([command,payload])},
    event:{listen: async (name, callback) => events.set(name,callback)},
  }};
  const refreshed = [];
  const view = picker(async () => assert.fail("Native opened"), async id => refreshed.push(id), native);
  await view.open("pr");
  assert.deepEqual(calls, [["desktop_label_open", {id:"pr",anchor:{x:500,y:25,width:21,height:21}}]]);
  events.get("desktop://labels-updated")({payload:"pr"});
  events.get("desktop://labels-closed")({payload:{id:"other",serial:2,restoreFocus:true}});
  assert.equal(focused,0);
  events.get("desktop://labels-closed")({payload:{id:"pr",serial:4,restoreFocus:true}});
  await settle();
  assert.equal(focused,1);
  assert.deepEqual(refreshed,["pr"]);
});

test("an unavailable Mac label window opens the same labels in the browser fallback", async () => {
  const calls = [];
  const native = {bridge: {
    core:{invoke: async () => { throw new Error("Window unavailable"); }},
    event:{listen: async () => {}},
  }};
  const view = picker(async (action, payload) => {
    calls.push([action,payload]);
    return [label("bug","Bug")];
  }, async () => {}, native);
  await view.open("pr");
  assert.match(view.list.innerHTML, /Bug/);
  assert.deepEqual(calls, [["write",{id:"pr",kind:"labelChoices"}]]);
});

test("navigation dismisses the pending Mac panel without moving focus to the next PR", async () => {
  let accept;
  let focused = 0;
  const calls = [];
  const events = new Map();
  const native = {selected:"pr", focus:()=>focused++, bridge: {
    core:{invoke: (command, payload) => {
      calls.push([command, payload]);
      if (command === "desktop_label_open") return new Promise(resolve => { accept = resolve; });
      return Promise.resolve();
    }},
    event:{listen: async (name, callback) => events.set(name,callback)},
  }};
  const view = picker(async () => assert.fail("Native opened"), async () => {}, native);
  const opening = view.open("pr");
  native.selected = "next";
  view.close();
  accept(5);
  await opening;
  assert.deepEqual(calls[1], ["desktop_label_close", {serial:5}]);
  events.get("desktop://labels-closed")({payload:{id:"pr",serial:6,restoreFocus:true}});
  assert.equal(focused, 0);
});

test("labels sort naturally and apply or remove authoritatively", async () => {
  let choices = [label("10", "Priority 10"), label("2", "Priority 2", true)];
  const refreshes = [];
  const view = picker(async (action, payload) => {
    assert.equal(action, "write");
    if (payload.kind === "setLabel") {
      assert.deepEqual(payload, {id: "pr", kind: "setLabel", labelId: "2", applied: false});
      choices = choices.map(choice => ({...choice, applied: false}));
    } else if (payload.kind === "createAndApplyLabel") {
      assert.equal(payload.name, "Needs QA");
      choices = [...choices, label("new", payload.name, true)];
    }
    return choices;
  }, async (id) => refreshes.push(id));
  await view.open("pr");
  assert.ok(view.list.innerHTML.indexOf("Priority 2") < view.list.innerHTML.indexOf("Priority 10"));
  view.filter("  pRiOrItY 2  ");
  assert.match(view.list.innerHTML, /data-label-id="2" aria-pressed="true"/);
  assert.doesNotMatch(view.list.innerHTML, /Priority 10|data-label-create/);
  view.click(null, "2");
  assert.match(view.list.innerHTML, /disabled/);
  await settle();
  assert.match(view.list.innerHTML, /data-label-id="2" aria-pressed="false"/);
  view.filter(" Needs QA ");
  view.click("data-label-create");
  await settle();
  assert.match(view.list.innerHTML, /data-label-id="new" aria-pressed="true"/);
  assert.doesNotMatch(view.list.innerHTML, /data-label-create/);
  assert.deepEqual(refreshes, ["pr", "pr"]);
});

test("a partial creation reloads the existing label and refreshes views", async () => {
  let choices = [];
  const refreshes = [];
  const view = picker(async (_, {kind, name}) => {
    if (kind === "createAndApplyLabel") {
      choices = [label("new", name)];
      throw new Error("Applying the label failed.");
    }
    return choices;
  }, async (id) => refreshes.push(id));
  await view.open("pr");
  assert.match(view.list.innerHTML, /This repository has no labels/);
  view.filter("Needs QA");
  view.click("data-label-create");
  await settle();
  assert.match(view.error.innerHTML, /Select it to retry applying it/);
  assert.match(view.list.innerHTML, /data-label-id="new" aria-pressed="false"/);
  assert.doesNotMatch(view.list.innerHTML, /data-label-create/);
  assert.deepEqual(refreshes, ["pr"]);
});

test("Reload labels verifies an ambiguous write when the first readback fails", async () => {
  let written = false;
  let unavailable = false;
  const refreshes = [];
  const view = picker(async (_, {kind}) => {
    if (kind === "setLabel") {
      written = true;
      unavailable = true;
      throw new Error("Connection lost after updating labels.");
    }
    if (unavailable) throw new Error("Cannot read labels.");
    return [label("review", "Needs review", written)];
  }, async (id) => refreshes.push(id));
  await view.open("pr");
  view.click(null, "review");
  await settle();
  assert.match(view.error.innerHTML, /Connection lost.*Reload labels/s);
  assert.doesNotMatch(view.list.innerHTML, /data-label-id/);
  unavailable = false;
  view.click("data-label-reload");
  await settle();
  assert.equal(view.error.innerHTML, "");
  assert.match(view.list.innerHTML, /data-label-id="review" aria-pressed="true"/);
  assert.deepEqual(refreshes, ["pr", "pr"]);
});

test("a write that settles after navigation leaves the next PR’s picker intact", async () => {
  const oldWrite = Promise.withResolvers();
  const refreshes = [];
  const view = picker(async (_, {kind, id}) => {
    if (kind === "setLabel") return oldWrite.promise;
    return [label(id, id === "old" ? "Old label" : "New PR label")];
  }, async (id) => refreshes.push(id));
  await view.open("old");
  view.click(null, "old");
  view.close();
  await view.open("current");
  oldWrite.resolve([label("old", "Old label", true)]);
  await settle();
  assert.match(view.list.innerHTML, /New PR label/);
  assert.doesNotMatch(view.list.innerHTML, /Old label/);
  assert.deepEqual(refreshes, ["old"]);
});

test("a label read that settles after navigation leaves the next PR’s picker intact", async () => {
  const oldRead = Promise.withResolvers();
  const view = picker(async (_, {id}) => id === "old" ? oldRead.promise : [label(id, "Current PR label")], async () => {});
  const opening = view.open("old");
  view.close();
  await view.open("current");
  oldRead.resolve([label("old", "Old PR label")]);
  await opening;
  assert.match(view.list.innerHTML, /Current PR label/);
  assert.doesNotMatch(view.list.innerHTML, /Old PR label/);
});
