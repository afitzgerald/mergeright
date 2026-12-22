<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { stackView } from "../detail-model-phone.js";

// The stack tab: the chain of pull requests, base first.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => stackView(props.state));
</script>

<template>
  <section v-if="view.empty" class="review-block review-stack"><h3>Not part of a stack</h3></section>
  <section v-else class="review-block review-stack">
    <div class="stack-headline"><div><h3>{{ view.sentence }}</h3>
      <p>{{ view.instructions }}</p></div>
      <button v-if="view.walk" class="secondary" type="button" data-detail="walkStack" data-value="">{{ view.walk }}</button></div>
    <p v-if="view.partial">{{ view.partial }}</p>
    <div class="stack-chain"><div class="stack-trunk"><Raw :html="icon('branch', '', 'arrow.triangle.branch')" /><code>{{ view.base }}</code></div>
      <template v-for="card in view.cards" :key="card.item.id">
        <div class="stack-connector"><i></i></div>
        <button :class="['stack-card', { current: card.mine }]" type="button" data-detail="openPR" :data-value="card.item.id">
          <span class="stack-index">{{ card.index }}</span>
          <span class="stack-body">
            <span class="stack-title"><b>{{ card.item.title }}</b><span class="stack-number">#{{ card.item.number }}</span><span v-if="card.mine" class="stack-current">current</span></span>
            <span class="stack-meta"><Raw :html="card.face" /><span>{{ card.item.author ?? "" }}</span><span v-for="(glyph, at) in card.glyphs" :key="at" :class="['stack-glyph', `tone-${glyph.tone}`]"><Raw :html="glyph.html" /></span></span>
            <span class="stack-branch">{{ card.item.baseRef ?? "" }} ← {{ card.item.headRef ?? "" }}</span>
          </span></button>
      </template></div>
  </section>
</template>
