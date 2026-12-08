<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { label } from "../markup.js";
import { checkState, diagnosticKey, source } from "../detail-model.js";

// A check's heading. Check runs (and checks with a database id) open a details panel, so they
// render as a disclosure button; commit statuses render a plain block.
const props = defineProps({ state: Object, check: Object, kind: String });
// The collection changes in place; `paints` says when to look again.
const expanded = computed(() => {
  void props.state.paints;
  return props.state.expandedCheckDetails.has(diagnosticKey(source(props.state), props.check));
});
const expandable = computed(() => props.check.kind === "checkRun" || Boolean(props.check.databaseId));
</script>

<template>
  <button v-if="expandable" type="button" :class="[kind, 'check-details-toggle']" data-detail="toggleCheckDetails"
    :data-value="check.id" :aria-expanded="expanded"
    :aria-label="`Check details for ${check.name}: ${label(checkState(check))}`"><slot /><Raw :html="icon(expanded ? 'down' : 'chevron', 'check-disclosure')" /></button>
  <div v-else :class="kind"><slot /></div>
</template>
