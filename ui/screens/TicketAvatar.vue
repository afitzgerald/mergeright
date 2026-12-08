<script setup>
import { computed } from "vue";
import { https } from "../ticket-data.js";

const props = defineProps({ name: { type: String, required: true }, url: String });
const initials = computed(() => props.name.split(/[\s_-]+/).filter(Boolean).slice(0, 2)
  .map(word => Array.from(word)[0]).join("").toUpperCase());
const photo = computed(() => https(props.url)?.href);
</script>

<template>
  <span class="review-avatar ticket-avatar" aria-hidden="true">{{ initials || "?" }}<img v-if="photo" :src="photo" alt="" decoding="sync" referrerpolicy="no-referrer"></span>
</template>
