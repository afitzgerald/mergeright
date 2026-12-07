<script setup>
import { computed, onBeforeUpdate, onMounted, onUpdated, ref, watch } from "vue";
import InboxRow from "./InboxRow.vue";
import { Raw } from "./Raw.js";
import { store } from "../store.js";
import { desktop } from "../platform.js";
import { icon, tierIcon } from "../icons.js";
import { tierTone } from "../inbox-format.js";

const bucketIcons = { needsMyReview: "eye", mine: "person", watching: "binoculars", following: "buildings", drafts: "pencil" };
const tierIcons = ["merge", "warning", "cross", "refresh", "bubble", "personPlus", "overdue", "clock", "eye", "more"];
const emptyTitles = {
  needsMyReview: ["Nothing waiting on you.", "Every review request has been answered. Enjoy it."],
  mine: ["No open pull requests.", "Pull requests you author land here as soon as they are opened."],
  drafts: ["No drafts.", "Drafts stay here, out of the queues, until you mark one ready for review."],
  watching: ["Nothing on the watch list.", "Add repositories to the watch list in Settings to follow them here."],
  following: ["Nothing new in the repositories you follow.", "Add a repository or owner/* under Following in Settings."],
};

const rowsEl = ref();
const snapshot = computed(() => store.snapshot);
const query = computed(() => store.query.trim());
const sections = computed(() => snapshot.value?.sections[store.bucket] ?? []);
const total = computed(() => {
  const group = snapshot.value?.buckets.find(item => item.id === store.bucket);
  return (desktop ? group?.total : group?.scopedTotal) ?? 0;
});
const visibleCount = computed(() => sections.value.reduce((sum, section) => sum + section.rows.length, 0));

const limitNotice = computed(() => {
  const s = snapshot.value;
  if (!s) return "";
  const review = store.bucket === "needsMyReview";
  const omitted = review ? s.reviewOmitted : store.bucket === "mine" ? s.authoredOmitted : 0;
  const count = omitted ? `About ${omitted} more search result${omitted === 1 ? "" : "s"} on GitHub.` : "";
  const team = review && s.teamSearchLimited ? "Some team review requests may be missing." : "";
  return count || team ? ["Inbox results limited.", count, team].filter(Boolean).join(" ") : "";
});
// Desktop shows these in the banners strip; the phone shows them at the top of the list.
const offlineNotice = computed(() => {
  const s = snapshot.value;
  if (!s?.offline) return "";
  const time = Number.isFinite(s.syncedAt)
    ? new Date(s.syncedAt * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
  return time ? `Offline — showing data from ${time}. Sync is paused.` : "Offline — sync is paused and no data has been fetched yet.";
});
const pendingNotices = computed(() => [...new Set(snapshot.value?.banner)]);
const hasNotices = computed(() => !desktop && Boolean(offlineNotice.value || limitNotice.value || pendingNotices.value.length));

const emptyKind = computed(() => {
  const s = snapshot.value;
  if (s.storageError) return "storage";
  if (!s.accounts) return "noAccount";
  if (!s.enabledAccounts) return "noEnabled";
  if (s.syncing && !s.syncedAt) return "loading";
  if (!desktop && store.query) return "phoneSearch";
  if (!desktop && store.ownerScope !== "all") return "phoneScope";
  if (store.query || store.ownerScope !== "all") return "filtered";
  return "bucket";
});
const emptyText = computed(() => limitNotice.value ? ["No results loaded.", ""] : emptyTitles[store.bucket] ?? emptyTitles.needsMyReview);
const emptyReason = computed(() => store.query.trim() ? `No pull request in this bucket matches “${store.query}”.`
  : "Nothing here in the selected organization scope.");

function sectionTone(section) {
  return section.id === "urgent" ? "pink" : section.id === "checksRunning" ? "orange" : tierTone(section.rows[0]);
}
function sectionIcon(section) {
  const special = section.id === "urgent" ? "flame" : section.id === "checksRunning" ? "clock" :
    section.rows.every(item => item.draft && item.tier === 9) ? "pencil" : "";
  return special ? icon(special) : tierIcon(section.rows[0].tier, tierIcons[section.rows[0].tier]);
}
const canApprove = row => store.rowActions?.canApprove(row) ?? false;

// List scroll. A re-render, or a placeholder flash while a sync runs, would otherwise
// leave the list back at the top; each bucket also remembers where it was left.
let listScroll = 0;
let restoreScroll;
const inboxScroll = new Map();
watch(() => store.bucket, (id, previous) => {
  inboxScroll.set(previous, rowsEl.value.scrollTop);
  restoreScroll = id;
}, { flush: "pre" });
onMounted(() => {
  rowsEl.value.addEventListener("scroll", () => {
    if (!rowsEl.value.querySelector(":scope > .placeholder")) listScroll = rowsEl.value.scrollTop;
  }, { passive: true });
});

// Rows that move between sections are remounted: keep keyboard focus on the same pull request.
let focusedPR;
onBeforeUpdate(() => { focusedPR = document.activeElement?.dataset.pr; });
onUpdated(() => {
  const el = rowsEl.value;
  if (focusedPR && !el.contains(document.activeElement)) {
    el.querySelector(`[data-pr="${CSS.escape(focusedPR)}"]`)?.focus({ preventScroll: true });
  }
  if (restoreScroll) {
    el.scrollTop = listScroll = inboxScroll.get(restoreScroll) ?? 0;
    restoreScroll = undefined;
  } else if (sections.value.length) {
    el.scrollTop = listScroll;
  }
  if (sections.value.length) store.rowActions?.refresh();
  else store.rowActions?.close();
});
</script>

<template>
  <div id="filter-notice" class="filter-notice" :hidden="!query">
    <template v-if="query"><span>Filtered by “{{ query }}”</span><span>{{ visibleCount }} of {{ total }}</span>
      <button data-action="clearSearch">Clear</button></template>
  </div>
  <div id="rows" ref="rowsEl" class="rows" aria-label="Ranked pull requests" tabindex="0"
    :data-inbox-tab="desktop ? undefined : store.bucket">
    <div v-if="!snapshot" class="placeholder">
      <template v-if="store.loadError">
        <h2>Could not load the inbox</h2><p>{{ store.loadError }}</p>
        <button class="primary" data-action="refresh">Retry</button>
      </template>
      <template v-else>Loading your inbox…</template>
    </div>
    <template v-else>
      <div v-if="hasNotices" class="inbox-notices" aria-live="polite">
        <p v-if="offlineNotice" class="banner"><Raw :html="icon('warning')" /> <span>{{ offlineNotice }}</span></p>
        <p v-if="limitNotice" class="banner banner-info"><Raw :html="icon('scope')" /> {{ limitNotice }}</p>
        <p v-for="notice in pendingNotices" :key="notice" class="banner"><Raw :html="icon('warning')" /> {{ notice }}</p>
      </div>
      <template v-if="sections.length">
        <section v-for="section in sections" :key="section.id" class="inbox-group" :aria-label="section.title">
          <h2 class="group-title"><span :class="`tier-icon tone-${sectionTone(section)}`"><Raw :html="sectionIcon(section)" /></span>{{ section.title }}</h2>
          <template v-for="row in section.rows" :key="row.id">
            <div v-if="!desktop" class="swipe-row" :data-swipe-row="row.id">
              <div v-if="canApprove(row)" class="swipe-actions leading" aria-hidden="true"><button type="button" data-row-action="approve" tabindex="-1"><span class="swipe-approve-icon"><Raw :html="icon('done', '', 'checkmark.seal.fill')" /></span><span>Approve</span></button></div>
              <div class="swipe-actions trailing" aria-hidden="true"><button type="button" data-row-action="browser" tabindex="-1"><Raw :html="icon('compass')" /><span>Open</span></button><button type="button" data-row-action="muteRepo" tabindex="-1"><Raw :html="icon('bell')" /><span>Mute repo</span></button></div>
              <InboxRow :row="row" />
            </div>
            <InboxRow v-else :row="row" />
          </template>
        </section>
      </template>
      <div v-else :class="['placeholder', { 'inbox-search-empty': emptyKind === 'phoneSearch' }]">
        <template v-if="emptyKind === 'storage'"><Raw :html="icon('warning')" /><h2>Inbox unavailable</h2><p>{{ snapshot.storageError }}</p></template>
        <template v-else-if="emptyKind === 'noAccount'"><Raw :html="icon('personPlus', '', 'person.crop.circle.badge.plus')" /><h2>No account yet</h2><p>MergeRight needs a GitHub account before it can show you anything.</p><button class="primary" data-action="onboarding">Add Account…</button></template>
        <template v-else-if="emptyKind === 'noEnabled'"><h2>No enabled accounts</h2><p>Enable an account in Settings to load your inbox.</p><button class="primary" data-action="settings">Open Settings</button></template>
        <template v-else-if="emptyKind === 'loading'"><h2>Loading</h2></template>
        <template v-else-if="emptyKind === 'phoneSearch'"><Raw :html="icon('search')" /><h2>No Results for “{{ store.query }}”</h2><p>Check the spelling or try a new search.</p>
          <button type="button" class="secondary search-help-link" data-action="searchSyntax" aria-haspopup="dialog">Search syntax</button></template>
        <template v-else-if="emptyKind === 'phoneScope'"><Raw :html="icon('scope')" /><h2>Nothing in this organization scope</h2><p>Choose All organizations to see everything.</p></template>
        <template v-else>
          <!-- The bucket's own empty state; when filtered, the subtitle names the filter. -->
          <Raw :html="icon(bucketIcons[store.bucket])" /><h2>{{ emptyText[0] }}</h2>
          <p v-if="emptyKind === 'filtered'">{{ emptyReason }}</p>
          <p v-else-if="emptyText[1]">{{ emptyText[1] }}</p>
          <button v-if="emptyKind === 'filtered' && store.query.trim()" type="button" class="secondary search-help-link" data-action="searchSyntax" aria-haspopup="dialog">Search syntax</button>
        </template>
      </div>
    </template>
  </div>
</template>
