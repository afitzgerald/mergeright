<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { loadStatusView } from "../detail-model-phone.js";

// "Loading conversation…" while the detail loads, or the load error with a retry.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => loadStatusView(props.state));
</script>

<template>
  <p v-if="view.loading" class="muted detail-loading" role="status">Loading conversation…</p>
  <div v-else-if="view.error && view.mobile" class="phone-load-error"><div role="alert"><Raw :html="icon('warning')" />
    <h3>Could not load</h3><p>{{ view.error }}</p></div><button class="primary" type="button" data-detail="reload" data-value="">Try again</button></div>
  <template v-else-if="view.error">
    <p class="error">{{ view.error }}</p><button class="secondary" type="button" data-detail="reload" data-value="">Retry</button>
  </template>
</template>
