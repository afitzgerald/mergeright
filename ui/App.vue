<script setup>
import BottomTabs from "./components/BottomTabs.vue";
import Banners from "./components/Banners.vue";
import Toast from "./components/Toast.vue";
import SyncErrorDialog from "./components/SyncErrorDialog.vue";
import KeyboardShortcutsDialog from "./components/KeyboardShortcutsDialog.vue";
import Toolbar from "./components/Toolbar.vue";
import InboxList from "./components/InboxList.vue";
// Vue owns the page. app.js still renders most regions into this markup by id;
// each converted region replaces its part with a component that reads `store`.
import Sidebar from "./components/Sidebar.vue";
import DetailPane from "./components/DetailPane.vue";
import SelectSheet from "./components/SelectSheet.vue";
import { android } from "./settings-model.js";
</script>

<template>
  <Toolbar />
  <Banners />
  <main class="workspace">
    <Sidebar />

    <section class="inbox" aria-label="Pull requests">
      <InboxList />
      <div class="pane-resize" data-pane-resize="list" aria-label="Resize pull request list" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize · Double-click to reset"></div>
    </section>

    <DetailPane />
  </main>

  <BottomTabs />
  <SyncErrorDialog />
  <KeyboardShortcutsDialog />
  <div id="saved-filters-host"></div>
  <dialog id="settings-dialog" aria-labelledby="settings-title">
    <header class="settings-header">
      <h2 id="settings-title">Settings</h2>
      <button class="secondary" data-settings="close">Done</button>
    </header>
    <p class="settings-message review-message" role="status" hidden></p>
    <div class="settings-body"></div>
  </dialog>
  <SelectSheet v-if="android" />
  <Toast />
</template>
