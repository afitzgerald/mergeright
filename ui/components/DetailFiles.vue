<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import FileCommitSelect from "./FileCommitSelect.vue";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { commitPicker, filesNotice, hidesTestFiles, isTestFile, loadedScopeFiles, reviewScopeTitle, scopeBanner } from "../detail-model-files.js";

// The Files tab header: the review-comparison banner, the Mac commit picker and the file-cap
// notice. The list below is DetailFileList; the diff stays in detail.js.
const props = defineProps({ state: { type: Object, required: true } });
const banner = computed(() => scopeBanner(props.state));
const picker = computed(() => commitPicker(props.state));
const notice = computed(() => {
  const { state } = props;
  void state.paints;
  const files = loadedScopeFiles(state);
  return filesNotice(state, files.length, files.some(file => file.path === state.path));
});
const tests = computed(() => {
  void props.state.paints;
  return loadedScopeFiles(props.state).filter(file => isTestFile(file.path)).length;
});
const hidden = computed(() => hidesTestFiles(props.state));
</script>

<template>
  <div v-if="banner?.review" class="diff-file-cap"><span>{{ reviewScopeTitle }}</span> <button class="secondary" type="button" data-detail="fullDiff" data-value="">Show full diff</button></div>
  <p v-else-if="banner" class="diff-file-cap" role="status">{{ banner.notice }}</p>
  <label v-if="!state.mobile && picker.show" class="file-commit-picker"><Raw :html="icon('merge', '', 'arrow.triangle.branch')" /> <FileCommitSelect :picker="picker" /></label>
  <p v-if="notice" class="diff-file-cap"><Raw :html="icon('warning')" /> <span>{{ notice.error ? `Couldn’t refresh the file list. ${notice.text} ${notice.error}` : notice.text }}</span>
    <button v-if="notice.error" class="secondary" type="button" data-detail="reload" data-value="">Retry</button>
    <ReviewButton v-else title="Open in browser" action="browse" /></p>
  <div v-if="tests" class="file-test-filter">
    <span role="status">{{ tests }} test {{ tests === 1 ? "file" : "files" }}{{ hidden ? " hidden" : "" }}</span>
    <ReviewButton :title="hidden ? 'Show test files' : 'Hide test files'" :glyph="hidden ? 'eye' : 'eyeOff'" action="toggleTestFiles" hidden-title />
  </div>
</template>
