<script setup>
import { computed, watch } from "vue";
import { icon } from "../icons.js";
import { store } from "../store.js";

// A phone "moved to" notice shows in place of the engine toast until it
// expires, or until the engine toasts about a different pull request.
const toast = computed(() => {
  const notice = store.phoneMoveToast;
  const engine = store.snapshot?.toast;
  if (notice && !(engine && engine.id !== notice.previous)) return notice.expired ? undefined : notice;
  return engine;
});
watch(() => [store.snapshot?.toast, store.phoneMoveToast], ([engine, notice]) => {
  if (notice && engine && engine.id !== notice.previous) store.phoneMoveToast = undefined;
});

const glyph = computed(() => {
  const { text, action } = toast.value;
  return /cancel/i.test(text) ? icon("back", "", "arrow.uturn.backward")
    : /fail|couldn|can.t|error/i.test(text) ? icon("conflict", "", "exclamationmark.triangle.fill")
      : action?.match(/undo/i) ? icon("clock", "", "clock")
        : icon("check", "", "checkmark.circle.fill");
});
</script>

<template>
  <div id="toast" class="toast" role="status" :hidden="!toast">
    <template v-if="toast">
      <span class="toast-text"><span class="icon-host" v-html="glyph"></span><span>{{ toast.text }}</span></span>
      <button v-if="toast.action" data-action="toastAction" class="primary">{{ toast.action }}</button>
    </template>
  </div>
</template>
