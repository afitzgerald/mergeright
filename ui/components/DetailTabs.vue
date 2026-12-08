<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { tabEntries } from "../detail-model.js";

// The desktop tab strip (Linear, Conversation, Files, Checks, Stack). Clicks go through the
// document-level data-detail="tab" delegation in detail.js.
const props = defineProps({ state: { type: Object, required: true } });
const tabs = computed(() => tabEntries(props.state));
const checkIcons = {
  failing: ["negative", icon("cross", "", "xmark.octagon.fill")],
  running: ["merge-reason", icon("clock", "", "clock.fill")],
  passed: ["positive", icon("done", "", "checkmark.circle.fill")],
};
</script>

<template>
  <div class="desktop-tabs-wrap"><div class="review-tabs desktop-tabs" role="tablist" aria-label="Pull request">
    <button v-for="tab in tabs" :key="tab.id" type="button" role="tab" :aria-selected="tab.selected" data-detail="tab" :data-value="tab.id"><template v-if="tab.id === 'checks' && tab.checks"><span :class="checkIcons[tab.checks][0]"><Raw :html="checkIcons[tab.checks][1]" /></span></template><template v-else-if="tab.requested"><span class="negative" title="Changes requested"><Raw :html="icon('bubble', '', 'exclamationmark.bubble.fill')" /></span></template><span v-if="tab.requested" class="negative">{{ tab.title }}</span><template v-else>{{ tab.title }}</template><span v-if="tab.threads > 0" class="tab-indicator"><Raw :html="icon('bubble')" /> {{ tab.threads }}</span></button>
  </div></div>
</template>
