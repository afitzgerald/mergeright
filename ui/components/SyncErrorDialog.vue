<script setup>
import { ref, watch } from "vue";
import { store } from "../store.js";

const dialog = ref(null);
watch(() => store.syncErrorMessage, message => {
  if (message && !dialog.value.open) dialog.value.showModal();
}, { flush: "post" });
</script>

<template>
  <dialog id="sync-error-dialog" ref="dialog" class="sync-error-dialog" aria-labelledby="sync-error-title"
    aria-describedby="sync-error-message" @close="store.syncErrorMessage = undefined">
    <form method="dialog">
      <h2 id="sync-error-title">Sync failed</h2>
      <p id="sync-error-message">{{ store.syncErrorMessage }}</p>
      <button type="submit" class="primary">OK</button>
    </form>
  </dialog>
</template>
