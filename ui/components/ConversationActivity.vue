<script setup>
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { dateLabel, externalLink, label, login, markdown } from "../markup.js";

// A Mac comment or review card in the timeline.
defineProps({ item: { type: Object, required: true }, canQuote: Boolean });
</script>

<template>
  <article class="activity">
    <header><strong>{{ login(item.author) }}</strong>
      <span v-if="item.state" class="tag">{{ label(item.state) }}</span>
      <small><Raw :html="externalLink(dateLabel(item.createdAt), item.url)" /></small>
      <button v-if="canQuote && item.body?.trim()" class="review-control activity-quote" type="button" aria-label="Quote reply" title="Quote reply"
        data-detail="quoteComment" :data-value="item.body"><Raw :html="icon('back')" /><span class="sr-only">Quote reply</span></button>
    </header><div class="markdown" v-html="markdown(item.body)"></div>
  </article>
</template>
