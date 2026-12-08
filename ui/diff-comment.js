export function lineTarget(current, path, side, number, extend) {
  if (!path || !["LEFT", "RIGHT"].includes(side) || !Number.isSafeInteger(number) || number < 1) return;
  if (!extend || current?.path !== path) return {path, side, anchor: number, line: number, body: ""};
  if (current.side !== side) return current;
  const lower = Math.min(current.anchor, number);
  const upper = Math.max(current.anchor, number);
  return {...current, line: upper, startLine: lower < upper ? lower : undefined};
}

export function lineLabel(target) {
  if (target.subjectType === "FILE") return "File";
  return target.startLine && target.startLine !== target.line ? `${target.startLine}–${target.line}` : String(target.line);
}

// The heading over the composer's text box.
export function composerHeading(target) {
  return target.subjectType === "FILE" ? "Comment on this file" :
    `Comment on ${target.side === "LEFT" ? "deleted " : ""}${target.startLine ? "lines" : "line"} ${lineLabel(target)}`;
}
