<script setup>
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import DiffOutdatedCards from "./DiffOutdatedCards.vue";

// The Mac strip in a file's intro: a disclosure over the file's outdated threads. #detail's toggle
// listener keeps state.outdatedExpanded in step with `open`.
defineProps({ state: { type: Object, required: true }, path: { type: String, required: true }, summary: { type: Object, required: true }, open: Boolean });
</script>

<template>
  <details class="outdated-strip" :data-outdated-path="path" :open="open">
    <summary><Raw :html="icon('chevron', '', 'chevron.right')" />{{ summary.title }}<template v-if="summary.unresolved"> <span class="thread-unresolved">· {{ summary.unresolved }} unresolved</span></template></summary>
    <DiffOutdatedCards :state="state" :threads="summary.threads" />
  </details>
</template>
