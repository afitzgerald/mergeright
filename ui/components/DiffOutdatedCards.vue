<script setup>
import DiffThread from "./DiffThread.vue";

// Comments on code that has since changed: each card over the hunk it was written on. Shared by the
// Mac strip in a file's intro and the phone's outdated sheet.
defineProps({ state: { type: Object, required: true }, threads: { type: Array, required: true }, inSheet: Boolean });
</script>

<template>
  <template v-for="thread in threads" :key="thread.id">
    <pre v-if="thread.comments?.[0]?.diffHunk" class="outdated-hunk">{{ thread.comments[0].diffHunk }}</pre>
    <DiffThread :state="state" :thread="thread" in-diff :in-sheet="inSheet" :show-outdated="false" :expanded="state.expandedThreads.has(thread.id)" />
  </template>
</template>
