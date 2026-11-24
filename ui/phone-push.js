export function pushedPRChange(id, before, after, { ranked, recentWrite, announced }) {
  if (after.includes(id)) return;
  if (ranked && before.length === after.length && before.every((row, i) => row === after[i])) return;
  if (recentWrite) {
    const index = before.indexOf(id);
    const kept = new Set(after);
    const next = index < 0 ? undefined :
      before.slice(index + 1).find(row => kept.has(row)) ?? before.slice(0, index).findLast(row => kept.has(row));
    return { action: "advance", next };
  }
  if (!ranked) return { action: "left" };
  if (!announced) return { action: "moved" };
}
