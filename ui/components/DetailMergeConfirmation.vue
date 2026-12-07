<script setup>
import { vModalDialog } from "./modal-dialog.js";
import { computed } from "./detail-computed.js";
import { mergeConfirmationView } from "../detail-model-merge.js";

// The merge confirmation sheet for state.mergeVisible. It opens itself as a modal.
// Its form submit (data-write="merge") and Cancel (data-detail="cancelCompose") are
// delegated on #detail, so a cancelled sheet never runs the merge command.
defineOptions({ inheritAttrs: false });
const props = defineProps({ state: { type: Object, required: true } });
const view = computed(() => mergeConfirmationView(props.state));
</script>

<template>
  <dialog v-modal-dialog :class="['review-sheet', 'merge-confirmation', view.mobile && 'phone-material-surface', view.warning && 'merge-bypass-confirmation']" aria-labelledby="merge-confirmation-title">
    <h3 id="merge-confirmation-title" :tabindex="view.mobile ? -1 : undefined" :autofocus="view.mobile">{{ view.title }}</h3>
    <p v-if="view.warning">{{ view.warningText }}</p>
    <p v-else>{{ view.summary.title }}<br>{{ view.summary.lines }} lines across {{ view.summary.files }} files.</p>
    <p v-if="view.stopWaiting">MergeRight will stop waiting. GitHub’s merge rules still apply.</p>
    <p v-if="view.testSha" class="muted">GitHub evaluated merge checks on test revision <code>{{ view.testSha }}</code>.</p>
    <template v-if="view.stack">
      <p>GitHub will {{ view.stack.verb }} these open pull requests into <strong>{{ view.stack.base }}</strong>:</p>
      <ol><li v-for="pull in view.stack.pulls" :key="pull.number">#{{ pull.number }} {{ pull.title }}</li></ol>
    </template>
    <p v-if="view.blockedStack">Resolve the listed requirements before merging this stack. A rule bypass applies to every included pull request.</p>
    <form data-write="merge">
      <button type="submit" :class="view.warning ? 'negative' : 'primary'" :disabled="view.blockedStack">{{ view.confirm }}</button>
      <button type="button" class="secondary" data-detail="cancelCompose" :autofocus="!view.mobile">Cancel</button>
    </form>
    <p class="composer-message" role="status" :hidden="!state.message">{{ state.message }}</p>
  </dialog>
</template>
