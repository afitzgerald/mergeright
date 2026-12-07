<script setup>
import { computed } from "./detail-computed.js";
import DiffOutdatedCards from "./DiffOutdatedCards.vue";
import { outdatedThreads } from "../detail-model-diff.js";

// The phone sheet listing a file's comments on code that has since changed. detail.js opens the
// dialog after each paint.
const props = defineProps({ state: { type: Object, required: true } });
const threads = computed(() => {
  const { state } = props;
  return state.commit || !state.outdatedSheetPath ? [] : outdatedThreads(state, state.outdatedSheetPath);
});
</script>

<template>
  <dialog v-if="threads.length" class="review-sheet outdated-sheet" aria-label="Changed since commented">
    <button class="iphone-inline-handle" type="button" tabindex="-1" aria-hidden="true"><span></span></button>
    <header class="iphone-inline-header"><h3>Changed since commented</h3><button class="secondary" type="button" data-detail="outdatedDone" data-value="">Done</button></header>
    <div class="iphone-inline-scroll"><p class="review-message" role="status" :hidden="!state.message">{{ state.message }}</p><DiffOutdatedCards :state="state" :threads="threads" /></div>
  </dialog>
</template>
