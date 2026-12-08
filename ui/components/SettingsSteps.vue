<script setup>
defineProps({ n: Number });
</script>

<template>
  <span class="settings-steps" role="img" :aria-label="`Step ${n} of 4`"><i v-for="i in 4" :key="i" :class="{ on: i === n }"></i></span>
</template>
