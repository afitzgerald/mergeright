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

  function showList() {
    editing = undefined;
    title.textContent = "Saved filters";
    editor.hidden = true;
    listView.hidden = false;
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

  dialog.addEventListener("cancel", (event) => {
    if (!editor.hidden) {
      event.preventDefault();
      if (!fields.disabled) {
        showList();
        add.focus();
      }
    }
  });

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
      const html = filters.map(filter => {
        const id = escape(filter.id);
        const label = escape(filter.name);
        return `<li>
          <span class="saved-filter-icon">${savedFilterIcon(filter.id)}</span>
          <button type="button" class="saved-filter-choice" data-apply-filter="${id}" aria-pressed="${filter.active}">
            <strong>${label}</strong><code>${escape(filter.query)}</code>
          </button>
          ${filter.editable ? `<button type="button" class="secondary" data-edit-filter="${id}" aria-label="Edit ${label}">Edit</button>` : ""}
        </li>`;
      }).join("");
      if (lastHTML !== html) list.innerHTML = lastHTML = html;
    },
  };
}
