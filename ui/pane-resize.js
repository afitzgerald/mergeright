const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function syncSeparator(handle, min, max, value) {
  handle.setAttribute("aria-valuemin", String(min));
  handle.setAttribute("aria-valuemax", String(max));
  handle.setAttribute("aria-valuenow", String(clamp(value, min, max)));
}

export const fileListDivider = '[data-pane-resize="files"]';
const defaultFileListWidth = 360;
const fileListBounds = [128, 600];

export function installFileListResizing(detail, { getWidth, saveWidth, reportError }) {
  let drag;
  let pending;
  let saves = Promise.resolve();

  function preferredWidth() {
    const current = pending?.width ?? getWidth();
    return clamp(Number.isFinite(current) ? current : defaultFileListWidth, ...fileListBounds);
  }

  function sync() {
    const handle = detail.querySelector(fileListDivider);
    if (!handle && drag) return stopDrag(true);
    const current = drag?.width ?? preferredWidth();
    detail.style.setProperty("--file-list-width", `${current}px`);
    if (handle) {
      handle.classList.toggle("resizing", Boolean(drag));
      syncSeparator(handle, ...fileListBounds, Math.trunc(current));
      handle.setAttribute("aria-valuetext", `${Math.trunc(current)} points`);
    }
  }

  function commit(width) {
    if (width === preferredWidth()) return;
    const change = { width };
    pending = change;
    sync();
    saves = saves.then(async () => {
      try {
        await saveWidth(width);
      } catch (error) {
        reportError(error);
      } finally {
        if (pending === change) {
          pending = undefined;
          sync();
        }
      }
    });
  }

  function stopDrag(cancelled) {
    const { pointer, width } = drag;
    drag = undefined;
    if (detail.hasPointerCapture(pointer)) detail.releasePointerCapture(pointer);
    detail.ownerDocument.body.classList.remove("pane-resizing");
    if (!cancelled) commit(width);
    sync();
  }

  detail.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(fileListDivider);
    if (!handle || !event.isPrimary || event.button !== 0 || drag) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    const width = preferredWidth();
    drag = { pointer: event.pointerId, start: event.clientX, initialWidth: width, width };
    detail.setPointerCapture(event.pointerId);
    detail.ownerDocument.body.classList.add("pane-resizing");
    sync();
  });
  detail.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId) return;
    drag.width = clamp(drag.initialWidth + event.clientX - drag.start, ...fileListBounds);
    sync();
  });
  detail.addEventListener("pointerup", (event) => {
    if (drag?.pointer === event.pointerId) stopDrag(false);
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    detail.addEventListener(type, (event) => {
      if (drag?.pointer === event.pointerId) stopDrag(true);
    });
  }
  detail.addEventListener("keydown", (event) => {
    if (!event.target.matches(fileListDivider) || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? -20 : 20;
    commit(clamp(preferredWidth() + delta, ...fileListBounds));
  });
  return sync;
}
