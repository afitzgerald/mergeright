<script setup>
import { label } from "../markup.js";
import DiffComposer from "./DiffComposer.vue";
import DiffPending from "./DiffPending.vue";
import DiffPhoneSheet from "./DiffPhoneSheet.vue";
import DiffThread from "./DiffThread.vue";

// What a patch row carries under it: its threads, check annotations, queued comments and, on the
// row being composed, the Mac composer or the iPhone sheet. diff-mount.js mounts it into the row's
// slot when the stream paints the row's chunk.
defineProps({
  state: { type: Object, required: true },
  existing: { type: Array, default: () => [] }, notes: { type: Array, default: () => [] },
  pending: { type: Array, default: () => [] }, composer: { type: Object, default: undefined },
  sheet: { type: Object, default: undefined },
});
</script>

<template>
  <div v-if="existing.length || notes.length || pending.length || composer" class="diff-thread-stack">
    <DiffThread v-for="entry in existing" :key="entry.thread.id" :state="state" :thread="entry.thread" in-diff :show-outdated="!state.mobile"
      :expanded="entry.expanded" :anchor="entry.anchor" />
    <aside v-for="(item, index) in notes" :key="index" class="check-annotation"><strong>{{ label(item.level) }} · {{ item.checkName }}</strong>
      <p>{{ item.message }}</p></aside>
    <DiffPending v-for="entry in pending" :key="entry.index" :comment="entry.comment" :index="entry.index" />
    <DiffComposer v-if="composer" :state="state" :target="composer" />
  </div>
  <DiffPhoneSheet v-if="sheet" :state="state" v-bind="sheet" />
</template>
