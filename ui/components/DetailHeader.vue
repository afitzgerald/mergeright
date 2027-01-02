<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import DetailPathRules from "./DetailPathRules.vue";
import ForwardMerge from "./ForwardMerge.vue";
import { forwardMergeSource } from "../forward-merge.js";
import ReviewButton from "./ReviewButton.vue";
import { icon, stackBadge, tierIcon } from "../icons.js";
import { login } from "../markup.js";
import { prLabelChip } from "../pr-labels.js";
import { assigneeAvatar, assigneeList } from "../pr-assignees.js";
import { reviewerAvatar, reviewerRoster, reviewerStatuses, statusBadge } from "../reviewer-picker.js";
import { avatar, diffStats, rankBadge, rankLines, relativeAge, source, tierIcons } from "../detail-model.js";
import { reasonSummary } from "../inbox-format.js";

// The pull request header: rank, repo, number, title, labels and reviewers on desktop; the
// stacked phone variant when `phone`. `state` is the detail pane's shared state.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });

const pr = computed(() => source(props.state));
const data = computed(() => props.state.data);
const number = computed(() => pr.value.number ?? data.value?.number);
const repo = computed(() => (pr.value.repo ?? data.value?.repo ?? "").replace("/", " / "));
const title = computed(() => pr.value.title ?? data.value?.title ?? "Pull request");
const age = computed(() => relativeAge(pr.value.updated, false, props.state.mobile));
const head = computed(() => data.value?.headRef ?? pr.value.headRef);
const base = computed(() => data.value?.baseRef ?? pr.value.baseRef);
const forward = computed(() => forwardMergeSource({ title: title.value, headRef: head.value, baseRef: base.value }));
const authorLogin = computed(() => login(data.value?.author ?? pr.value.author));
const avatarUrl = computed(() => pr.value.authorAvatarUrl ?? data.value?.authorAvatar);
const stats = computed(() => diffStats({
  additions: data.value?.additions ?? pr.value.additions, deletions: data.value?.deletions ?? pr.value.deletions,
}));
const stack = computed(() => stackBadge(pr.value.stackPosition, pr.value.stack));

const rank = computed(() => {
  const badge = rankBadge(props.state, pr.value);
  return badge && { ...badge, icon: tierIcon(badge.tier, tierIcons[badge.tier]) };
});
const lines = computed(() => rankLines(pr.value));
// The desktop header prints the short reason beside the rank; the phone row already shows it.
const why = computed(() => reasonSummary(pr.value));

const labels = computed(() => data.value?.labels ?? pr.value.labels ?? []);
const shownLabels = computed(() => labels.value.slice(0, props.phone ? undefined : 3));
const hiddenLabels = computed(() => props.phone ? [] : labels.value.slice(3));

const assignees = computed(() => assigneeList(data.value?.assignees ?? pr.value.assignees ?? []));
const shownAssignees = computed(() => assignees.value.slice(0, props.phone ? undefined : 3));
const hiddenAssignees = computed(() => props.phone ? [] : assignees.value.slice(3));

const authorName = computed(() => pr.value.authorDisplayName || data.value?.authorName || login(data.value?.author ?? pr.value.author));
const authorInitials = computed(() => authorName.value.split(/[\s_-]+/).filter(Boolean).slice(0, 2)
  .map(word => Array.from(word)[0]).join("").toUpperCase());
const roster = computed(() => reviewerRoster(pr.value.author ?? data.value?.author, data.value?.reviewers, data.value?.reviews)
  .map(person => {
    const status = reviewerStatuses[person.status];
    return {
      person, status, badge: statusBadge(person.status), face: reviewerAvatar(person),
      title: `${person.name} · ${status.label}${person.asCodeOwner ? " · Code owner" : ""}`,
    };
  }));
const approval = computed(() => data.value?.teamApproval?.required ? data.value.teamApproval : undefined);
</script>

<template>
  <header v-if="phone" class="review-header phone-header">
    <div class="header-line">
      <ForwardMerge :source="forward" :target="base" />
      <span v-if="rank" class="review-rank" :data-tier="rank.tier" :data-neutral="rank.neutral"><Raw :html="rank.icon" />{{ rank.text }}</span>
      <span v-if="pr.draft" class="review-rank draft-rank">Draft</span>
      <details v-if="lines.length" class="rank-info"><summary title="Why is this ranked here?" aria-label="Why is this ranked here?"><Raw :html="icon('info') || 'ⓘ'" /></summary>
        <div class="rank-info-panel mac-popover">
          <strong>Why this rank</strong>
          <ul><li v-for="line in lines" :key="line">{{ line }}</li></ul>
        </div></details>
    </div>
    <span v-if="pr.optionalChecksFailing" class="optional-check-warning"><Raw :html="icon('warning')" />{{ why }}</span>
    <div class="header-title"><Raw :html="avatar(authorLogin, undefined, avatarUrl)" /><h2 tabindex="0" aria-haspopup="menu">{{ title }}<template v-if="age">{{ " " }}<small>{{ age }}</small></template></h2></div>
    <div class="header-line phone-repo"><ReviewButton v-if="number" :title="`#${number}`" action="copyLink" kind="pr-number" /><Raw :html="stack" /><span>{{ repo }}</span><span class="header-spacer"></span><Raw :html="stats" /></div>
    <button v-if="head && base" type="button" class="branch-pill" data-detail="copyBranch" :title="`Copy ${head}`" :aria-label="`Copy branch name ${head}`">{{ base }} ← {{ head }}</button>
    <div class="phone-labels"><ReviewButton title="Manage labels" action="manageLabels" glyph="tag" kind="phone-label-trigger" /><div class="review-labels"><Raw v-for="label in shownLabels" :key="label.name ?? label" :html="prLabelChip(label)" /></div></div>
    <div class="phone-assignees"><ReviewButton title="Manage assignees" action="manageAssignees" glyph="person" kind="phone-label-trigger" /><div class="review-assignees"><span v-for="person in shownAssignees" :key="person.login" class="header-person assignee-chip" :title="person.name !== person.login ? `${person.name} (@${person.login})` : `@${person.login}`"><Raw :html="assigneeAvatar(person)" />{{ person.name }}</span></div></div>
    <DetailPathRules :state="state" />
  </header>
  <header v-else class="review-header desktop-header">
    <div class="header-line">
      <span v-if="rank" class="review-rank" :data-tier="rank.tier" :data-neutral="rank.neutral"><Raw :html="rank.icon" />{{ rank.text }}</span>
      <span v-if="pr.draft" class="review-rank draft-rank">Draft</span>
      <Raw :html="stack" />
      <details v-if="lines.length" class="rank-info"><summary title="Why is this ranked here?" :aria-label="why ? `${why}. Why is this ranked here?` : 'Why is this ranked here?'"><span v-if="why" class="rank-why" :class="{ 'optional-check-warning': pr.optionalChecksFailing }">{{ why }}</span><Raw :html="icon('info') || 'ⓘ'" /></summary>
        <div class="rank-info-panel mac-popover">
          <strong>Why this rank</strong>
          <ul><li v-for="line in lines" :key="line">{{ line }}</li></ul>
        </div></details>
      <span class="header-spacer"></span><span class="header-repo">{{ repo }}</span>
      <button v-if="head && base" type="button" class="branch-pill" data-detail="copyBranch" :title="`Copy ${head}`" :aria-label="`Copy branch name ${head}`">{{ base }} ← {{ head }}</button>
      <ReviewButton v-if="number" :title="`#${number}`" action="copyLink" kind="pr-number" />
      <ReviewButton title="Open in browser" action="browse" glyph="compass" kind="header-icon" hidden-title />
    </div>
    <div class="header-title">
      <ForwardMerge :source="forward" :target="base" />
      <h2 tabindex="0" aria-haspopup="menu">{{ title }}<template v-if="age">{{ " " }}<small>{{ age }}</small></template></h2>
      <div class="review-labels"><Raw v-for="label in shownLabels" :key="label.name ?? label" :html="prLabelChip(label)" /><span v-if="hiddenLabels.length" class="review-label-count" :title="hiddenLabels.map(item => item.name ?? item).join(', ')">+{{ hiddenLabels.length }}</span></div>
      <ReviewButton title="Manage labels" action="manageLabels" glyph="tag" kind="header-icon" hidden-title />
    </div>
    <DetailPathRules :state="state" />
    <div class="header-line header-reviewers"><span class="review-faces reviewer-roster"><span class="header-person"><Raw :html="avatar(authorName, authorInitials, avatarUrl)" />{{ authorName }}</span><span class="action-divider"></span><span class="assignee-roster"><span v-for="person in shownAssignees" :key="person.login" class="header-person assignee-chip" :title="`Assigned: ${person.name}${person.name !== person.login ? ` (@${person.login})` : ''}`"><Raw :html="assigneeAvatar(person)" />{{ person.name }}</span><span v-if="hiddenAssignees.length" class="review-label-count" :title="hiddenAssignees.map(item => item.name).join(', ')">+{{ hiddenAssignees.length }}</span><ReviewButton title="Manage assignees" action="manageAssignees" glyph="person" kind="header-icon" hidden-title /></span><span class="action-divider"></span><template v-for="item in roster" :key="item.person.login"><button v-if="item.status.ask" type="button" class="header-person reviewer-chip" data-detail="askReviewer" :data-value="item.person.login" :title="item.title" :aria-label="`Ask ${item.person.name} again`"><span class="reviewer-chip-avatar"><Raw :html="item.face" /><span :class="['reviewer-chip-status', item.status.tone]"><Raw :html="item.badge" /></span></span>{{ item.person.name }}</button><span v-else class="header-person reviewer-chip" :title="item.title"><span class="reviewer-chip-avatar"><Raw :html="item.face" /><span :class="['reviewer-chip-status', item.status.tone]"><Raw :html="item.badge" /></span></span>{{ item.person.name }}</span></template><ReviewButton title="Add reviewer" action="openReviewerPicker" glyph="personPlus" kind="header-icon" hidden-title /><span v-if="approval" class="team-approval" title="Required team approvals"><Raw :html="icon('people', '', 'person.2.fill')" /> {{ approval.approvals }}/{{ approval.required }} {{ approval.team }}</span></span><span class="header-spacer"></span><Raw :html="stats" /></div>
  </header>
</template>
