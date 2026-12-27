<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import ConversationActivity from "./ConversationActivity.vue";
import ConversationComment from "./ConversationComment.vue";
import DetailFailures from "./DetailFailures.vue";
import DetailThread from "./DetailThread.vue";
import DiffThread from "./DiffThread.vue";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { escape, login, markdown } from "../markup.js";
import { prLabelChip } from "../pr-labels.js";
import { avatar, relativeAge } from "../detail-model.js";
import { conversationView, reviewEvent } from "../detail-model-conversation.js";

// The Conversation tab: blockers (failing checks, change requests, unresolved threads, conflicts),
// the timeline and, on the phone, the description. Mac shows the opening post at the top of the
// timeline. `state` is the detail pane's shared state; detail.js repaints on every change.
const props = defineProps({ state: { type: Object, required: true } });

const view = computed(() => conversationView(props.state));
const mobile = computed(() => props.state.mobile);
const age = value => relativeAge(value, false, mobile.value);
const open = thread => view.value.pending.length === 1 || props.state.expandedThreads.has(thread.id);
const review = item => reviewEvent(item);
// Mac draws the gutter symbol on an opaque disc; the icon's own background is its mask.
const glyph = name => mobile.value ? icon(name) : `<span class="timeline-glyph">${icon(name)}</span>`;
const unavailable = control => `Some ${control.name} are unavailable.`;
</script>

<template>
    <DetailFailures v-if="view.phoneFailures" :state="state" />
    <section v-else-if="view.failedChecks.length" class="review-block conversation-card"><h3>Checks failing</h3>
      <ReviewButton v-for="item in view.failedChecks" :key="item.id ?? item.name" :title="item.name" action="tab" glyph="check" value="checks" kind="negative" /></section>
    <section v-if="view.pinned.length" class="review-block conversation-card"><h3>Changes requested</h3>
      <template v-for="(request, index) in view.pinned" :key="request.review.id ?? index">
        <p v-if="request.answeredBy" class="muted">Answered since — stands until {{ request.answeredBy }} reviews again</p>
        <ConversationComment v-if="mobile" :item="request.review" :can-quote="view.canQuote" />
        <ConversationActivity v-else :item="request.review" :can-quote="view.canQuote" />
        <p v-if="request.noSummary" class="muted">No summary.</p>
        <DetailThread v-for="thread in request.own" :key="thread.id" :state="state" :thread="thread" :variant="mobile ? 'phone' : 'card'" expanded />
        <template v-for="(reply, at) in request.replies" :key="reply.id ?? at">
          <ConversationComment v-if="mobile" :item="reply" :can-quote="view.canQuote" reply />
          <ConversationActivity v-else :item="reply" :can-quote="view.canQuote" />
        </template>
      </template></section>
    <section v-if="view.pending.length && mobile" class="review-block conversation-card"><h3>Unresolved threads ({{ view.pending.length }})</h3>
      <DetailThread v-for="thread in view.pending" :key="thread.id" :state="state" :thread="thread" variant="phone" /></section>
    <section v-else-if="view.pending.length" class="unresolved-threads"><h3><Raw :html="icon('bubble', '', 'exclamationmark.bubble.fill')" />
      {{ view.pending.length }} unresolved {{ view.pending.length === 1 ? "thread" : "threads" }}</h3>
      <div v-for="[file, list] in view.groups" :key="file" class="thread-group"><p class="thread-group-path">{{ file }}</p>
        <DetailThread v-for="thread in list" :key="thread.id" :state="state" :thread="thread" :expanded="open(thread)" /></div></section>
    <section v-if="view.conflict" class="review-block conversation-card"><h3>Conflicts</h3><p class="muted">Conflicts with {{ view.conflict }}</p></section>
    <section v-if="view.authorThreads.length" class="review-block conversation-card author-threads"><h3>Author comments</h3>
      <DetailThread v-for="thread in view.authorThreads" :key="thread.id" :state="state" :thread="thread" :variant="mobile ? 'phone' : 'card'" non-blocking /></section>

    <template v-if="mobile">
      <section v-if="view.timeline.length || view.settled.length" class="review-block conversation-card conversation-history"><h3>Conversation ({{ view.timeline.length }})</h3>
        <template v-for="(entry, index) in view.timeline" :key="index">
          <ConversationComment v-if="entry.kind === 'comment'" :item="entry.item" :can-quote="view.canQuote" />
          <div v-else-if="entry.kind === 'event'" class="timeline-event"><Raw :html="glyph(entry.row.glyph)" /><Raw :html="avatar(entry.row.actor, undefined, entry.row.avatarUrl)" /><strong>{{ entry.row.actor }}</strong><span>{{ entry.row.text }}</span><Raw v-if="entry.row.label" :html="prLabelChip(entry.row.label)" /><small>{{ age(entry.row.createdAt) }}</small></div>
          <div v-else-if="entry.row.commits.length === 1" class="timeline-event commit-line"><Raw :html="glyph('branch')" /><Raw v-if="entry.row.author" :html="avatar(entry.row.author, undefined, entry.row.avatarUrl) + `<strong>${escape(entry.row.author)}</strong>`" /><span>pushed <code>{{ entry.row.commits[0].sha }}</code></span><small>{{ age(entry.row.createdAt) }}</small>
            <p>{{ entry.row.commits[0].subject }}</p></div>
          <details v-else class="timeline-event commit-line"><summary><Raw :html="glyph('branch')" /><Raw v-if="entry.row.author" :html="avatar(entry.row.author, undefined, entry.row.avatarUrl) + `<strong>${escape(entry.row.author)}</strong>`" /><span>pushed {{ entry.row.commits.length }} commits</span><small>{{ age(entry.row.createdAt) }}</small></summary>
            <p v-for="(commit, at) in entry.row.commits" :key="at"><code>{{ commit.sha }}</code> {{ commit.subject }}</p></details>
        </template>
        <template v-if="view.settled.length">
          <button type="button" class="description-toggle" data-detail="resolvedConversation" :aria-expanded="view.showingResolved">{{ view.showingResolved ? "Hide resolved threads" : view.resolvedLabel }}</button>
          <template v-if="view.showingResolved"><DetailThread v-for="thread in view.settled" :key="thread.id" :state="state" :thread="thread" variant="phone" /></template>
        </template></section>
      <div v-if="view.pages.length" class="activity-actions conversation-pages"><template v-for="control in view.pages" :key="control.section">
        <button v-if="control.cursor" class="secondary" type="button" data-detail="conversationPage" :data-value="control.section">Load more {{ control.name }}</button>
        <small v-else class="muted">{{ unavailable(control) }}</small></template></div>
      <section v-if="view.body" class="review-block conversation-card description-card"><h3>Description</h3>
        <div :class="['markdown', { truncated: view.longBody && !view.descriptionExpanded }]" v-html="markdown(view.body)"></div>
        <button v-if="view.longBody" type="button" class="description-toggle" data-detail="description" :aria-expanded="view.descriptionExpanded">{{ view.descriptionExpanded ? "Less" : "More" }}</button></section>
    </template>
    <section v-else class="timeline-panel">
      <div class="opening-event"><Raw :html="avatar(view.displayAuthor, undefined, view.authorAvatarUrl)" /><article><header><strong>{{ view.displayAuthor }}</strong> opened this pull request <small>{{ age(view.created) }}</small></header>
        <div v-if="view.body" class="markdown" v-html="markdown(view.body)"></div></article></div>
      <template v-for="(entry, index) in view.timeline" :key="index">
        <div v-if="entry.kind === 'opening'" class="opening-event"><Raw :html="avatar(login(entry.item.author), undefined, entry.item.authorAvatar)" /><ConversationActivity :item="entry.item" :can-quote="view.canQuote" /></div>
        <div v-else-if="entry.kind === 'review'" class="timeline-event review-event"><span :class="['timeline-glyph', `tone-${review(entry.item).tone}`]"><Raw :html="icon(review(entry.item).glyph, '', review(entry.item).symbol)" /></span><Raw :html="avatar(review(entry.item).author, undefined, entry.item.authorAvatar)" /><strong>{{ review(entry.item).shown }}</strong><span>{{ review(entry.item).sentence }}</span><small>{{ age(entry.item.createdAt) }}</small></div>
        <div v-else-if="entry.kind === 'event'" class="timeline-event"><Raw :html="glyph(entry.row.glyph)" /><Raw :html="avatar(entry.row.actor, undefined, entry.row.avatarUrl)" /><strong>{{ entry.row.actor }}</strong><span>{{ entry.row.text }}</span><template v-if="entry.row.label"><Raw :html="prLabelChip(entry.row.label)" /><span>label</span></template><small>{{ age(entry.row.createdAt) }}</small></div>
        <div v-else-if="entry.row.commits.length === 1" class="timeline-event commit-line"><Raw :html="glyph('branch')" /><Raw v-if="entry.row.author" :html="avatar(entry.row.author, undefined, entry.row.avatarUrl) + `<strong>${escape(entry.row.author)}</strong>`" /><span>pushed <code>{{ entry.row.commits[0].sha }}</code></span>
          <p>{{ entry.row.commits[0].subject }}</p><small>{{ age(entry.row.createdAt) }}</small></div>
        <details v-else class="timeline-event commit-line"><summary><Raw :html="glyph('branch')" /><Raw v-if="entry.row.author" :html="avatar(entry.row.author, undefined, entry.row.avatarUrl) + `<strong>${escape(entry.row.author)}</strong>`" /><span>pushed {{ entry.row.commits.length }} commits</span><small>{{ age(entry.row.createdAt) }}</small></summary>
          <p v-for="(commit, at) in entry.row.commits" :key="at"><code>{{ commit.sha }}</code> {{ commit.subject }}</p></details>
      </template>
      <details v-if="view.settled.length" class="settled-threads"><summary>{{ view.resolvedLabel }}</summary>
        <DiffThread v-for="thread in view.settled" :key="thread.id" :state="state" :thread="thread" /></details>
      <div v-if="view.pages.length" class="activity-actions conversation-pages"><template v-for="control in view.pages" :key="control.section">
        <button v-if="control.cursor" class="secondary" type="button" data-detail="conversationPage" :data-value="control.section">Load more {{ control.name }}</button>
        <small v-else class="muted">{{ unavailable(control) }}</small></template></div></section>
  <p v-for="(message, index) in view.errors" :key="index" class="muted">{{ message }}</p>
</template>
