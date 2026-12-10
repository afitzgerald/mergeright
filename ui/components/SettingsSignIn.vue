<script setup>
import { hostname, tokenCreationURL } from "../settings-model.js";
import SettingsAction from "./SettingsAction.vue";
import SettingsLink from "./SettingsLink.vue";

defineProps({ ctx: Object });
</script>

<template>
  <div v-if="ctx.device" class="settings-device"><div>Enter this code on {{ hostname(ctx.device.verificationUri) }}:</div>
    <div class="settings-device-code"><code>{{ ctx.device.userCode }}</code><SettingsAction command="copyCode">Copy</SettingsAction></div>
    <SettingsLink :label="ctx.desktop ? 'Open GitHub' : 'Open github.com/login/device'" :href="ctx.device.verificationUri" />
    <div class="settings-small">On GitHub’s authorization screen, look for <strong>Organization access</strong>.
      Choose <strong>Grant</strong> for each organization you want in MergeRight,
      or <strong>Request</strong> if an organization owner needs to approve access.</div>
    <div class="settings-small">Waiting for you to authorize… <SettingsAction command="cancelDevice" kind="settings-text">Cancel</SettingsAction></div>
  </div>
  <form v-else-if="ctx.usingToken" class="settings-signin-token" data-settings-form="account">
    <label for="settings-personal-token">Personal access token</label>
    <input id="settings-personal-token" class="settings-field" type="password" name="token"
      placeholder="Personal access token" autocomplete="new-password" autocorrect="off" autocapitalize="off" required>
    <SettingsLink label="Create a token with the right scopes" :href="tokenCreationURL(ctx.desktop)" />
    <div class="settings-control"><SettingsAction command="cancelDevice">Sign-in choices</SettingsAction>
      <SettingsAction v-if="!ctx.desktop" command="pasteToken" kind="settings-text">Paste</SettingsAction>
      <button class="settings-button settings-primary" type="submit" disabled>Add account</button>
    </div>
  </form>
  <div v-else class="settings-signin-choices" role="group" aria-label="GitHub sign-in choices">
    <SettingsAction command="deviceCode" kind="settings-primary" :disabled="!ctx.state.oauthAvailable">Sign in with GitHub</SettingsAction>
    <SettingsAction command="chooseToken" kind="settings-primary">Use a personal access token</SettingsAction>
    <p v-if="ctx.state.oauthAvailable" class="settings-small">On GitHub, grant MergeRight access to each organization whose private pull requests you want to see.</p>
    <p v-else class="settings-small">Sign in with GitHub is unavailable in this build.
      The build needs a GitHub OAuth app with device flow enabled and its public client ID configured as
      <code>MERGERIGHT_GITHUB_CLIENT_ID</code>.</p>
    <p class="settings-small">MergeRight asks for GitHub’s <code>repo</code> scope. GitHub has no narrower scope that reads
      private pull requests, and the same scope lets you comment, approve and merge here.</p>
    <SettingsAction v-if="ctx.desktop && ctx.view === 'onboarding'" command="sampleData">Explore with sample data first</SettingsAction>
  </div>
</template>
