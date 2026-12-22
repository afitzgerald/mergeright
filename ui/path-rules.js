// Path rules on screen. The engine sends each rule's patterns as regex sources, so the open pull
// request marks its files with the same patterns the inbox used.
import { icon } from "./icons.js";
import { escape } from "./markup.js";
import { source } from "./detail-model.js";

const compiled = new Map();
function matches(pattern, path) {
  if (!compiled.has(pattern)) compiled.set(pattern, new RegExp(pattern, "i"));
  return compiled.get(pattern).test(path);
}

const plural = count => `${count} changed ${count === 1 ? "file" : "files"}`;

// The live inbox row wins: the loaded detail keeps the rules from when it was read.
export const pathRules = state => state.summary?.pathRules ?? source(state).pathRules ?? [];

export function rulesForFile(rules, file) {
  return rules.filter(rule => [file.path, file.previousPath].some(path => path &&
    rule.include.some(pattern => matches(pattern, path)) && !rule.exclude.some(pattern => matches(pattern, path))));
}

// Each matching rule with its files. `next` is the file a click opens: the first match, or the
// one after the open file.
export function ruleMatches(state) {
  const files = state.data?.files ?? [];
  return pathRules(state).map(rule => {
    const paths = files.filter(file => rulesForFile([rule], file).length).map(file => file.path);
    return { rule, count: paths.length, next: paths[(paths.indexOf(state.path) + 1) % paths.length] };
  }).filter(match => match.count);
}

const chipStyle = rule => `--pr-label-color:#${/^[\da-f]{6}$/i.test(rule.color) ? rule.color : "888888"}`;

export function pathRuleChip(rule, count) {
  const title = count === undefined ? `Matches the path rule ${rule.name}` : `${plural(count)} ${count === 1 ? "matches" : "match"} ${rule.name}`;
  return `<span class="pr-label-chip path-rule-chip" style="${chipStyle(rule)}" title="${escape(title)}">${icon("files")}<span class="path-rule-name">${escape(rule.name)}</span>${
    count === undefined ? "" : `<span class="path-rule-count">${count}</span>`}</span>`;
}

// The desktop file list has room for a mark only; its name is the tooltip and the label.
export function pathRuleMark(rule) {
  const title = escape(`Matches the path rule ${rule.name}`);
  return `<span class="file-rule-mark" role="img" style="${chipStyle(rule)}" title="${title}" aria-label="${title}"></span>`;
}
