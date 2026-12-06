import {escape} from "./markup.js";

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

export function macInlineComposer(target, queuedCount) {
  const heading = target.subjectType === "FILE" ? "Comment on this file" :
    `Comment on ${target.side === "LEFT" ? "deleted " : ""}${target.startLine ? "lines" : "line"} ${lineLabel(target)}`;
  const disabled = target.body.trim() ? "" : "disabled";
  return `<section class="inline-composer mac-inline-composer"><form data-write="line">
    <label>${escape(heading)}<textarea name="body" required>${escape(target.body)}</textarea></label>
    <div class="activity-actions"><button type="button" class="secondary" data-detail="inlineForm">Cancel</button>
      <button class="secondary" name="mode" value="send" ${disabled}>Add single comment</button>
      <button class="primary" name="mode" value="queue" ${disabled}>${queuedCount ? "Add review comment" : "Start a review"}</button></div></form></section>`;
}
