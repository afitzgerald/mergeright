<script setup>
import { computed, nextTick, ref, watch } from "vue";
import { icon } from "../icons.js";
import { https } from "../ticket-data.js";
import TicketAvatar from "./TicketAvatar.vue";

const props = defineProps({
  parent: { type: String, default: "" }, draft: { type: String, default: "" },
  viewer: Object, error: String, sending: Boolean, mac: Boolean, members: Array,
});
const emit = defineEmits(["draft", "send"]);
const field = ref(null);
const mention = ref(null);
const placeholder = computed(() => props.parent ? "Leave a reply…" : "Leave a comment…");
const matches = computed(() => {
  if (!mention.value || props.sending) return [];
  const { handle } = mention.value;
  return props.members.filter(person => person.displayName && https(person.url) &&
    [person.displayName, person.name].some(value => value?.toLowerCase().startsWith(handle))).slice(0, 6);
});
watch(() => props.sending, () => { mention.value = null; });

function mentionRange(input) {
  const end = input.selectionStart;
  const token = /(?:^|[^\w.-])@([\w.-]*)$/.exec(input.value.slice(0, end));
  return token ? { start: end - token[1].length - 1, end, handle: token[1].toLowerCase() } : null;
}

function input(event) {
  emit("draft", event.target.value);
  mention.value = mentionRange(event.target);
}

async function insertMention(person) {
  const token = mentionRange(field.value);
  if (!token) return;
  const replacement = `@${person.displayName} `;
  const value = field.value.value;
  emit("draft", value.slice(0, token.start) + replacement + value.slice(token.end));
  mention.value = null;
  await nextTick();
  const caret = token.start + replacement.length;
  field.value?.focus({ preventScroll: true });
  field.value?.setSelectionRange(caret, caret);
}

function keydown(event) {
  if (event.key === "Escape") mention.value = null;
  if (!props.parent && event.key === "Enter" && event.altKey && (props.mac ? event.metaKey : event.ctrlKey)) {
    event.preventDefault();
    send();
  }
}

function blur(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) mention.value = null;
}

function send() {
  if (props.draft.trim() && !props.sending) emit("send");
}
</script>

<template>
  <form class="ticket-composer" :class="{ 'ticket-reply': parent }" :data-ticket-comment="parent"
    @submit.prevent="send" @keydown="keydown" @focusout="blur">
    <TicketAvatar v-if="parent" :name="viewer?.name || 'You'" :url="viewer?.avatarUrl" />
    <div class="ticket-draft">
      <textarea ref="field" :rows="parent ? 1 : 2" :value="draft" :aria-label="placeholder"
        :placeholder="placeholder" :readonly="sending" @input="input"></textarea>
      <div class="ticket-mentions" :hidden="!matches.length">
        <button v-for="person in matches" :key="person.id" type="button" :data-ticket-mention="person.displayName"
          @pointerdown.prevent @click="insertMention(person)">{{ person.name }} <small>@{{ person.displayName }}</small></button>
      </div>
    </div>
    <component :is="parent ? 'button' : 'div'" v-bind="parent ? {
      type: 'submit', class: 'ticket-send', 'aria-label': 'Send reply', title: 'Reply', disabled: !draft.trim() || sending,
    } : { class: 'ticket-comment-actions' }">
      <span v-if="parent" class="ticket-icon" v-html="icon('arrowUp')"></span>
      <button v-else type="submit" class="ticket-send" aria-label="Comment" :disabled="!draft.trim() || sending"
        :title="`Comment (${mac ? '⌥⌘↵' : 'Ctrl+Alt+Enter'})`" v-html="icon('arrowUp')"></button>
    </component>
    <p v-if="error" class="negative" role="status">{{ error }}</p>
  </form>
</template>
