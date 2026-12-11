import { bindCompactSidebar } from "glass-controls";
import { store } from "./store.js";

// The desktop sidebar's compact rail and hover shelf (glass-controls' compact sidebar). The snapshot's
// compactSidebar sets data-compact; sidebarShelf and focus mode turn the hover shelf off; shelfDelayMs is the
// hover delay. Returns bindCompactSidebar's { sync, close }: call sync() after the snapshot or focus mode changes.
export function bindSidebar(sidebar) {
  return bindCompactSidebar(sidebar, {
    compact: () => !!store.snapshot?.compactSidebar,
    enabled: () => store.snapshot?.sidebarShelf !== false && !store.focusMode,
    delay: () => store.snapshot?.shelfDelayMs ?? 150,
    onChange: (open) => document.body.classList.toggle("shelf-open", open),
  });
}
