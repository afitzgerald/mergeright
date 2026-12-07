import { shallowReactive } from "vue";

// App state shared by app.js and the Vue regions replacing its renderers.
// Shallow: each engine refresh replaces `snapshot` whole, which is what re-renders.
export const store = shallowReactive({
  snapshot: undefined,
  bucket: "needsMyReview",
  ownerScope: "all",
  focusMode: false,
  // app.js's action handler, set once it starts; regions call store.dispatch("action").
  dispatch: undefined,
});
