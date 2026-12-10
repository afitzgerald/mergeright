<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { icon } from "../icons.js";
import { markdown, mediaFigure } from "../markup.js";
import {
  activityFeed, actor, age, eventSummary, groupChanges, https, linkMentions, nodes,
  priorities, relations, showMentions, ticketFields,
} from "../ticket-data.js";
import TicketAvatar from "./TicketAvatar.vue";
import TicketComposer from "./TicketComposer.vue";
import TicketField from "./TicketField.vue";

const props = defineProps({
  model: { type: Object, required: true },
  getIssue: { type: Function, required: true },
  getPullRequest: { type: Function, required: true },
  write: { type: Function, required: true },
  reload: { type: Function, required: true },
  loadPilot: { type: Function, required: true },
  copy: { type: Function, required: true },
  mac: Boolean, mobile: Boolean,
  // Editing state kept per pull request (a Map the host owns), so drafts survive the view unmounting.
  memory: { type: Map, default: undefined },
});

const panel = ref(null);
const dueInput = ref(null);
const issue = computed(() => props.model.issue);
const expandedPicker = ref("");
const newState = () => reactive({
  fields: new Map(), drafts: new Map(), sending: new Set(), errors: new Map(),
  unfolded: new Set(), requests: new Map(), error: "", busy: false, retrying: false,
  picking: false, dueDraft: undefined, dateTimer: undefined,
});
// Each in-flight operation owns the state it began with. Reopening the same
// issue can still refresh it without clearing the new view's draft or errors.
const remember = () => {
  const next = newState();
  const key = props.getPullRequest();
  const memory = props.memory;
  if (memory && key !== undefined) {
    memory.delete(key);
    memory.set(key, next);
    if (memory.size > 16) memory.delete(memory.keys().next().value);
  }
  return next;
};
const state = ref(props.memory?.get(props.getPullRequest()) ?? remember());
const fields = computed(() => issue.value ? ticketFields(issue.value, state.value.fields) : {});
const completed = computed(() => ["completed", "canceled"].includes(issue.value?.state?.type));
const completionTarget = computed(() => fields.value.states?.find(({ type }) => type === (completed.value ? "unstarted" : "completed")));
const title = computed(() => issue.value?.title || "Linear issue");
const copied = ref(false);
let copiedTimer;
async function copyLink() {
  if (!issueURL.value) return;
  await props.copy(issueURL.value);
  clearTimeout(copiedTimer);
  copied.value = true;
  copiedTimer = setTimeout(() => { copied.value = false; }, 1200);
}
const issueURL = computed(() => https(issue.value?.url ?? props.model.url)?.href);
const feed = computed(() => issue.value ? activityFeed(issue.value) : []);
const activityError = computed(() => props.model.error ?? issue.value?.activityError ?? issue.value?.extrasError);
const related = computed(() => issue.value ? relations(issue.value) : []);
const anchored = computed(() => props.mac || props.mobile);
const priorityChoices = priorities.map((name, id) => ({ name, id }));
const statusId = computed(() => issue.value?.state?.id ?? fields.value.states?.find(item => item.name === issue.value?.state?.name)?.id);
const assigneeId = computed(() => issue.value?.assignee?.id ?? fields.value.members?.find(item => item.name === issue.value?.assignee?.name)?.id);
const subscribers = computed(() => nodes(issue.value?.subscribers));
const subscribed = computed(() => new Set(subscribers.value.map(person => person.id)));
const subscriberChoices = computed(() => [
  ...fields.value.members, ...subscribers.value.filter(person => !fields.value.members.some(member => member.id === person.id)),
]);
const subscriberSummary = computed(() => {
  const followed = subscribers.value.filter(person =>
    ![issue.value.assignee, issue.value.creator].some(user => user?.id ? user.id === person.id : user?.name === person.name));
  const names = followed.slice(0, 2).map(person => person.name).join(", ");
  return followed.length > 2 ? `${names} +${followed.length - 2}` : names;
});
const subscriberOptions = computed(() => issue.value.subscribers && subscriberChoices.value.length ? [
  { id: "", name: "Add or remove subscribers" },
  ...subscriberChoices.value.map(person => ({ ...person, name: subscribed.value.has(person.id) ? `✓ ${person.name}` : person.name })),
] : undefined);
const date = computed(() => state.value.dueDraft ?? issue.value?.dueDate ?? "");
const today = computed(() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
});
const attachments = computed(() => nodes(issue.value?.attachments).flatMap(item => {
  const url = https(item.url);
  if (!url) return [];
  const title = item.title || "Attachment";
  const mediaKind = [title, url.pathname].some(value => /\.(?:png|jpe?g|gif|webp|avif|heic|tiff?|bmp)$/i.test(value)) ? "image"
    : [title, url.pathname].some(value => /\.(?:mov|mp4|m4v|webm)$/i.test(value)) ? "video" : null;
  return [{ id: item.id ?? url.href, href: url.href, title, media: mediaKind && mediaFigure(url.href, title, mediaKind) }];
}));
const stateGlyph = (type) => ({ started: "halfCircle", completed: "doneFilled", canceled: "cross", backlog: "dottedCircle", triage: "down" })[type] ?? "circle";
const stateColor = (value) => /^#[\da-f]{6}$/i.test(value) ? value : "var(--muted)";
const commentActor = (comment) => actor(comment.user?.name ?? comment.externalUser?.name, comment.botActor);

function eventParts(event) {
  if (!event.states) return [event.text].flat();
  return ["moved ", ...(event.fromState ? ["from ", { strong: event.fromState }, " "] : []),
    "to ", ...event.states.flatMap((name, index) => [...(index ? [", then to "] : []), { strong: name }])];
}

function commentUUID() {
  // WebKit's local app scheme supports getRandomValues even without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let picker, closePicker;
watch(() => issue.value?.id, () => {
  clearTimeout(state.value.dateTimer);
  state.value = remember();
}, { flush: "sync" });
watch([issue, () => props.model.visible], () => closePicker?.(true), { flush: "sync" });
onBeforeUnmount(() => {
  closePicker?.();
  // The state stays in the host's memory for this pull request; an unkept view just drops it.
  if (!props.memory) state.value = newState();
});

async function retry() {
  const active = state.value;
  if (active.retrying) return;
  active.retrying = true;
  try {
    await props.reload();
  } catch (error) {
    active.error = String(error);
  } finally {
    active.retrying = false;
  }
}

async function submit(kind, payload, parent) {
  const pr = props.getPullRequest();
  const ticketId = issue.value?.id;
  const active = state.value;
  const comment = parent !== undefined;
  if (!ticketId || !pr || props.getIssue()?.id !== ticketId ||
      (comment ? active.sending.has(parent) : active.busy || active.dateTimer)) return;
  const focused = panel.value?.contains(document.activeElement) ? document.activeElement : null;
  if (comment) {
    const previous = active.requests.get(parent);
    const commentId = previous?.body === payload.body ? previous.id : commentUUID();
    active.requests.set(parent, { body: payload.body, id: commentId });
    payload = { ...payload, commentId };
    active.sending.add(parent);
    active.errors.delete(parent);
  } else {
    active.busy = true;
    active.error = "";
    closePicker?.();
  }
  let success = false;
  const current = () => props.getPullRequest() === pr && (!props.getIssue()?.id || props.getIssue()?.id === ticketId);
  try {
    await props.write(kind, { id: pr, ticketId, ...payload });
    success = true;
    if (comment) {
      active.requests.delete(parent);
      active.drafts.delete(parent);
    }
  } catch (error) {
    if (!comment) active.error = String(error);
    else active.errors.set(parent, String(error));
  }
  try {
    if (current() && (success || !comment && active === state.value)) await props.reload();
  } catch (error) {
    active.error ||= String(error);
  } finally {
    if (comment) active.sending.delete(parent);
    else active.busy = false;
    if (active === state.value) {
      await nextTick();
      if (focused && document.activeElement === document.body) {
        if (focused.isConnected) focused.focus({ preventScroll: true });
        else if (focused.closest(".ticket-date")) panel.value?.querySelector('[data-ticket-action="pickDue"]')?.focus({ preventScroll: true });
      }
    }
  }
}

function update(input) {
  if (Object.keys(input).length) return submit("linear:update", { input });
}

function selectField(key, value) {
  if (key === "priority") value = Number(value);
  if (key === "assigneeId") value ||= null;
  const old = { stateId: statusId.value, priority: issue.value?.priority ?? 0, assigneeId: assigneeId.value ?? null };
  if (old[key] !== value) return update({ [key]: value });
}

function setGroup(field, value) {
  if (state.value.busy || state.value.dateTimer) return;
  const input = groupChanges(field, value);
  if (!Object.keys(input).length) return;
  // Keep an emptied field visible so another choice can be made in place.
  state.value.fields.set(field.id, field.name);
  return update(input);
}

function addGroup(event) {
  const [fieldId, optionId] = JSON.parse(event.target.value);
  event.target.value = "";
  const field = fields.value.unused.find(item => item.id === fieldId);
  if (field) setGroup(field, optionId);
}

function toggleSubscriber(userId) {
  if (userId) return submit(subscribed.value.has(userId) ? "linear:unsubscribe" : "linear:subscribe", { userId });
}

function sendComment(parent) {
  const text = state.value.drafts.get(parent)?.trim();
  if (text) return submit("linear:comment", {
    body: linkMentions(text, fields.value.members), ...(parent ? { parentId: parent } : {}),
  }, parent);
}

async function openPicker(event, key) {
  const trigger = event.currentTarget;
  if (expandedPicker.value === key) return closePicker?.(true);
  closePicker?.();
  const ticketId = issue.value?.id;
  const pr = props.getPullRequest();
  if (!ticketId || !pr || state.value.busy || state.value.dateTimer) return;
  const pane = trigger.closest(".review-content");
  const keyboard = event.detail === 0;
  const subscribersMenu = key === "subscriber";
  const listeners = new AbortController();
  let mounted = false;
  const isCurrent = () => closePicker === close && trigger.isConnected && props.model.visible &&
    props.getPullRequest() === pr && props.getIssue()?.id === ticketId && !state.value.busy && !state.value.dateTimer;
  function finish(restore) {
    listeners.abort();
    if (closePicker !== close) return;
    closePicker = undefined;
    expandedPicker.value = "";
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
  }
  function close(restore = false) {
    if (closePicker !== close) return;
    if (mounted) picker.close(restore);
    else finish(restore);
  }
  closePicker = close;
  expandedPicker.value = key;
  try {
    if (!picker) {
      const pilot = await props.loadPilot();
      if (!isCurrent()) return close();
      picker = pilot.createRowMenu();
    }
    const field = fields.value.visible.find(item => item.id === key);
    const choices = subscribersMenu ? subscriberChoices.value : field?.options;
    if (!choices?.length) return close();
    const item = (id, label) => ({
      label, class: "ticket-picker-item",
      ...(subscribersMenu ? { type: "checkbox", checked: subscribed.value.has(id) } : {}),
      onSelect() {
        if (!isCurrent()) return close();
        close(true);
        if (subscribersMenu) toggleSubscriber(id);
        else setGroup(field, id);
      },
    });
    const items = [choices.map(({ id, name }) => item(id, name))];
    if (!subscribersMenu) items.push([item("", "Clear")]);
    const bounds = props.mobile ? pane?.getBoundingClientRect() : undefined;
    if (pane) {
      const { scrollTop, scrollLeft } = pane;
      pane.addEventListener("scroll", () => {
        if (pane.scrollTop !== scrollTop || pane.scrollLeft !== scrollLeft) close();
      }, { signal: listeners.signal });
    }
    picker.open({
      label: trigger.getAttribute("aria-label"), items, keyboard,
      anchor: () => trigger.getBoundingClientRect(),
      align: props.mobile && subscribersMenu ? "end" : "start",
      collisionPadding: bounds ? {
        top: Math.max(0, bounds.top) + 8, bottom: Math.max(0, innerHeight - bounds.bottom) + 8, left: 8, right: 8,
      } : 6,
      onClose: finish,
    });
    mounted = true;
  } catch (error) {
    close();
    state.value.error = "Could not open the ticket property menu.";
    console.warn(state.value.error, error);
  }
}

async function pickDate() {
  state.value.picking = true;
  await nextTick();
  dueInput.value?.focus({ preventScroll: true });
  try { dueInput.value?.showPicker?.(); } catch { /* The date input remains focused. */ }
}

function clearDate() {
  clearTimeout(state.value.dateTimer);
  state.value.dateTimer = undefined;
  state.value.dueDraft = undefined;
  state.value.picking = false;
  if (issue.value?.dueDate) return update({ dueDate: null });
  return nextTick(() => panel.value?.querySelector('[data-ticket-action="pickDue"]')?.focus({ preventScroll: true }));
}

function changeDate(value) {
  const active = state.value;
  if (active.busy) return;
  closePicker?.();
  clearTimeout(active.dateTimer);
  active.dueDraft = value;
  active.dateTimer = setTimeout(async () => {
    active.dateTimer = undefined;
    if (active !== state.value) return;
    if ((issue.value?.dueDate ?? null) !== (value || null)) await update({ dueDate: value || null });
    active.dueDraft = undefined;
  }, 700);
}

function stepDate(day) {
  if (!dueInput.value || state.value.busy) return;
  dueInput.value.stepUp(day);
  changeDate(dueInput.value.value);
}

async function expand(event, id) {
  const button = event.currentTarget;
  state.value.unfolded.add(id);
  await nextTick();
  if (!button.isConnected) panel.value?.querySelector(`[data-ticket-expanded="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}
</script>

<template>
  <p v-if="!issue && model.pending" class="muted detail-loading" role="status">Loading ticket…</p>
  <section v-else-if="!issue" ref="panel" class="review-block ticket-panel ticket-unloaded">
    <h3>Linear ticket</h3>
    <p class="muted">{{ state.error || model.error || "No linked ticket." }}</p>
    <a v-if="issueURL" :href="issueURL" data-external aria-label="Open in Linear" title="Open in Linear">Open in Linear</a>
    <button v-if="model.error || state.error" type="button" class="ticket-action" aria-label="Retry Linear ticket"
      title="Retry Linear ticket" :disabled="state.retrying" @click="retry">Retry</button>
  </section>
  <section v-else :key="issue.id" ref="panel" class="review-block ticket-panel">
    <header class="ticket-heading">
      <button type="button" class="ticket-action" data-ticket-action="complete" :disabled="state.busy || !completionTarget"
        :aria-label="completed ? 'Reopen issue' : 'Mark complete'" :title="completed ? 'Reopen issue' : 'Mark complete'"
        @click="completionTarget && update({ stateId: completionTarget.id })">
        <span :class="completed ? 'positive' : 'muted'" v-html="icon(completed ? 'doneFilled' : 'circle')"></span>
      </button>
      <h3 :class="{ 'ticket-completed': completed }">{{ title }}</h3>
      <button v-if="issue.identifier && issueURL" type="button" class="ticket-identifier" :data-copied="copied ? '' : undefined"
        :aria-label="`Copy link to ${issue.identifier}`" :title="`Copy link to ${issue.identifier}`" @click="copyLink">{{ issue.identifier }}</button>
      <a v-if="issueURL" :href="issueURL" data-external aria-label="Open in Linear" title="Open in Linear" v-html="icon('external')"></a>
    </header>
    <p v-if="state.error" class="negative" role="status">{{ state.error }}</p>
    <fieldset class="ticket-fields" :disabled="state.busy || !issue.id">
      <div class="ticket-pair">
        <div class="ticket-row"><span class="ticket-key">Status</span><div class="ticket-value">
          <TicketField pill name="Status" field="stateId" :text="issue.state?.name" :tint="issue.state?.color"
            :value="statusId" :placeholder="issue.state?.name ?? '—'" :options="fields.states" @select="selectField('stateId', $event)" />
        </div></div>
        <div class="ticket-row"><span class="ticket-key">Priority</span><div class="ticket-value">
          <TicketField pill name="Priority" field="priority" :text="issue.priorityLabel ?? priorities[issue.priority] ?? priorities[0]"
            :value="issue.priority ?? 0" :options="priorityChoices" @select="selectField('priority', $event)" />
        </div></div>
      </div>
      <div class="ticket-pair">
        <div class="ticket-row"><span class="ticket-key">Assignee</span><div class="ticket-value">
          <TicketField name="Assignee" field="assigneeId" :text="issue.assignee?.name" :value="assigneeId ?? ''"
            :placeholder="issue.assignee?.name" :options="fields.members" empty="Unassign" @select="selectField('assigneeId', $event)" />
        </div></div>
        <div class="ticket-row"><span class="ticket-key">Due date</span><div class="ticket-value">
          <button v-if="!date && !issue.dueDate && !state.picking" type="button" class="ticket-action" data-ticket-action="pickDue"
            aria-label="Set a date" title="Set a date" @click="pickDate">—</button>
          <div v-else class="ticket-date" :class="{ negative: date && date < today && !completed }">
            <input ref="dueInput" type="date" aria-label="Due date" data-ticket-field="dueDate"
              :value="date || (mac ? today : '')" @change="changeDate($event.target.value)">
            <span v-if="mac" class="ticket-date-stepper" role="group" aria-label="Adjust due date">
              <button type="button" class="ticket-action" data-ticket-action="nextDue" aria-label="Next day" title="Next day"
                @click="stepDate(1)" v-html="icon('up', '', 'chevron.up')"></button>
              <button type="button" class="ticket-action" data-ticket-action="previousDue" aria-label="Previous day" title="Previous day"
                @click="stepDate(-1)" v-html="icon('down', '', 'chevron.down')"></button>
            </span>
            <button type="button" class="ticket-action" data-ticket-action="clearDue" :aria-label="issue.dueDate ? 'Clear date' : 'Cancel date selection'"
              :title="issue.dueDate ? 'Clear date' : 'Cancel date selection'" @click="clearDate" v-html="icon('cross', '', 'xmark.circle.fill')"></button>
          </div>
        </div></div>
      </div>
      <div class="ticket-row"><span class="ticket-key">Created by</span><div class="ticket-value">
        <TicketField :text="actor(issue.creator?.name, issue.botActor).name" />
      </div></div>
      <hr>
      <div v-if="issue.project?.name" class="ticket-row"><span class="ticket-key">Project</span><div class="ticket-value">
        <TicketField pill :text="issue.project.name" />
      </div></div>
      <div v-for="field in fields.visible" :key="field.id" class="ticket-row"><span class="ticket-key">{{ field.name }}</span><div class="ticket-value">
        <TicketField pill field="group" :group="field.id" :name="field.name" :text="field.values.map(item => item.name).join(', ')"
          :tint="field.values[0]?.color ?? field.values[0]?.stage?.color" :value="field.values[0]?.id ?? ''"
          :placeholder="field.values[0]?.name" :options="field.options" empty="Clear"
          :picker="anchored && Boolean(field.options.length)" :expanded="expandedPicker === field.id"
          @select="setGroup(field, $event)" @open="openPicker($event, field.id)" />
      </div></div>
      <div v-if="fields.loose.length" class="ticket-row"><span class="ticket-key">Labels</span><div class="ticket-value">
        <TicketField pill :text="fields.loose.map(item => item.name).join(', ')" :tint="fields.loose[0].color" />
      </div></div>
      <span v-if="fields.unused.length" class="ticket-menu">
        <span class="muted">＋ Add label</span>
        <select aria-label="Add label" data-ticket-field="addGroup" @change="addGroup">
          <option value="" disabled selected>Add label</option>
          <optgroup v-for="field in fields.unused" :key="field.id" :label="field.name">
            <option v-for="item in field.options" :key="item.id" :value="JSON.stringify([field.id, item.id])">{{ item.name }}</option>
          </optgroup>
        </select>
      </span>
      <hr>
      <div class="ticket-row"><span class="ticket-key">Subscribers</span><div class="ticket-value">
        <TicketField field="subscriber" name="Add or remove subscribers" :text="subscriberSummary" value=""
          :options="anchored ? undefined : subscriberOptions" :picker="anchored && Boolean(issue.subscribers && fields.members.length)"
          :expanded="expandedPicker === 'subscriber'" @select="toggleSubscriber" @open="openPicker($event, 'subscriber')" />
      </div></div>
      <div v-for="[kind, entries] in related" :key="kind" class="ticket-row"><span class="ticket-key">{{ kind }}</span><div class="ticket-value">
        <component :is="https(other.url) ? 'a' : 'span'" v-for="other in entries" :key="other.id ?? other.identifier"
          v-bind="https(other.url) ? {
            href: https(other.url).href, 'data-external': '', 'aria-label': `${other.identifier} ${other.title}`, title: `${other.identifier} ${other.title}`,
          } : { class: 'ticket-icon' }">
          <span class="ticket-relation">
            <span class="ticket-state" :style="{ color: stateColor(other.state?.color) }" v-html="icon(stateGlyph(other.state?.type))"></span>
            <span class="muted">{{ other.identifier }}</span><span>{{ other.title }}</span>
          </span>
        </component>
      </div></div>
    </fieldset>
    <section v-if="issue.description?.trim()" class="ticket-section">
      <h3>Description</h3><div class="markdown" v-html="markdown(issue.description)"></div>
    </section>
    <section v-if="attachments.length" class="ticket-section ticket-attachments">
      <h3>Attachments</h3>
      <template v-for="attachment in attachments" :key="attachment.id">
        <div v-if="attachment.media" class="ticket-icon" v-html="attachment.media"></div>
        <div v-else><a :href="attachment.href" data-external :aria-label="attachment.title" :title="attachment.title">
          <span class="ticket-attachment"><span class="ticket-icon" v-html="icon('paperclip')"></span><span>{{ attachment.title }}</span></span>
        </a></div>
      </template>
    </section>
    <section class="ticket-section ticket-activity">
      <h3>Activity</h3>
      <div class="ticket-feed">
        <p v-if="activityError" class="muted">Activity did not load: {{ activityError }}
          <button type="button" class="ticket-action" aria-label="Retry activity" title="Retry activity" :disabled="state.retrying" @click="retry">Retry</button>
        </p>
        <p v-else-if="!feed.length" class="muted">{{ issue.comments ? "No activity on this issue." : "Activity is unavailable." }}</p>
        <template v-for="item in feed" :key="item.comment ? `comment:${item.comment.id}` : `run:${item.id}`">
          <article v-if="item.comment" class="ticket-thread">
            <div v-for="comment in [item.comment, ...item.replies]" :key="comment.id" class="ticket-comment">
              <header>
                <TicketAvatar :name="commentActor(comment).name || 'Someone'" :url="comment.user?.avatarUrl" />
                <strong>{{ commentActor(comment).name || "Someone" }}</strong>
                <span v-if="commentActor(comment).via" class="muted">via {{ commentActor(comment).via }}</span>
                <time :datetime="comment.createdAt" :title="comment.createdAt">{{ age(comment.createdAt) }}</time>
                <span v-if="comment.editedAt" class="muted">(edited)</span>
              </header>
              <div class="markdown" v-html="markdown(showMentions(comment.body))"></div>
            </div>
            <TicketComposer v-if="issue.id" :parent="item.comment.id" :viewer="issue.viewer" :mac="mac || mobile"
              :members="fields.members" :draft="state.drafts.get(item.comment.id)" :error="state.errors.get(item.comment.id)"
              :sending="state.sending.has(item.comment.id)" @draft="state.drafts.set(item.comment.id, $event)"
              @send="sendComment(item.comment.id)" />
          </article>
          <button v-else-if="item.collapsed && !state.unfolded.has(item.id)" type="button" class="ticket-event-group"
            data-ticket-action="expandRun" :data-ticket-run="item.id" @click="expand($event, item.id)">
            <span class="ticket-icon" v-html="icon('selector')"></span><span>Show {{ item.events.length }} events: {{ eventSummary(item.events) }}</span>
          </button>
          <div v-else class="ticket-events" :data-ticket-expanded="item.collapsed ? item.id : undefined" :tabindex="item.collapsed ? -1 : undefined">
            <div v-for="event in item.events" :key="event.id" class="ticket-event" :title="event.createdAt">
              <span class="ticket-event-glyph" :class="{ positive: event.glyph === 'pull' }">
                <span v-if="event.states" class="ticket-state" :style="{ color: stateColor(event.state?.color) }" v-html="icon(stateGlyph(event.state?.type))"></span>
                <TicketAvatar v-else-if="event.glyph === 'person'" :name="event.name || 'Linear'" :url="event.avatarUrl" />
                <span v-else class="ticket-icon" v-html="icon(event.glyph)"></span>
              </span>
              <span>{{ event.name ? `${event.name}${event.via ? ` (via ${event.via})` : ""} ` : "" }}<template v-for="(part, index) in eventParts(event)" :key="index"><strong v-if="typeof part !== 'string'">{{ part.strong }}</strong><template v-else>{{ part }}</template></template>
                <time :datetime="event.createdAt"> · {{ age(event.createdAt) }}</time></span>
            </div>
          </div>
        </template>
      </div>
      <TicketComposer v-if="issue.id" :mac="mac || mobile" :members="fields.members" :draft="state.drafts.get('')"
        :error="state.errors.get('')" :sending="state.sending.has('')" @draft="state.drafts.set('', $event)"
        @send="sendComment('')" />
    </section>
  </section>
</template>
