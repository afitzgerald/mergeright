<script setup>
import { computed } from "vue";
import { store } from "../store.js";
import { desktop } from "../platform.js";
import { icon } from "../icons.js";
import { savedFilterIcon } from "../saved-filters.js";
import { accountBudget } from "../account-budget.js";
import { avatar, bucketIcons, hostname, numberBadge } from "../inbox-format.js";

const filters = computed(() => (store.snapshot?.filters ?? []).filter((filter) => !filter.hidden));
const accounts = computed(() => (store.snapshot?.accountRows ?? []).map((account) => {
  const limit = account.rateLimit;
  const budget = desktop ? accountBudget(limit) : undefined;
  return { ...account, host: hostname(account.host), limit, budget };
}));
</script>

<template>
  <aside class="sidebar chrome-sidebar" :data-compact="desktop && store.snapshot?.compactSidebar ? '' : undefined">
    <div class="sidebar-content">
      <section class="sidebar-group">
        <h2 class="chrome-sidebar-heading">Inbox</h2>
        <nav id="buckets" aria-label="Inbox">
          <button v-for="item in store.snapshot?.buckets" :key="item.id" class="chrome-sidebar-item"
            :class="{ 'review-count': item.id === 'needsMyReview' }" :title="item.title" :data-bucket="item.id"
            :aria-current="item.id === store.bucket ? 'page' : 'false'">
            <span class="glyph" v-html="icon(bucketIcons[item.id])"></span>
            <span class="chrome-sidebar-label">{{ item.title }}</span>
            <span class="chrome-sidebar-count chrome-sidebar-full" :title="`${item.shown} of ${item.total}`">{{ numberBadge(item) }}</span>
            <span class="chrome-sidebar-count compact-count" :title="`${item.shown} of ${item.total}`" aria-hidden="true">{{ item.shown || "" }}</span>
          </button>
        </nav>
      </section>
      <section class="sidebar-group" aria-label="Saved filters">
        <h2 class="chrome-sidebar-heading">Filters</h2>
        <div id="filters">
          <button v-for="filter in filters" :key="filter.id" type="button" class="chrome-sidebar-item" :title="filter.name"
            :data-filter="filter.id" :aria-pressed="String(filter.active)">
            <span class="glyph" v-html="savedFilterIcon(filter)"></span>
            <span class="chrome-sidebar-label">{{ filter.name }}</span>
          </button>
        </div>
        <button type="button" id="manage-filters" class="chrome-sidebar-item" data-action="savedFilters"
          title="Manage filters" aria-haspopup="dialog" :disabled="!store.snapshot">
          <span class="glyph" v-html="icon('gear')"></span><span class="chrome-sidebar-label">Manage filters</span>
        </button>
      </section>
      <section class="sidebar-group" id="accounts-group" :hidden="!accounts.length">
        <h2 class="chrome-sidebar-heading">Accounts</h2>
        <div id="account-rows">
          <div v-for="account in accounts" :key="`${account.host}/${account.login}`" class="account-row"
            :aria-disabled="account.enabled ? undefined : 'true'" :title="`${account.login} · ${account.host}`">
            <!-- avatar() returns trusted markup; display: contents keeps its span a direct grid child. -->
            <span style="display: contents" v-html="avatar(account.avatarUrl, account.displayName || account.login)"></span>
            <span class="account-name chrome-sidebar-full">{{ account.login }}<small>{{ account.host }}</small></span>
            <meter v-if="account.budget" class="account-rate-limit"
              :class="{ 'is-warning': account.budget.fraction < 0.25, 'is-low': account.budget.fraction < 0.1 }"
              min="0" :max="account.limit.limit" :value="account.limit.remaining" :optimum="account.limit.limit"
              :low="account.limit.limit * 0.1" :high="account.limit.limit * 0.25"
              :aria-label="`API budget for ${account.login}`"
              :title="`${account.limit.remaining} of ${account.limit.limit} API points left, resets ${account.budget.reset}`"></meter>
          </div>
        </div>
      </section>
      <footer class="sidebar-footer">
        <button data-action="settings" class="chrome-sidebar-item" title="Settings" id="desktop-settings">
          <span class="glyph" v-html="icon('gear')"></span><span class="chrome-sidebar-label">Settings</span>
        </button>
        <button data-action="compactSidebar" class="tool-button" title="Toggle compact sidebar" aria-label="Toggle compact sidebar"
          id="compact-toggle" v-html="icon('sidebar')"></button>
      </footer>
    </div>
    <div class="pane-resize" data-pane-resize="sidebar" aria-label="Resize sidebar" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize · Double-click to reset"></div>
  </aside>
</template>
