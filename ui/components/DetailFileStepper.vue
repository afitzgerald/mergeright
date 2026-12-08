<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { fileStepperView } from "../detail-model-files.js";

// The phone's file stepper: previous and next file, and Done. Clicks are delegated on data-detail.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => fileStepperView(props.state));
</script>

<template>
  <div v-if="view && !view.navigation" class="file-stepper"><button class="review-control" type="button" data-detail="finishFiles" :title="view.done.title">Done</button></div>
  <nav v-else-if="view" class="file-stepper" aria-label="Changed file navigation">
    <ReviewButton v-if="view.previous" title="Previous file" action="file" glyph="up" :value="view.previous" hidden-title />
    <button v-else class="review-control" type="button" aria-label="Previous file" disabled><Raw :html="icon('up')" /></button>
    <small>{{ view.position }}</small>
    <ReviewButton v-if="view.next" title="Next file" action="file" glyph="down" :value="view.next" hidden-title />
    <button v-else class="review-control" type="button" aria-label="Next file" disabled><Raw :html="icon('down')" /></button>
    <span class="action-divider"></span><button class="review-control" type="button" data-detail="finishFiles" :title="view.done.title">Done</button>
  </nav>
</template>
