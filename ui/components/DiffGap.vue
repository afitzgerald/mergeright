<script setup>
import { edgeStep, revealLabel } from "../vendor/hunkwork/index.js";
import ReviewButton from "./ReviewButton.vue";

// The collapsed context between two hunks: buttons that reveal more lines above, below or all of
// them. `gap` comes from hunkwork's contextSections; clicks are delegated by data-detail.
defineProps({ gap: { type: Object, required: true } });
</script>

<template>
  <div class="diff-context-gap">
    <ReviewButton v-if="gap.hidden > edgeStep && gap.below" :title="`Show ${edgeStep} more lines below`" action="revealContext" glyph="down"
      :value="`${gap.index}:top`" hidden-title :disabled="!gap.live" symbol="arrow.down" />
    <ReviewButton v-if="gap.hidden > edgeStep && gap.above" :title="`Show ${edgeStep} more lines above`" action="revealContext" glyph="up"
      :value="`${gap.index}:bottom`" hidden-title :disabled="!gap.live" symbol="arrow.up" />
    <ReviewButton :title="revealLabel(gap.hidden)" action="revealContext" glyph="selector" :value="`${gap.index}:`" :disabled="!gap.live" symbol="arrow.up.and.down" />
  </div>
</template>
