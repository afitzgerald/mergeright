import assert from "node:assert/strict";
import test from "node:test";
import { positionPicker } from "../ui/position-picker.js";

test("desktop pickers stay below at an exact fit, flip above, and respect the window edges", () => {
  globalThis.window = { innerWidth: 500, innerHeight: 400 };
  const picker = { offsetWidth: 200, offsetHeight: 100, style: {} };
  const bounds = { left: 220, width: 20, top: 265, bottom: 285 };
  const trigger = { getBoundingClientRect: () => bounds };
  const spacing = { gap: 7, bottomInset: 8 };

  positionPicker(picker, trigger, spacing);
  assert.deepEqual(picker.style, { left: "130px", top: "292px" });

  window.innerHeight -= 1;
  bounds.left = 480;
  positionPicker(picker, trigger, spacing);
  assert.deepEqual(picker.style, { left: "292px", top: "158px" });

  bounds.left = 0;
  picker.offsetHeight = 320;
  positionPicker(picker, trigger, spacing);
  assert.deepEqual(picker.style, { left: "8px", top: "8px" });
});
