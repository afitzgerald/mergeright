<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import ReviewButton from "./ReviewButton.vue";
import { reviewersView } from "../detail-model-phone.js";

// The phone Reviewers page.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => reviewersView(props.state));
</script>

<template>
  <section class="reviewer-list">
    <div class="reviewer-list-group">
      <div v-for="row in view.rows" :key="row.person.login" class="reviewer-list-row"><Raw :html="row.face" /><div><span>{{ row.person.name }}</span>
        <small :class="row.status.tone">{{ row.status.label }}{{ row.person.asCodeOwner ? " · Code owner" : "" }}</small></div>
        <button v-if="row.status.ask" class="secondary" type="button" data-detail="askReviewer" :data-value="row.person.login">Ask again</button></div>
      <p v-if="!view.rows.length" class="muted">Nobody has been asked yet.</p></div>
    <p v-if="view.footer" class="reviewer-list-footer">{{ view.footer }}</p>
    <template v-if="view.more">
      <button v-if="view.more.cursor" class="secondary" type="button" data-detail="conversationPage" data-value="reviewers">Load more {{ view.more.name }}</button>
      <small v-else class="muted">Some {{ view.more.name }} are unavailable.</small>
    </template>
    <div class="reviewer-list-group"><ReviewButton title="Add reviewer" action="openReviewerPicker" glyph="personPlus" /></div>
  </section>
</template>
