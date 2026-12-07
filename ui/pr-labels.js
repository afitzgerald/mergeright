import { escape } from "./markup.js";

export function prLabelChip(label) {
  const color = /^[\da-f]{6}$/i.test(label?.color) ? `#${label.color}` : "var(--muted)";
  return `<span class="pr-label-chip" style="--pr-label-color:${color}">${escape(label?.name ?? label)}</span>`;
}

export function createLabelPicker({ mobile, engine, trigger, refresh, dismiss }) {
  let screen;
  return {
    async open(id) {
      if (!screen) {
        const { mountPrLabelPicker } = await import("./screens/pr-label-picker-entry.js");
        const host = document.body.appendChild(document.createElement("div"));
        screen = mountPrLabelPicker(host, {
          mode: mobile ? "sheet" : dismiss ? "window" : "popover",
          engine, trigger, refresh, onDismiss: dismiss,
        });
      }
      return screen.open(id);
    },
    close: restoreFocus => screen?.close(restoreFocus),
    position: () => screen?.position(),
    isOpen: () => Boolean(screen?.isOpen()),
  };
}

export function createDetailLabelPicker(options) {
  const browser = createLabelPicker(options);
  const tauri = globalThis.window?.__TAURI__;
  if (!options.native || !tauri?.core?.invoke || !tauri?.event?.listen) return browser;
  const {invoke} = tauri.core;
  const {listen} = tauri.event;
  let opening = false;
  let visible;
  let generation = 0;
  let lastClosed = 0;

  void listen("desktop://labels-updated", ({payload: id}) => {
    if (typeof id === "string") options.refresh(id).catch(() => {});
  }).catch(() => {});
  void listen("desktop://labels-closed", ({payload}) => {
    if (!payload || payload.serial <= lastClosed) return;
    lastClosed = payload.serial;
    if (visible && visible.serial > lastClosed) return;
    visible = undefined;
    if (payload.restoreFocus && options.selected() === payload.id) options.trigger()?.focus({preventScroll:true});
  }).catch(() => {});

  async function open(id) {
    if (browser.isOpen()) return browser.open(id);
    if (opening) return;
    const trigger = options.trigger();
    if (!trigger) return;
    const {x, y, width, height} = trigger.getBoundingClientRect();
    const requested = ++generation;
    opening = true;
    try {
      const serial = await invoke("desktop_label_open", {id, anchor:{x, y, width, height}});
      if (requested !== generation) await invoke("desktop_label_close", {serial});
      else if (serial > lastClosed) visible = {serial};
    } catch {
      if (requested !== generation) return;
      visible = undefined;
      if (options.selected() === id) await browser.open(id);
    } finally {
      opening = false;
    }
  }

  function close() {
    browser.close();
    generation++;
    if (visible) {
      const {serial} = visible;
      visible = undefined;
      void invoke("desktop_label_close", {serial}).catch(() => {});
    }
  }

  function position() {
    browser.position();
    if (visible && !options.trigger()) close();
  }

  return {open, close, position};
}
