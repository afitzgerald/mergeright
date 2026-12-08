<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { label } from "../markup.js";
import { checkAppearance, checkDuration, checkProvenance, checkState } from "../detail-model.js";

// The contents of a desktop check row's heading: status, name, step, provenance and duration.
const props = defineProps({ check: Object, report: Object, now: Number });
const state = computed(() => checkState(props.check));
const appearance = computed(() => checkAppearance(state.value, false));
const duration = computed(() => checkDuration(props.check, false, props.now));
const provenance = computed(() => checkProvenance(props.check));
</script>

<template>
  <span :class="['check-status', appearance[0]]" role="img" :aria-label="label(state)"><Raw :html="icon(appearance[1], '', appearance[2])" /></span>
  <span class="check-name">{{ check.name }}</span><small v-if="report?.stepName" class="check-step">{{ report.stepName }}</small>
  <small v-if="provenance" class="check-provenance">{{ provenance }}</small>
  <small class="check-duration" :data-check-started-at="duration.started">{{ duration.text ?? '' }}</small>
</template>
