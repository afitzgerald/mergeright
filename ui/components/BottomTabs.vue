<script setup>
import { computed, watchEffect } from "vue";
import { icon } from "../icons.js";
import { store } from "../store.js";
import { tabs } from "./phone-tabs.js";

const active = computed(() => store.settingsTabVisible ? "settings" : store.bucket);

function badge(id) {
  if (id === "mine") return store.snapshot.readyCount;
  if (id === "needsMyReview") return store.snapshot.tray.attentionCount;
  return 0;
}

// `--native-tabs` (iOS): the host draws a system tab bar. It adds a message handler, and each post
// from here updates it. Selection comes back as a click on the button below, which app.css hides.
// The effect re-runs on every snapshot replacement, so it posts only when the payload changed; the
// host's `nativetabs` event asks for it again regardless.
let lastPosted;
function postToNative(force) {
  const handler = window.webkit?.messageHandlers?.mergeright_tabs;
  if (!handler || !store.snapshot) return;
  document.documentElement.dataset.nativeTabs = "";
  const message = {
    selected: active.value,
    items: tabs.map(([id, title, symbol]) => ({ id, title, symbol, badge: badge(id) })),
  };
  const json = JSON.stringify(message);
  if (force !== true && json === lastPosted) return;
  lastPosted = json;
  handler.postMessage(message);
}
watchEffect(() => postToNative());
addEventListener("nativetabs", () => postToNative(true));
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
