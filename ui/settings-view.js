// Mounts the Settings Vue components into the dialog, once. Loaded lazily by settings.js, so the
// Node tests that import settings.js never evaluate Vue or a .vue file.
import { createApp, h, nextTick, render, watch, watchEffect } from "vue";
import Settings from "./components/Settings.vue";
import SettingsReleaseNotes from "./components/SettingsReleaseNotes.vue";
import { releaseNotesTitle } from "./settings-model.js";

export function mountSettings({ header, article, message, ctx }) {
  header.replaceChildren();
  article.replaceChildren();
  createApp(Settings, { ctx, header }).mount(article);
  // The status line sits outside the article. The Add Account sheet shows its own copy.
  watchEffect(() => {
    message.textContent = ctx.notice;
    message.hidden = !ctx.notice || (ctx.desktop && ctx.view === "addAccount");
  });
  // Move focus to the new screen's first control when the onboarding flow or a document opens.
  watch(() => [ctx.view, ctx.flow, ctx.loading], () => {
    if (ctx.loading) return;
    if (ctx.desktop && ["acknowledgements", "whatsNew"].includes(ctx.view)) {
      header.querySelector('[data-settings="close"]')?.focus({ preventScroll: true });
    }
    if (ctx.view === "onboarding" && ctx.flow === "linear") {
      const target = ctx.desktop ? article.querySelector('[name="token"]') : header.querySelector("#settings-title");
      if (target && !ctx.desktop) target.tabIndex = -1;
      target?.focus({ preventScroll: true });
    } else if (ctx.desktop && ctx.view === "onboarding" && ctx.flow !== "signIn") {
      article.querySelector(".settings-form-footer .settings-primary")?.focus({ preventScroll: true });
    }
  }, { flush: "post" });
  return {
    flush: nextTick,
    // The "What's New" sheet shown after an update. The caller inserts and opens it.
    releaseSheet(releases) {
      const host = document.createElement("div");
      render(h("dialog", { class: "release-notes-sheet", "aria-labelledby": "launch-release-notes-title" }, [
        h("h2", { id: "launch-release-notes-title" }, releaseNotesTitle(releases)),
        h("div", { class: "settings-document" }, h(SettingsReleaseNotes, { releases })),
        h("form", { method: "dialog" }, h("button", { type: "submit", class: "primary", autofocus: true }, "Done")),
      ]), host);
      const sheet = host.firstElementChild;
      sheet.addEventListener("close", () => { render(null, host); sheet.remove(); }, { once: true });
      return sheet;
    },
  };
}
