// Stands in for ui/settings-view.js in Node, which cannot load the Vue components.
// `ctx` is the Settings state object that createSettings owns; tests assert on it.
export function stubView() {
  const view = {
    ctx: undefined,
    mount: ({ ctx }) => { view.ctx = ctx; return view; },
    flush: () => Promise.resolve(),
    releaseSheet() {},
  };
  return view;
}
