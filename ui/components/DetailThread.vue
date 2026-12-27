<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { markdown, login } from "../markup.js";
import { lineLabel } from "../diff-comment.js";
import { avatar, relativeAge } from "../detail-model.js";
import { canResolveThread, pageControl } from "../detail-model-conversation.js";

// A review thread in the Conversation tab. `card` is the Mac disclosure card (line, status, count and
// the first comment while closed, over the diff hunk, comments and an inline Reply and Resolve row);
// `phone` is the iPhone thread (path link, status, plain comment rows, Reply and Resolve).
// Threads inside a diff are still drawn by detail.js.
const props = defineProps({
  state: { type: Object, required: true }, thread: { type: Object, required: true },
  variant: { type: String, default: "card" }, expanded: Boolean, nonBlocking: Boolean,
});

const comments = computed(() => props.thread.comments ?? []);
const first = computed(() => comments.value[0]);
const draft = computed(() => props.state.replyDraft(props.thread.id));
const canReply = computed(() => props.thread.viewerCanReply !== false);
const more = computed(() => pageControl(props.thread.commentsPage, "replies"));
const resolveTitle = computed(() => props.thread.resolved ? "Unresolve" : "Resolve");
const resolveAction = computed(() => props.thread.resolved ? "unresolveThread" : "resolveThread");
const where = computed(() => props.nonBlocking && props.thread.path
  ? `${props.thread.path}${props.thread.line ? `:${lineLabel(props.thread)}` : ""}`
  : props.thread.subjectType === "FILE" ? "File comment" : props.thread.line ? `Line ${lineLabel(props.thread)}` : "Thread");
const age = value => relativeAge(value, false, props.state.mobile);
const preview = computed(() => (first.value?.body ?? "").replace(/[*_`]/g, "").replace(/\s+/g, " "));
</script>

<template>
  <details v-if="variant === 'card'" :class="['thread-card', thread.resolved ? 'resolved' : nonBlocking ? 'author-comment' : 'unresolved']" :open="expanded">
    <summary><Raw :html="icon('chevron', '', 'chevron.right')" /><span class="thread-card-line">{{ where }}</span>
      <span v-if="thread.resolved" class="thread-card-status resolved"><Raw :html="icon('done', '', 'checkmark.circle.fill')" />Resolved</span>
      <span v-else class="thread-card-status"><Raw :html="icon('bubble', '', 'bubble.left.fill')" />{{ nonBlocking ? "Comment" : "Unresolved" }}</span>
      <span v-if="thread.outdated" class="muted thread-card-outdated">Outdated</span><small>{{ comments.length }} {{ comments.length === 1 ? "comment" : "comments" }}</small>
      <span v-if="first" class="thread-card-preview">{{ preview }}</span></summary>
    <div class="thread-card-body">
      <pre v-if="first?.diffHunk" class="thread-card-hunk">{{ first.diffHunk }}</pre>
      <div v-for="(item, index) in comments" :key="item.id ?? index" class="thread-card-comment"><header>
        <Raw :html="avatar(login(item.author), undefined, item.authorAvatar ?? item.author?.avatarUrl)" />
        <strong>{{ login(item.author) }}</strong><small>{{ age(item.createdAt) }}</small></header>
        <div class="markdown" v-html="markdown(item.body)"></div></div>
      <template v-if="more"><button v-if="more.cursor" class="secondary" type="button" data-detail="threadComments" :data-value="thread.id">Load more replies</button>
        <small v-else class="muted">Some replies are unavailable.</small></template>
      <form v-if="canReply" class="diff-thread-reply thread-card-reply" data-write="reply" :data-thread="thread.id">
        <textarea name="body" rows="1" aria-label="Reply" placeholder="Reply…" required :value="draft?.body ?? ''"></textarea>
        <button class="secondary" type="submit" :disabled="!draft?.body?.trim()">Reply</button>
      </form>
      <button v-if="canResolveThread(thread)" class="secondary" type="button" :data-detail="resolveAction" :data-value="thread.id">{{ resolveTitle }}</button></div>
  </details>
  <article v-else :class="['thread', 'phone-thread', thread.resolved ? 'resolved' : nonBlocking ? 'author-comment' : 'unresolved']">
    <button v-if="thread.path" type="button" class="thread-path" data-detail="file" :data-value="thread.path">
      <span>{{ thread.path }}{{ thread.line ? `:${lineLabel(thread)}` : "" }}</span><Raw :html="icon('chevron')" /></button>
    <div class="thread-labels">
      <span v-if="thread.resolved" class="thread-label resolved"><Raw :html="icon('doneFilled', '', 'checkmark.circle.fill')" /><span class="thread-status">Resolved</span></span>
      <span v-else :class="['thread-label', nonBlocking ? 'author-comment' : 'unresolved']"><Raw :html="icon('bubble', '', 'bubble.left.fill')" /><span class="thread-status">{{ nonBlocking ? "Comment" : "Unresolved" }}</span></span>
      <span v-if="thread.outdated" class="muted">Outdated</span></div>
    <div class="thread-comments">
      <div v-for="(item, index) in comments" :key="item.id ?? index" class="thread-comment">
        <header><Raw :html="avatar(login(item.author), undefined, item.authorAvatar)" /><strong>{{ login(item.author) }}</strong><small>{{ age(item.createdAt) }}</small></header>
        <div class="markdown" v-html="markdown(item.body)"></div></div>
      <template v-if="more"><button v-if="more.cursor" class="secondary" type="button" data-detail="threadComments" :data-value="thread.id">Load more replies</button>
        <small v-else class="muted">Some replies are unavailable.</small></template></div>
    <div class="thread-actions">
      <button v-if="canReply" class="secondary" type="button" data-detail="replyForm" :data-value="thread.id">Reply</button>
      <button v-if="canResolveThread(thread)" class="secondary" type="button" :data-detail="resolveAction" :data-value="thread.id">{{ resolveTitle }}</button></div>
    <div v-if="canReply" :data-reply="thread.id" :hidden="!draft?.open">
      <form data-write="reply" :data-thread="thread.id">
        <label><span class="sr-only">Write a reply…</span><textarea name="body" placeholder="Write a reply…" required :value="draft?.body ?? ''"></textarea></label>
        <div class="activity-actions"><button class="primary">Reply</button></div>
      </form></div>
  </article>
</template>
