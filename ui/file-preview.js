import { escape, markdown } from "./markup.js";

const imageExtensions = new Set("png jpg jpeg gif webp ico bmp tiff tif heic avif".split(" "));
const markdownExtensions = new Set(["md", "markdown", "mdx"]);
const imageMimes = new Set("png jpeg gif webp vnd.microsoft.icon bmp tiff heic avif".split(" ")
  .map(type => `image/${type}`));
const maxImageBase64 = Math.ceil(8 * 1024 * 1024 / 3) * 4;
const idle = Object.freeze({ status: "idle" });

export function filePreviewKind(file, commit) {
  if (commit || !file?.path) return null;
  const filename = file.path.split("/").at(-1);
  const extension = /\.([^.]+)$/.exec(filename)?.[1].toLowerCase();
  if (markdownExtensions.has(extension)) return "markdown";
  if (!file.patch && imageExtensions.has(extension)) return "image";
  return null;
}

const parallelPreviews = 3;
const adjacentPreviews = 2;

function previewRequest(pr, file) {
  if (!pr?.id || !pr.updatedSha || !pr.baseRef || !file?.path) return undefined;
  const payload = { id: pr.id, path: file.path, headSha: pr.updatedSha, baseRef: pr.baseRef };
  return { key: JSON.stringify(payload), payload };
}

export function createFilePreview({ engine, onChange }) {
  const recent = new Map();
  const entries = new Map();
  let current;
  let visible = [];
  let running = 0;

  function wanted(key) {
    return current?.key === key || visible.some(request => request.key === key);
  }

  function schedule() {
    for (const [key, entry] of entries) {
      if (entry.status !== "loading" && !wanted(key)) entries.delete(key);
    }
    for (const request of [current, ...visible]) {
      if (running >= parallelPreviews) break;
      if (!request || entries.has(request.key) || recent.has(request.key)) continue;
      const loading = { status: "loading" };
      entries.set(request.key, loading);
      running++;
      Promise.resolve().then(() => engine("filePreview", request.payload)).then(
        preview => finish(preview ? {status:"ready", preview} : {status:"unavailable"}),
        error => finish({status:"error", error:String(error)}),
      );
      function finish(result) {
        running--;
        if (entries.get(request.key) === loading) {
          if (wanted(request.key)) {
            entries.set(request.key, result);
            if (result.preview && [result.preview.before, result.preview.after].every(side =>
              side?.status === "ready" || side?.status === "absent")) {
              if (recent.size === 2) recent.delete(recent.keys().next().value);
              recent.set(request.key, result);
            }
            onChange(request.payload);
          } else entries.delete(request.key);
        }
        schedule();
      }
    }
  }

  function select(pr, file) {
    current = previewRequest(pr, file);
    schedule();
    return state(pr, file);
  }

  function setVisible(pr, files) {
    visible = [];
    for (const file of files) {
      const request = previewRequest(pr, file);
      if (!request || request.key === current?.key) continue;
      visible.push(request);
      if (visible.length === adjacentPreviews) break;
    }
    schedule();
  }

  function retry(pr, file) {
    const request = previewRequest(pr, file);
    if (!request || entries.get(request.key)?.status === "loading") return;
    entries.delete(request.key);
    recent.delete(request.key);
    select(pr, file);
  }

  function clear() {
    current = undefined;
    visible = [];
    entries.clear();
    recent.clear();
  }

  function state(pr, file) {
    const key = previewRequest(pr, file)?.key;
    return entries.get(key) ?? recent.get(key) ?? idle;
  }

  return { select, setVisible, retry, clear, state };
}

const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function fileSize(bytes) {
  if (bytes >= 1_000_000) return `${sizeFormat.format(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${sizeFormat.format(bytes / 1_000)} KB`;
  return `${sizeFormat.format(bytes)} bytes`;
}

function imageMarkup(side, path, title) {
  if (!imageMimes.has(side.mime) || typeof side.base64 !== "string" ||
      !side.base64.length || side.base64.length > maxImageBase64 ||
      side.base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(side.base64)) return "";
  const size = Number.isSafeInteger(side.bytes) && side.bytes > 0 ? fileSize(side.bytes) : "";
  return `<figure class="file-preview-image">
    <img data-file-preview-image src="data:${side.mime};base64,${side.base64}" alt="${escape(title + " preview of " + path)}">
    <figcaption data-file-preview-size="${escape(size)}">${escape(size)}</figcaption>
  </figure><p class="file-preview-empty" data-file-preview-error hidden>Couldn’t load</p>`;
}

export function observePreviewImages(element) {
  element.addEventListener("load", ({ target }) => {
    if (!target.matches?.("[data-file-preview-image]")) return;
    const caption = target.nextElementSibling;
    const size = caption.dataset.filePreviewSize;
    const dimensions = target.naturalWidth && target.naturalHeight ? `${target.naturalWidth} × ${target.naturalHeight}` : "";
    caption.textContent = [dimensions, size].filter(Boolean).join(" · ");
  }, true);
  element.addEventListener("error", ({ target }) => {
    if (!target.matches?.("[data-file-preview-image]")) return;
    target.parentElement.hidden = true;
    target.parentElement.nextElementSibling.hidden = false;
  }, true);
}

export function renderFilePreview(pr, file, kind, result) {
  if (result.status === "idle" || result.status === "loading") {
    return '<p class="file-preview-empty" role="status">Loading preview…</p>';
  }
  if (result.status === "error") {
    return `<p class="file-preview-empty" role="status">${escape(result.error)}
      <button type="button" class="review-control" data-detail="retryFilePreview" data-value="${escape(file.path)}">Retry</button></p>`;
  }

  const preview = result.preview;
  const bases = [pr.baseRef, pr.headRef ?? pr.updatedSha];
  const panels = ["before", "after"].map((key, index) => {
    const title = index === 0 ? "Before" : "After";
    const ref = bases[index];
    const side = preview?.kind === kind ? preview[key] : undefined;
    const content = side?.status === "ready"
      ? (kind === "image" ? imageMarkup(side, file.path, title) : markdown(side.text))
      : "";
    const missing = index === 0 && file.status === "added" ? `Not in ${ref}`
      : index === 1 && ["removed", "deleted"].includes(file.status) ? "Deleted in this change"
      : "Couldn’t load";
    return `<section class="file-preview-pane ${key}">
      <header><span class="file-preview-dot" aria-hidden="true"></span><strong>${title}</strong>
        <span class="file-preview-ref" title="${escape(ref)}">${escape(ref)}</span></header>
      ${content ? (kind === "image" ? content : `<div class="file-preview-markdown">${content}</div>`)
        : `<p class="file-preview-empty">${escape(missing)}</p>`}
    </section>`;
  });
  return `<div class="file-preview-viewport ${kind}-preview"><div class="file-preview-panes" aria-label="${kind === "image" ? "Image preview" : "Rendered Markdown preview"}">${panels.join("")}</div></div>`;
}
