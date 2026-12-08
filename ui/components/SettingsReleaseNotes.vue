<script setup>
// The notes ship in the app bundle, and inlineMarkdownWithoutLinks escapes them.
import { inlineMarkdownWithoutLinks } from "../markup.js";
import { releaseLabel } from "../settings-model.js";

defineProps({ releases: Array });
</script>

<template>
  <article v-for="(release, index) in releases" :key="index" class="settings-release">
    <h3 v-if="releases.length > 1">{{ releaseLabel(release) }}</h3>
    <section v-for="(section, at) in release.sections" :key="at">
      <component :is="releases.length > 1 ? 'h4' : 'h3'" v-if="section.title">{{ section.title }}</component>
      <ul><li v-for="(item, line) in section.items" :key="line" v-html="inlineMarkdownWithoutLinks(item)"></li></ul>
    </section>
  </article>
</template>
