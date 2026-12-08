<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { changeWalkView } from "../detail-model-diff.js";

// Mac change navigation above the diff: file count, position among the changes, comment and change
// steps, and the diff options menu.
const props = defineProps({ state: { type: Object, required: true } });
const view = computed(() => { void props.state.paints; return changeWalkView(props.state); });
</script>

<template>
  <div class="diff-change-walk" aria-label="Change navigation" role="group">
    <span class="diff-file-count">{{ view.count }} {{ view.count === 1 ? "file" : "files" }}</span>
    <span role="status" class="diff-change-status">{{ view.status }}</span>
    <ReviewButton v-if="view.nextComment" title="Next comment" action="nextComment" glyph="bubble" symbol="arrow.down.message" hidden-title />
    <ReviewButton title="Previous change" action="previousChange" glyph="up" symbol="arrow.up.to.line" hidden-title />
    <ReviewButton title="Next change" action="nextChange" glyph="down" symbol="arrow.down.to.line" hidden-title />
    <details v-if="view.tools" class="review-more pull-diff-options"><summary aria-label="Diff options"><Raw :html="icon('more', '', 'textformat.size')" /></summary>
      <div class="review-menu"><ReviewButton v-for="tool in view.tools" :key="tool.action + tool.value" v-bind="tool" /></div></details>
  </div>
</template>
