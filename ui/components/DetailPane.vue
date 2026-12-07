<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { detailStore } from "../detail-store.js";

// Owns #detail. detail.js (the legacy imperative renderer) paints the sections not yet converted
// into `.detail-legacy`; it classes #detail (has-selection, files-view, diff-view) itself, so the
// root keeps a static class. Converted sections mount into [data-island] placeholders it leaves.
const empty = computed(() => detailStore.empty);
</script>

<template>
  <section id="detail" class="detail" aria-label="Pull request details">
    <div class="empty-detail" id="unselected-detail">
      <span v-if="empty.ready" class="empty-icon"><Raw :html="icon(empty.noAccount ? 'personPlus' : 'sidebar', '', empty.noAccount ? 'person.crop.circle.badge.plus' : 'sidebar.right')" /></span>
      <h2>{{ empty.noAccount ? "No account yet" : "No pull request selected" }}</h2>
      <p>{{ empty.noAccount ? "Add a GitHub account to start pulling in pull requests." : "Pick one in the middle column, or refresh to fetch the latest." }}</p>
    </div>
    <div class="detail-legacy"></div>
  </section>
</template>
