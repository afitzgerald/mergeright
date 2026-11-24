import assert from "node:assert/strict";
import test from "node:test";
import { fileListDivider, installFileListResizing } from "../ui/pane-resize.js";

function dividerFixture(preferred, save) {
  let stored = preferred;
  const bodyClasses = new Set();
  const style = new Map();
  const handlers = new Map();
  const writes = [];
  const errors = [];
  let captured;
  const newHandle = () => {
    const attributes = new Map();
    const handle = {
      attributes,
      classList: { toggle() {} },
      setAttribute: (name, value) => attributes.set(name, value),
      matches: selector => selector === fileListDivider,
      closest: selector => selector === fileListDivider ? handle : null,
      focus() {},
    };
    return handle;
  };
  let handle = newHandle();
  const detail = {
    style: { setProperty: (name, value) => style.set(name, value) },
    querySelector: selector => selector === fileListDivider ? handle : null,
    ownerDocument: {
      body: { classList: { add: name => bodyClasses.add(name), remove: name => bodyClasses.delete(name) } },
    },
    addEventListener: (name, handler) => handlers.set(name, handler),
    setPointerCapture: pointer => { captured = pointer; },
    hasPointerCapture: pointer => captured === pointer,
    releasePointerCapture: () => { captured = undefined; },
  };
  const sync = installFileListResizing(detail, {
    getWidth: () => stored,
    async saveWidth(width) { writes.push(width); await save?.(width); stored = width; },
    reportError: error => errors.push(error),
  });
  const event = (name, details = {}) => handlers.get(name)({
    pointerId: 7, clientX: 0, isPrimary: true, button: 0, preventDefault() {}, target: handle, ...details,
  });
  const wait = () => new Promise(resolve => setImmediate(resolve));
  sync();
  return {
    writes, errors, bodyClasses, event, wait,
    width: () => style.get("--file-list-width"),
    aria: name => handle.attributes.get(name),
    replaceHandle: () => { handle = newHandle(); sync(); },
  };
}

test("Mac file divider keeps a live width and persists only after a successful drag", async () => {
  const v = dividerFixture(undefined);
  assert.equal(v.width(), "360px");
  assert.equal(v.aria("aria-valuemin"), "128");
  assert.equal(v.aria("aria-valuemax"), "600");

  v.event("pointerdown");
  v.event("pointermove", {clientX: 84.5});
  assert.equal(v.width(), "444.5px");
  assert.equal(v.aria("aria-valuetext"), "444 points");
  assert(v.bodyClasses.has("pane-resizing"));
  await v.wait();
  assert.deepEqual(v.writes, []);
  v.replaceHandle();
  assert.equal(v.width(), "444.5px");
  v.event("pointerup");
  await v.wait();
  assert.deepEqual(v.writes, [444.5]);
  assert.equal(v.width(), "444.5px");
  assert(!v.bodyClasses.has("pane-resizing"));

  v.event("pointerdown");
  v.event("pointerup");
  await v.wait();
  assert.deepEqual(v.writes, [444.5]);
  v.event("pointerdown");
  v.event("pointermove", {clientX: -500});
  assert.equal(v.width(), "128px");
  v.event("pointercancel");
  await v.wait();
  assert.deepEqual(v.writes, [444.5]);
  assert.equal(v.width(), "444.5px");
});

test("keyboard adjusts 20 points, serializes saves and restores width after failure", async () => {
  const first = Promise.withResolvers();
  const denied = new Error("Disk is full.");
  const v = dividerFixture(570, width => {
    if (width === 590) return first.promise;
    if (width === 580) throw denied;
  });
  v.event("keydown", {key: "ArrowRight"});
  v.event("keydown", {key: "ArrowRight"});
  assert.equal(v.width(), "600px");
  await v.wait();
  assert.deepEqual(v.writes, [590]);
  first.resolve();
  await v.wait();
  assert.deepEqual(v.writes, [590, 600]);
  assert.equal(v.width(), "600px");
  v.event("keydown", {key: "ArrowLeft"});
  await v.wait();
  assert.deepEqual(v.writes, [590, 600, 580]);
  assert.deepEqual(v.errors, [denied]);
  assert.equal(v.width(), "600px");
});
