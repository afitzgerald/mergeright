<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { externalLink } from "../markup.js";
import { failuresView } from "../detail-model-phone.js";

// "Why it failed" on the phone conversation. The collections `state` holds change in place, so
// every read depends on `state.paints`, which detail.js bumps after each change.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => {
  void props.state.paints;
  return failuresView(props.state);
});
</script>

<template>
  <section class="review-block conversation-card phone-failures"><h3>Why it failed</h3>
    <div>
      <p v-if="view.reading" class="muted">Reading logs…</p>
      <p v-else-if="!view.rows.length" class="muted">No log excerpts are available.</p>
      <article v-for="row in view.rows" :key="row.report.checkId" class="phone-failure">
        <strong>{{ row.report.headline }}</strong>
        <div class="failure-meta"><small class="muted"><Raw :html="icon('failureCheck', '', 'xmark.octagon.fill')" /> {{ row.report.checkName }}</small><span class="failure-category" :data-category="row.report.category">{{ row.chip }}</span></div>
        <pre v-if="row.opened && row.text" class="check-log">{{ row.text }}</pre>
        <div v-if="row.text || row.report.logUrl" class="failure-actions">
          <template v-if="row.text">
            <button type="button" class="secondary" data-detail="toggleFailure" :data-value="row.report.checkId" :aria-expanded="row.opened">{{ row.opened ? "Hide log" : "Show log" }}</button>
            <button class="secondary" type="button" data-detail="copyFailure" :data-value="row.report.checkId"><template v-if="state.copied === String(row.report.checkId)">Copied</template><template v-else><Raw :html="icon('relatedIssues', '', 'doc.on.doc')" />Copy</template></button>
          </template>
          <Raw :html="row.report.logUrl ? externalLink('Open run', row.report.logUrl) : ''" /></div>
      </article>
    </div>
    <button class="verdict-row" type="button" data-detail="tab" data-value="checks">
      <span>All checks · {{ view.summary }}</span><Raw :html="icon('chevron')" /></button>
  </section>
</template>
