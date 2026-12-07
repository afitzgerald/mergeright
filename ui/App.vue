<script setup>
// Vue owns the page. app.js still renders most regions into this markup by id;
// each converted region replaces its part with a component that reads `store`.
</script>

<template>
  <header class="app-toolbar" aria-label="Inbox controls" data-tauri-drag-region="deep">
    <div class="toolbar-actions">
      <span id="refresh-host"></span>
      <button class="tool-button" data-action="focusMode" id="toggle-focus" title="Focus on pull request" aria-label="Focus on pull request"></button>
    </div>
    <h1 id="title" class="toolbar-title">Needs my review</h1>
    <div class="toolbar-center">
      <div class="search toolbar-search" data-tauri-drag-region="false">
        <label for="search" id="search-icon" aria-hidden="true"></label>
        <input type="search" id="search" placeholder="Search PRs" aria-label="Search pull requests"
          autocomplete="off" autocapitalize="off" spellcheck="false">
        <button type="button" id="search-syntax" class="tool-button search-syntax-button" data-action="searchSyntax"
          title="Search syntax" aria-label="Search syntax" aria-haspopup="dialog"></button>
        <ul id="search-suggestions" class="search-suggestions" role="listbox" aria-label="Search suggestions" hidden></ul>
      </div>
      <button type="button" id="phone-saved-filters" class="phone-saved-filters" data-action="savedFilters"
        title="Saved filters" aria-label="Saved filters" aria-haspopup="dialog" disabled></button>
      <details class="org-picker" id="scope-control" data-tauri-drag-region="false">
        <summary><span id="scope-icon" aria-hidden="true"></span><span id="scope-title">All orgs</span></summary>
        <div class="org-options">
          <div class="org-options-main" role="group" aria-labelledby="org-filter-label">
            <p id="org-filter-label">Filter by organization</p>
            <div id="scope"></div>
          </div>
          <details id="scope-hide" class="phone-menu-surface"><summary>Hide one</summary><div id="scope-hidden-owners"></div></details>
        </div>
      </details>
    </div>
    <div class="toolbar-trailing">
      <div id="diff-layout" class="layout-picker" role="group" aria-label="Diff layout"></div>
      <span id="status" class="sync-status" role="status"></span>
    </div>
  </header>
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
  <dialog id="search-syntax-dialog" class="search-syntax-dialog" aria-labelledby="search-syntax-title">
    <form method="dialog">
      <h2 id="search-syntax-title">Search syntax</h2>
      <button type="submit" class="secondary" autofocus>Done</button>
    </form>
    <section class="search-syntax-content">
      <p>Search the loaded inbox. Select an example to add it to your query.</p>
      <dl id="search-syntax-fields"></dl>
      <h3>Combine terms</h3>
      <p>Use quotes to keep a phrase together. Prefix any term with <code>-</code> to exclude it.</p>
      <p>Repeated positive values for one field match any of those values. Plain words, <code>is:</code> terms, and different fields must all match. Each exclusion applies.</p>
      <p>Either label, a release target branch, and no drafts</p>
      <button type="button" class="search-example" data-search-example="label:bug label:p1 base:release/* -is:draft">
        <code>label:bug label:p1 base:release/* -is:draft</code>
      </button>
    </section>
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
