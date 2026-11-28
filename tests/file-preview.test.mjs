import assert from "node:assert/strict";
import test from "node:test";
import { createFilePreview, filePreviewKind, renderFilePreview } from "../ui/file-preview.js";
import { observePreviewImages } from "../ui/vendor/hunkwork/index.js";

const pr = { id: "selected", updatedSha: "old-head", baseRef: "main", headRef: "feature/example" };
const image = { path: "docs/sessions.PNG", status: "added" };
const doc = { path: "docs/sessions.md", status: "modified", patch: "@@ -1 +1 @@" };
const settle = () => new Promise(resolve => setImmediate(resolve));

test("image and Markdown have different triggers and commit scope skips both previews", () => {
  assert.equal(filePreviewKind(image), "image");
  assert.equal(filePreviewKind({ ...image, patch: "available" }), null);
  assert.equal(filePreviewKind({ path: "logo.svg" }), null);
  assert.equal(filePreviewKind(doc), "markdown");
  assert.equal(filePreviewKind(image, "commit"), null);
  assert.equal(filePreviewKind(doc, "commit"), null);
});

test("a late or retargeted preview cannot paint the current file", async () => {
  let changes = 0;
  const pending = [];
  const controller = createFilePreview({
    engine(action, payload) {
      assert.equal(action, "filePreview");
      return new Promise(resolve => pending.push({ payload, resolve }));
    },
    onChange: () => changes++,
  });
  assert.equal(controller.select(pr, image).status, "loading");
  assert.equal(controller.select(pr, image).status, "loading");
  await settle();
  assert.equal(pending.length, 1);
  const next = { ...pr, baseRef: "release" };
  controller.select(next, doc);
  await settle();
  pending[0].resolve({ kind: "image" });
  assert.equal(pending[1].payload.baseRef, "release");
  pending[1].resolve({ kind: "markdown" });
  await settle();
  assert.equal(changes, 1);
  assert.equal(controller.select(next, doc).preview.kind, "markdown");
  controller.clear();
  controller.select(pr, image);
  await settle();
  controller.clear();
  pending[2].resolve({ kind: "image" });
  await settle();
  assert.equal(changes, 1);
});

test("file previews label absent sides and never add executable HTML or URLs", () => {
  const ready = (preview) => ({ status: "ready", preview });
  const screenshot = renderFilePreview(pr, image, "image", ready({
    kind: "image", before: { status: "absent" },
    after: { status: "ready", mime: "image/png", base64: "YQ==", bytes: 1 },
  }));
  assert.match(screenshot, /Not in main/);
  assert.match(screenshot, /src="data:image\/png;base64,YQ=="/);
  assert.match(screenshot, /After preview of docs\/sessions.PNG/);

  const forged = renderFilePreview(pr, image, "image", ready({
    kind: "image", before: { status: "absent" },
    after: { status: "ready", mime: "image/svg+xml", base64: "YQ==" },
  }));
  assert.doesNotMatch(forged, /<img|image\/svg/);
  const markdown = renderFilePreview(pr, { ...doc, status: "removed" }, "markdown", ready({
    kind: "markdown", before: { status: "ready", text: "# Example\n\n<script>run()</script>\n\n**Bold** [bad](javascript:run())" },
    after: { status: "absent" },
  }));
  assert.match(markdown, /<h1 class="md-heading">Example<\/h1>/);
  assert.match(markdown, /&lt;script&gt;run\(\)&lt;\/script&gt;/);
  assert.match(markdown, /<strong>Bold<\/strong>/);
  assert.match(markdown, /Deleted in this change/);
  assert.doesNotMatch(markdown, /<script|href="javascript:/);
});

test("image size is read from decoded pixels and decoding failure shows the missing state", () => {
  const handlers = new Map();
  observePreviewImages({ addEventListener: (name, fn) => handlers.set(name, fn) });
  const caption = { dataset: { filePreviewSize: "2 KB" }, textContent: "" };
  const absent = { hidden: true };
  const figure = { hidden: false, nextElementSibling: absent };
  const image = { matches: () => true, naturalWidth: 480, naturalHeight: 240, nextElementSibling: caption, parentElement: figure };
  handlers.get("load")({ target: image });
  assert.equal(caption.textContent, "480 × 240 · 2 KB");
  handlers.get("error")({ target: image });
  assert.equal(figure.hidden, true);
  assert.equal(absent.hidden, false);
});

test("visible image reads stay bounded and promotion reuses the same revision request", async () => {
  const images = ["one.png", "two.png", "three.png", "four.png", "five.png"].map(path => ({path}));
  const reads = [];
  const changes = [];
  const controller = createFilePreview({
    engine: (action, payload) => new Promise(resolve => reads.push({action, payload, resolve})),
    onChange: payload => changes.push(payload),
  });
  controller.select(pr, images[0]);
  controller.setVisible(pr, images);
  await settle();
  assert.deepEqual(reads.map(read => read.payload.path), ["one.png", "two.png", "three.png"]);
  controller.select(pr, images[1]);
  controller.setVisible(pr, [images[1], images[3]]);
  await settle();
  assert.equal(reads.length, 3);

  const ready = {kind:"image", before:{status:"absent"}, after:{status:"ready"}};
  reads[2].resolve(ready);
  await settle();
  assert.equal(controller.state(pr, images[2]).status, "idle");
  assert.deepEqual(changes, []);
  assert.deepEqual(reads.map(read => read.payload.path), ["one.png", "two.png", "three.png", "four.png"]);
  reads[1].resolve(ready);
  await settle();
  assert.equal(controller.state(pr, images[1]).preview, ready);
  assert.deepEqual(changes.map(payload => payload.path), ["two.png"]);
  assert.equal(reads.filter(read => read.payload.path === "two.png").length, 1);

  const newer = {...pr, updatedSha:"new-head"};
  controller.clear();
  controller.select(newer, images[3]);
  reads[3].resolve(ready);
  await settle();
  assert.equal(controller.state(pr, images[3]).status, "idle");
  assert.equal(controller.state(newer, images[3]).status, "loading");
  assert.equal(reads.at(-1).payload.headSha, "new-head");
  assert.deepEqual(changes.map(payload => payload.path), ["two.png"]);
});
