<script setup>
import { nextTick, ref } from "vue";
import { cleanPathRule } from "../settings-model.js";
import SettingsGroup from "./SettingsGroup.vue";

// The path rule list and its editor. Saves go through ctx.savePathRules, which starts from the
// engine's copy and reports a refused save in the settings notice.
const { ctx } = defineProps({ ctx: Object });
const editing = ref();
const draft = ref({});
const error = ref("");
const saving = ref(false);
const root = ref();
const rules = () => ctx.state.preferences.pathRules ?? [];

async function edit(rule) {
  editing.value = rule?.name ?? "";
  draft.value = { name: rule?.name ?? "", color: `#${rule?.color ?? "bf8700"}`, patterns: (rule?.patterns ?? []).join("\n"), repo: rule?.repo ?? "" };
  error.value = "";
  await nextTick();
  root.value.querySelector("form input")?.focus();
}

async function close() {
  editing.value = undefined;
  await nextTick();
  root.value?.querySelector("[data-path-rule-add]")?.focus();
}

async function save() {
  if (saving.value) return;
  const previous = editing.value;
  const result = cleanPathRule(draft.value, rules().filter(rule => rule.name !== previous));
  error.value = result.error ?? "";
  if (result.error) return;
  saving.value = true;
  await ctx.savePathRules(current => current.some(rule => rule.name === previous)
    ? current.map(rule => rule.name === previous ? result.rule : rule) : [...current, result.rule]);
  saving.value = false;
  if (rules().some(rule => rule.name === result.rule.name)) await close();
  else error.value = "The rule was not saved. Check its patterns.";
}

async function remove(name) {
  await ctx.savePathRules(current => current.filter(rule => rule.name !== name));
  await close();
}
</script>

<template>
  <div ref="root" @input.stop @change.stop>
    <SettingsGroup title="Path rules" footer="Marks pull requests that change matching files, in the inbox and in the review. Search for them with touches:">
      <template v-for="rule in rules()" :key="rule.name">
        <div v-if="editing !== rule.name" class="settings-row settings-path-rule">
          <span class="settings-path-swatch" :style="{ background: `#${rule.color}` }"></span>
          <span class="settings-path-text"><strong>{{ rule.name }}</strong><small>{{ rule.patterns.join(", ") }}<template v-if="rule.repo"> · {{ rule.repo }}</template></small></span>
          <button type="button" class="settings-button" :aria-label="`Edit ${rule.name}`" @click="edit(rule)">Edit</button>
          <button type="button" class="settings-button settings-destructive" :aria-label="`Remove ${rule.name}`" @click="remove(rule.name)">Remove</button>
        </div>
      </template>
      <div v-if="editing === undefined" class="settings-row"><button type="button" class="settings-button" data-path-rule-add @click="edit()">Add Rule…</button></div>
      <div v-else class="settings-row">
        <form class="settings-path-form" @submit.prevent.stop="save" @keydown.esc.prevent.stop="close">
          <label><span>Name</span><input v-model="draft.name" class="settings-field" type="text" maxlength="60" placeholder="Migrations" autocorrect="off" spellcheck="false" required></label>
          <label><span>Color</span><input v-model="draft.color" class="settings-path-color" type="color"></label>
          <label><span>Files</span><textarea v-model="draft.patterns" class="settings-field" rows="3" placeholder="db/**/*.sql&#10;!*_rollback.sql" aria-describedby="settings-path-help" autocorrect="off" autocapitalize="off" spellcheck="false" required></textarea></label>
          <p id="settings-path-help" class="settings-small">One pattern per line. <code>*</code> stays in a folder, <code>**</code> crosses folders, <code>!</code> excludes.</p>
          <label><span>Repository</span><input v-model="draft.repo" class="settings-field" type="text" placeholder="Any, owner/name or owner/*" autocorrect="off" autocapitalize="off" spellcheck="false"></label>
          <p v-if="error" class="settings-destructive" role="alert">{{ error }}</p>
          <div class="settings-actions"><button type="button" class="settings-button" @click="close">Cancel</button>
            <button type="submit" class="settings-button settings-primary" :disabled="saving">Save Rule</button></div>
        </form>
      </div>
    </SettingsGroup>
  </div>
</template>
