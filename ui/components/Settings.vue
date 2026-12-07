<script setup>
// The Settings header and body, shared by the main window dialog and the standalone Settings
// window. settings.js owns `ctx` and the delegated events; this renders from it.
import { computed } from "vue";
import { icon } from "../icons.js";
import { releaseNotesTitle, tokenLists } from "../settings-model.js";
import SettingsAccountForm from "./SettingsAccountForm.vue";
import SettingsAction from "./SettingsAction.vue";
import SettingsDesktopPane from "./SettingsDesktopPane.vue";
import SettingsGroup from "./SettingsGroup.vue";
import SettingsMobile from "./SettingsMobile.vue";
import SettingsReleaseNotes from "./SettingsReleaseNotes.vue";
import SettingsTokenForm from "./SettingsTokenForm.vue";

const { ctx } = defineProps({ ctx: Object, header: Object });
const notes = computed(() => ctx.view === "whatsNew");
const document_ = computed(() => ["acknowledgements", "whatsNew"].includes(ctx.view));
const done = computed(() => ctx.desktop ? "close" : "back");
const entries = computed(() => ctx.state?.preferences?.[ctx.list] ?? []);
const form = computed(() => ctx.view === "onboarding" || (ctx.view === "addAccount" && !ctx.desktop));
const shell = computed(() => ctx.desktop && ["main", "addAccount"].includes(ctx.view));
// `left` and `right` name the controls beside the title. Desktop onboarding has no header.
const head = computed(() => {
  const { view, desktop, standalone } = ctx;
  const close = standalone ? undefined : { command: "close", kind: "" };
  if (view === "onboarding") return desktop ? undefined : { title: ctx.flow === "linear" ? "Connect Linear" : "MergeRight" };
  if (view === "addAccount") return desktop ? { title: "Settings", right: close } : { title: "MergeRight", left: "cancel" };
  if (view === "list") return { title: tokenLists[ctx.list][0], left: "back" };
  if (document_.value) {
    return {
      title: notes.value ? releaseNotesTitle(ctx.docs) : "Acknowledgements",
      right: !desktop && !notes.value ? undefined : { command: desktop ? "close" : "back", kind: "settings-text" },
    };
  }
  return { title: "Settings", right: desktop ? close : undefined };
});
// The Add Account sheet is a modal dialog, opened once it is in the document.
const showSheet = (element) => { if (element && !element.open) element.showModal(); };
</script>

<template>
  <Teleport :to="header">
    <template v-if="head">
      <SettingsAction v-if="head.left === 'cancel'" command="back" kind="settings-sheet-cancel">Cancel</SettingsAction>
      <button v-else-if="head.left === 'back'" type="button" class="settings-button settings-back" data-settings="back"><span class="settings-glyph" v-html="icon('back')"></span><span class="sr-only">‹ Settings</span></button>
      <h2 id="settings-title">{{ head.title }}</h2>
      <SettingsAction v-if="head.right" :command="head.right.command" :kind="head.right.kind">Done</SettingsAction>
    </template>
  </Teleport>
  <p v-if="ctx.loading" class="settings-loading">Loading settings…</p>
  <SettingsAccountForm v-else-if="form" :ctx="ctx" />

  <template v-else-if="ctx.view === 'list'">
    <SettingsGroup v-if="entries.length">
      <div v-for="item in entries" :key="item" class="settings-row" data-settings-swipe="token">
        <div class="settings-swipe-content">{{ item }}</div>
        <button class="settings-button settings-swipe-action" type="button" data-settings="removeToken" :data-value="ctx.list" :data-item="item">Delete</button>
      </div>
    </SettingsGroup>
    <SettingsGroup><div class="settings-row"><SettingsTokenForm :key="ctx.list" :list-key="ctx.list" :placeholder="tokenLists[ctx.list][1]" /></div></SettingsGroup>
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
      <SettingsAccountForm :ctx="ctx" /><p class="settings-account-sheet-message" role="status" :hidden="!ctx.notice">{{ ctx.notice }}</p>
    </dialog>
  </template>

  <template v-else>
    <div class="settings-large-title" aria-hidden="true">Settings</div>
    <SettingsMobile :ctx="ctx" />
  </template>
</template>
