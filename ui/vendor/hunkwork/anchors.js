export function lineAnchor(line, side) {
  const number = side === "LEFT" ? line?.left : line?.right;
  if (number != null) return { side, line: number };
}

// Context composes on the new side but can hold threads on either side.
export function commentAnchor(line) {
  return lineAnchor(line, line?.type === "removed" ? "LEFT" : "RIGHT");
}

export function threadAnchors(...lines) {
  const seen = new Set();
  const anchors = [];
  for (const line of lines) {
    for (const side of ["LEFT", "RIGHT"]) {
      const anchor = lineAnchor(line, side);
      if (!anchor) continue;
      const key = `${side}:${anchor.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      anchors.push(anchor);
    }
  }
  return anchors;
}

export function nextAnchor(ordered, previous) {
  if (!ordered.length) return undefined;
  const index = ordered.findIndex(anchor => anchor.side === previous?.side && anchor.line === previous?.line);
  return ordered[(index + 1) % ordered.length];
}
