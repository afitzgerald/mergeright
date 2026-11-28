import { escape } from "./html.js";

const imageExtensions = new Set("png jpg jpeg gif webp ico bmp tiff tif heic avif".split(" "));
const imageMimes = new Set("png jpeg gif webp vnd.microsoft.icon bmp tiff heic avif".split(" ")
  .map(type => `image/${type}`));
const maxImageBase64 = Math.ceil(8 * 1024 * 1024 / 3) * 4;
const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

export function isImagePath(path) {
  const filename = path?.split("/").at(-1);
  return imageExtensions.has(/\.([^.]+)$/.exec(filename ?? "")?.[1].toLowerCase());
}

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

export function renderComparison({
  path, kind, before, after, renderMarkdown = text => `<pre>${escape(text)}</pre>`,
}) {
  const image = kind === "image";
  const panels = [["before", "Before", before], ["after", "After", after]].map(([key, title, side]) => {
    const content = side?.status === "ready"
      ? (image ? imageMarkup(side, path, title) : renderMarkdown(side.text))
      : "";
    return `<section class="file-preview-pane ${key}">
      <header><span class="file-preview-dot" aria-hidden="true"></span><strong>${title}</strong>
        <span class="file-preview-ref" title="${escape(side?.ref)}">${escape(side?.ref)}</span></header>
      ${content ? (image ? content : `<div class="file-preview-markdown">${content}</div>`)
        : `<p class="file-preview-empty">${escape(side?.missing ?? "Couldn’t load")}</p>`}
    </section>`;
  });
  return `<div class="file-preview-viewport ${image ? "image" : "markdown"}-preview"><div class="file-preview-panes" aria-label="${image ? "Image preview" : "Rendered Markdown preview"}">${panels.join("")}</div></div>`;
}

export function observePreviewImages(element) {
  function load({ target }) {
    if (!target.matches?.("[data-file-preview-image]")) return;
    const caption = target.nextElementSibling;
    const size = caption.dataset.filePreviewSize;
    const dimensions = target.naturalWidth && target.naturalHeight ? `${target.naturalWidth} × ${target.naturalHeight}` : "";
    caption.textContent = [dimensions, size].filter(Boolean).join(" · ");
  }
  function error({ target }) {
    if (!target.matches?.("[data-file-preview-image]")) return;
    target.parentElement.hidden = true;
    target.parentElement.nextElementSibling.hidden = false;
  }
  element.addEventListener("load", load, true);
  element.addEventListener("error", error, true);
  return () => {
    element.removeEventListener("load", load, true);
    element.removeEventListener("error", error, true);
  };
}
