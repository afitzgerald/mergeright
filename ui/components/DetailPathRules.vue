<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { pathRuleChip, ruleMatches } from "../path-rules.js";

// One button per path rule this pull request matches. It opens the next matching file.
const props = defineProps({ state: { type: Object, required: true } });
const found = computed(() => ruleMatches(props.state));
</script>

<template>
  <div v-if="found.length" class="review-path-rules">
    <button v-for="{ rule, count, next } in found" :key="rule.name" type="button" data-detail="ruleFile" :data-value="next"
      :aria-label="`${rule.name}: show ${count === 1 ? 'the matching file' : `${count} matching files`}`"><Raw :html="pathRuleChip(rule, count)" /></button>
  </div>
</template>
