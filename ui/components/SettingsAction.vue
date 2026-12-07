<script setup>
defineProps({
  command: String,
  payload: { type: String, default: "" },
  kind: { type: String, default: "" },
  disabled: Boolean,
});
</script>

<template>
  <button type="button" class="settings-button" :class="kind" :data-settings="command" :data-value="payload" :disabled="disabled"><slot /></button>
</template>
