<script setup>
import { computed } from "vue";
import { icon } from "../icons.js";

const { prefs, name } = defineProps({
  title: String, name: String, prefs: Object, min: Number, max: Number, step: Number, suffix: String, desktop: Boolean,
});
const current = computed(() => prefs[name]);
const number = computed(() => Math.trunc(current.value));
</script>

<template>
  <div class="settings-row">
    <!-- Mac stepper: the label and value sit together, one chevron pair sits at the end. -->
    <div v-if="desktop" class="settings-control">
      <span>{{ title }}<span class="settings-stepper-value">{{ number }}{{ suffix }}</span></span>
      <span class="settings-stepper settings-stepper-mac" role="group" :aria-label="title" :data-min="min" :data-max="max">
        <span class="settings-picker-glyph" v-html="icon('selector')"></span>
        <button type="button" data-settings="step" :data-value="name" :data-step="step" :aria-label="`Increase ${title}`" :disabled="current >= max"></button>
        <button type="button" data-settings="step" :data-value="name" :data-step="-step" :aria-label="`Decrease ${title}`" :disabled="current <= min"></button>
      </span>
    </div>
    <div v-else class="settings-control">
      <span>{{ title }} {{ number }}{{ suffix }}</span>
      <div class="settings-counter">
        <span class="settings-stepper" role="group" :aria-label="title" :data-min="min" :data-max="max">
          <button type="button" data-settings="step" :data-value="name" :data-step="-step" :aria-label="`Decrease ${title}`" :disabled="current <= min">−</button>
          <button type="button" data-settings="step" :data-value="name" :data-step="step" :aria-label="`Increase ${title}`" :disabled="current >= max">+</button>
        </span>
      </div>
    </div>
  </div>
</template>
