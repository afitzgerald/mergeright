<script setup>
// The Settings body, shared by the main window dialog and the standalone Settings window.
// settings.js owns the state and the delegated events; it passes this a snapshot (`ctx`).
import { computed } from "vue";
import { icon } from "../icons.js";
import { tokenLists } from "../settings-model.js";
import SettingsAccountForm from "./SettingsAccountForm.vue";
import SettingsAction from "./SettingsAction.vue";
import SettingsDesktopPane from "./SettingsDesktopPane.vue";
import SettingsGroup from "./SettingsGroup.vue";
import SettingsMobile from "./SettingsMobile.vue";
import SettingsReleaseNotes from "./SettingsReleaseNotes.vue";
import SettingsTokenForm from "./SettingsTokenForm.vue";

const { ctx } = defineProps({ ctx: Object });
const notes = computed(() => ctx.view === "whatsNew");
const document_ = computed(() => ["acknowledgements", "whatsNew"].includes(ctx.view));
const done = computed(() => ctx.desktop ? "close" : "back");
const entries = computed(() => ctx.state?.preferences?.[ctx.list] ?? []);
const form = computed(() => ctx.view === "onboarding" || (ctx.view === "addAccount" && !ctx.desktop));
const shell = computed(() => ctx.desktop && ["main", "addAccount"].includes(ctx.view));
// The Add Account sheet is a modal dialog, opened once it is in the document.
const showSheet = (element) => { if (element && !element.open) element.showModal(); };
</script>

<template>
  <p v-if="ctx.loading" class="settings-loading">Loading settings…</p>
  <SettingsAccountForm v-else-if="form" :ctx="ctx" />

  <template v-else-if="ctx.view === 'list'">
    <SettingsGroup v-if="entries.length">
      <div v-for="item in entries" :key="item" class="settings-row" data-settings-swipe="token">
        <div class="settings-swipe-content">{{ item }}</div>
        <button class="settings-button settings-swipe-action" type="button" data-settings="removeToken" :data-value="ctx.list" :data-item="item">Delete</button>
      </div>
    </SettingsGroup>
    <SettingsGroup><div class="settings-row"><SettingsTokenForm :list-key="ctx.list" :placeholder="tokenLists[ctx.list][1]" /></div></SettingsGroup>
  </template>

  <template v-else-if="document_">
    <div class="settings-document">
      <SettingsReleaseNotes v-if="notes" :releases="ctx.docs" />
      <pre v-else-if="ctx.docs">{{ ctx.docs }}</pre>
    </div>
    <footer v-if="!ctx.desktop && !notes" class="settings-document-footer"><SettingsAction :command="done" kind="settings-text">Done</SettingsAction></footer>
  </template>

  <template v-else-if="shell">
    <aside class="settings-sidebar"><nav aria-label="Settings panes">
      <button v-for="[id, title, symbol] in ctx.panes" :key="id" type="button" data-settings="pane" :data-value="id" :aria-current="ctx.pane === id ? 'page' : 'false'">
        <span class="settings-pane-icon" aria-hidden="true" v-html="icon(symbol)"></span>{{ title }}</button>
    </nav></aside>
    <div class="settings-content"><SettingsDesktopPane :ctx="ctx" /></div>
    <dialog v-if="ctx.view === 'addAccount'" :ref="showSheet" class="settings-account-sheet" aria-labelledby="settings-account-sheet-title" @cancel.prevent="ctx.onSheetCancel">
      <SettingsAccountForm :ctx="ctx" /><p class="settings-account-sheet-message" role="status" hidden></p>
    </dialog>
  </template>

  <template v-else>
    <div class="settings-large-title" aria-hidden="true">Settings</div>
    <SettingsMobile :ctx="ctx" />
  </template>
</template>
