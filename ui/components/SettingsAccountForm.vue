<script setup>
// Onboarding and the Add Account sheet: welcome, concepts, GitHub sign-in, Linear and the done screen.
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
const keys = computed(() => ctx.mac ? ["⌘R", "⌘1–⌘5", "⌘↩"] : ["Ctrl+R", "Ctrl+1–5", "Ctrl+Enter"]);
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
      <footer class="settings-form-footer"><SettingsSteps :n="4" />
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
      <SettingsAction command="concepts" kind="settings-primary">Continue</SettingsAction></footer>
  </template>

  <template v-else-if="ctx.desktop && onboarding && ctx.flow === 'concepts'">
    <div class="settings-welcome">
      <h2 id="settings-title">Where your pull requests land</h2>
      <p class="settings-welcome-subtitle">Every pull request goes in exactly one bucket, so nothing shows twice.</p>
      <ul class="settings-cards">
        <li><span class="settings-glyph" v-html="icon('eye')"></span><span><b>Needs my review</b>Waiting on your review. Ones the author is fixing sink lower.</span></li>
        <li><span class="settings-glyph" v-html="icon('person')"></span><span><b>My pull requests</b>You opened them. Each shows what still blocks the merge.</span></li>
        <li><span class="settings-glyph" v-html="icon('binoculars')"></span><span><b>Watching</b>Everything else open on repositories you watch.</span></li>
        <li><span class="settings-glyph" v-html="icon('buildings')"></span><span><b>Following</b>Repositories you follow, kept apart from your own work.</span></li>
        <li><span class="settings-glyph" v-html="icon('pencil')"></span><span><b>Drafts</b>Draft pull requests, kept out of the way.</span></li>
      </ul>
    </div>
    <footer class="settings-form-footer"><SettingsSteps :n="2" />
      <SettingsAction command="welcome">Back</SettingsAction>
      <SettingsAction command="continue" kind="settings-primary">Continue</SettingsAction></footer>
  </template>

  <template v-else-if="ctx.desktop && onboarding && ctx.flow === 'done'">
    <div class="settings-welcome settings-hero">
      <span class="settings-badge" aria-hidden="true" v-html="icon('check')"></span>
      <h2 id="settings-title">You're in, {{ ctx.justSignedIn }}</h2>
      <p class="settings-welcome-subtitle">The first sync loads open pull requests you author, review or watch from repositories MergeRight can access. Add more accounts any time in Settings → Accounts.</p>
      <ul class="settings-keys">
        <li><kbd>{{ keys[0] }}</kbd>Refresh</li>
        <li><kbd>{{ keys[1] }}</kbd>Switch bucket</li>
        <li><kbd>{{ keys[2] }}</kbd>Open the pull request in a browser</li>
      </ul>
    </div>
    <footer class="settings-form-footer"><SettingsAction command="start" kind="settings-primary">Start</SettingsAction></footer>
  </template>

  <!-- GitHub sign-in. The Add Account sheet shows the same form, so Settings.vue wraps it in a dialog. -->
  <div v-else-if="ctx.desktop" class="settings-account-form">
    <h2 :id="onboarding ? 'settings-title' : 'settings-account-sheet-title'">{{ onboarding ? "Connect GitHub" : "Add Account" }}</h2>
    <p class="settings-welcome-subtitle">Choose how to connect your GitHub.com account.</p>
    <SettingsSignIn :ctx="ctx" />
    <footer class="settings-form-footer">
      <SettingsSteps v-if="onboarding" :n="3" />
      <SettingsAction :command="onboarding ? 'concepts' : 'back'">{{ onboarding ? "Back" : "Cancel" }}</SettingsAction>
    </footer>
  </div>

  <SettingsGroup v-else>
    <div class="settings-row"><div class="settings-signin-intro"><strong>Connect GitHub</strong>
      <p>Choose how to connect your GitHub.com account. MergeRight stores your credential in
        {{ android ? "its private storage on this phone" : "the iPhone Keychain" }} and talks to GitHub directly.</p>
      <SettingsSignIn :ctx="ctx" />
    </div></div>
  </SettingsGroup>
</template>
