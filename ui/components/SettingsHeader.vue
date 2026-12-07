<script setup>
import { computed } from "vue";
import { icon } from "../icons.js";
import { releaseNotesTitle, tokenLists } from "../settings-model.js";
import SettingsAction from "./SettingsAction.vue";

const { ctx } = defineProps({ ctx: Object });
// `left` and `right` name the controls beside the title. Desktop onboarding has no header.
const head = computed(() => {
  const { view, desktop, standalone } = ctx;
  const done = standalone ? undefined : { command: "close", kind: "" };
  if (view === "onboarding") {
    if (desktop) return;
    return { title: ctx.flow === "linear" ? "Connect Linear" : "MergeRight" };
  }
  if (view === "addAccount") {
    return desktop ? { title: "Settings", right: done } : { title: "MergeRight", left: "cancel" };
  }
  if (view === "list") return { title: tokenLists[ctx.list][0], left: "back" };
  if (view === "acknowledgements" || view === "whatsNew") {
    const notes = view === "whatsNew";
    return {
      title: notes ? releaseNotesTitle(ctx.docs) : "Acknowledgements",
      right: !desktop && !notes ? undefined : { command: desktop ? "close" : "back", kind: "settings-text" },
    };
  }
  return { title: "Settings", right: desktop ? done : undefined };
});
</script>

<template>
  <template v-if="head">
    <SettingsAction v-if="head.left === 'cancel'" command="back" kind="settings-sheet-cancel">Cancel</SettingsAction>
    <button v-else-if="head.left === 'back'" type="button" class="settings-button settings-back" data-settings="back"><span class="settings-glyph" v-html="icon('back')"></span><span class="sr-only">‹ Settings</span></button>
    <h2 id="settings-title">{{ head.title }}</h2>
    <SettingsAction v-if="head.right" :command="head.right.command" :kind="head.right.kind">Done</SettingsAction>
  </template>
</template>
