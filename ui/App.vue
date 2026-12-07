<script setup>
import BottomTabs from "./components/BottomTabs.vue";
import Banners from "./components/Banners.vue";
import Toast from "./components/Toast.vue";
import SyncErrorDialog from "./components/SyncErrorDialog.vue";
import KeyboardShortcutsDialog from "./components/KeyboardShortcutsDialog.vue";
import Toolbar from "./components/Toolbar.vue";
// Vue owns the page. app.js still renders most regions into this markup by id;
// each converted region replaces its part with a component that reads `store`.
import Sidebar from "./components/Sidebar.vue";
</script>

<template>
  <Toolbar />
  <Banners />
  <main class="workspace">
    <Sidebar />

    <section class="inbox" aria-label="Pull requests">
      <div id="filter-notice" class="filter-notice" hidden></div>
      <div id="rows" class="rows" aria-label="Ranked pull requests" tabindex="0">
        <div class="placeholder">Loading your inbox…</div>
      </div>
      <div class="pane-resize" data-pane-resize="list" aria-label="Resize pull request list" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize · Double-click to reset"></div>
    </section>

    <section id="detail" class="detail" aria-label="Pull request details">
      <div class="empty-detail" id="unselected-detail">
        <h2>No pull request selected</h2>
        <p>Pick one in the middle column, or refresh to fetch the latest.</p>
      </div>
    </section>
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
  <Toast />
</template>
