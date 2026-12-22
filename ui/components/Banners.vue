<script setup>
import { computed } from "vue";
import { desktop } from "../platform.js";
import { icon } from "../icons.js";
import { inboxNotices } from "../inbox-format.js";
import { store, visibleSyncError } from "../store.js";

const error = computed(() => visibleSyncError());
const syncing = computed(() => Boolean(store.snapshot?.syncing));
const notices = computed(() => inboxNotices(store.snapshot, store.bucket));
</script>

<template>
  <div id="banners" class="banners" aria-live="polite">
    <template v-if="desktop && store.snapshot">
      <p v-if="notices.sample" class="banner banner-info"><span class="icon-host" v-html="icon('info')"></span> <span>{{ notices.sample }}</span>
        <button class="secondary" data-action="leaveSampleData">Connect GitHub</button></p>
      <div v-if="error" class="banner banner-error">
        <span class="icon-host" v-html="icon('warning')"></span><span>{{ error }}</span>
        <button type="button" data-action="refresh" :disabled="syncing">Retry</button>
        <button type="button" aria-label="Dismiss" data-action="dismissSyncError"><span class="icon-host" v-html="icon('close')"></span></button>
      </div>
      <p v-if="notices.offline" class="banner"><span class="icon-host" v-html="icon('warning')"></span> <span>{{ notices.offline }}</span>
        <button class="secondary" data-action="refresh" :disabled="syncing">Try Again</button></p>
      <p v-if="notices.limit" class="banner banner-info"><span class="icon-host" v-html="icon('scope')"></span> {{ notices.limit }}</p>
      <p v-for="notice in notices.pending" :key="notice" class="banner"><span class="icon-host" v-html="icon('warning')"></span> <span>{{ notice }}</span>
        <button class="secondary" data-action="retryRateLimit" :disabled="syncing">Retry now</button></p>
    </template>
  </div>
</template>
