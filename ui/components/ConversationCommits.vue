<script setup>
import { avatar } from "../detail-model.js";
import { icon } from "../icons.js";
import { Raw } from "./Raw.js";
defineProps({ row: Object, age: String });
</script>

<template>
  <div v-if="row.commits.length === 1" class="timeline-event commit-line">
    <slot />
    <template v-if="row.author">
      <Raw :html="avatar(row.author, undefined, row.avatarUrl)" />
      <strong>{{ row.author }}</strong>
    </template>
    <span>{{ row.authorCount ? "authored" : "Commit" }} <code>{{ row.commits[0].sha }}</code></span>
    <p>{{ row.commits[0].subject }}</p><small>{{ age }}</small>
  </div>
  <details v-else class="timeline-event commit-line">
    <summary>
      <slot />
      <template v-if="row.author">
        <Raw :html="avatar(row.author, undefined, row.avatarUrl)" />
        <strong>{{ row.author }}</strong> authored {{ row.commits.length }} commits
      </template>
      <span v-else><strong>{{ row.commits.length }} commits</strong><template v-if="row.authorCount"> by {{ row.authorCount }} authors</template></span>
      <small>{{ age }}</small><Raw :html="icon('chevron', 'commit-chevron')" />
    </summary>
    <ol>
      <li v-for="(commit, at) in row.commits" :key="at">
        <template v-if="!row.author">
          <Raw v-if="commit.author" :html="avatar(commit.author, undefined, commit.avatarUrl)" />
          <strong>{{ commit.author || "Unknown author" }}</strong>{{ " " }}
        </template>
        <code>{{ commit.sha }}</code> {{ commit.subject }}
      </li>
    </ol>
  </details>
</template>
