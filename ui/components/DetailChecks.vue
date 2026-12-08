<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import CheckDiagnostics from "./CheckDiagnostics.vue";
import CheckHeading from "./CheckHeading.vue";
import CheckToggle from "./CheckToggle.vue";
import { icon } from "../icons.js";
import { externalLink, label } from "../markup.js";
import { checksView } from "../detail-model.js";

// The Checks tab body: grouped runs with failure excerpts and diagnostics. Desktop groups by
// workflow; phone groups by outcome. The collections `state` holds change in place, so every
// read depends on `state.paints`, which detail.js bumps after each change.
const props = defineProps({ state: { type: Object, required: true } });

const view = computed(() => {
  void props.state.paints;
  return checksView(props.state);
});
const rollup = computed(() => ({
  failing: ["negative", icon("failureCheck", "", "xmark.octagon.fill")],
  running: ["pending", icon("clock")],
  passed: ["positive", icon("successCheck", "", "checkmark.circle.fill")],
})[view.value.rollup]);
</script>

<template>
  <template v-if="!view.checks.length">
    <p class="muted">{{ view.truncated || view.empty }}</p>
  </template>
  <div v-else-if="view.mobile" class="phone-checks">
    <p v-if="view.truncated" class="muted">{{ view.truncated }}</p>
    <section v-for="[title, items] in view.groups" :key="title" class="phone-check-group"><h3>{{ title }}</h3><div class="phone-check-list">
      <article v-for="r in items" :key="r.item.id" class="phone-check-row">
        <div class="check-row-header"><CheckToggle :state="state" :check="r.item" kind="phone-check-heading">
          <span :class="['phone-check-status', r.tone]" role="img" :aria-label="label(r.status)"><Raw :html="icon(r.glyph, '', r.symbol)" /></span>
          <span class="phone-check-text"><span>{{ r.item.name }}</span>
            <small v-if="r.workflow || r.duration.text"><span v-if="r.workflow">{{ r.workflow }}</span><span v-if="r.duration.text" :data-check-started-at="r.duration.started">{{ r.duration.text }}</span></small>
            <small v-if="r.provenance">{{ r.provenance }}</small></span>
        </CheckToggle>
          <a v-if="r.runUrl" class="phone-check-link" :href="r.runUrl" data-external :aria-label="`Open ${r.item.name} in browser`"><Raw :html="icon('external', '', 'arrow.up.forward.app')" /></a></div>
        <CheckDiagnostics :state="state" :check="r.item" />
      </article>
    </div></section>
  </div>
  <template v-else>
    <p v-if="view.truncated" class="muted">{{ view.truncated }}</p>
    <p class="check-summary">
      <span :class="rollup[0]"><Raw :html="rollup[1]" /></span>
      {{ view.counts }}<small v-if="view.hint">{{ view.hint }}</small></p>
    <section v-for="[title, items] in view.groups" :key="title" class="review-block check-group"><h3>{{ title }}</h3><div class="check-list">
      <article v-for="r in items" :key="r.item.id" class="check-record">
        <div class="check-row-header">
          <template v-if="r.expandable">
            <button type="button" class="check-heading" data-detail="toggleFailure" :data-value="r.item.id" :aria-expanded="r.shown"
              :aria-label="`${r.shown ? 'Hide' : 'View'} log for ${r.item.name}`"><CheckHeading :check="r.item" :report="r.report" :now="view.now" /><Raw :html="icon(r.shown ? 'down' : 'chevron', 'check-disclosure')" /></button>
            <CheckToggle v-if="r.item.kind === 'checkRun' || r.item.databaseId" :state="state" :check="r.item" kind="check-details-action">Details</CheckToggle>
          </template>
          <CheckToggle v-else :state="state" :check="r.item" kind="check-heading"><CheckHeading :check="r.item" :report="r.report" :now="view.now" /></CheckToggle>
          <a v-if="r.runUrl" class="check-run-link" :href="r.runUrl" data-external :aria-label="`Open ${r.item.name} in browser`"><Raw :html="icon('external', '', 'arrow.up.forward.square')" /></a>
        </div>
        <div v-if="r.shown" class="check-report">
          <template v-if="r.report">
            <div class="check-report-title"><strong>{{ r.report.headline }}</strong>
              <span class="failure-category" :data-category="r.report.category">{{ r.chip }}</span></div>
            <pre v-if="r.excerpt" class="check-log">{{ r.excerpt }}</pre>
            <div class="failure-actions"><button v-if="r.excerpt" type="button" class="check-copy" data-detail="copyFailure" :data-value="r.item.id"><Raw :html="icon('files', '', 'doc.on.doc')" />Copy excerpt</button>
              <Raw :html="r.logUrl ? externalLink('Open full log', r.logUrl) : ''" /></div>
          </template>
          <template v-else>
            <small class="muted">{{ r.pending ? "Reading logs…" : "No log excerpt could be extracted for this check." }}</small>
            <Raw :html="r.logUrl ? externalLink('Open full log', r.logUrl) : ''" />
          </template>
        </div>
        <CheckDiagnostics :state="state" :check="r.item" />
      </article>
    </div></section>
  </template>
</template>
