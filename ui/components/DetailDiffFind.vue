<script setup>
import { Raw } from "./Raw.js";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { diffFindTitle } from "../detail-model-diff.js";

// The search bar over the diff (Mac) or under the phone navigation. The query lives in the diff
// search in detail.js; typing and Enter are handled there through [data-diff-find].
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
</script>

<template>
  <div v-if="state.diffFind" class="diff-find" role="search" aria-label="Search changed lines"><Raw :html="icon('search')" />
    <input type="search" aria-label="Find in diff" data-diff-find :value="state.diffQuery()" :placeholder="diffFindTitle(state)" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
    <span class="diff-find-count" role="status">{{ state.diffFindCount }}</span>
    <ReviewButton title="Previous match" action="diffStep" glyph="up" value="-1" hidden-title />
    <ReviewButton title="Next match" action="diffStep" glyph="down" value="1" hidden-title />
    <ReviewButton v-if="state.mobile" title="Close find" action="closeFind" glyph="cross" symbol="xmark.circle.fill" hidden-title />
    <ReviewButton v-else title="Done" action="closeFind" />
  </div>
</template>
