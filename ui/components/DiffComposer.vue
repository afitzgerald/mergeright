<script setup>
import { computed } from "vue";
import { composerHeading } from "../diff-comment.js";

// The Mac inline comment composer. The text lives on `target.body` (the detail state's
// inlineTarget or an inlineDrafts entry), which #detail's input listener keeps current, so a
// remount shows what was typed.
const props = defineProps({ state: { type: Object, required: true }, target: { type: Object, required: true } });
const blank = computed(() => !props.target.body.trim());
</script>

<template>
  <section class="inline-composer mac-inline-composer"><form data-write="line">
    <label>{{ composerHeading(target) }}<textarea name="body" required :value="target.body"></textarea></label>
    <div class="activity-actions"><button type="button" class="secondary" data-detail="inlineForm">Cancel</button>
      <button class="secondary" name="mode" value="send" :disabled="blank">Add single comment</button>
      <button class="primary" name="mode" value="queue" :disabled="blank">{{ state.queued.length ? "Add review comment" : "Start a review" }}</button></div></form></section>
</template>
