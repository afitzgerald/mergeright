// Stands in for ui/settings-view.js in Node, which cannot load the Vue components.
// It records what Settings asked the view to draw; `ctx` is the latest snapshot.
export function stubView() {
  const view = {
    renders: [],
    get ctx() { return this.renders.at(-1)?.ctx; },
    mount: () => view,
    render(ctx, remount = true) { this.renders.push({ ctx, remount }); },
    clear() {},
    releaseSheet() {},
  };
  return view;
}
