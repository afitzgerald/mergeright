<script setup>
import { computed } from "vue";

const props = defineProps({
  name: String, field: String, group: String, text: String, tint: String,
  value: [String, Number], options: Array, placeholder: String, empty: String,
  picker: Boolean, expanded: Boolean, pill: Boolean,
});
const emit = defineEmits(["select", "open"]);
const missing = computed(() => props.options && props.placeholder &&
  !props.options.some(item => item.id === props.value));
const color = computed(() => /^#[\da-f]{6}$/i.test(props.tint) ? props.tint : undefined);

function select(event) {
  emit("select", event.target.value);
  // Some controls send deltas rather than retaining a selection. Show the
  // confirmed value again until the refreshed issue comes back.
  event.target.value = missing.value ? "__missing" : props.value ?? "";
}

function keepOpen(event) {
  // An outside pointerdown would close the menu before its trigger can toggle it.
  if (!props.expanded) return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <component :is="picker ? 'button' : 'span'"
    :class="{ 'ticket-menu': picker || options?.length, 'ticket-menu-trigger': picker }"
    v-bind="picker ? {
      type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(expanded),
      'aria-label': name, 'aria-description': text || '—', 'data-ticket-menu-trigger': group || field,
    } : {}"
    @click="picker && emit('open', $event)"
    @pointerdown="picker && keepOpen($event)">
    <span :class="{ 'ticket-pill': pill, muted: !text }" :style="color ? { '--ticket-color': color } : undefined">{{ text || "—" }}</span>
    <select v-if="!picker && options?.length" :aria-label="name" :data-ticket-field="field"
      :data-group="group" :value="missing ? '__missing' : value ?? ''" @change="select">
      <option v-if="missing" value="__missing" disabled>{{ placeholder }}</option>
      <option v-for="item in options" :key="item.id" :value="item.id">{{ item.name }}</option>
      <option v-if="empty" value="">{{ empty }}</option>
    </select>
  </component>
</template>
