<script setup>
import { computed } from "vue";
import { label } from "../markup.js";
import { annotationText, diagnosticFor, diagnosticKey, source } from "../detail-model.js";

// The expanded details of one check: annotations, re-run and refresh.
const props = defineProps({ state: Object, check: Object });
const open = computed(() => {
  void props.state.paints;
  return props.state.expandedCheckDetails.has(diagnosticKey(source(props.state), props.check));
});
const entry = computed(() => {
  void props.state.paints;
  return diagnosticFor(props.state, props.check.id);
});
const annotations = computed(() => entry.value?.value?.annotations ?? []);
const jumpable = computed(() => annotations.value.map(item => props.state.canJumpAnnotation(item)));
</script>

<template>
  <section v-if="open" class="check-diagnostics" aria-label="Check details">
    <template v-if="!entry?.value">
      <p v-if="entry?.loading" class="muted" role="status">Loading check details…</p>
      <template v-else-if="entry?.error">
        <p class="muted">{{ entry.error }}</p>
        <button class="check-details-action" type="button" data-detail="checkDiagnostics" :data-value="check.id">Retry</button>
      </template>
      <p v-else class="muted">Check details are unavailable for this revision.</p>
    </template>
    <template v-else>
      <ul v-if="annotations.length">
        <li v-for="(item, index) in annotations" :key="index">
          <button v-if="jumpable[index]" class="secondary" type="button" data-detail="jumpAnnotation" :data-value="JSON.stringify([check.id, index])">{{ annotationText(item) }}</button>
          <span v-else>{{ annotationText(item) }} <small class="muted">· Outside the loaded diff</small></span>
          <small>{{ label(item.level) }}</small><p>{{ item.message }}</p>
        </li>
      </ul>
      <p v-else-if="!entry.value.annotationError" class="muted">GitHub returned no annotations.</p>
      <p v-if="entry.value.annotationError" class="muted">{{ entry.value.annotationError }}</p>
      <p v-if="entry.value.annotationsTruncated" class="muted">More annotations are available on GitHub.</p>
      <p v-if="entry.value.rerunError" class="muted">{{ entry.value.rerunError }}</p>
      <div class="activity-actions"><button v-if="entry.value.canRerun" class="secondary" type="button" data-detail="rerunVerifiedJob" :data-value="check.id">Re-run job and dependents…</button>
        <button class="check-details-action" type="button" data-detail="checkDiagnostics" :data-value="check.id">Refresh</button></div>
    </template>
  </section>
</template>
