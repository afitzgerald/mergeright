<script setup>
import { defineAsyncComponent, onActivated, onDeactivated, ref } from "vue";
import { computed } from "./detail-computed.js";
import { ticketSnapshot } from "../detail-model.js";

// The Linear ticket tab. The ticket view loads on first use and keeps its own editing state while
// the pane keeps this component alive (it is deactivated, not unmounted, between tabs).
const TicketView = defineAsyncComponent({
  loader: () => import("../screens/TicketView.vue"),
  onError(cause, retry, fail) { console.warn("Could not load the Linear ticket view.", cause); fail(); },
  errorComponent: { render: () => "Could not load the Linear ticket view." },
});
const props = defineProps({ state: { type: Object, required: true } });
const active = ref(true);
onActivated(() => { active.value = true; });
onDeactivated(() => { active.value = false; });
const model = computed(() => ({ visible: active.value, ...ticketSnapshot(props.state) }));
</script>

<template>
  <div class="ticket-view"><TicketView v-bind="state.ticket" :model="model" /></div>
</template>
