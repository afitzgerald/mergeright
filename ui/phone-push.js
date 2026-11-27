export function pushedPRChange(id, before, after, { ranked, recentWrite, announced, forwardOnly }) {
  if (after.includes(id)) return;
  if (ranked && before.length === after.length && before.every((row, i) => row === after[i])) return;
  if (recentWrite) {
    const index = before.indexOf(id);
    const kept = new Set(after);
    const forward = index < 0 ? undefined : before.slice(index + 1).find(row => kept.has(row));
    // forwardOnly: the last row stays open rather than jumping back to an older pull request.
    if (forwardOnly && !forward) return;
    const next = forward ?? (index < 0 ? undefined : before.slice(0, index).findLast(row => kept.has(row)));
    return { action: "advance", next };
  }
  if (!ranked) return { action: "left" };
  if (!announced) return { action: "moved" };
}
