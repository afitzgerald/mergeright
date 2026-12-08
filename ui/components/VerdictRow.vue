<script setup>
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";

// One row of the phone verdict card (see verdictView in detail-model-phone.js).
defineProps({ row: { type: Object, required: true } });
</script>

<template>
  <button v-if="row.kind === 'link'" class="verdict-row" type="button" data-detail="openPR" :data-value="row.id">
    <Raw :html="row.glyph" /><span>Merge order</span><small>{{ row.value }}</small><Raw :html="icon('chevron')" /></button>
  <template v-else-if="row.kind === 'reviews'">
    <button class="verdict-row" type="button" data-detail="tab" data-value="reviewers">
      <Raw :html="row.glyph" /><span>Reviews</span><small>{{ row.value }}</small><span class="review-faces"><Raw :html="row.faces" /></span><Raw :html="icon('chevron')" /></button>
    <span v-if="row.approval" class="team-approval" title="Required team approvals"><Raw :html="icon('people', '', 'person.2.fill')" /> {{ row.approval.approvals }}/{{ row.approval.required }} {{ row.approval.team }}</span>
  </template>
  <button v-else-if="row.kind === 'checks'" class="verdict-row" type="button" data-detail="tab" data-value="checks">
    <Raw :html="row.glyph" /><span>Checks</span><small>{{ row.value }}</small><Raw :html="icon('chevron')" /></button>
  <VerdictRow v-else-if="row.link" :row="row.link" />
  <div v-else class="verdict-row"><Raw :html="row.glyph" /><span>Merge</span><small>{{ row.value }}</small></div>
</template>
