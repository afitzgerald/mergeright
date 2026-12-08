<script setup>
import { icon } from "../icons.js";
import { tokenLists } from "../settings-model.js";
import SettingsTokenForm from "./SettingsTokenForm.vue";

defineProps({ name: String, title: String, prefs: Object, tone: { type: String, default: "" } });
</script>

<template>
  <div class="settings-row">
    <div class="settings-token-editor"><strong>{{ title }}</strong>
      <div v-if="prefs[name]?.length" class="settings-chips" :class="tone">
        <span v-for="item in prefs[name]" :key="item">{{ item }}<button type="button" data-settings="removeToken" :data-value="name" :data-item="item" :aria-label="`Remove ${item}`" v-html="icon('closeFilled')"></button></span>
      </div>
      <SettingsTokenForm :list-key="name" :placeholder="tokenLists[name][1]" desktop />
    </div>
  </div>
</template>
