<script setup>
import { computed } from "vue";
import { icon } from "../icons.js";
import { store } from "../store.js";
import { tabs } from "./phone-tabs.js";

const active = computed(() => store.settingsTabVisible ? "settings" : store.bucket);

function badge(id) {
  if (id === "mine") return store.snapshot.readyCount;
  if (id === "needsMyReview") return store.snapshot.tray.attentionCount;
  return 0;
}
</script>

<template>
  <nav id="bottom-tabs" class="bottom-tabs" aria-label="Inbox tabs">
    <template v-if="store.snapshot">
      <button v-for="[id, title, symbol, glyph] in tabs" :key="id"
        :data-action="id === 'settings' ? 'settings' : undefined"
        :data-bucket="id === 'settings' ? undefined : id"
        :aria-current="id === active ? 'page' : 'false'">
        <span class="glyph" v-html="icon(glyph, '', symbol)"></span><span>{{ title }}</span>
        <span v-if="badge(id)" class="badge">{{ badge(id) }}</span>
      </button>
    </template>
  </nav>
</template>
