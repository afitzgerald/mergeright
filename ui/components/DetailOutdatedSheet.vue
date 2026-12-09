<script setup>
import { bindDrawer, vModalDialog } from "glass-controls";
import { computed } from "./detail-computed.js";
import DiffOutdatedCards from "./DiffOutdatedCards.vue";
import { outdatedThreads } from "../detail-model-diff.js";

// The phone sheet listing a file's comments on code that has since changed. The dialog opens itself as a modal.
// A drag down from its top strip, or a tap on the backdrop, cancels it (detail-events.js clears the path).
const vDrawer = { mounted: dialog => bindDrawer(dialog) };
const props = defineProps({ state: { type: Object, required: true } });
const threads = computed(() => {
  const { state } = props;
  return state.commit || !state.outdatedSheetPath ? [] : outdatedThreads(state, state.outdatedSheetPath);
});
</script>

<template>
  <dialog v-modal-dialog v-drawer v-if="threads.length" class="review-sheet outdated-sheet" aria-label="Changed since commented">
    <div class="iphone-inline-handle chrome-grabber" aria-hidden="true"></div>
    <header class="iphone-inline-header"><h3>Changed since commented</h3><button class="secondary" type="button" data-detail="outdatedDone" data-value="">Done</button></header>
    <div class="iphone-inline-scroll"><p class="review-message" role="status" :hidden="!state.message">{{ state.message }}</p><DiffOutdatedCards :state="state" :threads="threads" /></div>
  </dialog>
</template>
