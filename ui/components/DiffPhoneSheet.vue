<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import DiffPending from "./DiffPending.vue";
import DiffThread from "./DiffThread.vue";

// The iPhone's line comment sheet. detail.js opens it as a modal after the diff paints
// (openIphoneInlineSheet); the text lives on `target.body` like the Mac composer's.
const props = defineProps({
  state: { type: Object, required: true }, target: { type: Object, required: true },
  code: { type: String, default: undefined }, kind: { type: String, default: undefined },
  threads: { type: Array, default: () => [] }, pending: { type: Array, default: () => [] },
});
const title = computed(() => `${props.target.side === "LEFT" ? "Deleted line" : "Line"} ${props.target.line}`);
const tone = computed(() => props.kind === "removed" || props.kind === "added" ? props.kind : "");
const blank = computed(() => !(props.target.body ?? "").trim());
</script>

<template>
  <dialog class="iphone-inline-sheet" :aria-label="title" :data-inline-key="JSON.stringify([target.path, target.side, target.line])" tabindex="-1" autofocus
    :data-has-context="threads.length || pending.length ? '' : undefined">
    <button class="iphone-inline-handle chrome-grabber" type="button" aria-label="Expand comment sheet" aria-expanded="false"></button>
    <header class="iphone-inline-header">
      <h3>{{ title }}</h3>
      <button type="button" data-detail="inlineForm">Done</button>
    </header>
    <div class="iphone-inline-scroll">
      <pre v-if="code != null" :class="['iphone-inline-code', tone]"><code>{{ code }}</code></pre>
      <DiffThread v-for="thread in threads" :key="thread.id" :state="state" :thread="thread" in-diff in-sheet />
      <section v-if="pending.length" class="iphone-inline-queued"><h4>Queued for your review</h4>
        <DiffPending v-for="entry in pending" :key="entry.index" :comment="entry.comment" :index="entry.index" /></section>
      <form data-write="line">
        <textarea name="body" aria-label="Comment on this line" placeholder="Comment on this line" rows="2" required :value="target.body ?? ''"></textarea>
        <p class="iphone-inline-error negative" role="alert" :hidden="!state.message">{{ state.message }}</p>
        <div class="iphone-inline-actions">
          <button class="secondary" type="submit" name="mode" value="send" :disabled="blank"><Raw :html="icon('paperPlane')" />Comment now</button>
          <button class="primary" type="submit" name="mode" value="queue" :disabled="blank"><Raw :html="icon('addBubble')" />Add to review</button>
        </div>
      </form>
    </div>
  </dialog>
</template>
