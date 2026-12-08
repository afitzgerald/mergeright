import { icon } from "./icons.js";

const builtinIcons = {
  "builtin.failing": ["cross", "xmark.octagon"],
  "builtin.ready": ["done", "checkmark.seal"],
  "builtin.stale": ["overdue", "clock.badge.exclamationmark"],
  "builtin.blocked": ["personPlus", "person.fill.questionmark"],
};

export const customIcons = new Map([
  ["bookmark", "Bookmark"],
  ["branch", "Branch"],
  ["tag", "Tag"],
  ["people", "People"],
  ["clock", "Clock"],
  ["done", "Checkmark"],
  ["warning", "Warning"],
  ["flame", "Flame"],
]);

export function savedFilterIcon(filter) {
  const [shape, symbol] = builtinIcons[filter.id] ?? [customIcons.has(filter.icon) ? filter.icon : "bookmark"];
  return icon(shape, "", symbol);
}
