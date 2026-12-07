<script setup>
import { computed } from "vue";

const { href } = defineProps({ label: String, href: String });
// Only plain https destinations become links, as markup.js's externalLink does.
const safe = computed(() => {
  try {
    const url = new URL(href);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // Unsupported destinations stay as text.
  }
});
</script>

<template>
  <a v-if="safe" :href="safe" data-external>{{ label }}</a>
  <template v-else>{{ label }}</template>
</template>
