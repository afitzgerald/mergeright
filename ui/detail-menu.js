import { icon } from "./icons.js";

// The context menus on the title and on a changed file row: Reka's menu on the desktop, the phone
// row menu on iPhone. One menu is open at a time, and it closes when the pane moves on.
export function createDetailMenu(ctx) {
  const { shared, element, mobile, session, loadPilot, getDesktopMenu, run, command } = ctx;
  let detailMenu;
  function fileListButton(filePath) {
    return [...element.querySelectorAll(".mac-file-row [data-detail=file]")].find(row => row.dataset.value === filePath);
  }

  function showTitleMenu(origin, x, y, keyboard = false) {
    void showDetailMenu("Pull request title actions", [["copyTitle", "Copy Title", "link"]], origin, x, y, keyboard);
  }

  function showFileMenu(row, x, y, keyboard) {
    const value = row.dataset.fileRow;
    const marked = (shared.data.bookmarks ?? []).includes(value);
    void showDetailMenu("Changed file actions", [
      ["copyFilePath", "Copy path"],
      ["bookmark", marked ? "Remove bookmark" : "Bookmark"],
      ["browseFiles", "Open in browser"],
    ], row.querySelector("[data-detail=file]"), x, y, keyboard, value);
  }

  function closeDetailMenu(restoreFocus = false) {
    detailMenu?.close(restoreFocus);
  }

  async function showDetailMenu(label, entries, origin, x, y, keyboard, value) {
    if (!origin || !shared.selected || (mobile && detailMenu?.origin === origin)) return;
    closeDetailMenu();
    const id = shared.selected;
    const generation = session.request;
    const listeners = new AbortController();
    let host;
    let unmount;
    const menu = detailMenu = { id, generation, tab: shared.tab, origin, value, close: finish };
    function finish(restoreFocus) {
      if (detailMenu !== menu) return;
      detailMenu = undefined;
      listeners.abort();
      unmount?.();
      host?.remove();
      if (restoreFocus && origin.isConnected) origin.focus({preventScroll:true});
    }
    const isCurrent = () => detailMenu === menu && shared.selected === id && session.request === generation && origin.isConnected;
    const items = entries.map(([action, label, glyph]) => ({
      label,
      ...(mobile && { glyph: icon(glyph) }),
      onSelect() {
        if (!isCurrent()) return menu.close(false);
        menu.close(true);
        void run(undefined, async () => {
          await command(action, value);
          // Bookmark reloads the file list; restore the row if focus was lost during that reload.
          if (action === "bookmark" && shared.selected === id && session.request === generation + 1 && document.activeElement === document.body) {
            fileListButton(value)?.focus({preventScroll:true});
          }
        });
      },
    }));
    // Reka owns desktop dismissal after it mounts. The phone host also accepts
    // outside taps without blocking the underlying detail controls.
    const capture = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerdown", event => {
      if (!host?.contains(event.target)) menu.close(false);
    }, capture);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || host?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      menu.close(true);
    }, capture);
    window.addEventListener("blur", () => menu.close(false), { signal: listeners.signal });
    try {
      if (mobile) {
        const pilot = await loadPilot();
        if (!isCurrent()) return finish(false);
        host = document.createElement("div");
        host.className = "row-menu phone-menu-surface detail-phone-menu";
        host.classList.toggle("keyboard-navigation", keyboard);
        host.addEventListener("keydown", event => {
          if (event.key === "Tab" && !event.defaultPrevented) finish(true);
        });
        host.style.setProperty("--menu-x", `${x}px`);
        host.style.setProperty("--menu-y", `${y}px`);
        document.body.append(host);
        unmount = pilot.mountPhoneRowMenu(host, {
          label, items,
          onClose: () => finish(true),
          onReady() {
            if (!isCurrent()) return finish(false);
            host.style.setProperty("--menu-width", `${host.offsetWidth}px`);
            host.style.setProperty("--menu-height", `${host.offsetHeight}px`);
          },
        });
        return;
      }
      const desktopMenu = await getDesktopMenu();
      if (!isCurrent()) return finish(false);
      listeners.abort();
      desktopMenu.open({ label, items: [items], anchor: () => new DOMRect(x, y, 0, 0), keyboard,
        collisionPadding: 6, onClose: finish });
      menu.close = restore => {
        if (detailMenu === menu) desktopMenu.close(restore);
      };
    } catch (cause) {
      finish(true);
      console.warn("Could not open the detail context menu", cause);
    }
  }

  function openDetailContext(event, keyboard = false) {
    const title = event.target.closest(".header-title h2");
    const row = !mobile && event.target.closest(".mac-file-row");
    if (!row && !title) return false;
    event.preventDefault();
    keyboard ||= !event.clientX && !event.clientY;
    const box = keyboard && (title ?? event.target).getBoundingClientRect();
    const x = keyboard ? box.left : event.clientX;
    const y = keyboard ? box.bottom : event.clientY;
    if (title) showTitleMenu(title, x, y, keyboard);
    else showFileMenu(row, x, y, keyboard);
    return true;
  }

  return { fileListButton, showTitleMenu, close: closeDetailMenu, openContext: openDetailContext, current: () => detailMenu };
}
