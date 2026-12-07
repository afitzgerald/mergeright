<script setup>
import { computed } from "vue";
import { store } from "../store.js";
import { desktop } from "../platform.js";
import { icon } from "../icons.js";
import { savedFilterIcon } from "../saved-filters.js";
import { accountBudget } from "../account-budget.js";
import { avatar, hostname, numberBadge } from "../inbox-format.js";

const bucketIcons = { needsMyReview: "eye", mine: "person", watching: "binoculars", following: "buildings", drafts: "pencil" };
const filters = computed(() => (store.snapshot?.filters ?? []).filter((filter) => !filter.hidden));
const accounts = computed(() => (store.snapshot?.accountRows ?? []).map((account) => {
  const limit = account.rateLimit;
  const budget = desktop ? accountBudget(limit) : undefined;
  return { ...account, host: hostname(account.host), limit, lowBudget: budget && budget.fraction < 0.25 ? budget : undefined };
}));
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar-content">
      <section class="sidebar-group">
        <h2>Inbox</h2>
        <nav id="buckets" aria-label="Inbox">
          <button v-for="item in store.snapshot?.buckets" :key="item.id" class="nav-button"
            :class="{ 'review-count': item.id === 'needsMyReview' }" :title="item.title" :data-bucket="item.id"
            :aria-current="item.id === store.bucket ? 'page' : 'false'">
            <span class="glyph" v-html="icon(bucketIcons[item.id])"></span>
            <span class="nav-label">{{ item.title }}</span>
            <span class="count" :title="`${item.shown} of ${item.total}`">{{ numberBadge(item) }}</span>
            <span class="count compact-count" :title="`${item.shown} of ${item.total}`" aria-hidden="true">{{ item.shown || "" }}</span>
          </button>
        </nav>
      </section>
      <section class="sidebar-group" aria-label="Saved filters">
        <h2>Filters</h2>
        <div id="filters">
          <button v-for="filter in filters" :key="filter.id" type="button" class="nav-button" :title="filter.name"
            :data-filter="filter.id" :aria-pressed="String(filter.active)">
            <span class="glyph" v-html="savedFilterIcon(filter)"></span>
            <span class="nav-label">{{ filter.name }}</span>
          </button>
        </div>
        <button type="button" id="manage-filters" class="nav-button" data-action="savedFilters"
          title="Manage filters" aria-haspopup="dialog" :disabled="!store.snapshot">
          <span class="glyph" v-html="icon('gear')"></span><span class="nav-label">Manage filters</span>
        </button>
      </section>
      <section class="sidebar-group" id="accounts-group" :hidden="!accounts.length">
        <h2>Accounts</h2>
        <div id="account-rows">
          <div v-for="account in accounts" :key="`${account.host}/${account.login}`" class="account-row"
            :aria-disabled="account.enabled ? undefined : 'true'" :title="`${account.login} · ${account.host}`">
            <!-- avatar() returns trusted markup; display: contents keeps its span a direct grid child. -->
            <span style="display: contents" v-html="avatar(account.avatarUrl, account.displayName || account.login)"></span>
            <span class="account-name">{{ account.login }}<small>{{ account.host }}</small></span>
            <meter v-if="account.lowBudget" class="account-rate-limit" :class="{ 'is-low': account.lowBudget.fraction < 0.1 }"
              min="0" :max="account.limit.limit" :value="account.limit.remaining"
              :aria-label="`API budget for ${account.login}`"
              :title="`${account.limit.remaining} of ${account.limit.limit} API points left, resets ${account.lowBudget.reset}`"></meter>
          </div>
        </div>
      </section>
      <footer class="sidebar-footer">
        <button data-action="settings" class="nav-button" title="Settings" id="desktop-settings">
          <span class="glyph" v-html="icon('gear')"></span><span class="nav-label">Settings</span>
        </button>
        <button data-action="compactSidebar" class="tool-button" title="Toggle compact sidebar" aria-label="Toggle compact sidebar"
          id="compact-toggle" v-html="icon('sidebar')"></button>
      </footer>
    </div>
    <div class="pane-resize" data-pane-resize="sidebar" aria-label="Resize sidebar" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize · Double-click to reset"></div>
  </aside>
</template>
