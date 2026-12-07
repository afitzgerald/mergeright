<script setup>
import { tokenLists } from "../settings-model.js";

const { listKey } = defineProps({ listKey: String, placeholder: String, desktop: Boolean });
const id = `settings-token-${listKey}`;
</script>

<template>
  <form class="settings-token-form" :class="{ 'settings-control': desktop }" data-settings-form="token" :data-list="listKey">
    <template v-if="desktop">
      <label :for="id">{{ placeholder }}</label>
      <span class="settings-token-entry">
        <input :id="id" type="text" name="entry" :aria-label="tokenLists[listKey][0]" autocorrect="off" autocapitalize="off" spellcheck="false" required>
        <button class="settings-button" type="submit" disabled>Add</button>
      </span>
    </template>
    <template v-else>
      <input :id="id" type="text" name="entry" :placeholder="placeholder" :aria-label="tokenLists[listKey][0]" autocorrect="off" autocapitalize="off" spellcheck="false" required>
      <button class="settings-button" type="submit" disabled>Add</button>
    </template>
  </form>
</template>
