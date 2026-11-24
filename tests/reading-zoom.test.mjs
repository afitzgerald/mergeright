import assert from "node:assert/strict";
import test from "node:test";
import { createReadingZoom, dynamicTypeZoom, settledZoom, zoomKeyStep } from "../ui/reading-zoom.js";

test("reading zoom follows the native clamping, snap and Dynamic Type steps", () => {
  assert.equal(settledZoom(0.5), 0.8);
  assert.equal(settledZoom(9), 2);
  assert.equal(settledZoom(0.97, 1.4), 1);
  assert.equal(settledZoom(1.03, 1.4), 1);
  assert.equal(settledZoom(Number.NaN, 1.4), 1.4);
  assert.equal(dynamicTypeZoom(17, 1), 1);
  assert.equal(dynamicTypeZoom(17, 0.8), 14 / 17);
  assert.equal(dynamicTypeZoom(17, 2), 33 / 17);
  assert.equal(dynamicTypeZoom(21, 1.4), 28 / 17);
  assert.equal(dynamicTypeZoom(53, 2), 53 / 17);
});

test("the Mac keyboard zoom keeps the command key distinct from other modifiers", () => {
  assert.equal(zoomKeyStep({ key: "+", metaKey: true, shiftKey: true }), 1);
  assert.equal(zoomKeyStep({ key: "=", metaKey: true }), 1);
  assert.equal(zoomKeyStep({ key: "-", metaKey: true }), -1);
  assert.equal(zoomKeyStep({ key: "0", metaKey: true }), 0);
  assert.equal(zoomKeyStep({ key: "=", ctrlKey: true }), undefined);
  assert.equal(zoomKeyStep({ key: "-", metaKey: true, altKey: true }), undefined);
  assert.equal(zoomKeyStep({ key: "0", metaKey: true, defaultPrevented: true }), undefined);
});

test("an iPhone pinch from reading padding previews, then changes only the type scale", () => {
  const handlers = new Map();
  const root = { addEventListener(type, handler) { handlers.set(type, handler); } };
  const pane = { style: { setProperty(name, value) { this[name] = value; } }, getBoundingClientRect: () => ({top: 0}) };
  const viewport = {
    classList: new Set(), contains: target => target === viewport, scrollTop: 0,
    getBoundingClientRect: () => ({top: 0}), querySelector: () => pane,
  };
  viewport.classList.remove = name => viewport.classList.delete(name);
  const saves = [];
  const controller = createReadingZoom(root, {mobile: true, save: (...values) => saves.push(values)});
  controller.mount(viewport, "conversationZoom", 1);
  const touch = (type, width) => handlers.get(type)({target: viewport, preventDefault() {}, touches: width
    ? [{clientX: 0, clientY: 0}, {clientX: width, clientY: 0}] : []});

  touch("touchstart", 50);
  touch("touchmove", 80);
  assert.equal(pane.style.transform, "scale(1.6)");
  assert.deepEqual(saves, []);
  touch("touchend");
  assert.equal(pane.style.transform, "");
  assert.equal(pane.style.zoom, undefined);
  assert.equal(pane.style["--reading-type-scale"], 28 / 17);
  assert.deepEqual(saves, [["conversationZoom", 1.6]]);
});
