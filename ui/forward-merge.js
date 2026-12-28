// The head may be a temporary conflict-resolution branch. Use the merge
// title as a display hint, checking its destination against the actual base.
export function forwardMergeSource({ title, baseRef, headRef }) {
  if (!title || !baseRef) return;
  const text = title.trim();
  if (/^forward[ -]merge$/i.test(text) && headRef !== baseRef) return headRef;
  const merge = /^merge\s+(\S+)\s+into\s+(\S+)(?:\s+\(merge commit\))?$/i.exec(text)
    ?? /^forward[ -]merge:?\s+(\S+)\s+(?:into|to|→|->)\s+(\S+)$/i.exec(text);
  if (merge && merge[2] === baseRef && merge[1] !== baseRef) return merge[1];
}
