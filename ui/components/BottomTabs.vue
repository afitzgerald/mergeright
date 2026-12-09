<script setup>
import { computed, onUnmounted, watch } from "vue";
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
// `payload` tracks the snapshot whether or not the handler exists yet, so a changed payload posts
// once. The host's `nativetabs` event (sent on install, and after a tap, since UITabBar moves its own
// selection) posts the current payload again regardless, which also corrects `--tab-footprint`.
const payload = computed(() => store.snapshot && JSON.stringify({
  selected: active.value,
  items: tabs.map(([id, title, symbol]) => ({ id, title, symbol, badge: badge(id) })),
}));
function post() {
  const handler = window.webkit?.messageHandlers?.mergeright_tabs;
  if (!handler || !payload.value) return;
  document.documentElement.dataset.nativeTabs = "";
  handler.postMessage(JSON.parse(payload.value));
}
watch(payload, post, { immediate: true });
addEventListener("nativetabs", post);
onUnmounted(() => removeEventListener("nativetabs", post));
</script>

<template>
  <nav id="bottom-tabs" class="bottom-tabs chrome-tab-bar" aria-label="Inbox tabs">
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
