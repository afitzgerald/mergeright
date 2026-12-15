<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { computed } from "./detail-computed.js";
import ReviewButton from "./ReviewButton.vue";
import { markdown } from "../markup.js";
import { bindSheetHandle, vModalDialog } from "glass-controls";
import { composerView } from "../detail-model-drafts.js";
import { nativeSwitch } from "../platform.js";

// The review composer: the desktop form (summary editor, queued line comments, Comment /
// Request changes / Approve) or, on phones, the review sheet with its detent handle. Rendered
// from the draft state; typing is saved to the draft by the delegated input handler in
// detail.js. The pane keys this component by composer kind, so each kind starts from its own draft
// (collapsed sheet, no preview); a quoted reply written into the draft shows through the watch.
const props = defineProps({ state: { type: Object, required: true } });
const view = computed(() => composerView(props.state));
const v = view;

const text = ref(view.value.text);
watch(() => view.value.text, value => { text.value = value; });
const previewing = ref(false);
const expanded = ref(false);
const dialog = ref();
const handle = ref();
const events = new AbortController();

const preview = () => text.value.trim() ? markdown(text.value) : '<span class="composer-empty">Nothing to preview.</span>';

// The keyboard shrinks only the visual viewport; keep the sheet inside it.
onMounted(() => {
  const sheet = dialog.value;
  if (!sheet) return;
  const viewport = sheet.ownerDocument.defaultView.visualViewport;
  function fit() {
    const inset = Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop));
    sheet.style.setProperty("--review-viewport-height", `${Math.round(viewport.height)}px`);
    if (inset > 70) sheet.style.setProperty("--review-bottom", `${inset + 8}px`);
    else sheet.style.removeProperty("--review-bottom");
  }
  if (viewport) {
    for (const name of ["resize", "scroll"]) viewport.addEventListener(name, fit, { signal: events.signal });
    fit();
  }
  bindSheetHandle(handle.value, {
    isSwipe: distance => Math.abs(distance) >= 26,
    onTap: () => { expanded.value = !expanded.value; },
    onSwipeUp: () => { expanded.value = true; },
    onSwipeDown: () => { expanded.value = false; },
    signal: events.signal,
  });
});
onBeforeUnmount(() => events.abort());
</script>

<template>
  <dialog v-modal-dialog v-if="v.mobile" ref="dialog" :class="['review-composer', 'review-sheet', 'phone-review-composer', { expanded }]" :aria-label="v.heading">
    <button ref="handle" class="phone-review-detent chrome-grabber" type="button" :aria-label="expanded ? 'Minimize review sheet' : 'Expand review sheet'" :aria-expanded="expanded"></button>
    <form :data-write="v.comment ? 'comment' : 'review'">
      <header class="composer-header"><button class="secondary" type="button" data-detail="cancelCompose" data-value="">Cancel</button><h3>{{ v.heading }}</h3>
        <button type="submit" name="event" :value="v.decision" :disabled="v.decision !== 'APPROVE' && !text.trim() && !v.lines.length">{{ v.submit }}</button></header>
      <textarea name="body" :aria-label="v.heading" :placeholder="v.prompt" :required="v.comment" autofocus :value="text" @input="text = $event.target.value"></textarea>
      <section v-if="v.lines.length" class="phone-review-queue"><strong>{{ v.lines.length }} line {{ v.lines.length === 1 ? "comment" : "comments" }} will be posted with this review</strong>
        <ul class="queue"><li v-for="(item, i) in v.lines" :key="i"><div><code>{{ item.path }}:{{ item.label }}</code>
          <div class="markdown" v-html="markdown(item.body)"></div></div><ReviewButton title="Remove queued comment" action="removeLine" glyph="trash" kind="negative" :value="String(i)" hidden-title /></li></ul></section>
    </form>
    <p class="composer-message" role="status" :hidden="!state.message">{{ state.message }}</p>
  </dialog>
  <section v-else-if="v.comment" class="review-composer" aria-label="Comment">
    <div class="composer-header"><h3>Comment</h3><button class="secondary" type="button" data-detail="cancelCompose" data-value="">Cancel</button></div>
    <form data-write="comment">
      <label><span class="sr-only">Comment</span><textarea name="body" placeholder="Write a comment…" required :value="text"></textarea></label>
      <div class="activity-actions"><button class="primary" name="event" value="COMMENT">Comment</button></div>
    </form>
    <p class="composer-message" role="status" :hidden="!state.message">{{ state.message }}</p>
  </section>
  <section v-else class="review-composer desktop-review-composer" aria-label="Submit review">
    <div class="composer-header"><h3>Review</h3><span class="composer-ref">{{ v.repo }}#{{ v.number }}</span>
      <label class="composer-preview">Preview<input v-model="previewing" type="checkbox" :switch="nativeSwitch" data-detail-input="preview" role="switch"></label></div>
    <form data-write="review">
      <div class="composer-editor"><textarea name="body" aria-label="Review summary" placeholder="Add a review summary…" :hidden="previewing" :value="text" @input="text = $event.target.value"></textarea>
        <div class="markdown composer-preview-body" :hidden="!previewing" v-html="previewing ? preview() : ''"></div></div>
      <ul v-if="v.lines.length" class="queue"><li v-for="(item, i) in v.lines" :key="i"><span>{{ item.path }}:{{ item.label }} · {{ item.body }}</span><button class="secondary" type="button" data-detail="removeLine" :data-value="String(i)">Remove</button></li></ul>
      <p class="composer-message" role="status" :hidden="!state.message">{{ state.message }}</p>
      <div class="composer-footer"><small>{{ v.shortcut }} to submit</small>
        <button class="secondary" type="button" data-detail="cancelCompose" data-value="">Cancel</button>
        <button type="submit" :class="v.decision === 'COMMENT' ? 'primary' : 'secondary'" name="event" value="COMMENT">Comment</button>
        <template v-if="v.canReact">
          <button type="submit" :class="v.decision === 'REQUEST_CHANGES' ? 'primary' : 'secondary'" name="event" value="REQUEST_CHANGES" :disabled="!v.open">Request changes</button>
          <button type="submit" :class="v.decision === 'APPROVE' ? 'primary' : 'secondary'" name="event" value="APPROVE" :disabled="!v.open">Approve</button>
        </template>
      </div>
    </form>
  </section>
</template>
