<script setup>
import ForwardMerge from "./ForwardMerge.vue";
import { forwardMergeSource } from "../forward-merge.js";
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { store } from "../store.js";
import { desktop } from "../platform.js";
import { icon, stackBadge } from "../icons.js";
import { pathRuleChip } from "../path-rules.js";
import { prLabelChip } from "../pr-labels.js";
import { assigneeSummary, nonAuthorAssignees } from "../pr-assignees.js";
import { avatar, reasonSummary, relativeTime, tierTone } from "../inbox-format.js";

const props = defineProps({ row: { type: Object, required: true } });

function item(name, tone, label, count = "", symbol) {
  return { name, tone, label, count, symbol };
}

// Text ("Merged") or a list of icon items for the row's trailing corner.
const corner = computed(() => {
  const row = props.row;
  const items = [];
  const review = row.bucket === "needsMyReview";
  const watch = row.bucket === "watching" || row.bucket === "following";
  if (watch && row.state && row.state !== "open") return row.state === "merged" ? "Merged" : "Closed";
  switch (row.mergeRequest?.status) {
    case "pending": return "Merge pending";
    case "enqueued": return "In merge queue";
    case "failed": return "Merge failed";
    case "unknown": return "Merge outcome unknown";
  }
  // looksReadyToMerge collapses the rest to one icon.
  const ready = row.looksReadyToMerge;
  if (watch && ready) items.push(item("done", "good", "Ready to merge", "", "arrow.triangle.merge"));
  // A row of yours shows only what it is in transit for (engine inTransit).
  if (row.inTransit?.kind === "checks") return [item("clock", "orange", "Checks running", "", "clock.fill")];
  if (row.inTransit?.kind === "reReview") {
    const text = row.inTransit.who ? `Waiting on ${row.inTransit.who}'s re-review` : "Waiting on a re-review";
    return [item("hourglass", "orange", text, "", "hourglass")];
  }
  if ((watch && !ready) || review) {
    if (watch && row.checks === "success") items.push(item("done", "good", "Checks passed", "", "checkmark.circle.fill"));
    if (row.checks === "failure") items.push(item("cross", "danger", "Checks failed", "", "xmark.octagon.fill"));
    if (row.checks === "pending") items.push(item("clock", "orange", "Checks running", "", "clock.fill"));
    if (row.conflicted) items.push(item("conflict", "danger", "Merge conflict"));
    if (row.reviewDecision === "changes_requested") items.push(item("bubble", "orange", "Changes requested", "", "exclamationmark.bubble.fill"));
    // Only standing human approvals count; a bot-only approval shows no seal.
    if (watch && row.hasApprovedReview) items.push(item("done", "good", "Approved review", "", "checkmark.seal.fill"));
  }
  if (watch && row.unresolvedThreads) items.push(item("bubble", "neutral",
    row.unresolvedCountIsPartial ? "Unresolved review threads (partial count)" : "Unresolved review threads",
    row.unresolvedCountIsPartial ? `${row.unresolvedThreads}+` : row.unresolvedThreads));
  return items;
});

const cornerText = computed(() => typeof corner.value === "string" ? corner.value : "");
const cornerItems = computed(() => typeof corner.value === "string" ? [] : corner.value);
const hasCorner = computed(() => Boolean(cornerText.value) || cornerItems.value.length > 0);
const title = computed(() => props.row.title.replace(/-(?=\S)/g, "-⁠"));
const activity = computed(() => props.row.lastActivityAt ?? props.row.updated);
const age = computed(() => (store.clock, relativeTime(activity.value)));
const showAge = computed(() => props.row.bucket !== "mine" && (props.row.bucket !== "needsMyReview" || props.row.tier === 9) && activity.value);
const person = computed(() => (props.row.viewerDidAuthor ?? props.row.mine) && store.snapshot.accounts === 1 ? ""
  : avatar(props.row.authorAvatarUrl, props.row.authorDisplayName || props.row.author, props.row.author));
const otherAssignees = computed(() => nonAuthorAssignees(props.row.author, props.row.assignees));
const assigneeLabel = computed(() => {
  const list = otherAssignees.value;
  if (!list.length) return "";
  return list.length === 1 ? list[0].name : `${list[0].name} +${list.length - 1}`;
});
const assigneeTitle = computed(() => assigneeSummary(otherAssignees.value));
const stack = computed(() => stackBadge(props.row.stackPosition, props.row.stack));
const forward = computed(() => forwardMergeSource(props.row));
const unread = computed(() => (store.readMarks[props.row.id] ?? Infinity) < props.row.updated);
const repo = computed(() => props.row.repo.split("/").pop());
// A rule whose paths are not loaded yet has no count, and says nothing.
const rules = computed(() => (props.row.pathRules ?? []).filter(rule => rule.files));
const subtitle = computed(() => props.row.optionalChecksFailing ? "" : reasonSummary(props.row));
</script>

<template>
  <button :class="['row', `tone-${tierTone(row)}`, { draft: row.draft }]" :data-pr="row.id"
    :title="row.reason" :aria-current="String(desktop && row.id === store.snapshot.selected)"><span class="row-body">
    <template v-if="desktop">
      <span class="row-top"><Raw :html="person" /><span class="row-title">{{ title }}</span><span class="row-number">#{{ row.number }}</span></span>
      <span class="row-meta"><span :class="['unread-dot', { unread }]" :aria-label="unread ? 'Updated since read' : undefined" :aria-hidden="unread ? undefined : 'true'"></span><ForwardMerge :source="forward" :target="row.baseRef" /><Raw :html="stack" /><span v-if="assigneeLabel" class="row-assignee" :title="assigneeTitle"><Raw :html="icon('person')" />{{ assigneeLabel }}</span><span class="grow"></span>{{ cornerText }}<span v-for="c in cornerItems" :key="c.label" :class="`row-corner-item tone-${c.tone}`" :title="c.label"><Raw :html="icon(c.name, '', c.symbol)" />{{ c.count }}</span><time v-if="showAge" :datetime="new Date(activity * 1000).toISOString()">{{ age }}</time></span>
      <span v-if="row.labels.length || rules.length" class="row-labels"><Raw v-for="rule in rules" :key="`rule:${rule.name}`" :html="pathRuleChip(rule, rule.files)" /><Raw v-for="label in row.labels.slice(0, 3)" :key="label.name ?? label" :html="prLabelChip(label)" /><template v-if="row.labels.length > 3">+{{ row.labels.length - 3 }}</template></span>
    </template>
    <template v-else>
      <span class="row-top"><Raw v-if="row.draft" :html="icon('pencil')" /><span class="row-repo">{{ repo }} #{{ row.number }}</span><ForwardMerge :source="forward" :target="row.baseRef" /><Raw :html="stack" /><span class="grow"></span><time v-if="showAge" :datetime="new Date(activity * 1000).toISOString()">{{ age }}</time></span>
      <span class="row-title">{{ title }}</span>
      <span v-if="person || subtitle || hasCorner" class="row-meta"><Raw :html="person" /><span v-if="person">{{ row.author }}</span><template v-if="person && subtitle">·</template><span v-if="subtitle" class="row-subtitle">{{ subtitle }}</span><span class="grow"></span>{{ cornerText }}<span v-for="c in cornerItems" :key="c.label" :class="`row-corner-item tone-${c.tone}`" :title="c.label"><Raw :html="icon(c.name, '', c.symbol)" />{{ c.count }}</span></span>
      <span v-if="rules.length || assigneeLabel" class="row-labels"><span v-if="assigneeLabel" class="row-assignee" :title="assigneeTitle"><Raw :html="icon('person')" />{{ assigneeLabel }}</span><Raw v-for="rule in rules" :key="rule.name" :html="pathRuleChip(rule, rule.files)" /></span>
    </template>
    <span v-if="row.optionalChecksFailing" class="optional-check-warning"><Raw :html="icon('warning')" />{{ reasonSummary(row) }}</span>
    </span>
    <Raw v-if="!desktop" :html="icon('chevron', 'row-chevron')" />
  </button>
</template>
