<script setup>
import { releaseNotesTitle } from "../settings-model.js";
import SettingsReleaseNotes from "./SettingsReleaseNotes.vue";

defineProps({ releases: Array });
</script>

<template>
  <dialog class="release-notes-sheet" aria-labelledby="launch-release-notes-title">
    <h2 id="launch-release-notes-title">{{ releaseNotesTitle(releases) }}</h2>
    <div class="settings-document"><SettingsReleaseNotes :releases="releases" /></div>
    <form method="dialog"><button type="submit" class="primary" autofocus>Done</button></form>
  </dialog>
</template>
