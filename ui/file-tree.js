export const fileScopes = new Map([
  ["all", "All files"],
  ["commented", "Only files with comments"],
  ["bookmarked", "Only bookmarked files"],
  ["failing", "Only files in failing checks"],
]);

export function newFileListMemory() {
  return {filter: "", flat: false, scope: "all", collapsed: new Set(), scroll: 0};
}

export function countFileThreads(threads) {
  const counts = new Map();
  for (const thread of threads ?? []) {
    if (!thread.resolved && thread.path) counts.set(thread.path, (counts.get(thread.path) ?? 0) + 1);
  }
  return counts;
}

export function filesNamedByChecks(files, reports) {
  const excerpts = reports.flatMap(report => report?.excerpt ?? []);
  const log = excerpts.join("\n");
  return new Set(log ? files.filter(file => log.includes(file.path) || log.includes(file.path.split("/").at(-1)))
    .map(file => file.path) : []);
}

export function filesConflictingWithBase(files, paths) {
  const changed = new Set(paths);
  return new Set(files.filter(file => changed.has(file.path) || changed.has(file.previousPath)).map(file => file.path));
}

export function filterFileList(files, memory, {bookmarks, unresolved, failing}) {
  const query = memory.filter.trim().toLowerCase();
  return files.filter(file => {
    if (query && !file.path.toLowerCase().includes(query)) return false;
    switch (memory.scope) {
      case "bookmarked": return bookmarks.has(file.path);
      case "commented": return unresolved.has(file.path);
      case "failing": return failing.has(file.path);
      default: return true;
    }
  });
}

// Input already follows the directory-first order used by the diff page and the shortcuts.
export function fileTreeRows(files, memory) {
  if (memory.flat) return files.map(file => ({file, depth: 0}));
  const directory = name => ({name, folders: new Map(), files: []});
  const root = directory("");
  for (const file of files) {
    let node = root;
    const components = file.path.split("/");
    for (const part of components.slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, directory(part));
      node = node.folders.get(part);
    }
    node.files.push(file);
  }
  const rows = [];
  function walk(node, prefix, depth) {
    let name = node.name;
    if (name) {
      while (node.files.length === 0 && node.folders.size === 1) {
        node = node.folders.values().next().value;
        name += "/" + node.name;
      }
      prefix += (prefix ? "/" : "") + name;
      const collapsed = memory.collapsed.has(prefix);
      rows.push({directory: prefix, name, depth, collapsed});
      if (collapsed) return;
      depth++;
    }
    for (const child of node.folders.values()) walk(child, prefix, depth);
    for (const file of node.files) rows.push({file, depth});
  }
  walk(root, "", 0);
  return rows;
}
