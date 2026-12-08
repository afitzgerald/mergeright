<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import VerdictRow from "./VerdictRow.vue";
import { icon } from "../icons.js";
import { verdictView } from "../detail-model-phone.js";

// The phone verdict card: re-review note, merge-order link, loud rows, then the quiet toggle.
const props = defineProps({ state: { type: Object, required: true }, pr: { type: Object, required: true } });
const view = computed(() => verdictView(props.state, props.pr));
</script>

<template>
  <div class="phone-verdict">
    <div v-if="view.rereview" class="verdict-row phone-rerequested"><Raw :html="icon('refresh', '', 'arrow.clockwise.circle.fill')" /><span>Re-review requested</span></div>
    <VerdictRow v-if="view.link" :row="view.link" />
    <VerdictRow v-for="row in view.loud" :key="row.kind" :row="row" />
    <button v-if="view.toggle" class="verdict-row quiet-verdict" type="button" data-detail="quiet" :aria-expanded="view.expanded">
      <Raw :html="icon('done')" /><span>{{ view.toggle }}</span><Raw :html="icon('down')" /></button>
    <VerdictRow v-for="row in view.quiet" :key="row.kind" :row="row" />
  </div>
</template>
