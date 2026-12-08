import { createStaticVNode } from "vue";

// Renders trusted markup (icons.js, inbox-format.js, pr-labels.js escape user text themselves)
// without a wrapper element, so converted markup keeps its original structure.
export function Raw({ html }) {
  if (!html) return null;
  const node = createStaticVNode(html, 1);
  node.key = html;
  return node;
}
Raw.props = ["html"];
