const names = new Intl.Collator(undefined, { numeric: true });

export function fileOrder(files) {
  return files.map(file => [file, file.path.split("/")]).sort(([, left], [, right]) => {
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const leftFile = i === left.length - 1;
      const rightFile = i === right.length - 1;
      if (leftFile !== rightFile) return leftFile ? 1 : -1;
      const order = names.compare(left[i], right[i]);
      if (order) return order;
    }
    return 0;
  }).map(([file]) => file);
}

export function patchRange(text) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
  if (match) return {left: Number(match[1]), oldCount: Number(match[2] ?? 1),
    right: Number(match[3]), newCount: Number(match[4] ?? 1)};
}

export function sourceLines(text) {
  const lines = text.split(text.includes("\n") ? /\r?\n/ : "\r");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function patchLines(patch, hideWhitespace = false, maxLines = Infinity) {
  if (typeof patch !== "string" || !patch) return [];
  let left;
  let right;
  const source = sourceLines(patch);
  if (source.length > maxLines) source.length = maxLines;
  const lines = source.map((text, id) => {
    const range = patchRange(text);
    if (range) {
      left = range.left;
      right = range.right;
      return { type: "range", text, id };
    }
    if (left === undefined) return { type: "range", text, id };
    if (text.startsWith("\\")) return { type: "range", text: text.slice(1).trim(), id, noNewline: true };
    const marker = text[0];
    if (marker === "+") return { type: "added", right: right++, text: text.slice(1), id };
    if (marker === "-") return { type: "removed", left: left++, text: text.slice(1), id };
    if (marker === " " || !marker) return { type: "context", right: right++, left: left++, text: text.slice(1), id };
    return { type: "range", text, id };
  });
  if (!hideWhitespace) return lines;
  const output = [];
  // Unicode horizontal whitespace (Zs plus tab), and the zero-width space.
  const strip = text => text.replace(/[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, "").normalize();
  let hunkStart;
  let hasChanges = false;
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (line.type === "range" && patchRange(line.text)) {
      if (hunkStart === undefined) output.length = 0;
      else if (!hasChanges) output.length = hunkStart;
      hunkStart = output.length;
      hasChanges = false;
    }
    if (line.type !== "removed") {
      hasChanges ||= line.type === "added";
      output.push(line);
      at++;
      continue;
    }
    const removed = [];
    const added = [];
    while (lines[at]?.type === "removed") removed.push(lines[at++]);
    while (lines[at]?.type === "added") added.push(lines[at++]);
    const hidden = new Set();
    for (let i = 0; i < Math.min(removed.length, added.length); i++) {
      if (strip(removed[i].text) === strip(added[i].text)) hidden.add(i);
    }
    hasChanges ||= hidden.size < Math.max(removed.length, added.length);
    for (const changes of [removed, added]) {
      changes.forEach((line, index) => {
        if (!hidden.has(index)) output.push(line);
      });
    }
  }
  if (hunkStart !== undefined && !hasChanges) output.length = hunkStart;
  return output;
}

function literalPattern(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

// Unlike the DOM controller, this works in a worker or as a cancellable background task.
export async function findMatches(files, query, {hideWhitespace = false, signal} = {}) {
  signal?.throwIfAborted();
  if (!query) return [];
  const literal = literalPattern(query);
  const matches = [];
  let scanned = 0;
  for (const file of files) {
    for (const line of patchLines(file.patch, hideWhitespace)) {
      if (++scanned % 1024 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      if (line.type === "range") continue;
      for (const hit of line.text.matchAll(literal)) {
        matches.push({path: file.path, row: line.id, from: hit.index, to: hit.index + hit[0].length, index: matches.length});
      }
    }
  }
  return matches;
}

export function createDiffSearch() {
  let query = "";
  let active;
  let matches = [];
  let matchesByFile = new Map();
  let cached;
  const painted = new WeakMap();

  function setQuery(next) {
    if (next === query) return;
    query = next;
    active = undefined;
  }

  function update(files, hideWhitespace, maxLines = Infinity) {
    const unchanged = cached?.query === query && cached.hideWhitespace === hideWhitespace &&
      cached.maxLines === maxLines &&
      files.length === cached.files.length && files.every((file, index) =>
        file.path === cached.files[index].path && file.patch === cached.files[index].patch);
    if (unchanged) return;
    cached = { query, hideWhitespace, maxLines, files };
    const previous = active;
    active = undefined;
    matches = [];
    matchesByFile = new Map();
    if (!query) return;
    const literal = literalPattern(query);
    for (const file of files) {
      const rows = new Map();
      for (const line of patchLines(file.patch, hideWhitespace, maxLines)) {
        if (line.type === "range") continue;
        for (const hit of line.text.matchAll(literal)) {
          const match = { path: file.path, row: line.id, from: hit.index, to: hit.index + hit[0].length, index: matches.length };
          if (!rows.has(line.id)) rows.set(line.id, []);
          rows.get(line.id).push(match);
          matches.push(match);
          if (previous?.path === match.path && previous.row === match.row && previous.from === match.from) active = match;
        }
      }
      if (rows.size) matchesByFile.set(file.path, rows);
    }
  }

  function step(path, delta = 1) {
    if (!matches.length) return;
    if (active?.path === path) {
      active = matches[(active.index + delta + matches.length) % matches.length];
      return active;
    }
    const files = cached.files;
    const start = files.findIndex(file => file.path === path);
    const before = new Set(files.slice(0, Math.max(0, start)).map(file => file.path));
    if (delta < 0) {
      const at = matches.findLastIndex(match => match.path === path || before.has(match.path));
      active = matches[at < 0 ? matches.length - 1 : at];
    } else active = matches.find(match => !before.has(match.path)) ?? matches[0];
    return active;
  }

  function summary() {
    if (!query) return "";
    if (!matches.length) return "No results";
    return active ? `${active.index + 1} of ${matches.length}` : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`;
  }

  function paint(element, path) {
    const rows = matchesByFile.get(path);
    for (const code of element.querySelectorAll("[data-diff-line]")) {
      const prior = painted.get(code);
      const hits = rows?.get(Number(code.dataset.diffLine));
      if (hits === prior?.hits) {
        if (hits) {
          code.querySelectorAll("mark[data-find-index]").forEach((mark) => {
            mark.classList.toggle("current-match", Number(mark.dataset.findIndex) === active?.index);
          });
        }
        continue;
      }
      if (prior) code.innerHTML = prior.html;
      if (!hits) { painted.delete(code); continue; }
      painted.set(code, { html: code.innerHTML, hits });
      markText(code, hits, active?.index);
    }
  }

  return { setQuery, update, step, summary, paint, clearPosition() { active = undefined; }, get query() { return query; } };
}

function markText(code, hits, current) {
  const document = code.ownerDocument;
  const walker = document.createTreeWalker(code, 4); // NodeFilter.SHOW_TEXT
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let offset = 0;
  let first = 0;
  for (const node of nodes) {
    const text = node.data;
    const start = offset;
    const end = offset += text.length;
    while (first < hits.length && hits[first].to <= start) first++;
    if (first >= hits.length || hits[first].from >= end) continue;
    const replacement = document.createDocumentFragment();
    let copied = 0;
    for (let i = first; i < hits.length && hits[i].from < end; i++) {
      const hit = hits[i];
      const from = Math.max(0, hit.from - start);
      const to = Math.min(text.length, hit.to - start);
      replacement.append(text.slice(copied, from));
      const mark = document.createElement("mark");
      mark.className = hit.index === current ? "diff-match current-match" : "diff-match";
      mark.dataset.findIndex = hit.index;
      mark.textContent = text.slice(from, to);
      replacement.append(mark);
      copied = to;
    }
    replacement.append(text.slice(copied));
    node.replaceWith(replacement);
  }
}
