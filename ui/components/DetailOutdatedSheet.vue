<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { outdatedThreads } from "../detail-model-diff.js";

// The phone sheet listing a file's comments on code that has since changed. detail.js opens the
// dialog after each paint and supplies the cards (threads draw as strings, like the diff's).
const props = defineProps({ state: { type: Object, required: true } });
const cards = computed(() => {
  const { state } = props;
  const threads = state.commit || !state.outdatedSheetPath ? [] : outdatedThreads(state, state.outdatedSheetPath);
  return threads.length ? state.outdatedCards(threads) : "";
});
</script>

<template>
  <dialog v-if="cards" class="review-sheet outdated-sheet" aria-label="Changed since commented">
    <button class="iphone-inline-handle" type="button" tabindex="-1" aria-hidden="true"><span></span></button>
    <header class="iphone-inline-header"><h3>Changed since commented</h3><button class="secondary" type="button" data-detail="outdatedDone" data-value="">Done</button></header>
    <div class="iphone-inline-scroll"><p class="review-message" role="status" :hidden="!state.message">{{ state.message }}</p><Raw :html="cards" /></div>
  </dialog>
</template>
