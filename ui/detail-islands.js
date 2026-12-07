// Mounts the Vue detail sections into the placeholders detail.js leaves in its markup. Browser
// only: detail.js takes this as an option, so the Node tests that import it never load Vue.
import { h, render } from "vue";

// Every ui/components/Detail<Name>.vue (except DetailPane) is a section: <div data-island="name">
// in the legacy markup mounts DetailName with the shared state. Adding a section needs no edit here.
const files = import.meta.glob("./components/Detail*.vue", { eager: true });
const sections = Object.fromEntries(Object.entries(files)
  .filter(([path]) => !path.endsWith("/DetailPane.vue"))
  .map(([path, module]) => {
    const name = path.match(/Detail(\w+)\.vue$/)[1];
    return [name[0].toLowerCase() + name.slice(1), module.default];
  }));

export function createIslands(state) {
  return {
    mount(host, name, props) {
      render(h(sections[name], { state, ...props }), host);
    },
    unmount(host) {
      render(null, host);
    },
  };
}
