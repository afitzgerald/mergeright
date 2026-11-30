import { escape } from "./markup.js";
import { icon } from "./icons.js";

const builtinIcons = {
  "builtin.failing": ["cross", "xmark.octagon"],
  "builtin.ready": ["done", "checkmark.seal"],
  "builtin.stale": ["overdue", "clock.badge.exclamationmark"],
  "builtin.blocked": ["personPlus", "person.fill.questionmark"],
};

const customIcons = new Map([
  ["bookmark", "Bookmark"],
  ["branch", "Branch"],
  ["tag", "Tag"],
  ["people", "People"],
  ["clock", "Clock"],
  ["done", "Checkmark"],
  ["warning", "Warning"],
  ["flame", "Flame"],
]);

export function savedFilterIcon(filter) {
  const [shape, symbol] = builtinIcons[filter.id] ?? [customIcons.has(filter.icon) ? filter.icon : "bookmark"];
  return icon(shape, "", symbol);
}

export function createSavedFilters({ dialog, engine, search, onChange, onToggle }) {
  const listView = dialog.querySelector("#saved-filters-list-view");
  const list = dialog.querySelector("#saved-filters-list");
  const listError = dialog.querySelector("#saved-filter-list-error");
  const editor = dialog.querySelector("#saved-filter-editor");
  const fields = editor.querySelector("fieldset");
  const name = editor.querySelector("#saved-filter-name");
  const query = editor.querySelector("#saved-filter-query");
  const icons = editor.querySelector(".saved-filter-icon-options");
  icons.innerHTML = Array.from(customIcons, ([shape, label]) => `<label title="${label}">
    <input type="radio" name="icon" value="${shape}" aria-label="${label}">
    <span>${icon(shape)}</span>
  </label>`).join("");
  const error = editor.querySelector("#saved-filter-error");
  const remove = editor.querySelector('[data-saved-filter="delete"]');
  const done = dialog.querySelector('[data-saved-filter="done"]');
  const add = dialog.querySelector('[data-saved-filter="add"]');
  const title = dialog.querySelector("#saved-filters-title");
  let filters = [];
  let lastHTML;
  let editing;
  let updatingList = false;
  let drag;

  function showList() {
    editing = undefined;
    title.textContent = "Saved filters";
    editor.hidden = true;
    listView.hidden = false;
    listError.hidden = true;
  }

  function showEditor(filter) {
    editing = filter?.id;
    title.textContent = filter ? "Edit filter" : "New filter";
    listView.hidden = true;
    editor.hidden = false;
    name.value = filter?.name ?? "";
    query.value = filter?.query ?? search.value.trim();
    editor.elements.icon.value = customIcons.has(filter?.icon) ? filter.icon : "bookmark";
    remove.hidden = !filter;
    error.hidden = true;
    name.focus();
  }

  async function write(action, payload) {
    fields.disabled = done.disabled = true;
    error.hidden = true;
    try {
      await engine(action, payload);
    } catch (message) {
      error.textContent = String(message);
      error.hidden = false;
      return;
    } finally {
      fields.disabled = done.disabled = false;
    }
    showList();
    add.focus();
    onChange();
  }

  async function updateList(action, payload) {
    if (updatingList) return;
    updatingList = true;
    listError.hidden = true;
    list.setAttribute("aria-busy", "true");
    try {
      await engine(action, payload);
      await onChange();
    } catch (message) {
      listError.textContent = String(message);
      listError.hidden = false;
    } finally {
      list.removeAttribute("aria-busy");
      updatingList = false;
    }
  }

  function move(id, targetId) {
    return updateList("moveFilter", { id, targetId });
  }

  function endDrag() {
    if (!drag) return;
    const { handle, pointerId, source, target, frame } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    source.classList.remove("is-dragged");
    target?.classList.remove("drop-before", "drop-after");
    list.classList.remove("is-dragging");
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  }

  function updateDropTarget() {
    const { source, x, y } = drag;
    let row = dialog.ownerDocument.elementFromPoint(x, y)?.closest("#saved-filters-list li");
    const after = row && Boolean(source.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (row && row !== source) {
      const { top, height } = row.getBoundingClientRect();
      if (after && y < top + height / 2) row = row.previousElementSibling;
      if (!after && y > top + height / 2) row = row.nextElementSibling;
    }
    if (row === source) row = null;
    if (drag.target === row) return;
    drag.target?.classList.remove("drop-before", "drop-after");
    drag.target = row;
    row?.classList.add(after ? "drop-after" : "drop-before");
  }

  function scrollWhileDragging() {
    const { x, y } = drag;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (x >= left && x <= right && y >= top && y <= bottom) {
      const before = dialog.scrollTop;
      if (y - top < 32) dialog.scrollTop -= 8;
      if (bottom - y < 32) dialog.scrollTop += 8;
      if (dialog.scrollTop !== before) updateDropTarget();
    }
    drag.frame = requestAnimationFrame(scrollWhileDragging);
  }

  list.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest("[data-filter-grip]");
    if (!handle || drag || updatingList || !event.isPrimary || event.button !== 0) return;
    const { pointerId, clientX: x, clientY: y } = event;
    drag = { handle, source: handle.closest("li"), pointerId, x, y, startY: y };
    handle.setPointerCapture(pointerId);
  });

  list.addEventListener("pointermove", (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    if (!drag.frame) {
      if (Math.abs(event.clientY - drag.startY) < 5) return;
      list.classList.add("is-dragging");
      drag.source.classList.add("is-dragged");
      drag.frame = requestAnimationFrame(scrollWhileDragging);
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    updateDropTarget();
  });

  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    list.addEventListener(type, (event) => {
      if (drag?.pointerId !== event.pointerId) return;
      if (type === "pointerup" && drag.frame) {
        drag.x = event.clientX;
        drag.y = event.clientY;
        updateDropTarget();
      }
      const { source, target } = drag;
      endDrag();
      if (type === "pointerup" && target) move(source.dataset.filterId, target.dataset.filterId);
    });
  }

  list.addEventListener("keydown", (event) => {
    const handle = event.target.closest("[data-filter-grip]");
    if (!handle || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const row = handle.closest("li");
    const target = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
    if (!drag && target) move(row.dataset.filterId, target.dataset.filterId);
  });

  dialog.addEventListener("cancel", (event) => {
    if (drag) {
      event.preventDefault();
      endDrag();
    } else if (!editor.hidden) {
      event.preventDefault();
      if (!fields.disabled) {
        showList();
        add.focus();
      }
    }
  });
  dialog.addEventListener("close", endDrag);

  editor.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!fields.disabled) write("saveFilter", {
      id: editing, name: name.value, query: query.value, icon: editor.elements.icon.value,
    });
  });

  dialog.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { savedFilter: action, editFilter, applyFilter, filterVisibility, hidden } = button.dataset;
    if (action === "done") dialog.close();
    else if (action === "add") showEditor();
    else if (action === "cancel") {
      showList();
      add.focus();
    } else if (action === "delete") write("deleteFilter", { id: editing });
    else if (editFilter) showEditor(filters.find(filter => filter.id === editFilter));
    else if (filterVisibility) {
      updateList("setBuiltinFilterHidden", { id: filterVisibility, hidden: hidden !== "true" });
    } else if (applyFilter) {
      dialog.close();
      onToggle(applyFilter);
    }
  });

  return {
    open() {
      if (dialog.open) return;
      showList();
      dialog.showModal();
    },
    render(nextFilters) {
      filters = nextFilters;
      const html = filters.map((filter, index) => {
        const id = escape(filter.id);
        const label = escape(filter.name);
        const description = `<strong>${label}</strong><code>${escape(filter.query)}</code>`;
        return `<li data-filter-id="${id}">
          <button type="button" class="saved-filter-grip" data-filter-grip="${id}"
            aria-label="Reorder ${label}, position ${index + 1} of ${filters.length}"
            aria-keyshortcuts="ArrowUp ArrowDown" title="Drag to reorder or use the arrow keys">${icon("grip")}</button>
          <span class="saved-filter-icon">${savedFilterIcon(filter)}</span>
          ${filter.hidden
            ? `<div class="saved-filter-choice is-hidden">${description}</div>`
            : `<button type="button" class="saved-filter-choice" data-apply-filter="${id}" aria-pressed="${filter.active}">${description}</button>`}
          ${filter.editable
            ? `<button type="button" class="secondary" data-edit-filter="${id}" aria-label="Edit ${label}">Edit</button>`
            : `<button type="button" class="secondary" data-filter-visibility="${id}" data-hidden="${filter.hidden}"
                aria-label="${filter.hidden ? "Show" : "Hide"} ${label}">${filter.hidden ? "Show" : "Hide"}</button>`}
        </li>`;
      }).join("");
      if (lastHTML === html) return;
      endDrag();
      const focused = dialog.ownerDocument.activeElement;
      const control = list.contains(focused) &&
        ["data-filter-grip", "data-filter-visibility"].find(attribute => focused.hasAttribute(attribute));
      list.innerHTML = lastHTML = html;
      if (control) {
        const value = CSS.escape(focused.getAttribute(control));
        (list.querySelector(`[${control}="${value}"]`) ?? add).focus();
      }
    },
  };
}
