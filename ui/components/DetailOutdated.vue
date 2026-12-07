<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { outdatedSummary } from "../detail-model-diff.js";

// The phone's bar for comments on code that has since changed; it opens DetailOutdatedSheet. The
// Mac strip is drawn into the file's intro by detail-diff-stream.js.
const props = defineProps({ state: { type: Object, required: true } });
const summary = computed(() => props.state.path ? outdatedSummary(props.state, props.state.path) : undefined);
</script>

<template>
  <div v-if="state.mobile && summary" class="phone-outdated-slot">
    <button type="button" class="outdated-bar" data-detail="outdated"><Raw :html="icon('bubble')" />{{ summary.title }}<template v-if="summary.unresolved"> <span class="thread-unresolved">· {{ summary.unresolved }} unresolved</span></template><Raw :html="icon('chevron')" /></button>
  </div>
</template>
