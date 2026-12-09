<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import { positionPicker } from "../position-picker.js";
import { bindSheetHandle } from "glass-controls";

const props = defineProps({
  mode: { type: String, required: true },
  engine: { type: Function, required: true },
  refresh: { type: Function, required: true },
  trigger: Function,
});
const emit = defineEmits(["dismiss"]);
const dialog = useTemplateRef("dialog");
const search = useTemplateRef("search");
const done = useTemplateRef("done");
const handle = useTemplateRef("handle");
const mobile = computed(() => props.mode === "sheet");
const popover = computed(() => props.mode === "popover");
const filter = ref("");
const expanded = ref(false);
const choices = ref();
const loading = ref(false);
const saving = ref();
const error = ref("");
const busy = computed(() => loading.value || Boolean(saving.value));
const nameKey = name => name.trim().toLocaleLowerCase();
const name = computed(() => filter.value.trim());
const matches = computed(() => choices.value?.filter(choice => nameKey(choice.name).includes(nameKey(name.value))) ?? []);
const canCreate = computed(() => Boolean(name.value && choices.value &&
  !choices.value.some(choice => nameKey(choice.name) === nameKey(name.value))));
const color = value => /^[\da-f]{6}$/i.test(value) ? `#${value}` : "var(--muted)";
const pending = new Map();
let session;
let listeners;

function orderedChoices(value) {
  if (!Array.isArray(value)) throw new Error("Couldn’t verify the repository labels.");
  return [...value].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

function position() {
  if (!session || !popover.value) return;
  const anchor = props.trigger();
  if (!anchor) return close();
  positionPicker(dialog.value, anchor, { gap: 7, bottomInset: 8 });
}

function close(restoreFocus = false) {
  if (!session) return;
  session = undefined;
  listeners.abort();
  dialog.value.close();
  if (!restoreFocus) return;
  if (props.mode === "window") emit("dismiss");
  else props.trigger()?.focus({ preventScroll: true });
}

function escapeKey(event) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}

function outside(event) {
  if (!dialog.value.contains(event.target) && !props.trigger()?.contains(event.target)) close();
}

function backdrop(event) {
  if (mobile.value && event.clientY < dialog.value.getBoundingClientRect().top) close(true);
}

const handleEvents = new AbortController();
onMounted(() => {
  if (handle.value) bindSheetHandle(handle.value, {
    signal: handleEvents.signal,
    onTap: () => { expanded.value = !expanded.value; },
    onSwipeUp: () => { expanded.value = true; },
    onSwipeDown: () => {
      if (expanded.value) expanded.value = false;
      else close(true);
    },
  });
});
onBeforeUnmount(() => {
  close();
  handleEvents.abort();
});

function readChoices(id) {
  return props.engine("write", { id, kind: "labelChoices" });
}

async function load(active, reload = false) {
  loading.value = true;
  error.value = "";
  choices.value = undefined;
  try {
    const running = pending.get(active.id);
    if (running) await running;
    if (session !== active) return;
    const result = orderedChoices(await readChoices(active.id));
    if (session !== active) return;
    choices.value = result;
    if (reload) await props.refresh(active.id);
  } catch (failure) {
    if (session === active) error.value = String(failure);
  } finally {
    if (session === active) loading.value = false;
  }
}

async function save(active, fields) {
  try {
    const result = orderedChoices(await props.engine("write", { id: active.id, ...fields }));
    if (session === active) choices.value = result;
  } catch (failure) {
    if (session === active) {
      error.value = String(failure);
      choices.value = undefined;
      try {
        const result = orderedChoices(await readChoices(active.id));
        if (session === active) {
          choices.value = result;
          const existing = fields.name && result.find(choice => !choice.applied && nameKey(choice.name) === nameKey(fields.name));
          const retry = "Select it to retry applying it.";
          if (existing && !error.value.includes(retry)) error.value = `“${existing.name}” exists in the repository. ${retry} ${error.value}`;
        }
      } catch {
        // Keep the write error and offer an authoritative reload.
      }
    }
  }
  // The edit can finish after the picker closes. The underlying PR still needs an update.
  try {
    await props.refresh(active.id);
  } catch (failure) {
    if (session === active) error.value ||= String(failure);
  }
}

async function edit(fields, event) {
  const active = session;
  if (!active || busy.value || pending.has(active.id)) return;
  const button = event.currentTarget;
  const hadFocus = document.activeElement === button;
  saving.value = fields;
  error.value = "";
  const work = save(active, fields);
  pending.set(active.id, work);
  try {
    await work;
  } finally {
    pending.delete(active.id);
    if (session === active) saving.value = undefined;
  }
  // Some browsers move focus to the body when the focused button becomes disabled.
  await nextTick();
  if (session === active && hadFocus && document.activeElement === document.body) {
    (button.isConnected ? button : search.value).focus({ preventScroll: true });
  }
}

function reload() {
  if (session && !busy.value) return load(session, true);
}

function open(id) {
  if (session) return close(true);
  if (props.mode !== "window" && !props.trigger()) return;
  session = { id };
  filter.value = "";
  expanded.value = false;
  saving.value = undefined;
  listeners = new AbortController();
  const signal = listeners.signal;
  if (mobile.value) {
    dialog.value.showModal();
  } else {
    dialog.value.show();
    position();
    (popover.value ? search.value : done.value).focus({ preventScroll: true });
  }
  document.addEventListener("keydown", escapeKey, { capture: true, signal });
  if (popover.value) {
    document.addEventListener("pointerdown", outside, { capture: true, signal });
    window.addEventListener("resize", position, { signal });
  }
  return load(session);
}

defineExpose({ open, close, position, isOpen: () => Boolean(session) });
</script>

<template>
  <dialog ref="dialog" class="pr-label-picker" :class="[`label-${mode}`, { expanded, 'phone-material-surface': mobile }]"
    aria-labelledby="pr-label-title" :tabindex="mobile ? -1 : undefined" :autofocus="mobile"
    @cancel.prevent="close(true)" @click.self="backdrop">
    <button v-if="mobile" ref="handle" class="pr-label-detent chrome-grabber" type="button" :aria-expanded="expanded"
      :aria-label="expanded ? 'Collapse label picker' : 'Expand label picker'"></button>
    <header>
      <h2 id="pr-label-title">PR labels</h2>
      <button ref="done" type="button" data-label-done @click="close(true)">Done</button>
    </header>
    <input ref="search" v-model="filter" type="search" aria-label="Find or create a label"
      placeholder="Find or create a label" autocomplete="off" spellcheck="false">
    <div class="pr-label-error" role="status">
      <template v-if="error">
        <p>{{ error }}</p>
        <button type="button" data-label-reload :disabled="busy" @click="reload">Reload labels</button>
      </template>
    </div>
    <div class="pr-label-list" :aria-busy="busy">
      <button v-if="canCreate" type="button" class="pr-label-create" data-label-create :disabled="busy"
        @click="edit({ kind: 'createAndApplyLabel', name }, $event)">
        <span v-if="saving?.kind === 'createAndApplyLabel'" class="pr-label-progress" aria-hidden="true"></span>
        <span v-else aria-hidden="true">⊕</span>
        <span>Create and apply “{{ name }}”</span>
      </button>
      <button v-for="choice in matches" :key="choice.id" type="button" class="pr-label-option"
        :data-label-id="choice.id" :aria-pressed="choice.applied" :disabled="busy"
        @click="edit({ kind: 'setLabel', labelId: choice.id, applied: !choice.applied }, $event)">
        <span class="pr-label-dot" :style="{ background: color(choice.color) }"></span><span>{{ choice.name }}</span>
        <span v-if="saving?.labelId === choice.id" class="pr-label-progress" aria-hidden="true"></span>
        <svg v-else-if="choice.applied" class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m5 12 4.5 4.5L19 7" />
        </svg>
      </button>
      <p v-if="loading && !choices" class="pr-label-status" role="status">
        <span class="pr-label-progress" aria-hidden="true"></span>Loading labels…
      </p>
      <p v-else-if="choices && !matches.length && !canCreate" class="pr-label-status" role="status">
        {{ choices.length ? "No matching labels." : "This repository has no labels." }}
      </p>
    </div>
  </dialog>
</template>
