<script setup>
import { getCurrentInstance, h, onMounted, onUpdated, ref } from "vue";
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import DetailActionBar from "./DetailActionBar.vue";
import DetailBanners from "./DetailBanners.vue";
import DetailChecks from "./DetailChecks.vue";
import DetailCommentForm from "./DetailCommentForm.vue";
import DetailConversation from "./DetailConversation.vue";
import DetailDiff from "./DetailDiff.vue";
import DetailDiffFind from "./DetailDiffFind.vue";
import DetailDiffMenu from "./DetailDiffMenu.vue";
import DetailFileList from "./DetailFileList.vue";
import DetailFiles from "./DetailFiles.vue";
import DetailFileStepper from "./DetailFileStepper.vue";
import DetailHeader from "./DetailHeader.vue";
import DetailLoadStatus from "./DetailLoadStatus.vue";
import DetailMergeConfirmation from "./DetailMergeConfirmation.vue";
import DetailOutdated from "./DetailOutdated.vue";
import DetailOutdatedSheet from "./DetailOutdatedSheet.vue";
import DetailPhoneNavigation from "./DetailPhoneNavigation.vue";
import DetailPhoneOverview from "./DetailPhoneOverview.vue";
import DetailReviewComposer from "./DetailReviewComposer.vue";
import DetailReviewers from "./DetailReviewers.vue";
import DetailStack from "./DetailStack.vue";
import DetailTabs from "./DetailTabs.vue";
import DetailTicket from "./DetailTicket.vue";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { detailStore } from "../detail-store.js";
import { paneLayout } from "../detail-model-layout.js";
import { mountGap, mountSlots } from "../diff-mount.js";

// Owns #detail and draws the open pull request's sections from the detail state: paneLayout()
// says which, in what wrappers. detail.js loads the data and runs the commands; clicks stay
// delegated on #detail through data-detail. After each patch, `afterPaint` lets detail.js do
// the work that needs the new DOM (reading zoom, attaching the hunkwork diff stream, scroll).
const state = detailStore;
const empty = computed(() => state.empty);
const L = computed(() => paneLayout(state));
const diff = ref();
// The diff stream's interactive items (notes under rows, context gaps) mount Vue into their nodes
// with this pane's app context.
const { appContext } = getCurrentInstance();
state.mountDiff = {
  slots: (node, slots) => mountSlots(node, slots, state, appContext),
  gap: (node, gap) => mountGap(node, gap, appContext),
};

// The reading column wraps only the conversation and the ticket (zoomable); other tabs sit bare.
const Reading = (props, { slots }) => props.on ? h("div", { class: "reading-content" }, slots.default?.()) : slots.default?.();
Reading.props = ["on"];

const painted = () => state.afterPaint({ diff: diff.value?.scroll });
onMounted(painted);
onUpdated(painted);
</script>

<template>
  <section id="detail" :class="['detail', { 'has-selection': L.selected, 'files-view': L.selected && state.tab === 'files', 'diff-view': L.selected && state.path && state.tab === 'files' }]" aria-label="Pull request details">
    <div class="empty-detail" id="unselected-detail">
      <span v-if="empty.ready" class="empty-icon"><Raw :html="icon(empty.noAccount ? 'personPlus' : 'sidebar', '', empty.noAccount ? 'person.crop.circle.badge.plus' : 'sidebar.right')" /></span>
      <h2>{{ empty.noAccount ? "No account yet" : "No pull request selected" }}</h2>
      <p>{{ empty.noAccount ? "Add a GitHub account to start pulling in pull requests." : "Pick one in the middle column, or refresh to fetch the latest." }}</p>
    </div>
    <template v-if="L.selected">
      <DetailPhoneNavigation v-if="L.mobile" :state="state" />
      <template v-else>
        <ReviewButton v-if="L.focusStrip" :title="L.focusStrip.title" action="focusFold" :glyph="L.focusStrip.folded ? 'down' : 'chevron'" kind="focus-strip" />
        <template v-if="L.chrome">
          <DetailHeader :state="state" /><DetailBanners :state="state" /><DetailActionBar :state="state" />
          <DetailReviewComposer v-if="L.inlineComposer" :key="state.composer" :state="state" />
          <DetailTabs :state="state" />
        </template>
      </template>
      <div v-if="L.commitBanner" class="phone-commit-banner"><Raw :html="icon('merge', '', 'arrow.triangle.branch')" />
        <span>Commit {{ L.commitBanner }} only · comment on all commits</span></div>
      <template v-if="L.phoneDiff"><DetailDiffFind :state="state" phone /><DetailOutdated :state="state" /><DetailDiffMenu :state="state" /></template>
      <p class="review-message" role="status" :hidden="!state.message || !L.messageHere">{{ state.message }}</p>
      <div :class="['review-content', { 'phone-destination': L.destination }]" :aria-busy="String(L.loading)">
        <p v-if="L.error" class="error">{{ L.error }} <button class="secondary" type="button" data-detail="reload" data-value="">Retry</button></p>
        <Reading :on="Boolean(L.readingKey)">
          <template v-if="L.overview"><DetailHeader :state="state" phone /><DetailBanners :state="state" /><DetailPhoneOverview :state="state" /></template>
          <KeepAlive :max="1"><DetailTicket v-if="L.panel === 'ticket'" :key="state.selected" :state="state" /></KeepAlive>
          <template v-if="L.panel === 'files'">
            <p v-if="L.files.comparing" class="muted detail-loading" role="status">Loading changes since your last review…</p>
            <template v-else>
              <DetailFiles :state="state" />
              <div :class="['files-layout', { 'file-selected': L.files.chosen, 'continuous-files': L.files.chosen }]">
                <DetailFileList :state="state" />
                <div v-if="L.files.divider" class="pane-resize file-list-divider" data-pane-resize="files" role="separator" aria-label="File list width" aria-orientation="vertical" aria-controls="mac-files-pane" tabindex="0"></div>
                <DetailDiff v-if="L.files.chosen" ref="diff" :state="state" />
                <p v-else-if="L.files.hint" class="muted file-hint">Select a file to see its diff.</p>
              </div>
            </template>
          </template>
          <template v-else-if="L.panel === 'checks'">
            <p class="muted check-provenance">CI on the pull request head. GitHub may check a separate test merge revision.</p>
            <div data-check-panel><DetailChecks :state="state" /></div>
          </template>
          <DetailReviewers v-else-if="L.panel === 'reviewers'" :state="state" />
          <DetailStack v-else-if="L.panel === 'stack'" :state="state" />
          <DetailConversation v-else-if="L.panel === 'conversation'" :state="state" />
        </Reading>
        <DetailLoadStatus v-if="L.status" :state="state" />
      </div>
      <DetailActionBar v-if="L.footerActions" :state="state" />
      <DetailFileStepper v-if="L.stepper" :state="state" />
      <DetailCommentForm v-if="L.commentForm" :state="state" />
      <DetailMergeConfirmation v-if="L.sheet === 'merge'" :state="state" />
      <DetailReviewComposer v-else-if="L.sheet === 'review'" :key="state.composer" :state="state" />
      <DetailOutdatedSheet v-if="L.outdatedSheet" :state="state" />
    </template>
  </section>
</template>
