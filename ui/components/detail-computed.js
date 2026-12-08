import { computed as vueComputed } from "vue";
import { detailStore } from "../detail-store.js";

// `computed` for the detail sections. The pane keeps collections in place (the loaded detail,
// the drafts, the file list's memory), so a section's views read the store's `paints` ticker
// and recompute on every repaint, as a remount did before. Components persist across repaints.
export const computed = read => vueComputed(() => {
  void detailStore.paints;
  return read();
});
