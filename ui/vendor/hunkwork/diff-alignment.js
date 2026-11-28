import { escape } from "./html.js";
import { patchLines } from "./diff-search.js";

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
const maxTokens = 2000;
const cache = new WeakMap();

function graphemes(text) {
  if (segmenter) return Array.from(segmenter.segment(text), ({ segment, index }) => ({ text: segment.normalize(), index }));
  let index = 0;
  return Array.from(text, (character) => {
    const part = { text: character, index };
    index += character.length;
    return part;
  });
}

function tokens(parts, start, end) {
  const result = [];
  const kind = text => /^[\p{L}\p{N}_]/u.test(text) ? "word" : /^\s+$/u.test(text) ? "space" : "punctuation";
  let i = start;
  while (i < end) {
    const from = i;
    const type = kind(parts[i].text);
    let text = parts[i++].text;
    while (type !== "punctuation" && i < end && kind(parts[i].text) === type) text += parts[i++].text;
    result.push({ text, from, to: i });
    if (result.length > maxTokens) break;
  }
  return result;
}

function matchedTokens(old, current) {
  const width = current.length + 1;
  // The caller caps the changed middle at 2,000 tokens per side.
  const lengths = new Uint16Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = current.length - 1; j >= 0; j--) {
      const at = i * width + j;
      lengths[at] = old[i].text === current[j].text ? lengths[at + width + 1] + 1 : Math.max(lengths[at + width], lengths[at + 1]);
    }
  }
  const left = new Set();
  const right = new Set();
  let i = 0;
  let j = 0;
  while (i < old.length && j < current.length) {
    if (old[i].text === current[j].text) {
      left.add(i++);
      right.add(j++);
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++;
    else j++;
  }
  return [left, right];
}

function unmatchedSpans(tokens, matches) {
  const spans = [];
  for (const [index, token] of tokens.entries()) {
    if (matches.has(index)) continue;
    const last = spans.at(-1);
    if (last?.[1] === token.from) last[1] = token.to;
    else spans.push([token.from, token.to]);
  }
  return spans;
}

export function inlineRanges(previous, next) {
  if (previous === next) return [[], []];
  const old = graphemes(previous);
  const current = graphemes(next);
  let start = 0;
  while (start < old.length && start < current.length && old[start].text === current[start].text) start++;
  let oldEnd = old.length;
  let currentEnd = current.length;
  while (oldEnd > start && currentEnd > start && old[oldEnd - 1].text === current[currentEnd - 1].text) {
    oldEnd--;
    currentEnd--;
  }
  let removed = oldEnd > start ? [[start, oldEnd]] : [];
  let added = currentEnd > start ? [[start, currentEnd]] : [];
  if (removed.length && added.length) {
    const left = tokens(old, start, oldEnd);
    const right = tokens(current, start, currentEnd);
    if (left.length <= maxTokens && right.length <= maxTokens) {
      const [leftMatches, rightMatches] = matchedTokens(left, right);
      removed = unmatchedSpans(left, leftMatches);
      added = unmatchedSpans(right, rightMatches);
    }
  }
  const visible = (parts, from = 0, to = parts.length) => {
    let count = 0;
    for (let i = from; i < to; i++) if (!/^\s+$/u.test(parts[i].text)) count++;
    return count;
  };
  const total = visible(old) + visible(current);
  const changed = removed.reduce((sum, [from, to]) => sum + visible(old, from, to), 0) +
    added.reduce((sum, [from, to]) => sum + visible(current, from, to), 0);
  if (changed * 2 > total) return [[], []];
  const offsets = (ranges, parts, size) => ranges.map(([from, to]) => [parts[from].index, parts[to]?.index ?? size]);
  return [offsets(removed, old, previous.length), offsets(added, current, next.length)];
}

const change = (line) => line?.type === "removed" || line?.type === "added";

function alignPatch(lines) {
  const pairs = [];
  const emphasis = new Map();
  let index = 0;
  while (index < lines.length) {
    if (!change(lines[index])) {
      const line = lines[index++];
      pairs.push([line, line]);
      continue;
    }
    const removed = [];
    const added = [];
    const markers = [];
    while (change(lines[index]) || lines[index]?.noNewline) {
      const line = lines[index++];
      if (line.noNewline) markers.push(line);
      else (line.type === "removed" ? removed : added).push(line);
    }
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const old = removed[i];
      const next = added[i];
      pairs.push([old, next]);
      if (!old || !next) continue;
      const [left, right] = inlineRanges(old.text, next.text);
      if (left.length) emphasis.set(old.id, left);
      if (right.length) emphasis.set(next.id, right);
    }
    for (const marker of markers) pairs.push([marker, marker]);
  }
  return { pairs, emphasis };
}

export function alignedFile(file, hideWhitespace, maxLines = Infinity) {
  const existing = cache.get(file);
  if (existing && existing.source === file.patch && existing.hideWhitespace === hideWhitespace &&
    existing.maxLines === maxLines) return existing;
  const lines = patchLines(file.patch, hideWhitespace, maxLines);
  const result = { source: file.patch, hideWhitespace, maxLines, lines, ...alignPatch(lines) };
  cache.set(file, result);
  return result;
}

export function emphasizeCode(text, ranges, code) {
  if (!ranges?.length) return code(text);
  return code(text, (fragment, start) => {
    if (!fragment) return "";
    let from = 0;
    let html = "";
    for (const [lower, upper] of ranges) {
      if (upper <= start) continue;
      if (lower >= start + fragment.length) break;
      const left = Math.max(0, lower - start);
      const right = Math.min(fragment.length, upper - start);
      html += escape(fragment.slice(from, left)) + `<span class="diff-emphasis">${escape(fragment.slice(left, right))}</span>`;
      from = right;
    }
    return html + escape(fragment.slice(from));
  });
}
