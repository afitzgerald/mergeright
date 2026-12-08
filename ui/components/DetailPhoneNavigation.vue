<script setup>
import { computed } from "./detail-computed.js";
import ReviewButton from "./ReviewButton.vue";
import { source } from "../detail-model.js";
import { navigationView } from "../detail-model-phone.js";

// The phone navigation bar: back, page title, and the page's circle controls.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => navigationView(props.state, source(props.state)));
</script>

<template>
  <nav :class="['phone-navigation', view.kind]" aria-label="Pull request navigation">
    <ReviewButton :title="view.back.title" :action="view.back.action" glyph="back" kind="nav-circle" hidden-title />
    <span>{{ view.name }}</span>
    <div><ReviewButton v-for="control in view.controls" :key="control.action" :title="control.title" :action="control.action"
      :glyph="control.glyph" :pressed="control.pressed" kind="nav-circle" hidden-title /></div>
  </nav>
</template>
