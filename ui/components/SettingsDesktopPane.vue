<script setup>
import { computed, ref, watch } from "vue";
import {
  chromeLevels, codeSizeProgress, formatSync, helpLinks, macDiffFontSize, mergeOptions, notificationLabels, pollOptions,
} from "../settings-model.js";
import SettingsAccountRow from "./SettingsAccountRow.vue";
import SettingsAction from "./SettingsAction.vue";
import SettingsLink from "./SettingsLink.vue";
import SettingsGroup from "./SettingsGroup.vue";
import SettingsLinear from "./SettingsLinear.vue";
import SettingsPathRules from "./SettingsPathRules.vue";
import SettingsPicker from "./SettingsPicker.vue";
import SettingsStepper from "./SettingsStepper.vue";
import SettingsToggle from "./SettingsToggle.vue";
import SettingsTokenEditor from "./SettingsTokenEditor.vue";
import { systemSolid } from "../system-transparency.js";

const { ctx } = defineProps({ ctx: Object });
const state = computed(() => ctx.state);
const prefs = computed(() => ctx.state.preferences);
// The slider previews its size while it is dragged; the saved size lands on release.
const fontSize = ref(prefs.value.diffFontSize);
watch(() => prefs.value.diffFontSize, size => { fontSize.value = size; });
const sample = computed(() => `let sample = "the quick brown fox"  // ${fontSize.value} pt`);
const display = computed(() => ({ chromeLevel: ctx.chromeLevel }));
</script>

<template>
  <template v-if="ctx.pane === 'accounts'">
    <SettingsGroup title="Signed in">
      <SettingsAccountRow v-for="account in state.accounts" :key="account.id" :account="account" :state="state" desktop />
      <div v-if="!state.accounts.length" class="settings-row"><span class="settings-value">No accounts yet.</span></div>
    </SettingsGroup>
    <SettingsGroup><div class="settings-row"><SettingsAction command="addAccount">Add Account…</SettingsAction></div>
      <div v-if="state.oauthAvailable && state.accounts.length" class="settings-row"><p class="settings-small">Missing organization PRs after signing in with GitHub?
      <SettingsLink label="Manage MergeRight’s organization access" href="https://github.com/settings/applications" />
      and refresh your inbox.</p></div></SettingsGroup>
    <SettingsLinear :state="state" :replace="ctx.replaceLinear" desktop />
  </template>

  <template v-else-if="ctx.pane === 'sync'">
    <SettingsGroup title="Polling">
      <SettingsPicker title="While active" name="pollIntervalSeconds" :values="pollOptions([30, 60, 90, 180, 300])" :prefs="prefs" />
      <SettingsPicker title="While idle" name="idlePollIntervalSeconds" :values="pollOptions([300, 600, 900, 1800])" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup>
      <div class="settings-row"><div class="settings-control"><span>Last sync</span><span class="settings-value">{{ formatSync(state.syncedAt, true) }}</span></div></div>
      <div v-if="state.syncError" class="settings-row"><span class="settings-destructive">{{ state.syncError }}</span></div>
    </SettingsGroup>
  </template>

  <template v-else-if="ctx.pane === 'triage'">
    <SettingsGroup title="Thresholds">
      <SettingsStepper title="Review overdue after" name="firstReviewOverdueHours" :prefs="prefs" :min="1" :max="72" :step="1" suffix=" hours" desktop />
      <SettingsStepper title="Overdue after" name="overdueHours" :prefs="prefs" :min="2" :max="240" :step="2" suffix=" hours" desktop />
    </SettingsGroup>
    <SettingsGroup title="Labels">
      <SettingsTokenEditor name="urgentLabels" title="Urgent" :prefs="prefs" tone="is-urgent" />
      <SettingsTokenEditor name="deprioritizedLabels" title="Deprioritized" :prefs="prefs" />
    </SettingsGroup>
  </template>

  <template v-else-if="ctx.pane === 'filters'">
    <SettingsGroup title="Hide">
      <SettingsToggle title="Pull requests opened by bots" name="hideBotAuthors" :prefs="prefs" />
      <SettingsToggle title="Drafts" name="hideDrafts" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup title="Muted">
      <SettingsTokenEditor name="mutedRepos" title="Repositories" :prefs="prefs" />
      <SettingsTokenEditor name="mutedAuthors" title="Authors" :prefs="prefs" />
      <SettingsTokenEditor name="mutedLabels" title="Labels" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup title="Watching">
      <SettingsTokenEditor name="watchedRepos" title="Repositories" :prefs="prefs" tone="is-watching" />
      <div class="settings-row"><span class="settings-small">Watched repositories appear in the Watching bucket even when you are neither the author nor a reviewer.</span></div>
    </SettingsGroup>
    <SettingsGroup title="Following">
      <SettingsTokenEditor name="followedRepos" title="Repositories" :prefs="prefs" tone="is-following" />
      <div class="settings-row"><span class="settings-small">Every open pull request here that you are not involved in appears in the Following bucket. Use owner/* for a whole organization.</span></div>
    </SettingsGroup>
  </template>

  <SettingsPathRules v-else-if="ctx.pane === 'paths'" :ctx="ctx" />

  <template v-else-if="ctx.pane === 'notifications'">
    <SettingsGroup v-if="state.notificationStatus === 'denied'">
      <div class="settings-row"><div class="settings-control"><span class="settings-destructive">Notifications are turned off for MergeRight.</span>
        <SettingsAction command="notificationSettings">Open System Settings</SettingsAction></div></div>
    </SettingsGroup>
    <SettingsGroup title="Notify me when">
      <SettingsToggle v-for="[key, title] in notificationLabels" :key="key" :title="title" :name="key" :prefs="prefs" />
    </SettingsGroup>
  </template>

  <template v-else-if="ctx.pane === 'diff'">
    <SettingsGroup title="Layout">
      <div class="settings-row"><div class="settings-control"><span>Layout</span>
        <span class="settings-segments">
          <button v-for="[key, text] in [['unified', 'Unified'], ['split', 'Split']]" :key="key" type="button" data-settings="layout" :data-value="key" :aria-pressed="String(prefs.diffLayout === key)">{{ text }}</button>
        </span></div></div>
      <SettingsToggle title="Wrap long lines" name="wrapLongLines" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup title="Text">
      <div class="settings-row"><div class="settings-code-size"><label class="settings-control"><span>Font size</span>
        <span class="settings-code-scale"><span aria-hidden="true">{{ macDiffFontSize.min }}</span>
          <input type="range" :min="macDiffFontSize.min" :max="macDiffFontSize.max" step="1" :value="fontSize"
            data-preference="diffFontSize" :style="`--settings-range-progress:${codeSizeProgress(fontSize)}%`" @input="fontSize = $event.target.valueAsNumber">
          <span aria-hidden="true">{{ macDiffFontSize.max }}</span></span></label>
        <code :style="`font-size:${fontSize}px`">{{ sample }}</code></div></div>
      <SettingsToggle title="Syntax highlighting" name="syntaxHighlightingEnabled" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup title="Contents">
      <SettingsToggle title="Show whitespace-only changes" name="showWhitespaceChanges" :prefs="prefs" />
      <SettingsToggle title="Hide test files by default" name="hideTestFiles" :prefs="prefs" />
    </SettingsGroup>
  </template>

  <template v-else>
    <SettingsGroup title="Appearance" :footer="systemSolid ? 'Transparency is solid while the system reduces transparency.' : ''">
      <SettingsPicker title="Appearance" name="appearance" :values="[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]" :prefs="prefs" />
      <SettingsPicker title="Transparency" name="chromeLevel" attribute="data-chrome-level" :values="chromeLevels" :prefs="display" />
    </SettingsGroup>
    <SettingsGroup title="Sidebar">
      <SettingsPicker title="Sidebar" name="compactSidebar" :values="[[true, 'Icons'], [false, 'Full list']]" :prefs="prefs" />
      <SettingsToggle title="Show the full list on hover" name="sidebarShelf" :prefs="prefs" :disabled="!prefs.compactSidebar" />
      <SettingsPicker title="Hover delay" name="shelfDelayMs" :values="[[0, 'None'], [150, '150 ms'], [300, '300 ms'], [600, '600 ms']]"
        :prefs="prefs" :disabled="!prefs.compactSidebar || !prefs.sidebarShelf" />
    </SettingsGroup>
    <template v-if="ctx.mac">
      <SettingsGroup title="Menu bar">
        <SettingsToggle title="Show menu bar item" name="showMenuBarExtra" :prefs="prefs" />
        <SettingsToggle title="Show waiting count" name="menuBarShowsCount" :prefs="prefs" :disabled="!prefs.showMenuBarExtra" />
      </SettingsGroup>
      <SettingsGroup title="Startup"><SettingsToggle title="Launch at login" name="launchAtLogin" :prefs="prefs" /></SettingsGroup>
    </template>
    <SettingsGroup title="Pull requests">
      <SettingsPicker title="Open on" name="firstDetailTab" :prefs="prefs"
        :values="[['conversation', 'Conversation'], ['ticket', 'Linear'], ['files', 'Files'], ['checks', 'Checks']]" />
    </SettingsGroup>
    <SettingsGroup title="Merging">
      <SettingsPicker title="Default method" name="defaultMergeMethod" :values="mergeOptions" :prefs="prefs" />
      <SettingsToggle title="Ask before merging" name="confirmBeforeMerge" :prefs="prefs" />
    </SettingsGroup>
    <SettingsGroup title="Reviews">
      <SettingsToggle title="Re-request stale reviews on my pull requests" name="reRequestStaleReviews" :prefs="prefs" />
    </SettingsGroup>
    <!-- The Mac has these in its Help menu. -->
    <SettingsGroup v-if="!ctx.mac" title="Help">
      <div class="settings-row"><SettingsLink label="Documentation" :href="helpLinks.documentation" /></div>
      <div class="settings-row"><SettingsLink label="Report a problem" :href="helpLinks.reportProblem" /></div>
    </SettingsGroup>
  </template>
</template>
