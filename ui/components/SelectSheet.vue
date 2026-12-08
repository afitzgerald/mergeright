<script setup>
import { nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from "vue";
import { bindDrawer, interceptSelects, selectChoices } from "glass-controls";

// Android draws an unstyled native popup for every <select>. App.vue mounts this sheet there instead:
// the picker's name, group headers and a check on the current choice. A pick sets the select's value
// and fires input and change, so the code that owns the select needs no changes.
const sheet = useTemplateRef("sheet");
const view = shallowRef({ title: "", groups: [] });
const events = new AbortController();

onMounted(() => {
  bindDrawer(sheet.value, { signal: events.signal });
  interceptSelects(async select => {
    view.value = selectChoices(select);
    await nextTick();
    sheet.value.showModal();
    // The sheet, not its first row, takes focus, so no row shows a focus ring after a tap.
    sheet.value.focus();
    sheet.value.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "center" });
  }, { signal: events.signal });
});
onBeforeUnmount(() => events.abort());

function pick(choice) {
  sheet.value.close();
  choice.pick();
}
</script>

<template>
  <dialog id="select-sheet" ref="sheet" aria-labelledby="select-sheet-title" tabindex="-1">
    <div class="select-sheet-handle" aria-hidden="true"><span></span></div>
    <h2 id="select-sheet-title">{{ view.title }}</h2>
    <section v-for="(group, i) in view.groups" :key="i">
      <h3 v-if="group.label">{{ group.label }}</h3>
      <div class="select-sheet-rows">
        <button v-for="(choice, j) in group.choices" :key="j" type="button" :aria-pressed="String(choice.selected)"
          :disabled="choice.disabled" @click="pick(choice)">{{ choice.label }}</button>
      </div>
    </section>
  </dialog>
</template>
