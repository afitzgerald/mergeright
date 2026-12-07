<script setup>
import { ref } from "vue";
import { Raw } from "./Raw.js";
import DetailDiffFind from "./DetailDiffFind.vue";
import DetailDiffWalk from "./DetailDiffWalk.vue";
import { splitScrollbars } from "../split-scroll.js";

// The Files tab's diff: change walk and search on Mac, then the stream's sticky heading and scroll
// host. hunkwork fills `.diff-stream-canvas` and `.diff-stream-sticky` imperatively after each
// patch (detail.js `stream.attach`, given `scroll` through DetailPane's ref), so Vue renders them
// empty and never patches their children.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const scroll = ref();
defineExpose({ scroll });
</script>

<template>
  <section class="diff-stream" aria-label="Changed file diffs">
    <template v-if="!state.mobile">
      <div data-change-walk-slot><DetailDiffWalk :state="state" /></div>
      <DetailDiffFind :state="state" />
    </template>
    <div class="diff-stream-body"><div class="diff-stream-sticky" hidden></div>
      <div ref="scroll" :class="['diff-stream-scroll', { 'split-stream': state.split }]" tabindex="0" aria-label="Scroll through file diffs">
        <div class="diff-stream-canvas"></div><Raw v-if="state.split && !state.wrap" :html="splitScrollbars()" />
      </div></div>
  </section>
</template>
