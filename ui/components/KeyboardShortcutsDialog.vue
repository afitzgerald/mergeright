<script setup>
import { ref, watch } from "vue";
import { store } from "../store.js";

const dialog = ref(null);
watch(() => store.shortcutsOpen, open => {
  if (open && !dialog.value.open) dialog.value.showModal();
}, { flush: "post" });
</script>

<template>
  <dialog id="keyboard-shortcuts-dialog" ref="dialog" class="keyboard-shortcuts-dialog"
    aria-labelledby="keyboard-shortcuts-title" @close="store.shortcutsOpen = false">
    <form method="dialog">
      <h2 id="keyboard-shortcuts-title">Keyboard Shortcuts</h2>
      <button type="submit" class="secondary" autofocus>Done</button>
    </form>
    <!-- The markup is the engine's own shortcut list, rendered by markup.js. -->
    <div id="keyboard-shortcuts-list" class="keyboard-shortcuts-list markdown" tabindex="0" role="region"
      aria-label="macOS shortcut list" v-html="store.shortcutsHtml"></div>
  </dialog>
</template>
