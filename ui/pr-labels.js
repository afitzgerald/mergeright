import { icon } from "./icons.js";
import { escape } from "./markup.js";
import { bindSheetHandle } from "./sheet-handle.js";

const nameKey = (name) => name.trim().toLocaleLowerCase();
const spinner = '<span class="pr-label-progress" aria-hidden="true"></span>';

export function prLabelChip(label) {
  const color = /^[\da-f]{6}$/i.test(label?.color) ? `#${label.color}` : "var(--muted)";
  return `<span class="pr-label-chip" style="--pr-label-color:${color}">${escape(label?.name ?? label)}</span>`;
}

function orderedChoices(value) {
  if (!Array.isArray(value)) throw new Error("Couldn’t verify the repository labels.");
  return [...value].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export function createLabelPicker({ mobile, engine, trigger, refresh, dismiss }) {
  let session;
  let dialog;
  let input;
  let list;
  let errorRegion;
  let resize;
  const pending = new Map();

  function position() {
    if (!session || dismiss) return;
    const button = trigger();
    if (!button) { close(); return; }
    if (mobile) return;
    const anchor = button.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = dialog;
    dialog.style.left = `${Math.max(8, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - 8))}px`;
    dialog.style.top = `${Math.max(8, anchor.bottom + height + 15 <= window.innerHeight ? anchor.bottom + 7 : anchor.top - height - 7)}px`;
  }

  function close(restoreFocus = false) {
    if (!session) return;
    session = undefined;
    dialog.close();
    if (restoreFocus) {
      if (dismiss) void dismiss();
      else trigger()?.focus();
    }
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", escapeKey, true);
    window.removeEventListener("resize", position);
  }

  function outside(event) {
    if (!dialog.contains(event.target) && !trigger()?.contains(event.target)) close();
  }

  function escapeKey(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  function setExpanded(expanded) {
    dialog.classList.toggle("expanded", expanded);
    resize.setAttribute("aria-expanded", String(expanded));
    resize.setAttribute("aria-label", expanded ? "Collapse label picker" : "Expand label picker");
  }

  function mount() {
    dialog = document.createElement("dialog");
    dialog.className = `pr-label-picker ${mobile ? "label-sheet phone-material-surface" : dismiss ? "label-window" : "label-popover"}`;
    dialog.setAttribute("aria-labelledby", "pr-label-title");
    if (mobile) {
      dialog.tabIndex = -1;
      dialog.setAttribute("autofocus", "");
    }
    dialog.innerHTML = `${mobile ? '<button class="pr-label-detent" type="button"></button>' : ""}
      <header><h2 id="pr-label-title">PR labels</h2><button type="button" data-label-done>Done</button></header>
      <input type="search" aria-label="Find or create a label" placeholder="Find or create a label" autocomplete="off" spellcheck="false">
      <div class="pr-label-error" role="status"></div>
      <div class="pr-label-list"></div>`;
    document.body.append(dialog);
    input = dialog.querySelector("input");
    list = dialog.querySelector(".pr-label-list");
    errorRegion = dialog.querySelector(".pr-label-error");
    resize = dialog.querySelector(".pr-label-detent");
    if (resize) {
      bindSheetHandle(resize, {
        onTap: () => setExpanded(!dialog.classList.contains("expanded")),
        onSwipeUp: () => setExpanded(true),
        onSwipeDown: () => {
          if (dialog.classList.contains("expanded")) setExpanded(false);
          else close(true);
        },
      });
    }
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(true); });
    input.addEventListener("input", () => render(session));
    dialog.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (resize && button === resize) return;
      if (button?.hasAttribute("data-label-done")) close(true);
      else if (mobile && event.target === dialog) {
        const bounds = dialog.getBoundingClientRect();
        if (event.clientY < bounds.top) close(true);
      } else if (button?.hasAttribute("data-label-reload")) read(session, true);
      else if (button && !button.disabled) edit(session, button);
    });
  }

  function render(active) {
    if (!active || session !== active) return;
    const { choices, loading, saving, error } = active;
    const name = input.value.trim();
    const key = nameKey(name);
    const matches = choices?.filter((choice) => nameKey(choice.name).includes(key)) ?? [];
    const canCreate = choices && key && !choices.some((choice) => nameKey(choice.name) === key);
    const disabled = saving || loading ? "disabled" : "";
    errorRegion.innerHTML = error ? `<p>${escape(error)}</p><button type="button" data-label-reload ${disabled}>Reload labels</button>` : "";
    list.setAttribute("aria-busy", String(Boolean(loading || saving)));
    const create = canCreate ? `<button type="button" class="pr-label-create" data-label-create ${disabled}>${saving?.kind === "createAndApplyLabel" ? spinner : '<span aria-hidden="true">⊕</span>'}<span>Create and apply “${escape(name)}”</span></button>` : "";
    const rows = matches.map((choice) => {
      const color = /^[a-f\d]{6}$/i.test(choice.color) ? `#${choice.color}` : "var(--muted)";
      return `<button type="button" class="pr-label-option" data-label-id="${escape(choice.id)}" aria-pressed="${choice.applied}" ${disabled}>
        <span class="pr-label-dot" style="background:${color}"></span><span>${escape(choice.name)}</span>
        ${saving?.labelId === choice.id ? spinner : choice.applied ? icon("check") : ""}</button>`;
    }).join("");
    const status = !choices && loading ? `${spinner} Loading labels…` : choices && !matches.length && !canCreate
      ? choices.length ? "No matching labels." : "This repository has no labels." : "";
    list.innerHTML = `${create}${rows}${status ? `<p class="pr-label-status" role="status">${status}</p>` : ""}`;
  }

  async function read(active, reload = false) {
    active.loading = true;
    active.error = "";
    active.choices = undefined;
    render(active);
    try {
      const running = pending.get(active.id);
      if (running) await running;
      if (session !== active) return;
      active.choices = orderedChoices(await engine("write", { id: active.id, kind: "labelChoices" }));
      if (reload) await refresh(active.id);
    } catch (error) {
      active.error = String(error);
    } finally {
      active.loading = false;
      render(active);
    }
  }

  async function edit(active, button) {
    if (active.loading || active.saving || pending.has(active.id)) return;
    const choice = active.choices?.find(({ id }) => id === button.dataset.labelId);
    const name = input.value.trim();
    const isCreate = button.hasAttribute("data-label-create") && name && active.choices &&
      !active.choices.some((entry) => nameKey(entry.name) === nameKey(name));
    const fields = choice ? { kind: "setLabel", labelId: choice.id, applied: !choice.applied }
      : isCreate ? { kind: "createAndApplyLabel", name } : undefined;
    if (!fields) return;
    active.saving = fields;
    active.error = "";
    render(active);
    const work = save(active, fields);
    pending.set(active.id, work);
    try {
      await work;
    } finally {
      pending.delete(active.id);
      active.saving = undefined;
      render(active);
    }
  }

  async function save(active, fields) {
    try {
      active.choices = orderedChoices(await engine("write", { id: active.id, ...fields }));
    } catch (error) {
      active.error = String(error);
      active.choices = undefined;
      try {
        active.choices = orderedChoices(await engine("write", { id: active.id, kind: "labelChoices" }));
        const existing = fields.name && active.choices.find((choice) => nameKey(choice.name) === nameKey(fields.name) && !choice.applied);
        const retry = "Select it to retry applying it.";
        if (existing && !active.error.includes(retry)) {
          active.error = `“${existing.name}” exists in the repository. ${retry} ${active.error}`;
        }
      } catch {
        // Keep the write error and offer an authoritative reload.
      }
    }
    try {
      await refresh(active.id);
    } catch (error) {
      active.error ||= String(error);
    }
  }

  function open(id) {
    if (session) { close(true); return; }
    if (!dialog) mount();
    session = { id };
    input.value = "";
    if (mobile) {
      setExpanded(false);
      dialog.showModal();
    } else {
      dialog.show();
      position();
      input.focus({ preventScroll: true });
      document.addEventListener("keydown", escapeKey, true);
      if (!dismiss) {
        document.addEventListener("pointerdown", outside, true);
        window.addEventListener("resize", position);
      }
    }
    return read(session);
  }

  return { open, close, position, isOpen: () => Boolean(session) };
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
