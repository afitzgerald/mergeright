import { bindSeparator } from "glass-controls";

// The sidebar and list dividers. Each writes a width choice on the body; Enter or a double-click
// clears it back to the stylesheet's default, and a cancelled drag puts back the choice it started with.
export function installPaneResizing(body) {
  const panes = [...body.querySelectorAll("[data-pane-resize]")];
  const width = (element) => Math.round(element.getBoundingClientRect().width);
  const syncs = panes.map((handle) => {
    const sidebar = handle.dataset.paneResize === "sidebar";
    const choice = () => sidebar ? "--sidebar-width-choice" :
      body.classList.contains("compact") ? "--compact-list-width-choice" : "--list-width-choice";
    let drag;
    return bindSeparator(handle, {
      get: () => width(handle.parentElement),
      set: (value) => {
        body.style.setProperty(drag?.property ?? choice(), `${value}px`);
        sync(); // one pane's width moves the other's bounds
      },
      min: sidebar ? 200 : 320,
      max: () => sidebar ? Math.min(320, width(body) - 460) : width(body) - width(panes[0].parentElement) - 140,
      reset: () => body.style.removeProperty(choice()),
      onStart: () => {
        const property = choice();
        drag = { property, initial: body.style.getPropertyValue(property) };
        body.classList.add("pane-resizing");
      },
      onEnd: (cancelled) => {
        const { property, initial } = drag;
        drag = undefined;
        if (cancelled) {
          if (initial) body.style.setProperty(property, initial);
          else body.style.removeProperty(property);
        }
        body.classList.remove("pane-resizing");
        sync();
      },
    });
  });
  // A press focuses the handle, and both engines count that focus as :focus-visible. Mark a
  // pressed handle (the file list's divider too) so app.css skips its highlight until a key.
  body.addEventListener("pointerdown", (event) => event.target.closest?.("[data-pane-resize]")?.setAttribute("data-pointer", ""), true);
  body.addEventListener("keydown", (event) => event.target.removeAttribute?.("data-pointer"), true);
  const sync = () => { for (const each of syncs) each(); };
  window.addEventListener("resize", sync);
  return sync;
}
