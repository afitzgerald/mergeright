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
