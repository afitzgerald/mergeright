import { createApp } from "vue";
import SavedFilters from "./SavedFilters.vue";

/**
 * Mount the Saved Filters dialog in a host element.
 * `commands` supplies async save, remove, move, and setHidden operations that
 * reject on failure. The host supplies filter snapshots through `setFilters`.
 * `getQuery` reads the inbox query, `onToggle(id)` applies a filter, and
 * `openSearchSyntax` opens the shared help with the editor as its target.
 * The returned `queryInput` and `suggestions` DOM nodes connect the shared
 * inbox search controller. `open()` opens the native dialog.
 */
export function mountSavedFilters(host, options) {
  const app = createApp(SavedFilters, options);
  const screen = app.mount(host);
  return {
    open: screen.open,
    setFilters: screen.setFilters,
    queryInput: screen.queryInput,
    suggestions: screen.suggestions,
    unmount: () => app.unmount(),
  };
}
