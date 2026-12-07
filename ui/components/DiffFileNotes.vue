<script setup>
import DiffComposer from "./DiffComposer.vue";
import DiffPending from "./DiffPending.vue";
import DiffThread from "./DiffThread.vue";

// A file's own comments, drawn above its diff: threads on the whole file, queued file comments and
// the Mac composer for a new one.
defineProps({
  state: { type: Object, required: true }, threads: { type: Array, default: () => [] },
  pending: { type: Array, default: () => [] }, composer: { type: Object, default: undefined },
});
</script>

<template>
  <DiffThread v-for="thread in threads" :key="thread.id" :state="state" :thread="thread" in-diff :expanded="state.expandedThreads.has(thread.id)" />
  <DiffPending v-for="entry in pending" :key="entry.index" :comment="entry.comment" :index="entry.index" file />
  <DiffComposer v-if="composer" :state="state" :target="composer" />
</template>
