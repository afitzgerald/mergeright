import { patchLines } from "./diff-search.js";

export function changeGroups(patch, hideWhitespace) {
  const groups = [];
  let run;
  for (const line of patchLines(patch, hideWhitespace)) {
    if (line.type === "added" || line.type === "removed") {
      if (!run) groups.push(run = []);
      run.push(line.id);
    } else if (line.noNewline && run) run.push(line.id);
    else run = undefined;
  }
  return groups;
}

// Initial stepping starts at the first edit in the current file. A file crossed
// into from its later neighbor lands on its last edit instead.
export function walkChange(paths, currentPath, direction, describe, { selected, arriving = false } = {}) {
  const start = paths.indexOf(currentPath);
  if (start < 0 || (direction !== 1 && direction !== -1)) return;
  const current = describe(currentPath);
  const groups = current?.groups ?? [];
  const previous = new Set(selected?.path === currentPath ? selected.ids : []);
  const active = groups.findIndex(group => group.some(id => previous.has(id)));

  const adjacent = (index) => {
    for (let at = index + direction; at >= 0 && at < paths.length; at += direction) {
      const target = describe(paths[at]);
      if (target?.waiting || target?.groups?.length) return { at, target };
    }
  };
  const landing = (at, groupList, index) => ({
    path: paths[at], ids: groupList[index], index, count: groupList.length,
    edge: index === (direction > 0 ? groupList.length - 1 : 0) && !adjacent(at) ? direction : 0,
  });

  if (current?.waiting) return { path: currentPath, waiting: true };
  const next = active < 0 ? arriving && direction < 0 ? groups.length - 1 : 0 : active + direction;
  if (groups[next]) return landing(start, groups, next);
  const match = adjacent(start);
  if (!match) return active >= 0 ? landing(start, groups, active) : { path: currentPath, edge: direction };
  const path = paths[match.at];
  if (match.target.waiting) return { path, waiting: true };
  const targetGroups = match.target.groups;
  return landing(match.at, targetGroups, direction > 0 ? 0 : targetGroups.length - 1);
}
