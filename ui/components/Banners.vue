<script setup>
import { computed } from "vue";
import { desktop } from "../platform.js";
import { icon } from "../icons.js";
import { store, visibleSyncError } from "../store.js";

const error = computed(() => visibleSyncError());
const syncing = computed(() => Boolean(store.snapshot?.syncing));
const pending = computed(() => [...new Set(store.snapshot?.banner)]);
const offline = computed(() => {
  if (!store.snapshot?.offline) return "";
  const { syncedAt } = store.snapshot;
  return Number.isFinite(syncedAt)
    ? `Offline — showing data from ${new Date(syncedAt * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. Sync is paused.`
    : "Offline — sync is paused and no data has been fetched yet.";
});
// Mirrors inboxLimitNotice() in app.js, which the phone list still uses.
const limit = computed(() => {
  const { snapshot, bucket } = store;
  const review = bucket === "needsMyReview";
  const omitted = review ? snapshot?.reviewOmitted : bucket === "mine" ? snapshot?.authoredOmitted : 0;
  const count = omitted ? `About ${omitted} more search result${omitted === 1 ? "" : "s"} on GitHub.` : "";
  const team = review && snapshot?.teamSearchLimited ? "Some team review requests may be missing." : "";
  return count || team ? ["Inbox results limited.", count, team].filter(Boolean).join(" ") : "";
});
</script>

<template>
  <div id="banners" class="banners" aria-live="polite">
    <template v-if="desktop && store.snapshot">
      <div v-if="error" class="banner banner-error">
        <span class="icon-host" v-html="icon('warning')"></span><span>{{ error }}</span>
        <button type="button" data-action="refresh" :disabled="syncing">Retry</button>
        <button type="button" aria-label="Dismiss" data-action="dismissSyncError"><span class="icon-host" v-html="icon('close')"></span></button>
      </div>
      <p v-if="offline" class="banner"><span class="icon-host" v-html="icon('warning')"></span> <span>{{ offline }}</span>
        <button class="secondary" data-action="refresh" :disabled="syncing">Try Again</button></p>
      <p v-if="limit" class="banner banner-info"><span class="icon-host" v-html="icon('scope')"></span> {{ limit }}</p>
      <p v-for="notice in pending" :key="notice" class="banner"><span class="icon-host" v-html="icon('warning')"></span> {{ notice }}</p>
    </template>
  </div>
</template>
