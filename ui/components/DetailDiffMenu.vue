<script setup>
import { computed } from "./detail-computed.js";
import ReviewButton from "./ReviewButton.vue";
import { scopedFiles } from "../detail-model-files.js";
import { diffTools } from "../detail-model-diff.js";

// The phone's diff options sheet, opened from the navigation's more button.
const props = defineProps({ state: { type: Object, required: true } });
const tools = computed(() => {
  const { state } = props;
  void state.paints;
  const file = state.mobile && state.diffMenuVisible && state.path && state.tab === "files" && scopedFiles(state).find(item => item.path === state.path);
  return file ? diffTools(state, file) : undefined;
});
</script>

<template>
  <div v-if="tools" class="phone-diff-menu">
    <button type="button" class="phone-diff-menu-scrim" data-detail="diffMenu" tabindex="-1" aria-label="Close diff options"></button>
    <div class="diff-menu-panel" role="group" aria-label="Diff options"><ReviewButton v-for="tool in tools" :key="tool.action + tool.value" v-bind="tool" /></div>
  </div>
</template>
