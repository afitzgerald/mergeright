import { icon } from "./icons.js";
import { escape } from "./markup.js";
import { bindSheetHandle } from "./sheet-handle.js";

const sheetState = new WeakMap();

export function iphoneInlineComposer({
  path, side, line, body = "", code, kind, threadsMarkup = "", queuedMarkup = "", error,
}) {
  const title = `${side === "LEFT" ? "Deleted line" : "Line"} ${line}`;
  const key = escape(JSON.stringify([path, side, line]));
  const tone = kind === "removed" || kind === "added" ? kind : "";
  const disabled = body.trim() ? "" : " disabled";
  return `<dialog class="iphone-inline-sheet" aria-label="${escape(title)}" data-inline-key="${key}" tabindex="-1" autofocus${threadsMarkup || queuedMarkup ? ' data-has-context' : ""}>
    <button class="iphone-inline-handle" type="button" aria-label="Expand comment sheet" aria-expanded="false"><span></span></button>
    <header class="iphone-inline-header">
      <h3>${escape(title)}</h3>
      <button type="button" data-detail="inlineForm">Done</button>
    </header>
    <div class="iphone-inline-scroll">
      ${code == null ? "" : `<pre class="iphone-inline-code ${tone}"><code>${escape(code)}</code></pre>`}
      ${threadsMarkup}
      ${queuedMarkup ? `<section class="iphone-inline-queued"><h4>Queued for your review</h4>${queuedMarkup}</section>` : ""}
      <form data-write="line">
        <textarea name="body" aria-label="Comment on this line" placeholder="Comment on this line" rows="2" required>${escape(body)}</textarea>
        <p class="iphone-inline-error negative" role="alert"${error ? "" : " hidden"}>${escape(error)}</p>
        <div class="iphone-inline-actions">
          <button class="secondary" type="submit" name="mode" value="send"${disabled}>${icon("paperPlane")}Comment now</button>
          <button class="primary" type="submit" name="mode" value="queue"${disabled}>${icon("addBubble")}Add to review</button>
        </div>
      </form>
    </div>
  </dialog>`;
}

function selectionOf(field) {
  return [field.selectionStart, field.selectionEnd, field.selectionDirection];
}

export function captureIphoneInlineSheet(root) {
  const sheet = root.querySelector(".iphone-inline-sheet[open]");
  if (!sheet) return;
  const field = sheet.querySelector("textarea");
  const state = sheetState.get(sheet);
  return {
    key: sheet.dataset.inlineKey,
    expanded: sheet.classList.contains("expanded"),
    scroll: sheet.querySelector(".iphone-inline-scroll").scrollTop,
    selection: state?.pendingSelection ?? selectionOf(field),
    editing: sheet.ownerDocument.activeElement === field || Boolean(state?.pendingSelection),
    paused: state?.paused || Boolean(state?.pendingSelection),
  };
}

export function openIphoneInlineSheet(root, previous) {
  const sheet = root.querySelector(".iphone-inline-sheet");
  if (!sheet) return;
  const document = sheet.ownerDocument;
  const view = document.defaultView;
  const viewport = view.visualViewport;
  const handle = sheet.querySelector(".iphone-inline-handle");
  const field = sheet.querySelector("textarea");
  const scroll = sheet.querySelector(".iphone-inline-scroll");
  const state = { paused: false, pendingSelection: undefined };
  sheetState.set(sheet, state);
  const saved = previous?.key === sheet.dataset.inlineKey ? previous : undefined;
  const events = new AbortController();
  const scope = { signal: events.signal };
  let keyboardVisible = false;
  let keyboardClosedAt = -Infinity;

  const setExpanded = (value) => {
    sheet.classList.toggle("expanded", value);
    handle.setAttribute("aria-expanded", String(value));
    handle.setAttribute("aria-label", value ? "Minimize comment sheet" : "Expand comment sheet");
  };

  function resizeField() {
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
    revealEditor();
  }

  function revealEditor() {
    if (!keyboardVisible || document.activeElement !== field) return;
    const visible = scroll.getBoundingClientRect();
    const editor = field.getBoundingClientRect();
    if (editor.top < visible.top) scroll.scrollTop += editor.top - visible.top;
    else if (editor.bottom > visible.bottom) scroll.scrollTop += editor.bottom - visible.bottom;
  }

  function focusEditor(selection, paused) {
    state.paused = paused;
    if (paused) field.setAttribute("inputmode", "none");
    else field.removeAttribute("inputmode");
    field.focus({ preventScroll: true });
    if (selection) field.setSelectionRange(...selection);
  }

  function restoreCaret() {
    if (keyboardVisible || !state.pendingSelection) return;
    // WebKit's form accessory may blur the editor when dismissing the software keyboard.
    // Restore the real DOM selection without reopening the keyboard.
    view.setTimeout(() => {
      if (!sheet.isConnected || !sheet.open || keyboardVisible || !state.pendingSelection) return;
      const selection = state.pendingSelection;
      state.pendingSelection = undefined;
      focusEditor(selection, true);
    });
  }

  function updateViewport() {
    if (!viewport || viewport.scale !== 1) return;
    const inset = Math.max(0, Math.round(view.innerHeight - viewport.height - viewport.offsetTop));
    const visible = inset > 70;
    if (keyboardVisible && !visible) keyboardClosedAt = view.performance.now();
    keyboardVisible = visible;
    sheet.classList.toggle("keyboard-visible", visible);
    sheet.style.setProperty("--inline-viewport-height", `${Math.round(viewport.height)}px`);
    sheet.style.setProperty("--inline-keyboard-bottom", visible ? `${inset}px` : "0px");
    revealEditor();
    restoreCaret();
  }

  function updateDetent(expanded) {
    if (!expanded && keyboardVisible && document.activeElement === field) {
      state.pendingSelection = selectionOf(field);
      field.blur();
    }
    setExpanded(expanded);
  }

  field.addEventListener("focus", () => {
    if (!state.paused) setExpanded(true);
  });
  field.addEventListener("blur", (event) => {
    if (state.paused || event.relatedTarget ||
        (!keyboardVisible && view.performance.now() - keyboardClosedAt > 250)) return;
    state.pendingSelection = selectionOf(field);
    restoreCaret();
  });
  field.addEventListener("pointerdown", () => {
    state.pendingSelection = undefined;
    if (!state.paused) return;
    // Let the next deliberate tap enter regular software keyboard editing.
    field.blur();
    state.paused = false;
    field.removeAttribute("inputmode");
  });
  field.addEventListener("input", resizeField);
  view.addEventListener("resize", resizeField, scope);
  viewport?.addEventListener("resize", updateViewport, scope);
  viewport?.addEventListener("scroll", updateViewport, scope);

  bindSheetHandle(handle, {
    signal: events.signal,
    preserveFocus: true,
    onTap: () => updateDetent(!sheet.classList.contains("expanded")),
    onSwipeUp: () => updateDetent(true),
    onSwipeDown: () => {
      if (sheet.classList.contains("expanded")) updateDetent(false);
      else sheet.querySelector(".iphone-inline-header button").click();
    },
    onDrag: (distance) => {
      if (distance < 0 && sheet.classList.contains("expanded")) return;
      sheet.style.setProperty("--inline-drag-offset", `${distance}px`);
    },
    onDragEnd: () => sheet.style.removeProperty("--inline-drag-offset"),
  });

  sheet.showModal();
  setExpanded(Boolean(saved?.expanded));
  resizeField();
  updateViewport();
  if (saved?.editing) focusEditor(saved.selection, saved.paused);
  else if (!saved && !sheet.hasAttribute("data-has-context")) {
    // Focus the field straight away; and the keyboard lifts the sheet to its large detent.
    focusEditor(undefined, false);
    setExpanded(true);
  }
  if (saved) scroll.scrollTop = saved.scroll;

  const removed = new MutationObserver(() => {
    if (!root.contains(sheet)) dispose();
  });
  function dispose() {
    removed.disconnect();
    events.abort();
  }
  removed.observe(root, { childList: true, subtree: true });
  sheet.addEventListener("close", dispose, { once: true });
}
