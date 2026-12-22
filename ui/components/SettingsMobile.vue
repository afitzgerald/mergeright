<script setup>
import { computed } from "vue";
import { icon } from "../icons.js";
import {
  android, chromeLevels, formatSync, helpLinks, mergeOptions, notificationLabels, phoneName, tokenLists,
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
import { systemSolid } from "../system-transparency.js";

const { ctx } = defineProps({ ctx: Object });
const state = computed(() => ctx.state);
const prefs = computed(() => ctx.state.preferences);
const display = computed(() => ({ chromeLevel: ctx.chromeLevel }));
const granted = computed(() => ["authorized", "provisional", "ephemeral"].includes(state.value.notificationStatus));
// The permission row shows only while permission is undetermined. Demo mode counts as granted.
const undetermined = computed(() => state.value.notificationStatus === "notDetermined" && !state.value.demo);
const permissionHidden = computed(() => !granted.value && state.value.notificationStatus !== "denied" && !undetermined.value);
const filterLists = ["mutedRepos", "mutedAuthors", "mutedLabels", "watchedRepos", "followedRepos"];
const triageLists = ["urgentLabels", "deprioritizedLabels"];
</script>

<template>
  <SettingsGroup title="Accounts">
    <SettingsAccountRow v-for="account in state.accounts" :key="account.id" :account="account" :state="state" />
    <div class="settings-row"><SettingsAction command="addAccount" kind="settings-text">Add or replace an account</SettingsAction></div>
    <div v-if="state.oauthAvailable && state.accounts.length" class="settings-row"><p class="settings-small">Missing organization PRs after signing in with GitHub?
      <SettingsLink label="Manage MergeRight’s organization access" href="https://github.com/settings/applications" />
      and refresh your inbox.</p></div>
  </SettingsGroup>
  <SettingsLinear :state="state" :replace="ctx.replaceLinear" />
  <SettingsGroup title="Appearance" :footer="systemSolid ? 'Solid while the system reduces transparency.' : ''">
    <SettingsPicker title="Transparency" name="chromeLevel" attribute="data-chrome-level" :values="chromeLevels" :prefs="display" />
  </SettingsGroup>
  <SettingsGroup title="Filters">
    <SettingsToggle title="Hide pull requests opened by bots" name="hideBotAuthors" :prefs="prefs" />
    <SettingsToggle title="Hide drafts" name="hideDrafts" :prefs="prefs" />
    <div v-for="key in filterLists" :key="key" class="settings-row">
      <button type="button" class="settings-button settings-navigation" data-settings="openList" :data-value="key"><span>{{ tokenLists[key][0] }}</span><span class="settings-glyph" v-html="icon('chevron')"></span></button>
    </div>
  </SettingsGroup>
  <SettingsPathRules :ctx="ctx" />
  <SettingsGroup title="Triage" :footer="`These settings are kept on this ${phoneName}. The Mac has its own, so set them on both if you tuned them there.`">
    <SettingsStepper title="Review overdue after" name="firstReviewOverdueHours" :prefs="prefs" :min="1" :max="72" :step="1" suffix=" h" />
    <SettingsStepper title="Overdue after" name="overdueHours" :prefs="prefs" :min="2" :max="240" :step="2" suffix=" h" />
    <div v-for="key in triageLists" :key="key" class="settings-row">
      <button type="button" class="settings-button settings-navigation" data-settings="openList" :data-value="key"><span>{{ tokenLists[key][0] }}</span><span class="settings-glyph" v-html="icon('chevron')"></span></button>
    </div>
  </SettingsGroup>
  <SettingsGroup title="Merging">
    <SettingsPicker title="Default method" name="defaultMergeMethod" :values="mergeOptions" :prefs="prefs" />
    <SettingsToggle title="Ask before merging" name="confirmBeforeMerge" :prefs="prefs" />
  </SettingsGroup>
  <SettingsGroup title="Reviews">
    <SettingsToggle title="Re-request stale reviews" name="reRequestStaleReviews" :prefs="prefs" />
  </SettingsGroup>
  <SettingsGroup v-if="!android" title="Notifications"
    footer="The iPhone checks when iOS lets it, often tens of minutes apart. A notification found late says when the change could have happened, and one the Mac already showed you may arrive here too.">
    <div class="settings-row" data-notification-permission :hidden="permissionHidden">
      <div v-if="granted" class="settings-control"><span>Notifications</span><span class="settings-connected">Allowed</span></div>
      <div v-else-if="state.notificationStatus === 'denied'" class="settings-permission"><span>Turned off in iOS Settings</span>
        <SettingsAction command="notificationSettings" kind="settings-text">Open Settings</SettingsAction></div>
      <SettingsAction v-else-if="undetermined" command="requestNotifications" kind="settings-text">Allow notifications</SettingsAction>
    </div>
    <SettingsToggle v-for="[key, , title] in notificationLabels" :key="key" :title="title" :name="key" :prefs="prefs" />
  </SettingsGroup>
  <SettingsGroup title="Diff">
    <SettingsStepper title="Code size" name="diffFontSize" :prefs="prefs" :min="8" :max="18" :step="1" suffix="pt" />
    <SettingsToggle title="Wrap long lines" name="wrapLongLines" :prefs="prefs" />
    <SettingsToggle title="Syntax highlighting" name="syntaxHighlightingEnabled" :prefs="prefs" />
    <SettingsToggle title="Show whitespace-only changes" name="showWhitespaceChanges" :prefs="prefs" />
    <SettingsToggle title="Hide test files by default" name="hideTestFiles" :prefs="prefs" />
  </SettingsGroup>
  <SettingsGroup footer="Background refresh on iOS is scheduled by the system and can be tens of minutes apart. Pull to refresh when you need it now.">
    <div class="settings-row"><div class="settings-control"><span>Last synced</span><span class="settings-value">{{ formatSync(state.syncedAt, false) }}</span></div></div>
    <div class="settings-row"><SettingsAction command="refresh" kind="settings-text">Refresh now</SettingsAction></div>
  </SettingsGroup>
  <SettingsGroup>
    <div class="settings-row"><SettingsAction command="whatsNew" kind="settings-text" :disabled="!state.whatsNewAvailable">What's New</SettingsAction></div>
    <div class="settings-row"><SettingsAction command="acknowledgements" kind="settings-text">Acknowledgements</SettingsAction></div>
    <div class="settings-row"><SettingsLink label="Documentation" :href="helpLinks.documentation" /></div>
    <div class="settings-row"><SettingsLink label="Report a problem" :href="helpLinks.reportProblem" /></div>
    <div v-if="state.appVersion" class="settings-row"><div class="settings-control"><span>Version</span><span class="settings-value">{{ state.appVersion }}</span></div></div>
  </SettingsGroup>
</template>
