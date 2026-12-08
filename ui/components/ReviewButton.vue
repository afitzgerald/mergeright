<script setup>
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";

// The detail pane's icon-and-label control; click handling is delegated by data-detail.
defineProps({
  title: { type: String, required: true },
  action: { type: String, required: true },
  glyph: { type: String, default: "" },
  kind: { type: String, default: "" },
  value: { type: String, default: "" },
  hiddenTitle: Boolean,
  pressed: { type: Boolean, default: undefined },
  disabled: Boolean,
  symbol: { type: String, default: undefined },
  label: { type: String, default: undefined },
});
</script>

<template>
  <button :class="['review-control', kind]" type="button" :aria-label="title" :title="title"
    
    :data-detail="action" :data-value="value" :disabled="disabled" :aria-pressed="pressed"><Raw v-if="glyph" :html="icon(glyph, '', symbol)" /><span :class="hiddenTitle ? 'sr-only' : undefined">{{ label ?? title }}</span></button>
</template>
