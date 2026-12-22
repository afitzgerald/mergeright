<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import FileCommitSelect from "./FileCommitSelect.vue";
import ReviewButton from "./ReviewButton.vue";
import { icon } from "../icons.js";
import { label } from "../markup.js";
import { diffStats, source } from "../detail-model.js";
import { commitPicker, fileListView, fileMark } from "../detail-model-files.js";
import { pathRuleChip, pathRuleMark, rulesForFile } from "../path-rules.js";
import { fileScopes } from "../file-tree.js";

// The Files tab's list: the Mac tree with its scope menu and path filter, or the phone's
// flat list. Row clicks, bookmarks, scope and folder buttons are delegated on data-detail in
// detail.js. In-place changes (check results, bookmarks) bump `state.paints`.
const props = defineProps({ state: { type: Object, required: true }, phone: Boolean });
const view = computed(() => {
  void props.state.paints;
  return fileListView(props.state);
});
const picker = computed(() => commitPicker(props.state));
const chosen = computed(() => Boolean(props.state.path) && view.value.files.some(file => file.path === props.state.path));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const baseChanged = computed(() => `${source(props.state).baseRef} also changed this file. A conflict is likely here.`);
</script>

<template>
  <nav v-if="!state.mobile" id="mac-files-pane" class="file-list mac-file-list" :data-file-list-pr="state.selected" aria-label="Changed files">
    <div class="file-tools"><small>{{ plural(view.files.length, "file") }} · +{{ view.stats.additions }} −{{ view.stats.deletions }}<template v-if="view.marked"> · {{ view.marked }} bookmarked</template></small>
      <details class="review-more file-scope"><summary aria-label="Filter which files are listed" :class="view.memory.scope === 'all' ? '' : 'active'"><Raw :html="icon('scope', '', view.memory.scope === 'all' ? 'line.3.horizontal.decrease.circle' : 'line.3.horizontal.decrease.circle.fill')" /></summary>
        <div class="review-menu">
          <button v-for="[scope, title] in fileScopes" :key="scope" type="button" data-detail="fileScope" :data-value="scope" :aria-pressed="String(scope === view.memory.scope)"><Raw v-if="scope === view.memory.scope" :html="icon('check')" />{{ title }}</button>
          <button type="button" data-detail="flatFiles" :aria-pressed="String(view.memory.flat)"><Raw v-if="view.memory.flat" :html="icon('check')" />Flat list</button>
          <button type="button" data-detail="allFolders" :disabled="view.memory.flat">{{ view.memory.collapsed.size ? "Expand all folders" : "Collapse all folders" }}</button>
        </div></details></div>
    <div class="file-filter"><Raw :html="icon('search')" /><input type="search" aria-label="Filter path" data-file-filter
      :value="view.memory.filter" placeholder="Filter path"><ReviewButton v-if="view.memory.filter" title="Clear filter" action="clearFileFilter" glyph="cross" hidden-title /></div>
    <div class="mac-file-rows">
      <template v-for="row in view.rows" :key="row.directory ? `d:${row.directory}` : `f:${row.file.path}`">
        <button v-if="row.directory" type="button" class="file-directory" data-detail="fileFolder" :data-value="row.directory"
          :aria-expanded="String(!row.collapsed)" :style="{ '--file-depth': row.depth }"><Raw :html="icon(row.collapsed ? 'chevron' : 'down')" /><Raw :html="icon('files', '', 'folder')" />{{ row.name }}</button>
        <div v-else class="mac-file-row" :data-file-row="row.file.path" :data-status="row.file.status" :style="{ '--file-depth': row.depth }">
          <button type="button" :class="['review-control', 'file-row-bookmark', { marked: view.info.bookmarks.has(row.file.path) }]"
            :aria-label="view.info.bookmarks.has(row.file.path) ? 'Remove bookmark' : 'Bookmark'" :title="view.info.bookmarks.has(row.file.path) ? 'Remove bookmark' : 'Bookmark'"
            data-detail="bookmark" :data-value="row.file.path"><Raw :html="icon('bookmark', '', view.info.bookmarks.has(row.file.path) ? 'bookmark.fill' : 'bookmark')" /><span class="sr-only">{{ view.info.bookmarks.has(row.file.path) ? "Remove bookmark" : "Bookmark" }}</span></button>
          <button type="button" data-detail="file" :data-value="row.file.path" :title="row.file.path" :aria-current="String(row.file.path === state.path)">
            <span class="file-status" :aria-label="row.file.status">{{ fileMark(row.file) }}</span>
            <span class="file-file-name"><span class="file-name">{{ view.memory.flat ? row.file.path : row.file.path.split("/").at(-1) }}</span>
              <small v-if="row.file.previousPath && row.file.status === 'renamed'" class="old-file-name" :title="row.file.previousPath">was {{ row.file.previousPath }}</small></span>
          </button>
          <Raw v-for="rule in rulesForFile(view.rules, row.file)" :key="rule.name" :html="pathRuleMark(rule)" />
          <button v-if="view.info.unresolved.get(row.file.path)" type="button" class="file-comment-count" data-detail="fileComments" :data-value="row.file.path"
            :aria-label="`Show ${plural(view.info.unresolved.get(row.file.path), 'unresolved review thread')} in ${row.file.path}`"
            title="Jump to the first unresolved review thread"><Raw :html="icon('bubble', '', 'bubble.left.fill')" />{{ view.info.unresolved.get(row.file.path) }}</button>
          <span v-if="view.info.failing.has(row.file.path)" class="file-check-warning" role="img"
            :aria-label="view.info.exact.has(row.file.path) ? 'CI annotation' : 'Inferred from a failing check\'s log'"
            :title="view.info.exact.has(row.file.path) ? 'CI annotation' : 'Inferred from a failing check\'s log'"><Raw :html="icon('warning', '', 'exclamationmark.triangle.fill')" /></span>
          <span v-if="view.info.conflicts.has(row.file.path)" class="file-conflict-warning" role="img" :aria-label="baseChanged" :title="baseChanged"><Raw :html="icon('merge')" /></span>
          <Raw :html="diffStats(row.file, true)" />
        </div>
      </template>
      <p v-if="view.empty" :class="[view.empty.error ? 'error' : 'muted', { 'detail-loading': view.empty.loading, 'file-list-empty': view.empty.empty }]" :role="view.empty.loading ? 'status' : undefined"><template v-if="view.empty.strong"><strong>{{ view.empty.strong }}</strong><br></template>{{ view.empty.text }}<template v-if="view.empty.retry"> <button class="secondary" type="button" data-detail="reload" data-value="">Retry</button></template></p>
    </div>
  </nav>
  <nav v-else-if="!chosen" class="file-list" aria-label="Changed files">
    <label v-if="picker.show" class="phone-commit-picker"><Raw :html="icon('merge', '', 'arrow.triangle.branch')" />
      <span aria-hidden="true">{{ picker.title }}</span>
      <Raw :html="icon('selector')" /><FileCommitSelect :picker="picker" /></label>
    <div v-for="file in view.listed" :key="file.path" class="phone-file-row">
      <button type="button" class="review-control phone-file-bookmark" :aria-label="view.info.bookmarks.has(file.path) ? 'Remove bookmark' : 'Bookmark'" :title="view.info.bookmarks.has(file.path) ? 'Remove bookmark' : 'Bookmark'"
        data-detail="bookmark" :data-value="file.path"><Raw :html="icon('bookmark')" /><span>{{ view.info.bookmarks.has(file.path) ? "Remove bookmark" : "Bookmark" }}</span></button>
      <button type="button" data-detail="file" :data-value="file.path" :title="file.path" :aria-current="String(file.path === state.path)" :class="view.info.bookmarks.has(file.path) ? 'marked' : undefined">
        <Raw v-if="view.info.bookmarks.has(file.path)" :html="icon('bookmark', 'file-row-mark', 'bookmark.fill')" /><span class="file-file-name"><span class="file-name">{{ file.path }}</span>
          <small>{{ label(file.status) }} <Raw :html="diffStats(file, true)" /><template v-if="file.binary"> <span>binary</span></template><template v-if="view.info.unresolved.get(file.path)"> <span class="thread-unresolved"><Raw :html="icon('bubble', '', 'bubble.left.fill')" /> {{ view.info.unresolved.get(file.path) }}</span></template><template v-for="rule in rulesForFile(view.rules, file)" :key="rule.name"> <Raw :html="pathRuleChip(rule)" /></template></small></span>
        <Raw :html="icon('chevron')" />
      </button>
    </div>
    <p v-if="view.empty" :class="[view.empty.error ? 'error' : 'muted', { 'detail-loading': view.empty.loading }]" :role="view.empty.loading ? 'status' : undefined">{{ view.empty.text }}<template v-if="view.empty.retry"> <button class="secondary" type="button" data-detail="reload" data-value="">Retry</button></template></p>
  </nav>
</template>
