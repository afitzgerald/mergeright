<script setup>
// Onboarding and the Add Account sheet: welcome, GitHub sign-in, Linear and the done screen, which
// names the buckets while the first sync runs.
import { computed } from "vue";
import { icon } from "../icons.js";
import { android, linearKeyURL } from "../settings-model.js";
import appIcon from "../settings-app-icon.png";
import SettingsAction from "./SettingsAction.vue";
import SettingsGroup from "./SettingsGroup.vue";
import SettingsLink from "./SettingsLink.vue";
import SettingsSignIn from "./SettingsSignIn.vue";
import SettingsSteps from "./SettingsSteps.vue";

const { ctx } = defineProps({ ctx: Object });
const onboarding = computed(() => ctx.view === "onboarding");
// Each bucket with its glyph and what lands in it, in sidebar order: the shortcut is its place.
const buckets = [
  ["eye", "Needs my review", "Reviews that wait on you, the most pressing first."],
  ["person", "My pull requests", "You opened them. Each shows what still blocks the merge."],
  ["binoculars", "Watching", "Not waiting on you, or the author has to fix it first."],
  ["buildings", "Following", "Repositories you follow, kept apart from your own work."],
  ["pencil", "Drafts", "Draft pull requests, kept out of the way."],
];
const modifier = computed(() => ctx.mac ? "⌘" : "Ctrl+");
const linearDescription = "Add a personal API key to see linked Linear issues on pull requests. You can also connect Linear later in Settings.";
</script>

<template>
  <!-- Linear step -->
  <form v-if="onboarding && ctx.flow === 'linear'" class="settings-account-form" data-settings-form="linear">
    <template v-if="ctx.desktop">
      <h2 id="settings-title">Connect Linear</h2>
      <p class="settings-welcome-subtitle">{{ linearDescription }}</p>
      <input class="settings-field" type="password" name="token" aria-label="Linear personal API key"
        placeholder="Linear personal API key" autocomplete="new-password" autocorrect="off" autocapitalize="off" required>
      <SettingsLink label="Create a key in Linear" :href="linearKeyURL" />
      <footer class="settings-form-footer"><SettingsSteps :n="3" />
        <SettingsAction command="skipLinear">Skip</SettingsAction>
        <button type="submit" class="settings-button settings-primary" disabled>Connect Linear</button></footer>
    </template>
    <template v-else>
      <SettingsGroup><div class="settings-row"><div class="settings-signin-intro"><p>{{ linearDescription }}</p></div></div></SettingsGroup>
      <SettingsGroup title="Personal API key">
        <div class="settings-row"><span class="settings-token-link"><span class="settings-glyph" v-html="icon('external')"></span><SettingsLink label="Create a key in Linear" :href="linearKeyURL" /></span></div>
        <div class="settings-row"><input class="settings-field" type="password" name="token" aria-label="Linear personal API key"
          placeholder="Linear personal API key" autocomplete="new-password" autocorrect="off" autocapitalize="off" required></div>
        <div class="settings-row"><SettingsAction command="pasteToken" kind="settings-text">Paste</SettingsAction></div>
        <div class="settings-row"><button type="submit" class="settings-button settings-text settings-bold" disabled>Connect Linear</button></div>
        <div class="settings-row"><SettingsAction command="skipLinear" kind="settings-text">Skip</SettingsAction></div>
      </SettingsGroup>
    </template>
  </form>

  <template v-else-if="ctx.desktop && onboarding && ctx.flow === 'welcome'">
    <div class="settings-welcome settings-hero">
      <img :src="appIcon" alt="" width="56" height="56"><h2 id="settings-title">Welcome to MergeRight</h2>
      <p class="settings-welcome-subtitle">One inbox for every pull request across your GitHub accounts.</p>
      <ul class="settings-cards">
        <li><span class="settings-glyph" v-html="icon('eye')"></span><span>Ranks what is blocked on you, and tells you why.</span></li>
        <li><span class="settings-glyph" v-html="icon('numberList', '', 'checklist')"></span><span>Shows the CI lines that actually failed.</span></li>
        <li><span class="settings-glyph" v-html="icon('stack', '', 'square.stack.3d.up')"></span><span>Detects stacked pull requests and orders them.</span></li>
        <li><span class="settings-glyph" v-html="icon('lock')"></span><span>Tokens stay in the {{ ctx.credentialStore }}. No servers of ours in the path.</span></li>
      </ul>
    </div>
    <footer class="settings-form-footer"><SettingsSteps :n="1" />
      <SettingsAction command="close">Skip</SettingsAction>
      <SettingsAction command="continue" kind="settings-primary">Continue</SettingsAction></footer>
  </template>

  <template v-else-if="ctx.desktop && onboarding && ctx.flow === 'done'">
    <div class="settings-welcome">
      <h2 id="settings-title">You're in, {{ ctx.justSignedIn }}</h2>
      <p class="settings-welcome-subtitle">Your first sync is running. Each pull request lands in exactly one bucket.</p>
      <ul class="settings-cards">
        <li v-for="([symbol, title, text], index) in buckets" :key="title"><span class="settings-glyph" v-html="icon(symbol)"></span><span><b>{{ title }}</b>{{ text }}</span><kbd>{{ modifier }}{{ index + 1 }}</kbd></li>
      </ul>
    </div>
    <footer class="settings-form-footer"><SettingsSteps :n="4" />
      <SettingsAction command="start" kind="settings-primary">Start</SettingsAction></footer>
  </template>

  <!-- GitHub sign-in. The Add Account sheet shows the same form, so Settings.vue wraps it in a dialog. -->
  <div v-else-if="ctx.desktop" class="settings-account-form">
    <h2 :id="onboarding ? 'settings-title' : 'settings-account-sheet-title'">{{ onboarding ? "Connect GitHub" : "Add Account" }}</h2>
    <p class="settings-welcome-subtitle">Choose how to connect your GitHub.com account. MergeRight stores your credential in the
      {{ ctx.credentialStore }} and talks to GitHub directly.</p>
    <SettingsSignIn :ctx="ctx" />
    <footer class="settings-form-footer">
      <SettingsSteps v-if="onboarding" :n="2" />
      <SettingsAction :command="onboarding ? 'welcome' : 'back'">{{ onboarding ? "Back" : "Cancel" }}</SettingsAction>
    </footer>
  </div>

  <SettingsGroup v-else>
    <div class="settings-row"><div class="settings-signin-intro"><strong>Connect GitHub</strong>
      <p v-if="onboarding">MergeRight is one inbox for every pull request across your GitHub accounts. It ranks what is blocked on you, and tells you why.</p>
      <p>Choose how to connect your GitHub.com account. MergeRight stores your credential in
        {{ android ? "its private storage on this phone" : "the iPhone Keychain" }} and talks to GitHub directly.</p>
      <SettingsSignIn :ctx="ctx" />
    </div></div>
  </SettingsGroup>
</template>
