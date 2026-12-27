<script setup>
import { computed } from "vue";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { markdown, externalLink, dateLabel, label } from "../markup.js";
import { avatar, source } from "../detail-model.js";
import { threadNeedsResolution } from "../review-thread.js";
import { lineLabel } from "../diff-comment.js";
import { authorMonogram, canResolveThread, commentAuthor, inlineCommentTime } from "../detail-model-conversation.js";

// A review thread card. Inside diffs (`inDiff`) it is the compact card with an inline reply row; the
// Mac Conversation tab's settled threads draw it as a disclosure with the path. The reply draft
// lives in the detail state (state.replyDraft), the buttons carry data-detail and data-write
// attributes that #detail's delegated listeners handle.
const props = defineProps({
  state: { type: Object, required: true }, thread: { type: Object, required: true },
  inDiff: Boolean, inSheet: Boolean, showOutdated: { type: Boolean, default: true },
  expanded: Boolean, fixed: Boolean, anchor: { type: String, default: undefined }, reply: { type: Boolean, default: true },
});

const mobile = computed(() => props.state.mobile);
const displayNames = computed(() => !mobile.value && props.inDiff);
const canReply = computed(() => props.reply && props.thread.viewerCanReply !== false);
const draft = computed(() => props.state.replyDraft(props.thread.id));
const first = computed(() => props.thread.comments?.[0]);
const authorComment = computed(() => !props.thread.resolved &&
  !threadNeedsResolution(props.thread, props.state.data?.author ?? source(props.state).author));
const fixedCard = computed(() => props.fixed || props.inDiff && (!props.thread.resolved || props.inSheet));
const open = computed(() => !fixedCard.value && (!props.thread.resolved || props.expanded));
const resolvedSummary = computed(() => first.value
  ? `Resolved — ${commentAuthor(first.value, displayNames.value)}: ${Array.from((first.value.body ?? "").replace(/\s+/g, " ")).slice(0, 80).join("")}`
  : "Resolved thread");
const pathLabel = computed(() => `${props.thread.path || "Review thread"}${props.thread.line ? `:${lineLabel(props.thread)}` : ""}`);
const resolveTitle = computed(() => props.thread.resolved ? (props.inDiff ? "Unresolve" : "Reopen thread") : (props.inDiff ? "Resolve" : "Resolve thread"));
const resolveAction = computed(() => props.thread.resolved ? "unresolveThread" : "resolveThread");
const more = computed(() => {
  const page = props.thread.commentsPage;
  return !page || page.complete ? undefined : { cursor: Boolean(page.cursor) };
});
const author = item => commentAuthor(item, displayNames.value);
const when = item => props.inDiff ? inlineCommentTime(item, mobile.value) : externalLink(dateLabel(item.createdAt), item.url);
const face = item => avatar(author(item), displayNames.value ? authorMonogram(author(item)) : undefined, item.authorAvatar ?? item.author?.avatarUrl);
</script>

<template>
  <component :is="fixedCard ? 'article' : 'details'" :data-thread-anchor="anchor"
    :class="['thread', { 'diff-thread': inDiff }, thread.resolved ? 'resolved' : authorComment ? 'author-comment' : 'unresolved']"
    :data-resolved-thread="inDiff && !fixedCard ? thread.id : undefined" :open="fixedCard ? undefined : open">
    <component :is="fixedCard ? 'header' : 'summary'">
      <Raw v-if="inDiff" :html="icon(thread.resolved ? 'done' : 'bubble', '', thread.resolved ? 'checkmark.circle.fill' : 'bubble.left.fill')" />
      <span v-if="inDiff && !fixedCard" class="resolved-summary">{{ resolvedSummary }}</span>
      <span v-if="!inDiff">{{ pathLabel }}</span>
      <span v-if="inDiff && thread.subjectType === 'FILE'">File comment</span>
      <span class="thread-status">{{ thread.resolved ? "Resolved" : authorComment ? "Comment" : "Unresolved" }}</span>
      <template v-if="showOutdated && thread.outdated"> <span class="muted">Outdated</span></template>
    </component>
    <div class="thread-body">
      <article v-for="(item, index) in thread.comments ?? []" :key="item.id ?? index" class="activity">
        <header><Raw v-if="inDiff" :html="face(item)" /><strong>{{ author(item) }}</strong>
          <span v-if="item.state" class="tag">{{ label(item.state) }}</span>
          <small><Raw :html="when(item)" /></small></header>
        <div class="markdown" v-html="markdown(item.body)"></div>
      </article>
      <template v-if="more"><button v-if="more.cursor" class="secondary" type="button" data-detail="threadComments" :data-value="thread.id">Load more replies</button>
        <small v-else class="muted">Some replies are unavailable.</small></template>
      <form v-if="inDiff && !mobile && canReply" class="diff-thread-reply" data-write="reply" :data-thread="thread.id">
        <textarea name="body" rows="1" aria-label="Reply" placeholder="Reply…" required :value="draft?.body ?? ''"></textarea>
        <button class="secondary" type="submit" :disabled="!draft?.body?.trim()">Reply</button>
        <button v-if="canResolveThread(thread)" class="secondary" type="button" :data-detail="resolveAction" :data-value="thread.id">{{ resolveTitle }}</button></form>
      <template v-else>
        <div class="activity-actions">
          <template v-if="inDiff"><button v-if="canReply" class="secondary" type="button" data-detail="replyForm" :data-value="thread.id">Reply</button>
            <button v-if="canResolveThread(thread)" class="secondary" type="button" :data-detail="resolveAction" :data-value="thread.id">{{ resolveTitle }}</button></template>
          <template v-else><button v-if="canResolveThread(thread)" class="secondary" type="button" :data-detail="resolveAction" :data-value="thread.id">{{ resolveTitle }}</button>
            <button v-if="canReply" class="secondary" type="button" data-detail="replyForm" :data-value="thread.id">Reply</button></template>
        </div>
        <div v-if="canReply" :data-reply="thread.id" :hidden="!draft?.open">
          <form data-write="reply" :data-thread="thread.id">
            <label><span class="sr-only">Write a reply…</span><textarea name="body" placeholder="Write a reply…" required :value="draft?.body ?? ''"></textarea></label>
            <div class="activity-actions"><button class="primary">Reply</button></div>
          </form></div>
      </template>
    </div>
  </component>
</template>
