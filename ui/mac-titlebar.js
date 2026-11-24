export function installMacTitlebar(toolbar, invoke) {
  const control = 'button, input, [data-tauri-drag-region="false"]';
  const titlebarPress = (event) =>
    event.button === 0 && event.detail === 2 && !event.target.closest(control);
  let start;

  toolbar.addEventListener("mousedown", (event) => {
    start = undefined;
    if (!titlebarPress(event)) return;
    // Keep Tauri's single-press window drag. AppKit handles the double-click action.
    event.stopPropagation();
    start = { x: event.clientX, y: event.clientY };
  });
  toolbar.addEventListener("mouseup", (event) => {
    const press = start;
    start = undefined;
    if (!press || !titlebarPress(event)) return;
    event.stopPropagation();
    if (event.clientX !== press.x || event.clientY !== press.y) return;
    invoke("desktop_titlebar_double_click").catch(console.error);
  });
}
