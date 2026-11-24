import { patchLines, patchRange, sourceLines } from "./diff-search.js";

const planCache = new WeakMap();
const maxPatchLines = 20_000;
const edgeStep = 20;
const pageSize = 100;

function plan(file, hideWhitespace) {
  if (!file?.patch || file.binary || ["added", "removed", "deleted"].includes(file.status)) return;
  const hunks = [];
  let current;
  let changed = false;
  let rowCount = 0;
  for (const line of patchLines(file.patch)) {
    if (line.type === "range") {
      const range = patchRange(line.text);
      if (range) {
        const {left, right, oldCount, newCount} = range;
        current = {id: line.id, left: left + Number(oldCount === 0), right: right + Number(newCount === 0),
          oldCount, newCount, removed: 0, added: 0, context: 0, lines: []};
        hunks.push(current);
      } else if (current && !line.noNewline) return;
      continue;
    }
    if (!current || ++rowCount > maxPatchLines) return;
    if (line.type === "removed") { current.removed++; changed = true; }
    if (line.type === "added") { current.added++; changed = true; }
    if (line.type === "context") current.context++;
    if (line.right != null) current.lines.push(line);
  }
  if (!changed) return;
  let next = 1;
  for (const hunk of hunks) {
    if (!Number.isSafeInteger(hunk.right) || !Number.isSafeInteger(hunk.left) ||
        hunk.right < next || hunk.left < 1 ||
        hunk.removed + hunk.context !== hunk.oldCount || hunk.added + hunk.context !== hunk.newCount) return;
    next = hunk.right + hunk.newCount;
  }
  const visible = hideWhitespace ? new Set(patchLines(file.patch, true).map(line => line.id)) : null;
  const shown = visible ? hunks.filter(hunk => visible.has(hunk.id)) : hunks;
  if (!shown.length) return;
  const gaps = [];
  next = 1;
  for (const hunk of shown) {
    gaps.push({first: next, count: hunk.right - next, offset: hunk.left - hunk.right, before: hunk.id});
    next = hunk.right + hunk.newCount;
  }
  const last = shown.at(-1);
  gaps.push({first: next, count: null, offset: last.left + last.oldCount - next});
  return {hunks: shown, gaps};
}

export function diffContextPlan(file, hideWhitespace = false) {
  if (!file) return;
  let cached = planCache.get(file);
  if (!cached || cached.patch !== file.patch) {
    cached = {patch: file.patch, plans: new Map()};
    planCache.set(file, cached);
  }
  if (!cached.plans.has(hideWhitespace)) cached.plans.set(hideWhitespace, plan(file, hideWhitespace));
  return cached.plans.get(hideWhitespace);
}

export function expandDiffContext(plan, text) {
  if (typeof text !== "string") return;
  const lines = sourceLines(text);
  const {hunks, gaps} = plan;
  for (const hunk of hunks) {
    if (hunk.right + hunk.newCount - 1 > lines.length ||
        hunk.lines.some(line => line.text !== lines[line.right - 1])) return;
  }
  return {lines, gaps: gaps.map(gap => ({...gap, count: gap.count ?? lines.length + 1 - gap.first}))};
}

export function createDiffContext({readText, onReady}) {
  const cache = new Map();
  let active;
  let timer;
  const key = (scope, file, hideWhitespace) => JSON.stringify([scope, file.path, hideWhitespace]);

  function state(scope, file, hideWhitespace = false) {
    if (!file) return;
    const record = cache.get(key(scope, file, hideWhitespace));
    return record?.patch === file.patch ? record : undefined;
  }

  function select(scope, file, revision, delay = 400, hideWhitespace = false) {
    const model = revision?.id && revision.headSha && revision.baseRef && diffContextPlan(file, hideWhitespace);
    const previous = model && state(scope, file, hideWhitespace);
    if (previous && previous === active) return;
    clearTimeout(timer);
    active = undefined;
    if (!model) return;
    const address = key(scope, file, hideWhitespace);
    const record = previous ?? {patch: file.patch, settled: false, reveals: new Map()};
    cache.delete(address);
    cache.set(address, record);
    if (cache.size > 12) cache.delete(cache.keys().next().value);
    active = record;
    if (record.loading || record.settled) return;
    timer = setTimeout(async () => {
      record.loading = true;
      try {
        record.expansion = expandDiffContext(model, await readText({...revision, path: file.path}));
      } catch {
        // Keep the reserved row when the text couldn't be read.
      } finally {
        record.loading = false;
        record.settled = true;
        if (active === record) onReady();
      }
    }, delay);
  }

  function reveal(scope, file, index, edge, hideWhitespace = false) {
    const record = state(scope, file, hideWhitespace);
    const gap = record?.expansion?.gaps[index];
    if (!gap?.count) return false;
    const shown = record.reveals.get(index) ?? {top: 0, bottom: 0};
    const amount = Math.min(gap.count - shown.top - shown.bottom, edge ? edgeStep : pageSize);
    if (amount <= 0) return false;
    shown[edge === "bottom" ? "bottom" : "top"] += amount;
    record.reveals.set(index, shown);
    return true;
  }

  return {state, select, reveal};
}

export function contextSections(file, patchRows, state, hideWhitespace = false) {
  const model = diffContextPlan(file, hideWhitespace);
  if (!model) return [{rows: patchRows}];
  const {expansion, settled, reveals} = state ?? {};
  const gaps = expansion?.gaps ?? model.gaps;
  const sections = [];
  const rowIndex = new Map(patchRows.flatMap(([left, right], index) => {
    const row = left ?? right;
    return row.type === "range" ? [[row.id, index]] : [];
  }));
  let start = 0;
  for (const [index, gap] of gaps.entries()) {
    const stop = gap.before == null ? patchRows.length : rowIndex.get(gap.before);
    if (stop == null) continue;
    if (stop > start) sections.push({rows: patchRows.slice(start, stop)});
    start = stop;
    const count = gap.count ?? 0;
    const {top, bottom} = reveals?.get(index) ?? {top: 0, bottom: 0};
    const hidden = count - top - bottom;
    const contextRows = (first, length) => Array.from({length}, (_, index) => {
      const right = first + index;
      const line = {id: -right, type: "context", left: right + gap.offset, right, text: expansion.lines[right - 1]};
      return [line, line];
    });
    const anchor = hidden === 0 && top + bottom > 0 ? index : undefined;
    if (top) sections.push({rows: contextRows(gap.first, top), anchor});
    if (hidden > 0 || !top && !bottom && gap.before == null) {
      sections.push({gap: {index, hidden, live: Boolean(expansion && hidden), blank: settled && (!expansion || !hidden),
        above: gap.before != null, below: index > 0}});
    }
    if (bottom) sections.push({rows: contextRows(gap.first + count - bottom, bottom), anchor: top ? undefined : anchor});
  }
  return sections;
}

export function revealLabel(hidden) {
  if (!hidden) return "Show unchanged lines";
  if (hidden === 1) return "Show 1 unchanged line";
  if (hidden <= pageSize) return `Show ${hidden} unchanged lines`;
  return `Show ${pageSize} of ${hidden} unchanged lines`;
}

export { edgeStep };
