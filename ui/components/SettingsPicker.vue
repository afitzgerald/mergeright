<script setup>
import { icon } from "../icons.js";

// `attribute` names the data attribute the Settings change handler reads the key from.
defineProps({
  title: String, name: String, values: Array, prefs: Object, disabled: Boolean,
  attribute: { type: String, default: "data-preference" },
});
</script>

<template>
  <div class="settings-row">
    <label class="settings-control"><span>{{ title }}</span>
      <span class="settings-picker"><select v-bind="{ [attribute]: name }" :disabled="disabled">
        <option v-for="[value, text] in values" :key="String(value)" :value="value" :selected="prefs[name] === value">{{ text }}</option>
      </select>
      <span class="settings-picker-glyph" v-html="icon('selector')"></span></span>
    </label>
  </div>
</template>
