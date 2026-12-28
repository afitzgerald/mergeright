<script setup>
import { icon } from "../icons.js";
import { Raw } from "./Raw.js";
defineProps({ source: String, target: String });
</script>

<template>
  <span v-if="source" class="forward-merge" :title="`${source} → ${target}`">
    <Raw :html="icon('merge')" />Forward merge
  </span>
</template>
