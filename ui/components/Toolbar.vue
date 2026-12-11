<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, useTemplateRef } from "vue";
import { store } from "../store.js";
import { desktop } from "../platform.js";
import { icon } from "../icons.js";
import { relativeTime } from "../inbox-format.js";
import { loadControls } from "../controls.js";
import { searchStates, syntaxReference } from "../inbox-search.js";

const ToolbarRefresh = defineAsyncComponent(() => loadControls().then(controls => controls.ToolbarRefresh));
const scopeControl = useTemplateRef("scopeControl");
const scopeHide = useTemplateRef("scopeHide");

const snapshot = computed(() => store.snapshot);
const title = computed(() => snapshot.value
  ? snapshot.value.buckets.find(item => item.id === store.bucket)?.title ?? "Pull requests"
  : "Needs my review");
const focusLabel = computed(() => store.focusMode ? "Show pull request list" : "Focus on pull request");

const accountRows = computed(() => snapshot.value?.accountRows ?? []);
const owners = computed(() => snapshot.value?.owners ?? []);
const personal = owner => accountRows.value.some(account => account.login.toLowerCase() === owner.toLowerCase());
const organization = owner => personal(owner) ? `Personal (${owner})` : owner;
const scopeOwner = computed(() => store.ownerScope.split(":").slice(1).join(":"));
const scopeTitle = computed(() => store.ownerScope === "all" ? "All orgs" : store.ownerScope.startsWith("hide:")
  ? `Not ${personal(scopeOwner.value) ? "personal" : scopeOwner.value}` : personal(scopeOwner.value) ? "Personal" : scopeOwner.value);
const scopeIcon = computed(() => desktop || store.ownerScope === "all"
  ? icon("scope") : icon("scope", "", "line.3.horizontal.decrease.circle.fill"));
const scopeChoices = computed(() => [["all", "All organizations"], ...owners.value.map(owner => [`only:${owner}`, organization(owner)])]);
const hideChoices = computed(() => owners.value.map(owner => [`hide:${owner}`, organization(owner)]));

function closeScope(restoreFocus = false) {
  scopeHide.value.open = false;
  scopeControl.value.open = false;
  if (restoreFocus) scopeControl.value.firstElementChild.focus({ preventScroll: true });
}
function chooseScope(value) {
  closeScope(true);
  store.dispatch(`scope:${value}`);
}
function onDocumentClick(event) {
  if (!scopeControl.value?.open) return;
  if (event.target === scopeControl.value && !desktop) closeScope(true);
  else if (!scopeControl.value.contains(event.target)) closeScope();
}
function onScopeToggle() {
  if (!scopeControl.value.open) scopeHide.value.open = false;
}
function onScopeKeydown(event) {
  if (event.key !== "Escape" || !scopeControl.value.open) return;
  event.preventDefault();
  event.stopPropagation();
  if (scopeHide.value.open && scopeHide.value.contains(event.target)) {
    scopeHide.value.open = false;
    scopeHide.value.firstElementChild.focus({ preventScroll: true });
  } else {
    closeScope(true);
  }
}
onMounted(() => document.addEventListener("click", onDocumentClick));
onBeforeUnmount(() => document.removeEventListener("click", onDocumentClick));

const layouts = [["unified", "Unified diff"], ["split", "Split diff"]];

// app.js publishes { syncing, error } through store.sync.
const syncing = computed(() => store.sync.syncing);
const syncError = computed(() => store.sync.error);
const syncedAt = computed(() => snapshot.value?.syncedAt);
const syncTime = computed(() => (store.clock, syncedAt.value ? relativeTime(syncedAt.value) : "Never"));
const statusTitle = computed(() => snapshot.value
  ? syncError.value || (syncedAt.value ? new Date(syncedAt.value * 1000).toLocaleString() : "No sync has completed yet")
  : undefined);
const phoneSyncFailed = computed(() => !desktop && !syncing.value && Boolean(syncError.value));
const refreshProps = computed(() => ({
  id: "refresh",
  class: [desktop ? "tool-button" : "sync-status phone-refresh chrome-glass-button", { spinning: syncing.value }],
  title: desktop ? "Refresh" : statusTitle.value || "Refresh",
  "aria-label": "Refresh",
  "data-action": "refresh",
  disabled: syncing.value || Boolean(snapshot.value?.storageError),
  "aria-busy": syncing.value ? "true" : undefined,
  hidden: phoneSyncFailed.value || undefined,
}));
</script>

<template>
  <header class="app-toolbar" aria-label="Inbox controls" data-tauri-drag-region="deep">
    <div class="toolbar-actions">
      <span v-if="desktop" id="refresh-host" style="display: contents">
        <ToolbarRefresh v-bind="refreshProps" :icon="icon('refresh')" />
      </span>
      <button class="tool-button" data-action="focusMode" id="toggle-focus" :title="focusLabel" :aria-label="focusLabel"
        :disabled="snapshot ? !snapshot.selected && !store.focusMode : false"
        v-html="snapshot ? icon(store.focusMode ? 'contract' : 'expand') : ''"></button>
    </div>
    <h1 id="title" class="toolbar-title">{{ title }}</h1>
    <div class="toolbar-center">
      <div class="search toolbar-search" data-tauri-drag-region="false">
        <label for="search" id="search-icon" aria-hidden="true" v-html="icon('search')"></label>
        <input type="search" id="search" placeholder="Search PRs" aria-label="Search pull requests"
          autocomplete="off" autocapitalize="off" spellcheck="false"
          :value="store.query" @input="store.query = $event.target.value; store.dispatch('queryChanged')">
        <button v-if="!desktop" type="button" class="toolbar-search-clear" data-action="clearSearch" aria-label="Clear search"
          :hidden="!store.query" v-html="icon('close', '', 'xmark')"></button>
        <button type="button" id="search-syntax" class="tool-button search-syntax-button" data-action="searchSyntax"
          title="Search syntax" aria-label="Search syntax" aria-haspopup="dialog" v-html="icon('question')"></button>
        <ul id="search-suggestions" class="search-suggestions" role="listbox" aria-label="Search suggestions" hidden></ul>
      </div>
      <button type="button" id="phone-saved-filters" class="phone-saved-filters chrome-glass-button" data-action="savedFilters"
        title="Saved filters" aria-label="Saved filters" aria-haspopup="dialog" :disabled="!snapshot" v-html="icon('bookmark')"></button>
      <details ref="scopeControl" class="org-picker" :class="{ scoped: store.ownerScope !== 'all' }" id="scope-control"
        data-tauri-drag-region="false" :hidden="snapshot ? !owners.length : false"
        @toggle="onScopeToggle" @keydown="onScopeKeydown">
        <summary :class="{ 'chrome-glass-button': !desktop }"><span id="scope-icon" aria-hidden="true" v-html="scopeIcon"></span><span id="scope-title">{{ scopeTitle }}</span></summary>
        <div class="org-options">
          <div class="org-options-main" role="group" aria-labelledby="org-filter-label">
            <p id="org-filter-label">Filter by organization</p>
            <div id="scope">
              <button v-for="[value, label] in scopeChoices" :key="value" type="button" :data-scope="value"
                :aria-pressed="value === store.ownerScope" @click="chooseScope(value)">
                <template v-if="desktop">{{ label }}</template>
                <template v-else><span v-if="value === store.ownerScope" style="display: contents" v-html="icon('check', 'org-check')"></span><span>{{ label }}</span></template>
              </button>
            </div>
          </div>
          <details id="scope-hide" ref="scopeHide" class="phone-menu-surface"><summary>Hide one</summary>
            <div id="scope-hidden-owners">
              <button v-for="[value, label] in hideChoices" :key="value" type="button" :data-scope="value"
                :aria-pressed="value === store.ownerScope" @click="chooseScope(value)">
                <template v-if="desktop">{{ label }}</template>
                <template v-else><span v-if="value === store.ownerScope" style="display: contents" v-html="icon('check', 'org-check')"></span><span>{{ label }}</span></template>
              </button>
            </div>
          </details>
        </div>
      </details>
    </div>
    <div class="toolbar-trailing">
      <div id="diff-layout" class="layout-picker" role="group" aria-label="Diff layout">
        <template v-if="snapshot">
          <button v-for="[layout, label] in layouts" :key="layout" class="tool-button" :data-layout="layout"
            :aria-pressed="(snapshot.diffLayout ?? 'unified') === layout" :aria-label="label" :title="label"
            v-html="icon(layout)"></button>
        </template>
      </div>
      <span v-if="!desktop" id="refresh-host" style="display: contents">
        <ToolbarRefresh v-bind="refreshProps">
          <template #icon>
            <span v-if="syncing" class="sync-spinner" aria-hidden="true"></span>
            <template v-else>{{ syncTime }}</template>
          </template>
        </ToolbarRefresh>
      </span>
      <span id="status" :class="['sync-status', { 'chrome-glass-button': !desktop }]" role="status" :title="statusTitle" :hidden="!desktop && !phoneSyncFailed">
        <template v-if="snapshot">
          <template v-if="desktop">
            <span v-if="!syncing" style="display: contents" v-html="icon('history')"></span>
            <span>{{ syncing ? "Updating…" : syncTime }}</span>
          </template>
          <button v-else-if="!syncing && syncError" type="button" class="sync-error" aria-label="Sync failed" data-action="showSyncError"
            v-html="icon('warning')"></button>
        </template>
      </span>
    </div>
  </header>
  <dialog id="search-syntax-dialog" class="search-syntax-dialog" aria-labelledby="search-syntax-title">
    <form method="dialog">
      <h2 id="search-syntax-title">Search syntax</h2>
      <button type="submit" class="secondary" autofocus>Done</button>
    </form>
    <section class="search-syntax-content">
      <p>Search the loaded inbox. Select an example to add it to your query.</p>
      <dl id="search-syntax-fields">
        <div v-for="[label, description, terms] in syntaxReference" :key="label">
          <dt>{{ label }}</dt>
          <dd>{{ description }}<div>
            <button v-for="term in terms" :key="term" type="button" class="search-example" :data-search-example="term"><code>{{ term }}</code></button>
          </div></dd>
        </div>
        <div>
          <dt>is:</dt>
          <dd><ul>
            <li v-for="[value, description] in searchStates" :key="value">
              <button type="button" class="search-example" :data-search-example="`is:${value}`"><code>is:{{ value }}</code></button>
              <span>{{ description }}</span>
            </li>
          </ul></dd>
        </div>
      </dl>
      <h3>Combine terms</h3>
      <p>Use quotes to keep a phrase together. Prefix any term with <code>-</code> to exclude it.</p>
      <p>Repeated positive values for one field match any of those values. Plain words, <code>is:</code> terms, and different fields must all match. Each exclusion applies.</p>
      <p>Either label, a release target branch, and no drafts</p>
      <button type="button" class="search-example" data-search-example="label:bug label:p1 base:release/* -is:draft">
        <code>label:bug label:p1 base:release/* -is:draft</code>
      </button>
    </section>
  </dialog>
</template>
