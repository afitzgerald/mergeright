import { escape, markdown } from "./markup.js";
import { isImagePath, renderComparison } from "./vendor/hunkwork/index.js";

const markdownExtensions = new Set(["md", "markdown", "mdx"]);
const idle = Object.freeze({ status: "idle" });

export function filePreviewKind(file, commit) {
  if (commit || !file?.path) return null;
  const filename = file.path.split("/").at(-1);
  const extension = /\.([^.]+)$/.exec(filename)?.[1].toLowerCase();
  if (markdownExtensions.has(extension)) return "markdown";
  if (!file.patch && isImagePath(file.path)) return "image";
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

export function renderFilePreview(pr, file, kind, result) {
  if (result.status === "idle" || result.status === "loading") {
    return '<p class="file-preview-empty" role="status">Loading preview…</p>';
  }
  if (result.status === "error") {
    return `<p class="file-preview-empty" role="status">${escape(result.error)}
      <button type="button" class="review-control" data-detail="retryFilePreview" data-value="${escape(file.path)}">Retry</button></p>`;
  }

  const preview = result.preview;
  const [before, after] = ["before", "after"].map((key, index) => {
    const ref = index === 0 ? pr.baseRef : pr.headRef ?? pr.updatedSha;
    const side = preview?.kind === kind ? preview[key] : undefined;
    const missing = index === 0 && file.status === "added" ? `Not in ${ref}`
      : index === 1 && ["removed", "deleted"].includes(file.status) ? "Deleted in this change"
      : "Couldn’t load";
    return {...side, ref, missing};
  });
  return renderComparison({path: file.path, kind, before, after, renderMarkdown: markdown});
}
