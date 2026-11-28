import assert from "node:assert/strict";
import test from "node:test";
import { createDiffStream, headerKey, itemAt, offsetsFor, rowsPerChunk, visibleItems } from "../ui/vendor/hunkwork/index.js";

test("measured heights replace estimates without putting the last header beyond scrolling reach", () => {
  const items = [
    { key: headerKey("a.js"), height: 36 },
    { key: "rows-a", height: 720 },
    { key: headerKey("b.js"), height: 36 },
    { key: "rows-b", height: 48 },
  ];
  const layout = offsetsFor(items, new Map([["rows-a", 900]]), 600);
  assert.deepEqual(layout.offsets, [0, 36, 936, 972, 1020]);
  assert.equal(layout.height - 600, 1020);
  assert.equal(itemAt(layout.offsets, 936), 2);
  assert.equal(itemAt(layout.offsets, 936 - 1), 1);
  assert.equal(itemAt(layout.offsets, 1020), 3);
});

test("15,000 rows can be addressed without mounting earlier chunks", () => {
  const items = Array.from({ length: 15_000 / rowsPerChunk }, (_, index) => ({
    key: String(index), height: rowsPerChunk * 19,
  }));
  const { offsets } = offsetsFor(items, new Map());
  assert.equal(itemAt(offsets, 14_000 * 19), 280);
  assert.equal(itemAt(offsets, 15_001 * 19), 299);
});


test("visible items exclude the mount buffer and items at an unentered viewport edge", () => {
  const items = [
    {key:"preceding", height:55},
    {key:"visible", height:80},
    {key:"next", height:300},
    {key:"buffered", height:200},
  ];
  const {offsets} = offsetsFor(items, new Map());
  assert.deepEqual(visibleItems(items, offsets, 55, 80), [items[1]]);
  assert.deepEqual(visibleItems(items, offsets, 56, 80), [items[1], items[2]]);
  assert.deepEqual(visibleItems(items, offsets, 55, 0), []);
  assert.deepEqual(visibleItems(items, offsets, offsets.at(-1), 200), []);
});

test("the scroll anchor follows the same file through a viewport change and a new revision", (t) => {
  let onResize;
  let onScroll;
  let frame;
  const globals = {
    ResizeObserver: class {
      constructor(callback) { onResize = callback; }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = undefined; },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => { globalThis[key] = previous; });
  }
  const canvas = {children:[], style:{setProperty() {}}, insertBefore(node) { this.children.push(node); }};
  const host = {
    ownerDocument:{createElement:()=>({dataset:{}, style:{}, querySelectorAll:()=>[]})},
    dataset:{},
    querySelector:()=>canvas, addEventListener(_event, callback) { onScroll = callback; }, removeEventListener() {},
    getBoundingClientRect:()=>({top:0}),
    clientWidth:100, clientHeight:90, scrollLeft:0,
    offset:0,
    get scrollTop() { return this.offset; },
    set scrollTop(value) { this.offset = Math.floor(value); },
  };
  const files = ["a.js", "b.js"].map(path => ({path, key:headerKey(path), height:45.5, render:()=>""}));
  const active = [];
  const stream = createDiffStream({updateCurrent:path=>active.push(path), didMount() {}});
  stream.attach(host, "pr", files, "b.js");
  frame();
  assert.equal(host.scrollTop, 45);
  assert.deepEqual(active, ["b.js"]);

  host.clientHeight = 180;
  host.scrollTop = 0;
  onScroll();
  frame();
  assert.deepEqual(active, ["b.js"]);
  const precedingHeader = canvas.children[0];
  precedingHeader.getBoundingClientRect = () => ({height:60.5});
  onResize([{target:host}, {target:precedingHeader}]);
  frame();
  assert.equal(host.scrollTop, 60);
  assert.deepEqual(active, ["b.js","b.js"]);

  host.scrollTop = 73;
  const position = stream.capturePosition();
  stream.suspend();
  stream.storePosition("next-revision", position);
  stream.attach(host, "next-revision", files, "b.js");
  assert.equal(host.scrollTop, 58);
  stream.suspend();
});
