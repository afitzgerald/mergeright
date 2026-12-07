import { shallowReactive } from "vue";

// App state shared by app.js and the Vue regions replacing its renderers.
// Shallow: each engine refresh replaces `snapshot` whole, which is what re-renders.
export const store = shallowReactive({
  snapshot: undefined,
  bucket: "needsMyReview",
  ownerScope: "all",
  focusMode: false,
  // Search text the current snapshot was requested with (app.js sets it with the snapshot).
  query: "",
  // Rows opened since their last update: { [pullRequestId]: epoch seconds }. Replace, do not mutate.
  readMarks: {},
  // app.js error text shown in the list while no snapshot has loaded yet.
  loadError: undefined,
  // createInboxActions() result (canApprove, refresh, close), set by app.js.
  rowActions: undefined,
  // app.js's action handler, set once it starts; regions call store.dispatch("action").
  dispatch: undefined,
});
