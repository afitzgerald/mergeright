<script setup>
import { computed } from "./detail-computed.js";

// The Mac "Leave a comment" box under the conversation. Typing is tracked by detail.js's input
// handler, which keeps the draft and the button state; this only paints the starting value.
const props = defineProps({ state: { type: Object, required: true } });
const value = computed(() => props.state.commentDraft());
</script>

<template>
  <form class="desktop-comment" data-write="comment">
    <label><span class="sr-only">Leave a comment</span><textarea name="body" placeholder="Leave a comment…" required :value="value"></textarea></label>
    <div><small>{{ state.mac ? "⌥⌘↵" : "Ctrl+Alt+Enter" }} to send</small><button :disabled="!value.trim()">Comment</button></div></form>
</template>
