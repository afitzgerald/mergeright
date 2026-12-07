// Mounts the Settings Vue components into the dialog. Loaded lazily by settings.js, so the
// Node tests that import settings.js never evaluate Vue or a .vue file.
import { h, render } from "vue";
import Settings from "./components/Settings.vue";
import SettingsHeader from "./components/SettingsHeader.vue";
import SettingsReleaseSheet from "./components/SettingsReleaseSheet.vue";

export function mountSettings({ header, article }) {
  header.replaceChildren();
  article.replaceChildren();
  let epoch = 0;
  return {
    // A changed key remounts, as replacing innerHTML did: form fields and checkboxes restart
    // from the saved values. `remount: false` patches in place and keeps the DOM state.
    render(ctx, remount = true) {
      if (remount) epoch++;
      render(h(SettingsHeader, { ctx, key: epoch }), header);
      render(h(Settings, { ctx, key: epoch }), article);
    },
    clear() {
      render(null, article);
    },
    // The "What's New" sheet shown after an update. The caller inserts and opens it.
    releaseSheet(releases) {
      const host = document.createElement("div");
      render(h(SettingsReleaseSheet, { releases }), host);
      const sheet = host.firstElementChild;
      sheet.addEventListener("close", () => { render(null, host); sheet.remove(); }, { once: true });
      return sheet;
    },
  };
}
