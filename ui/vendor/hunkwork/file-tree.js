// Pass files in directory-first order (see fileOrder).
export function fileTreeRows(files, {flat = false, collapsed = new Set()} = {}) {
  if (flat) return files.map(file => ({file, depth: 0}));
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
      const isCollapsed = collapsed.has(prefix);
      rows.push({directory: prefix, name, depth, collapsed: isCollapsed});
      if (isCollapsed) return;
      depth++;
    }
    for (const child of node.folders.values()) walk(child, prefix, depth);
    for (const file of node.files) rows.push({file, depth});
  }
  walk(root, "", 0);
  return rows;
}

export function filesConflictingWithBase(files, paths) {
  const changed = new Set(paths);
  return new Set(files.filter(file => changed.has(file.path) || changed.has(file.previousPath)).map(file => file.path));
}
