import { threadNeedsResolution } from "./review-thread.js";

export const fileScopes = new Map([
  ["all", "All files"],
  ["commented", "Only files with comments"],
  ["bookmarked", "Only bookmarked files"],
  ["failing", "Only files in failing checks"],
]);

export function newFileListMemory() {
  return {filter: "", flat: false, scope: "all", collapsed: new Set(), scroll: 0};
}

export function countFileThreads(threads, author) {
  const counts = new Map();
  for (const thread of threads ?? []) {
    if (threadNeedsResolution(thread, author) && thread.path) counts.set(thread.path, (counts.get(thread.path) ?? 0) + 1);
  }
  return counts;
}

export function filesNamedByChecks(files, reports) {
  const excerpts = reports.flatMap(report => report?.excerpt ?? []);
  const log = excerpts.join("\n");
  const counts = new Map();
  for (const file of files) {
    const name = file.path.split("/").at(-1);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Set(log ? files.filter(file => {
    const name = file.path.split("/").at(-1);
    return (file.path.includes("/") && log.includes(file.path)) || (counts.get(name) === 1 && log.includes(name));
  })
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
