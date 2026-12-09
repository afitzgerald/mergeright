<script setup>
import { nativeSwitch } from "../platform.js";
// `attribute` names the data attribute the Settings change handler reads the key from.
defineProps({
  title: String, name: String, prefs: Object, disabled: Boolean,
  attribute: { type: String, default: "data-preference" },
});
</script>

<template>
  <div class="settings-row">
    <label class="settings-control"><span>{{ title }}</span>
      <input class="settings-switch" type="checkbox" :switch="nativeSwitch" role="switch" v-bind="{ [attribute]: name }" :checked="Boolean(prefs[name])" :disabled="disabled">
    </label>
  </div>
</template>
