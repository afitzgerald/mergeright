<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import DetailVerdict from "./DetailVerdict.vue";
import { icon } from "../icons.js";
import { source } from "../detail-model.js";
import { overviewView } from "../detail-model-phone.js";

// The phone overview under the header: Files and Stack links, verdict card, Linear/Conversation tabs.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const pr = computed(() => source(props.state));
const view = computed(() => overviewView(props.state, pr.value));
</script>

<template>
  <button class="phone-page-link" type="button" data-detail="tab" data-value="files"><Raw :html="icon('files')" /><strong>Files</strong>
    <small>{{ view.changed }} changed<template v-if="view.marked"> · {{ view.marked }} bookmarked</template></small><Raw :html="icon('chevron')" /></button>
  <button v-if="view.stack" class="phone-page-link" type="button" data-detail="tab" data-value="stack"><Raw :html="icon('stack')" /><strong>Stack</strong>
    <small>{{ view.stack }}</small><Raw :html="icon('chevron')" /></button>
  <DetailVerdict :state="state" :pr="pr" />
  <div v-if="view.tabs.length" class="review-tabs phone-tabs" role="tablist" aria-label="Pull request">
    <button v-for="tab in view.tabs" :key="tab.id" type="button" role="tab" :aria-selected="tab.selected" data-detail="tab" :data-value="tab.id">{{ tab.title }}</button>
  </div>
</template>
