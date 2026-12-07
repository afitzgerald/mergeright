<script setup>
import { linearKeyURL } from "../settings-model.js";
import SettingsAction from "./SettingsAction.vue";
import SettingsGroup from "./SettingsGroup.vue";
import SettingsLink from "./SettingsLink.vue";

const { desktop } = defineProps({ state: Object, replace: Boolean, desktop: Boolean });
const footnote = desktop ? "" :
  "A personal API key shows the issue Linear's GitHub integration links to each pull request. Create one at linear.app under Settings → Account → Security & access.";
</script>

<template>
  <SettingsGroup title="Linear" :footer="footnote">
    <template v-if="state.linearConfigured && !replace">
      <div class="settings-row"><div class="settings-control">
        <span class="settings-connected"><span aria-hidden="true">✓</span> {{ desktop ? "Personal API key saved" : "Connected" }}</span>
        <span class="settings-actions">
          <SettingsAction v-if="desktop" command="replaceLinear">Replace</SettingsAction>
          <SettingsAction command="removeLinear" :kind="desktop ? '' : 'settings-destructive'">{{ desktop ? "Remove" : "Disconnect" }}</SettingsAction>
        </span>
      </div></div>
    </template>
    <form v-else class="settings-linear-form" data-settings-form="linear">
      <div class="settings-row">
        <label v-if="desktop" class="settings-control"><span>Personal API key</span>
          <input type="password" name="token" class="settings-field" aria-label="Linear key" autocomplete="new-password" required></label>
        <input v-else type="password" name="token" class="settings-field" aria-label="Linear key" placeholder="Linear key" autocomplete="new-password" required>
      </div>
      <div class="settings-row"><div class="settings-control">
        <span v-if="desktop" class="settings-small"><SettingsLink label="Create one in Linear" :href="linearKeyURL" /></span>
        <button class="settings-button" type="submit" disabled>{{ desktop ? "Save" : "Connect Linear" }}</button>
      </div></div>
    </form>
    <div v-if="desktop" class="settings-row"><span class="settings-small">Pull requests that Linear’s GitHub integration links to an issue show that issue on a Linear tab.</span></div>
  </SettingsGroup>
</template>
