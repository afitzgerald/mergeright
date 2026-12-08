<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef } from "vue";
import { icon } from "../icons.js";
import { customIcons, savedFilterIcon } from "../saved-filters.js";

const { commands, getQuery, onToggle, openSearchSyntax } = defineProps({
  commands: { type: Object, required: true },
  getQuery: { type: Function, required: true },
  onToggle: { type: Function, required: true },
  openSearchSyntax: { type: Function, required: true },
});

const dialog = ref(null);
const addButton = ref(null);
const nameInput = ref(null);
const queryInput = ref(null);
const suggestions = ref(null);
const filters = shallowRef(null);
const editorOpen = ref(false);
const draft = reactive({ id: undefined, name: "", query: "", icon: "bookmark" });
const editorError = ref("");
const listError = ref("");
const writing = ref(false);
const updatingList = ref(false);
const draggedId = ref(null);
const drop = ref(null);
let drag;

const title = computed(() => {
  if (!editorOpen.value) return "Saved filters";
  return draft.id ? "Edit filter" : "New filter";
});

function showList(restoreFocus = false) {
  editorOpen.value = false;
  listError.value = "";
  if (restoreFocus) nextTick(() => addButton.value?.focus());
}

function showEditor(filter) {
  if (updatingList.value) return;
  Object.assign(draft, {
    id: filter?.id,
    name: filter?.name ?? "",
    query: filter?.query ?? getQuery().trim(),
    icon: customIcons.has(filter?.icon) ? filter.icon : "bookmark",
  });
  editorOpen.value = true;
  editorError.value = "";
  nextTick(() => nameInput.value.focus());
}

function open() {
  if (dialog.value.open) return;
  showList();
  // Reset the view before showModal runs its native autofocus steps.
  nextTick(() => {
    if (!dialog.value.open) dialog.value.showModal();
  });
}

function cancel(event) {
  if (drag) {
    event.preventDefault();
    endDrag();
  } else if (editorOpen.value) {
    event.preventDefault();
    if (!writing.value) showList(true);
  }
}

function setFilters(nextFilters) {
  if (drag && (nextFilters.length !== filters.value.length ||
    nextFilters.some((filter, index) => filter.id !== filters.value[index].id))) endDrag();
  const document = dialog.value.ownerDocument;
  const focused = document.activeElement;
  filters.value = nextFilters;
  // In a keyed list Vue may move the actual focused node during a reorder.
  if (focused?.matches("[data-filter-grip], [data-filter-visibility]") && dialog.value.contains(focused)) {
    nextTick(() => {
      if (!dialog.value.open || document.activeElement !== document.body) return;
      (focused.isConnected ? focused : addButton.value)?.focus({ preventScroll: true });
    });
  }
}

async function write(command, payload) {
  if (!editorOpen.value || writing.value) return;
  writing.value = true;
  editorError.value = "";
  try {
    await command(payload);
    showList(true);
  } catch (message) {
    editorError.value = String(message);
  } finally {
    writing.value = false;
  }
}

async function updateList(command, payload) {
  if (updatingList.value) return;
  updatingList.value = true;
  listError.value = "";
  try {
    await command(payload);
  } catch (message) {
    listError.value = String(message);
  } finally {
    updatingList.value = false;
  }
}

function apply(filter) {
  dialog.value.close();
  onToggle(filter.id);
}

function move(id, targetId) {
  return updateList(commands.move, { id, targetId });
}

function moveByKey(event, id, index) {
  event.preventDefault();
  const offset = event.key === "ArrowUp" ? -1 : 1;
  const target = filters.value[index + offset];
  if (!drag && target) move(id, target.id);
}

function endDrag() {
  if (!drag) return;
  const { handle, pointerId, frame } = drag;
  drag = undefined;
  draggedId.value = null;
  drop.value = null;
  if (frame != null) cancelAnimationFrame(frame);
  if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
}

function updateDropTarget() {
  const { source, x, y } = drag;
  let row = dialog.value.ownerDocument.elementFromPoint(x, y)?.closest("#saved-filters-list > li");
  const after = row && Boolean(source.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (row && row !== source) {
    const { top, height } = row.getBoundingClientRect();
    if (after && y < top + height / 2) row = row.previousElementSibling;
    if (!after && y > top + height / 2) row = row.nextElementSibling;
  }
  drop.value = row && row !== source ? { id: row.dataset.filterId, after } : null;
}

function scrollWhileDragging() {
  const { x, y } = drag;
  const panel = dialog.value;
  const { left, right, top, bottom } = panel.getBoundingClientRect();
  if (x >= left && x <= right && y >= top && y <= bottom) {
    const before = panel.scrollTop;
    if (y - top < 32) panel.scrollTop -= 8;
    if (bottom - y < 32) panel.scrollTop += 8;
    if (panel.scrollTop !== before) updateDropTarget();
  }
  drag.frame = requestAnimationFrame(scrollWhileDragging);
}

function startDrag(event, id) {
  if (drag || updatingList.value || !event.isPrimary || event.button !== 0) return;
  const { currentTarget: handle, pointerId, clientX: x, clientY: y } = event;
  drag = { id, handle, source: handle.closest("li"), pointerId, x, y, startY: y };
  handle.setPointerCapture(pointerId);
}

function trackDrag(event) {
  if (drag?.pointerId !== event.pointerId) return;
  if (!draggedId.value) {
    if (Math.abs(event.clientY - drag.startY) < 5) return;
    draggedId.value = drag.id;
    drag.frame = requestAnimationFrame(scrollWhileDragging);
  }
  drag.x = event.clientX;
  drag.y = event.clientY;
  updateDropTarget();
}

function stopDrag(event) {
  if (drag?.pointerId !== event.pointerId) return;
  if (event.type === "pointerup" && draggedId.value) {
    drag.x = event.clientX;
    drag.y = event.clientY;
    updateDropTarget();
  }
  const id = drag.id;
  const target = drop.value?.id;
  endDrag();
  if (event.type === "pointerup" && target) move(id, target);
}

onBeforeUnmount(endDrag);
defineExpose({ open, setFilters, queryInput, suggestions });
</script>

<template>
  <dialog
    id="saved-filters-dialog" ref="dialog" class="saved-filters-dialog"
    aria-labelledby="saved-filters-title" @cancel="cancel" @close="endDrag"
  >
    <header>
      <h2 id="saved-filters-title">{{ title }}</h2>
      <button type="button" class="secondary" data-saved-filter="done" autofocus
        :disabled="writing" @click="dialog.close()">Done</button>
    </header>
    <section v-show="!editorOpen" id="saved-filters-list-view" aria-label="Filter list">
      <p>Select a filter to add or remove its search terms. Drag a handle to reorder, or hide built-in filters you don’t use.</p>
      <p v-if="!filters" role="status">Loading filters…</p>
      <p v-else-if="!filters.length">No saved filters.</p>
      <p v-if="listError" id="saved-filter-list-error" role="alert">{{ listError }}</p>
      <ul id="saved-filters-list" :aria-busy="updatingList || !filters"
        :class="{ 'is-dragging': draggedId }">
        <li v-for="(filter, index) in filters" :key="filter.id" :data-filter-id="filter.id"
          :class="{
            'is-dragged': draggedId === filter.id,
            'drop-before': drop?.id === filter.id && !drop.after,
            'drop-after': drop?.id === filter.id && drop.after,
          }">
          <button type="button" class="saved-filter-grip" :data-filter-grip="filter.id"
            :aria-label="`Reorder ${filter.name}, position ${index + 1} of ${filters.length}`"
            aria-keyshortcuts="ArrowUp ArrowDown" :aria-disabled="updatingList"
            title="Drag to reorder or use the arrow keys"
            @keydown.up.down="moveByKey($event, filter.id, index)"
            @pointerdown="startDrag($event, filter.id)" @pointermove="trackDrag"
            @pointerup="stopDrag" @pointercancel="stopDrag" @lostpointercapture="stopDrag">
            <span aria-hidden="true" v-html="icon('grip')"></span>
          </button>
          <span class="saved-filter-icon" aria-hidden="true" v-html="savedFilterIcon(filter)"></span>
          <component :is="filter.hidden ? 'div' : 'button'" class="saved-filter-choice"
            :class="{ 'is-hidden': filter.hidden }" :type="filter.hidden ? undefined : 'button'"
            :data-apply-filter="filter.hidden ? undefined : filter.id"
            :aria-pressed="filter.hidden ? undefined : filter.active"
            @click="!filter.hidden && apply(filter)">
            <strong>{{ filter.name }}</strong><code>{{ filter.query }}</code>
          </component>
          <button v-if="filter.editable" type="button" class="secondary"
            :data-edit-filter="filter.id" :aria-label="`Edit ${filter.name}`"
            :aria-disabled="updatingList" @click="showEditor(filter)">Edit</button>
          <button v-else type="button" class="secondary" :data-filter-visibility="filter.id"
            :aria-label="`${filter.hidden ? 'Show' : 'Hide'} ${filter.name}`"
            :aria-disabled="updatingList"
            @click="updateList(commands.setHidden, { id: filter.id, hidden: !filter.hidden })">
            {{ filter.hidden ? "Show" : "Hide" }}
          </button>
        </li>
      </ul>
      <button ref="addButton" type="button" class="primary" data-saved-filter="add"
        :aria-disabled="updatingList" @click="showEditor()">New filter</button>
    </section>
    <!-- Keep the controls mounted for the shared inbox query completion and syntax dialog. -->
    <form v-show="editorOpen" id="saved-filter-editor" :aria-busy="writing"
      @submit.prevent="write(commands.save, { ...draft })">
      <fieldset class="saved-filter-fields" :disabled="writing">
        <label for="saved-filter-name">Name</label>
        <input id="saved-filter-name" ref="nameInput" v-model="draft.name"
          type="text" placeholder="Release branches" autocomplete="off" required>
        <label for="saved-filter-query">Search query</label>
        <div class="saved-filter-query">
          <input id="saved-filter-query" ref="queryInput" v-model="draft.query"
            type="text" placeholder="base:release/*" autocomplete="off"
            autocapitalize="off" spellcheck="false" required>
          <ul id="saved-filter-suggestions" ref="suggestions" class="search-suggestions"
            role="listbox" aria-label="Search suggestions" hidden></ul>
        </div>
        <button type="button" class="secondary search-help-link"
          aria-haspopup="dialog" @click="openSearchSyntax()">Search syntax</button>
        <fieldset class="saved-filter-icon-picker">
          <legend>Icon</legend>
          <div class="saved-filter-icon-options">
            <label v-for="[shape, label] in customIcons" :key="shape" :title="label">
              <input v-model="draft.icon" type="radio" name="icon" :value="shape" :aria-label="label">
              <span aria-hidden="true" v-html="icon(shape)"></span>
            </label>
          </div>
        </fieldset>
        <p v-if="editorError" id="saved-filter-error" role="alert">{{ editorError }}</p>
        <footer>
          <button v-if="draft.id" type="button" class="secondary" data-saved-filter="delete"
            @click="write(commands.remove, { id: draft.id })">Delete filter</button>
          <button type="button" class="secondary" data-saved-filter="cancel"
            @click="showList(true)">Cancel</button>
          <button type="submit" class="primary">Save filter</button>
        </footer>
      </fieldset>
    </form>
  </dialog>
</template>
