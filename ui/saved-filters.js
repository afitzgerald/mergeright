import { escape } from "./markup.js";
import { icon } from "./icons.js";

const filterIcons = {
  "builtin.failing": ["cross", "xmark.octagon"],
  "builtin.ready": ["done", "checkmark.seal"],
  "builtin.stale": ["overdue", "clock.badge.exclamationmark"],
  "builtin.blocked": ["personPlus", "person.fill.questionmark"],
};

export function savedFilterIcon(id) {
  const [shape, symbol] = filterIcons[id] ?? ["bookmark"];
  return icon(shape, "", symbol);
}

export function createSavedFilters({ dialog, engine, search, onChange, onToggle }) {
  const listView = dialog.querySelector("#saved-filters-list-view");
  const list = dialog.querySelector("#saved-filters-list");
  const orderError = dialog.querySelector("#saved-filter-order-error");
  const editor = dialog.querySelector("#saved-filter-editor");
  const fields = editor.querySelector("fieldset");
  const name = editor.querySelector("#saved-filter-name");
  const query = editor.querySelector("#saved-filter-query");
  const error = editor.querySelector("#saved-filter-error");
  const remove = editor.querySelector('[data-saved-filter="delete"]');
  const done = dialog.querySelector('[data-saved-filter="done"]');
  const add = dialog.querySelector('[data-saved-filter="add"]');
  const title = dialog.querySelector("#saved-filters-title");
  let filters = [];
  let lastHTML;
  let editing;
  let moving = false;
  let drag;

  function showList() {
    editing = undefined;
    title.textContent = "Saved filters";
    editor.hidden = true;
    listView.hidden = false;
    orderError.hidden = true;
  }

  function showEditor(filter) {
    editing = filter?.id;
    title.textContent = filter ? "Edit filter" : "New filter";
    listView.hidden = true;
    editor.hidden = false;
    name.value = filter?.name ?? "";
    query.value = filter?.query ?? search.value.trim();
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

  async function move(id, targetId) {
    if (moving) return;
    moving = true;
    orderError.hidden = true;
    list.setAttribute("aria-busy", "true");
    try {
      await engine("moveFilter", { id, targetId });
      await onChange();
    } catch (message) {
      orderError.textContent = String(message);
      orderError.hidden = false;
    } finally {
      list.removeAttribute("aria-busy");
      moving = false;
    }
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
    if (!handle || drag || moving || !event.isPrimary || event.button !== 0) return;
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
    if (!fields.disabled) write("saveFilter", { id: editing, name: name.value, query: query.value });
  });

  dialog.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { savedFilter: action, editFilter, applyFilter } = button.dataset;
    if (action === "done") dialog.close();
    else if (action === "add") showEditor();
    else if (action === "cancel") {
      showList();
      add.focus();
    } else if (action === "delete") write("deleteFilter", { id: editing });
    else if (editFilter) showEditor(filters.find(filter => filter.id === editFilter));
    else if (applyFilter) {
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
        return `<li data-filter-id="${id}">
          <button type="button" class="saved-filter-grip" data-filter-grip="${id}"
            aria-label="Reorder ${label}, position ${index + 1} of ${filters.length}"
            aria-keyshortcuts="ArrowUp ArrowDown" title="Drag to reorder or use the arrow keys">${icon("grip")}</button>
          <span class="saved-filter-icon">${savedFilterIcon(filter.id)}</span>
          <button type="button" class="saved-filter-choice" data-apply-filter="${id}" aria-pressed="${filter.active}">
            <strong>${label}</strong><code>${escape(filter.query)}</code>
          </button>
          ${filter.editable ? `<button type="button" class="secondary" data-edit-filter="${id}" aria-label="Edit ${label}">Edit</button>` : ""}
        </li>`;
      }).join("");
      if (lastHTML === html) return;
      endDrag();
      const focused = dialog.ownerDocument.activeElement;
      const grip = list.contains(focused) && focused.dataset.filterGrip;
      list.innerHTML = lastHTML = html;
      if (grip) (list.querySelector(`[data-filter-grip="${CSS.escape(grip)}"]`) ?? add).focus();
    },
  };
}
