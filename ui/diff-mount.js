// Mounts Vue into diff stream items. Hunkwork's mount(node) hook hands over the item's node; the
// stream runs the cleanup these return before it refills or drops the node. The app context comes
// from DetailPane, so the mounted trees share the app's plugins; the detail store goes in as a prop.
import { Fragment, Teleport, h, render } from "vue";
import DiffFileNotes from "./components/DiffFileNotes.vue";
import DiffGap from "./components/DiffGap.vue";
import DiffNotes from "./components/DiffNotes.vue";
import DiffOutdatedStrip from "./components/DiffOutdatedStrip.vue";

const kinds = { notes: DiffNotes, fileNotes: DiffFileNotes, outdated: DiffOutdatedStrip };

function mountVNode(vnode, container, appContext) {
  vnode.appContext = appContext;
  render(vnode, container);
  return () => render(null, container);
}

// The item's markup holds a `[data-diff-slot=i]` placeholder per slot ({ kind, props }); each
// slot's component renders into its placeholder.
export function mountSlots(node, slots, state, appContext) {
  if (!slots.length) return undefined;
  const container = node.ownerDocument.createElement("div");
  const teleports = slots.map(({ kind, props }, index) =>
    h(Teleport, { to: node.querySelector(`[data-diff-slot="${index}"]`) }, [h(kinds[kind], { state, ...props })]));
  return mountVNode(h(Fragment, teleports), container, appContext);
}

export function mountGap(node, gap, appContext) {
  return mountVNode(h(DiffGap, { gap }), node, appContext);
}
