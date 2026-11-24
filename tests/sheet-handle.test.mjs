import assert from "node:assert/strict";
import test from "node:test";
import { bindSheetHandle } from "../ui/sheet-handle.js";

function fixture(options = {}) {
  const handle = new EventTarget();
  const calls = [];
  handle.setPointerCapture = (id) => calls.push(["capture", id]);
  bindSheetHandle(handle, {
    onTap: () => calls.push("tap"),
    onSwipeUp: () => calls.push("up"),
    onSwipeDown: () => calls.push("down"),
    onDrag: (distance) => calls.push(["drag", distance]),
    onDragEnd: () => calls.push("end"),
    ...options,
  });
  function dispatch(type, fields) {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    handle.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {
    calls,
    pointer: (type, y, overrides) => dispatch(type, {
      pointerId: 1, isPrimary: true, button: 0, clientY: y, ...overrides,
    }),
    click: (detail = 1) => dispatch("click", { detail }),
  };
}

test("a completed sheet swipe suppresses its compatibility click and preserves keyboard activation", () => {
  const { calls, pointer, click } = fixture({ preserveFocus: true });
  assert.equal(pointer("pointerdown", 100), true);
  pointer("pointermove", 55, { pointerId: 2 });
  pointer("pointermove", 52);
  pointer("pointerup", 52);
  pointer("lostpointercapture", 52);
  click();
  assert.deepEqual(calls, [["capture", 1], ["drag", -48], "end", "up"]);

  click(0);
  pointer("pointerdown", 100);
  pointer("pointerup", 124);
  click();
  assert.deepEqual(calls.slice(4), ["tap", ["capture", 1], "end", "tap"]);
});

test("cancelled and lost sheet pointers end the preview exactly once without changing the detent", () => {
  const { calls, pointer, click } = fixture({ isSwipe: (distance) => Math.abs(distance) >= 26 });
  pointer("pointerdown", 100, { button: 2 });
  pointer("pointerdown", 100, { isPrimary: false });
  assert.deepEqual(calls, []);

  assert.equal(pointer("pointerdown", 100), false);
  pointer("pointercancel", 148);
  pointer("lostpointercapture", 148);
  click();
  pointer("pointerdown", 100);
  pointer("lostpointercapture", 148);
  pointer("pointerup", 148);
  click();
  pointer("pointerdown", 100);
  pointer("pointerup", 126);
  click();
  assert.deepEqual(calls, [["capture", 1], "end", ["capture", 1], "end", ["capture", 1], "end", "down"]);
});
