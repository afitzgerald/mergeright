<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { bindSheetHandle } from "glass-controls";
import { positionPicker } from "../position-picker.js";
import { assigneeAvatar, assigneeList, buildAssigneeChoices, canDirectAssign, normalizeAssignee } from "../pr-assignees.js";

const props = defineProps({
  mode: { type: String, required: true },
  engine: { type: Function, required: true },
  getContext: { type: Function, required: true },
  refresh: { type: Function, required: true },
  trigger: Function,
});

const dialog = useTemplateRef("dialog");
const search = useTemplateRef("search");
const handle = useTemplateRef("handle");
const mobile = computed(() => props.mode === "sheet");
const popover = computed(() => props.mode === "popover");
const filter = ref("");
const expanded = ref(false);
const current = ref([]);
const matches = ref([]);
const viewer = ref();
const loading = ref(false);
const saving = ref();
const searchError = ref("");
const saveError = ref("");
const error = computed(() => saveError.value || searchError.value);
const busy = computed(() => Boolean(saving.value));
const normalizedQuery = computed(() => normalizeAssignee(filter.value));
const choices = computed(() => buildAssigneeChoices({
  current: current.value,
  matches: matches.value,
  query: filter.value,
}));
const directHandle = computed(() => canDirectAssign(filter.value, choices.value) ? normalizedQuery.value : "");
const selfAction = computed(() => {
  const me = viewer.value;
  if (!me?.login) return undefined;
  const needle = normalizedQuery.value.toLowerCase();
  if (needle && !me.login.toLowerCase().includes(needle) && !(me.name || "").toLowerCase().includes(needle)) {
    return undefined;
  }
  const assigned = current.value.some(person => person.login.toLowerCase() === me.login.toLowerCase());
  return {
    person: me,
    assigned,
    label: assigned ? "Unassign yourself" : "Assign yourself",
  };
});

const pending = new Map();
let session;
let listeners;
let timer;
let searchGeneration = 0;

function position() {
  if (!session || !popover.value) return;
  const anchor = props.trigger();
  if (!anchor) return close();
  positionPicker(dialog.value, anchor, { gap: 7, bottomInset: 8 });
}

function close(restoreFocus = false) {
  if (!session) return;
  clearTimeout(timer);
  searchGeneration++;
  session.stop();
  session = undefined;
  listeners.abort();
  dialog.value.close();
  if (restoreFocus) props.trigger()?.focus({ preventScroll: true });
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

async function runSearch(active, query) {
  const request = ++searchGeneration;
  loading.value = true;
  searchError.value = "";
  try {
    const result = await props.engine("write", { id: active.id, kind: "searchAssignees", query });
    if (session !== active || request !== searchGeneration) return;
    matches.value = assigneeList(Array.isArray(result) ? result : result?.items ?? []);
  } catch (failure) {
    if (session === active && request === searchGeneration) searchError.value = String(failure);
  } finally {
    if (session === active && request === searchGeneration) loading.value = false;
  }
}

watch(filter, value => {
  if (!session) return;
  clearTimeout(timer);
  searchGeneration++;
  matches.value = [];
  loading.value = true;
  const active = session;
  const query = normalizeAssignee(value);
  timer = setTimeout(() => { void runSearch(active, query); }, 200);
}, { flush: "sync" });

async function toggle(person, assigned, event) {
  const id = session?.id;
  const login = normalizeAssignee(person?.login ?? person);
  if (!id || !login || pending.has(id)) return;
  const button = event?.currentTarget;
  const hadFocus = button && document.activeElement === button;
  const payload = { login, assigned, ...(person?.name ? { name: person.name } : {}) };
  pending.set(id, payload);
  saving.value = payload;
  saveError.value = "";
  let assignees;
  try {
    const result = await props.engine("write", { id, kind: "setAssignee", ...payload });
    if (Array.isArray(result)) {
      assignees = result;
      if (session?.id === id) current.value = assigneeList(result);
    }
  } catch (failure) {
    if (session?.id === id) saveError.value = String(failure);
  }
  try {
    // The header and inbox still need the result if the picker closed during the write.
    await props.refresh(id, assignees);
  } catch (failure) {
    if (session?.id === id) saveError.value ||= String(failure);
  } finally {
    pending.delete(id);
    if (session?.id === id) saving.value = undefined;
  }
  await nextTick();
  if (session?.id === id && hadFocus && document.activeElement === document.body) {
    (button.isConnected ? button : search.value)?.focus({ preventScroll: true });
  }
}

function reload() {
  if (!session || busy.value) return;
  saveError.value = "";
  return runSearch(session, normalizedQuery.value);
}

function open(id) {
  if (session) return close(true);
  if (!props.trigger()) return;
  filter.value = "";
  expanded.value = false;
  saving.value = pending.get(id);
  saveError.value = "";
  matches.value = [];
  const stop = watch(() => props.getContext(id), ctx => {
    current.value = assigneeList(ctx?.assignees);
    viewer.value = ctx?.viewer;
  }, { immediate: true });
  session = { id, stop };
  listeners = new AbortController();
  const signal = listeners.signal;
  if (mobile.value) {
    dialog.value.showModal();
  } else {
    dialog.value.show();
    position();
    search.value.focus({ preventScroll: true });
  }
  document.addEventListener("keydown", escapeKey, { capture: true, signal });
  if (popover.value) {
    document.addEventListener("pointerdown", outside, { capture: true, signal });
    window.addEventListener("resize", position, { signal });
  }
  return runSearch(session, "");
}

defineExpose({ open, close, position, isOpen: () => Boolean(session) });
</script>

<template>
  <dialog ref="dialog" class="pr-label-picker pr-assignee-picker" :class="[`label-${mode}`, { expanded, 'phone-material-surface': mobile }]"
    aria-labelledby="pr-assignee-title" :tabindex="mobile ? -1 : undefined" :autofocus="mobile"
    @cancel.prevent="close(true)" @click.self="backdrop">
    <button v-if="mobile" ref="handle" class="pr-label-detent chrome-grabber" type="button" :aria-expanded="expanded"
      :aria-label="expanded ? 'Collapse assignee picker' : 'Expand assignee picker'"></button>
    <header>
      <h2 id="pr-assignee-title">Assignees</h2>
      <button type="button" data-assignee-done @click="close(true)">Done</button>
    </header>
    <input ref="search" v-model="filter" type="search" aria-label="Find or assign a user"
      placeholder="Find or assign a user" autocomplete="off" autocapitalize="none" spellcheck="false">
    <div class="pr-label-error" role="status">
      <template v-if="error">
        <p>{{ error }}</p>
        <button type="button" data-assignee-reload :disabled="busy" @click="reload">Reload users</button>
      </template>
    </div>
    <div class="pr-label-list" :aria-busy="loading || busy">
      <button v-if="selfAction" type="button" class="pr-label-create pr-assignee-self" data-assignee-self :disabled="busy"
        @click="toggle(selfAction.person, !selfAction.assigned, $event)">
        <span v-if="saving?.login?.toLowerCase() === selfAction.person.login.toLowerCase()" class="pr-label-progress" aria-hidden="true"></span>
        <span v-else v-html="assigneeAvatar(selfAction.person)"></span>
        <span class="pr-assignee-identity"><span>{{ selfAction.label }}</span><small>@{{ selfAction.person.login }}</small></span>
      </button>
      <button v-if="directHandle" type="button" class="pr-label-create" data-assignee-direct :disabled="busy"
        @click="toggle(directHandle, true, $event)">
        <span v-if="saving?.login?.toLowerCase() === directHandle.toLowerCase()" class="pr-label-progress" aria-hidden="true"></span>
        <span v-else aria-hidden="true">⊕</span>
        <span>Assign “@{{ directHandle }}”</span>
      </button>
      <button v-for="choice in choices" :key="choice.login" type="button" class="pr-label-option pr-assignee-option"
        :data-assignee-login="choice.login" :aria-pressed="choice.assigned" :disabled="busy"
        @click="toggle(choice, !choice.assigned, $event)">
        <span v-html="assigneeAvatar(choice)"></span>
        <span class="pr-assignee-identity"><span>{{ choice.name }}</span><small v-if="choice.name !== choice.login">@{{ choice.login }}</small></span>
        <span v-if="saving?.login?.toLowerCase() === choice.login.toLowerCase()" class="pr-label-progress" aria-hidden="true"></span>
        <svg v-else-if="choice.assigned" class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m5 12 4.5 4.5L19 7" />
        </svg>
      </button>
      <p v-if="loading && !choices.length" class="pr-label-status" role="status">
        <span class="pr-label-progress" aria-hidden="true"></span>Loading assignable users…
      </p>
      <p v-else-if="!loading && !choices.length && !directHandle && !selfAction" class="pr-label-status" role="status">
        {{ normalizedQuery ? "No matching users." : "No assignable users found." }}
      </p>
    </div>
  </dialog>
</template>
