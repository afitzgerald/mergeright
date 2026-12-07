<script setup>
defineProps({ title: { type: String, default: "" }, footer: { type: String, default: "" } });
</script>

<template>
  <section class="settings-group" :class="{ 'settings-group-bare': !title }">
    <h3 v-if="title">{{ title }}</h3>
    <div class="settings-card"><slot /></div>
    <p v-if="footer" class="settings-footnote">{{ footer }}</p>
  </section>
</template>
