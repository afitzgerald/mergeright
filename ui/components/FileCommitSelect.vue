<script setup>
import { reviewScopeTitle } from "../detail-model-files.js";

// The commit picker's <select>. Mac shows it in the files header, the phone lays it over a label.
// The change handler is delegated on data-detail-input in detail.js.
defineProps({ picker: { type: Object, required: true } });
</script>

<template>
  <select aria-label="Commit" data-detail-input="commit" :value="picker.selected">
    <option value="">{{ picker.allTitle }}</option>
    <option v-if="picker.range" :value="picker.range">{{ reviewScopeTitle }}</option>
    <option v-for="{ sha, title } in picker.commits" :key="sha" :value="sha">{{ title }}</option>
  </select>
</template>
