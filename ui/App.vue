<script setup>
import Toolbar from "./components/Toolbar.vue";

// Vue owns the page. app.js still renders most regions into this markup by id;
// each converted region replaces its part with a component that reads `store`.
</script>

<template>
  <Toolbar />
  <div id="banners" class="banners" aria-live="polite"></div>
  <main class="workspace">
    <aside class="sidebar">
      <div class="sidebar-content">
      <section class="sidebar-group">
        <h2>Inbox</h2>
        <nav id="buckets" aria-label="Inbox"></nav>
      </section>
      <section class="sidebar-group" aria-label="Saved filters">
        <h2>Filters</h2>
        <div id="filters"></div>
        <button type="button" id="manage-filters" class="nav-button" data-action="savedFilters"
          title="Manage filters" aria-haspopup="dialog" disabled></button>
      </section>
      <section class="sidebar-group" id="accounts-group" hidden>
        <h2>Accounts</h2>
        <div id="account-rows"></div>
      </section>
      <footer class="sidebar-footer">
        <button data-action="settings" class="nav-button" title="Settings" id="desktop-settings"></button>
        <button data-action="compactSidebar" class="tool-button" title="Toggle compact sidebar" aria-label="Toggle compact sidebar" id="compact-toggle"></button>
      </footer>
      </div>
      <div class="pane-resize" data-pane-resize="sidebar" aria-label="Resize sidebar" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize · Double-click to reset"></div>
    </aside>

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

  <nav id="bottom-tabs" class="bottom-tabs" aria-label="Inbox tabs"></nav>
  <dialog id="sync-error-dialog" class="sync-error-dialog" aria-labelledby="sync-error-title" aria-describedby="sync-error-message">
    <form method="dialog">
      <h2 id="sync-error-title">Sync failed</h2>
      <p id="sync-error-message"></p>
      <button type="submit" class="primary">OK</button>
    </form>
  </dialog>
  <dialog id="keyboard-shortcuts-dialog" class="keyboard-shortcuts-dialog" aria-labelledby="keyboard-shortcuts-title">
    <form method="dialog">
      <h2 id="keyboard-shortcuts-title">Keyboard Shortcuts</h2>
      <button type="submit" class="secondary" autofocus>Done</button>
    </form>
    <div id="keyboard-shortcuts-list" class="keyboard-shortcuts-list markdown" tabindex="0" role="region" aria-label="macOS shortcut list"></div>
  </dialog>
  <div id="saved-filters-host"></div>
  <dialog id="settings-dialog" aria-labelledby="settings-title">
    <header class="settings-header">
      <h2 id="settings-title">Settings</h2>
      <button class="secondary" data-settings="close">Done</button>
    </header>
    <p class="settings-message review-message" role="status" hidden></p>
    <div class="settings-body"></div>
  </dialog>
  <div id="toast" class="toast" role="status" hidden></div>
</template>
