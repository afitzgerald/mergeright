const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function syncSeparator(handle, min, max, value) {
  handle.setAttribute("aria-valuemin", String(min));
  handle.setAttribute("aria-valuemax", String(max));
  handle.setAttribute("aria-valuenow", String(clamp(value, min, max)));
}

export function installPaneResizing(body) {
  const panes = [...body.querySelectorAll("[data-pane-resize]")];
  let drag;
  const isSidebar = (handle) => handle.dataset.paneResize === "sidebar";
  const width = (element) => Math.round(element.getBoundingClientRect().width);
  const choice = (handle) => isSidebar(handle) ? "--sidebar-width-choice" :
    body.classList.contains("compact") ? "--compact-list-width-choice" : "--list-width-choice";

  function bounds(handle) {
    const min = isSidebar(handle) ? 200 : 320;
    const max = isSidebar(handle) ? Math.min(320, width(body) - 460) : width(body) - width(panes[0].parentElement) - 140;
    return [min, Math.max(min, max)];
  }

  function sync() {
    for (const handle of panes) {
      const [min, max] = bounds(handle);
      syncSeparator(handle, min, max, width(handle.parentElement));
    }
  }

  function resize(handle, value, property = choice(handle)) {
    const [min, max] = bounds(handle);
    body.style.setProperty(property, `${clamp(value, min, max)}px`);
    sync();
  }

  function reset(handle) {
    body.style.removeProperty(choice(handle));
    sync();
  }

  function done(cancelled = false) {
    if (!drag) return;
    const { handle, property, initialChoice } = drag;
    drag = undefined;
    if (cancelled) {
      if (initialChoice) body.style.setProperty(property, initialChoice);
      else body.style.removeProperty(property);
    }
    handle.classList.remove("resizing");
    body.classList.remove("pane-resizing");
    sync();
  }

  for (const handle of panes) {
    handle.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      event.preventDefault();
      const property = choice(handle);
      drag = { handle, property, initialChoice: body.style.getPropertyValue(property),
        pointer: event.pointerId, x: event.clientX, width: width(handle.parentElement) };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("resizing");
      body.classList.add("pane-resizing");
    });
    handle.addEventListener("pointermove", (event) => {
      if (drag?.handle === handle && drag.pointer === event.pointerId) {
        resize(handle, drag.width + event.clientX - drag.x, drag.property);
      }
    });
    handle.addEventListener("pointerup", (event) => { if (drag?.pointer === event.pointerId) done(); });
    handle.addEventListener("pointercancel", (event) => { if (drag?.pointer === event.pointerId) done(true); });
    handle.addEventListener("lostpointercapture", () => { if (drag?.handle === handle) done(); });
    handle.addEventListener("dblclick", () => reset(handle));
    handle.addEventListener("keydown", (event) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const [min, max] = bounds(handle);
      const step = event.shiftKey ? 40 : 10;
      const current = width(handle.parentElement);
      switch (event.key) {
        case "ArrowLeft": resize(handle, current - step); break;
        case "ArrowRight": resize(handle, current + step); break;
        case "Home": resize(handle, min); break;
        case "End": resize(handle, max); break;
        case "Enter": reset(handle); break;
        default: return;
      }
      event.preventDefault();
    });
  }
  window.addEventListener("resize", sync);
  sync();
  return sync;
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
