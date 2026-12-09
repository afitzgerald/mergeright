const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const fileListDivider = '[data-pane-resize="files"]';
const defaultFileListWidth = 360;
const [min, max] = [128, 600];

// The Mac file list divider. A drag shows its width live and saves it once on release; a key or a
// reset saves each step. Saves run one at a time, and a failed save puts back the stored width.
// The detail pane re-renders the divider, so each sync binds the current one. `loadControls` resolves
// to glass-controls (loaded lazily so Node tests can import the detail pane); the divider binds then.
export function installFileListResizing(detail, { getWidth, saveWidth, reportError, loadControls }) {
  let bindSeparator;
  let bound;
  let binding;
  let syncHandle = () => {};
  let drag;
  let pending;
  let saves = Promise.resolve();

  function preferredWidth() {
    const current = pending?.width ?? getWidth();
    return clamp(Number.isFinite(current) ? current : defaultFileListWidth, min, max);
  }

  const width = () => drag?.width ?? preferredWidth();
  const show = () => detail.style.setProperty("--file-list-width", `${width()}px`);

  function commit(next) {
    if (next === preferredWidth()) return;
    const change = { width: next };
    pending = change;
    sync();
    saves = saves.then(async () => {
      try {
        await saveWidth(next);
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

  function bind(handle) {
    // A replaced divider takes its drag with it; the width goes back to the saved one.
    binding?.abort();
    drag = undefined;
    detail.ownerDocument.body.classList.remove("pane-resizing");
    bound = handle;
    binding = handle && new AbortController();
    syncHandle = () => {};
    if (!handle) return;
    syncHandle = bindSeparator(handle, {
      get: width,
      set: next => {
        if (drag) {
          drag.width = next;
          show();
        } else commit(next);
      },
      min, max, step: 20, bigStep: 80,
      reset: () => commit(defaultFileListWidth),
      valueText: value => `${value} points`,
      onStart: () => {
        drag = { width: preferredWidth() };
        detail.ownerDocument.body.classList.add("pane-resizing");
      },
      onEnd: cancelled => {
        const { width: next } = drag;
        drag = undefined;
        detail.ownerDocument.body.classList.remove("pane-resizing");
        if (!cancelled) commit(next);
        sync();
      },
      signal: binding.signal,
    });
  }

  function sync() {
    const handle = bindSeparator && detail.querySelector(fileListDivider);
    if (bindSeparator && handle !== bound) bind(handle);
    show();
    syncHandle();
  }

  void Promise.resolve(loadControls()).then(controls => {
    bindSeparator = controls?.bindSeparator;
    sync();
  });
  return sync;
}
