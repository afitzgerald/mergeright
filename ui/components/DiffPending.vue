<script setup>
import { lineLabel } from "../diff-comment.js";

// A queued review comment shown where it will land. `file` is a comment on the whole file.
defineProps({ comment: { type: Object, required: true }, index: { type: Number, required: true }, file: Boolean });
</script>

<template>
  <article class="pending-line"><strong>{{ file ? "Pending file comment" : "Pending" }}</strong>
    <template v-if="!file && comment.startLine"> Lines {{ lineLabel(comment) }}</template>
    <p>{{ comment.body }}</p><button class="secondary" type="button" data-detail="removeLine" :data-value="index">Remove</button></article>
</template>
