<script setup>
import SettingsAccount from "./SettingsAccount.vue";
import SettingsAction from "./SettingsAction.vue";

defineProps({ account: Object, state: Object, desktop: Boolean });
</script>

<template>
  <div v-if="desktop" class="settings-row">
    <SettingsAccount :account="account" :state="state" desktop />
  </div>
  <!-- The demo shows the swipe too; the engine refuses account changes in demo mode. -->
  <div v-else class="settings-row" data-settings-swipe="account" :data-settings-account="account.id">
    <div class="settings-swipe-content"><SettingsAccount :account="account" :state="state" /></div>
    <SettingsAction command="removeAccount" :payload="account.id" kind="settings-swipe-action">Sign out</SettingsAction>
  </div>
</template>
