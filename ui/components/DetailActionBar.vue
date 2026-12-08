<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { actionBarView } from "../detail-model-merge.js";

// Approve, review, merge and the More menu. Every button carries data-detail; the clicks are
// delegated on #detail, and Merge, Close, Update branch and Merge when ready ask for confirmation
// there before running their commands.
defineOptions({ inheritAttrs: false });
const props = defineProps({ state: { type: Object, required: true } });
const view = computed(() => actionBarView(props.state));
</script>

<template>
  <div v-if="view?.finished" class="review-actions desktop-actions"><div class="review-actions-row">
    <ReviewButton v-bind="view.merge" /><small class="merge-reason">{{ view.blocker }}</small>
  </div></div>
  <div v-else-if="view" :class="['review-actions', view.mobile ? 'phone-actions' : 'desktop-actions']">
    <p v-if="view.progress" class="muted merge-progress" role="status">{{ view.progress }}</p>
    <ReviewButton v-if="view.mobile && view.queueAction" v-bind="view.queueAction" />
    <div class="review-actions-row">
      <span v-if="view.rerequested" class="review-rerequested" title="Your re-review was requested" role="img" aria-label="Your re-review was requested"><Raw :html="icon('refresh', '', 'arrow.clockwise.circle.fill')" /></span>
      <ReviewButton v-if="view.mobile" v-bind="view.main" />
      <ReviewButton v-else-if="view.approve" v-bind="view.approve" />
      <ReviewButton v-if="view.secondaryApprove" v-bind="view.secondaryApprove" />
      <ReviewButton v-if="view.requestChanges" v-bind="view.requestChanges" />
      <template v-if="!view.mobile">
        <ReviewButton v-bind="view.main" /><span class="action-divider"></span><ReviewButton v-bind="view.merge" />
        <details v-if="view.choices" class="review-more merge-methods" :aria-label="view.choices.title">
          <summary aria-label="Merge methods"><Raw :html="icon('down')" /></summary>
          <div class="review-menu"><ReviewButton v-for="item in view.choices.items" :key="item.value" v-bind="item" /></div>
        </details>
        <ReviewButton v-if="view.stackLink" v-bind="view.stackLink" />
        <small v-if="view.reason" class="merge-reason">{{ view.reason }}</small>
      </template>
      <ReviewButton v-if="view.updateBranch" v-bind="view.updateBranch" />
      <details class="review-more pr-action-menu"><summary aria-label="More actions" title="More actions"><Raw :html="icon('more')" /></summary>
        <div class="review-menu phone-menu-surface">
          <template v-for="(item, index) in view.menu" :key="index">
            <hr v-if="item === 'hr'">
            <details v-else-if="item.methods" class="review-more merge-methods phone-menu-surface" :aria-label="item.methods.title">
              <summary :aria-label="item.methods.title"><Raw :html="icon(item.methods.summary.glyph, '', item.methods.summary.symbol)" /><span>{{ item.methods.summary.text }}</span><Raw :html="icon('chevron', 'merge-submenu-chevron')" /></summary>
              <div class="phone-merge-methods"><p v-if="item.methods.reason">{{ item.methods.reason }}</p><ReviewButton v-for="method in item.methods.items" :key="method.value" v-bind="method" /></div>
            </details>
            <ReviewButton v-else v-bind="item" />
          </template>
        </div>
      </details>
      <ReviewButton v-if="!view.mobile && view.queueAction" v-bind="view.queueAction" />
    </div>
  </div>
</template>
