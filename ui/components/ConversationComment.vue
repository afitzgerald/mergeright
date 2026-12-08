<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { login, markdown } from "../markup.js";
import { avatar, relativeAge } from "../detail-model.js";

// An iPhone timeline comment: comments, reviews, pinned requests and quote replies.
const props = defineProps({ item: { type: Object, required: true }, canQuote: Boolean, reply: Boolean });
const author = computed(() => login(props.item.author));
const state = computed(() => String(props.item.state ?? "").toLowerCase());
const verdict = computed(() => ({ approved: "approved", changes_requested: "requested changes", commented: "reviewed", dismissed: "review dismissed" })[state.value]);
const bot = computed(() => props.item.authorIsBot || props.item.author?.isBot || author.value.endsWith("[bot]"));
</script>

<template>
  <article :class="['timeline-comment', { 'quote-reply': reply }]">
    <header><Raw :html="avatar(author, undefined, item.authorAvatar)" /><strong>{{ author }}</strong><span v-if="bot" class="bot-tag">bot</span><span v-if="verdict"
      :class="['verdict', { negative: state === 'changes_requested' }]">{{ verdict }}</span><small>{{ relativeAge(item.createdAt, false, true) }}</small>
      <button v-if="canQuote && item.body?.trim()" class="review-control activity-quote" type="button" aria-label="Quote reply" title="Quote reply"
        data-detail="quoteComment" :data-value="item.body"><Raw :html="icon('reply', '', 'arrowshape.turn.up.left')" /><span class="sr-only">Quote reply</span></button></header>
    <div v-if="item.body?.trim()" class="markdown" v-html="markdown(item.body)"></div>
  </article>
</template>
