import { icon } from "./icons.js";

const trailingSwipeWidth = 78;
const approveSwipeWidth = 70;
const threshold = 40;
const holdDuration = 500;

export function createInboxActions({ rows, mobile, getDesktopMenu, getPhoneMenu, findRow, hasQueuedDraft, run }) {
  let open;
  let gesture;
  let suppressed;
  let swallowTouchEnd = false;
  let menuRow;
  let unmountPhoneMenu;
  const scrim = mobile ? document.createElement("div") : undefined;
  const menu = mobile ? document.createElement("div") : undefined;
  if (mobile) {
    scrim.className = "row-menu-scrim";
    scrim.hidden = true;
    scrim.setAttribute("aria-hidden", "true");
    menu.className = "row-menu inbox-phone-row-menu phone-menu-surface";
    menu.hidden = true;
    document.body.append(scrim, menu);
  }
  const invoke = (action, id) => {
    const row = findRow(id);
    if (!row || (action === "approve" && !canApprove(row))) return;
    return run(action, row);
  };
  const canApprove = (row) => row.viewerCanReview === true && !hasQueuedDraft(row.id);
  const rowButton = (id) => rows.querySelector(`[data-pr="${CSS.escape(id)}"]`);
  const shell = (id) => rows.querySelector(`[data-swipe-row="${CSS.escape(id)}"]`);

  function paint(element, offset, active = false) {
    if (!element) return;
    element.classList.toggle("swiping", active);
    element.classList.toggle("approve-revealed", offset > 0);
    element.style.setProperty("--swipe-offset", `${offset}px`);
    for (const region of element.querySelectorAll(".swipe-actions")) {
      const shown = !active && ((offset > 0 && region.classList.contains("leading")) ||
        (offset < 0 && region.classList.contains("trailing")));
      region.setAttribute("aria-hidden", String(!shown));
      for (const button of region.querySelectorAll("button")) button.tabIndex = shown ? 0 : -1;
    }
  }

  function closeSwipe() {
    if (open) paint(shell(open.id), 0);
    open = undefined;
  }

  function refresh() {
    if (menuRow) {
      const button = rowButton(menuRow);
      if (!button) closeMenu();
      else if (!mobile) button.classList.add("menu-open");
    }
    if (open && (open.offset < 0 || canApprove(findRow(open.id) ?? {}))) paint(shell(open.id), open.offset);
    else closeSwipe();
  }

  function placePhoneMenu(source) {
    const frame = source.getBoundingClientRect();
    const preview = source.cloneNode(true);
    preview.removeAttribute("data-pr");
    preview.removeAttribute("title");
    preview.inert = true;
    preview.classList.add("row-menu-preview");
    // UIKit lifts the row itself, shrunk to 92% about its centre, on a platter 16pt wider each
    // side: the row keeps its list wrapping and the platter lands on the row's own frame.
    const scale = 0.92, pad = 16;
    const left = source.parentElement.getBoundingClientRect().left + source.offsetLeft;
    preview.style.left = `${left - pad}px`;
    preview.style.width = `${frame.width + 2 * pad}px`;
    preview.style.setProperty("--preview-pad", `${pad}px`);
    preview.style.transform = `scale(${scale})`;
    scrim.replaceChildren(preview);
    scrim.hidden = false;

    const { paddingTop, paddingBottom, paddingLeft, paddingRight } = getComputedStyle(scrim);
    const top = parseFloat(paddingTop);
    const bottom = innerHeight - parseFloat(paddingBottom);
    const gap = 16;
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    const inset = preview.offsetHeight * (1 - scale) / 2;
    const previewHeight = preview.offsetHeight - 2 * inset;
    menu.style.maxHeight = `${Math.max(0, bottom - top - previewHeight - gap)}px`;
    const menuHeight = menu.offsetHeight;
    const naturalTop = clamp(frame.top + inset, top, bottom - previewHeight);
    const spaceAbove = naturalTop - top - gap;
    const spaceBelow = bottom - naturalTop - previewHeight - gap;
    const below = spaceBelow >= menuHeight || (spaceAbove < menuHeight && spaceBelow >= spaceAbove);
    const rowTop = below
      ? clamp(naturalTop, top, bottom - previewHeight - menuHeight - gap)
      : Math.min(bottom - previewHeight, Math.max(naturalTop, top + menuHeight + gap));
    const menuTop = below ? rowTop + previewHeight + gap : rowTop - menuHeight - gap;
    preview.style.top = `${rowTop - inset}px`;
    menu.style.left = `${clamp(left, parseFloat(paddingLeft), innerWidth - menu.offsetWidth - parseFloat(paddingRight))}px`;
    menu.style.top = `${clamp(menuTop, top, bottom - menuHeight)}px`;
  }

  function showMenu(row, x, y, source, keyboard) {
    const mountPhoneMenu = mobile && getPhoneMenu?.();
    const desktopMenu = !mobile && getDesktopMenu?.();
    if (!mountPhoneMenu && !desktopMenu) return;
    // The desktop row menu is shared with the detail pane: replace whatever it shows, whoever opened it.
    if (mobile) closeMenu();
    else desktopMenu.close();
    menuRow = row.id;
    const entries = mobile ? [
      ["copyLink", "Copy link", "link"], ["browser", "Open in browser", "compass"],
      ["muteAuthor", `Mute ${row.author}`, "person", "person.slash"],
    ] : [
      ["browser", "Open in Browser", "external"], ["copyLink", "Copy URL", "link"],
      row.headRef && ["copyBranch", "Copy Branch Name", "split"],
      row.ticketUrl && ["copyLinearLink", "Copy Linear Link", "link"],
      canApprove(row) && ["approve", "Approve", "done"], ["markRead", "Mark as Read", "check"],
      ["muteRepo", `Mute ${row.repo}`, "bell"], ["muteAuthor", `Mute ${row.author}`, "person"],
    ];
    // Context menu: plain titles on desktop, grouped by dividers (open/copy, review, mute).
    const group = (id) => /^(browser|copy)/.test(id) ? 0 : /^(approve|markRead)$/.test(id) ? 1 : 2;
    const items = entries.filter(Boolean);
    if (mountPhoneMenu) {
      menu.classList.toggle("keyboard-navigation", keyboard);
      menu.style.visibility = "hidden";
      menu.hidden = false;
      try {
        unmountPhoneMenu = mountPhoneMenu(menu, {
          label: "Pull request actions",
          items: items.map(([id, title, glyph, symbol]) => ({
            label: title,
            glyph: icon(glyph, "", symbol),
            onSelect() {
              if (menuRow !== row.id) return;
              closeMenu(true);
              invoke(id, row.id);
            },
          })),
          onReady() {
            placePhoneMenu(rowButton(row.id) ?? source);
            menu.style.visibility = "";
          },
          onClose: () => closeMenu(true),
        });
      } catch (error) {
        closeMenu(true);
        console.warn("Could not open the phone row menu", error);
      }
      return;
    }
    const groups = [];
    for (const [id, label] of items) {
      (groups[group(id)] ??= []).push({ label, onSelect: () => {
        if (menuRow !== row.id) return;
        desktopMenu.close(true);
        invoke(id, row.id);
      } });
    }
    rowButton(row.id)?.classList.add("menu-open");
    function onClose(restore) {
      menuRow = undefined;
      const button = rowButton(row.id);
      button?.classList.remove("menu-open");
      if (restore) button?.focus({ preventScroll: true });
    }
    try {
      desktopMenu.open({
        label: "Pull request actions", items: groups, anchor: () => new DOMRect(x, y, 0, 0), keyboard,
        onClose,
      });
    } catch (error) {
      closeMenu(true);
      if (menuRow === row.id) onClose(true);
      console.warn("Could not open the desktop row menu", error);
    }
  }

  function closeMenu(restoreFocus = false) {
    if (!mobile) {
      // Only a menu this list opened (menuRow, cleared by its onClose); the detail pane's is not ours.
      if (menuRow) getDesktopMenu?.()?.close(restoreFocus);
      return;
    }
    const id = menuRow;
    menuRow = undefined;
    menu.hidden = true;
    menu.style.visibility = "";
    const unmount = unmountPhoneMenu;
    unmountPhoneMenu = undefined;
    unmount?.();
    if (!scrim.hidden) {
      scrim.hidden = true;
      scrim.replaceChildren();
    }
    if (restoreFocus && id) rowButton(id)?.focus({ preventScroll: true });
  }

  function cancelHold() {
    clearTimeout(gesture?.hold);
  }

  function openRowMenu(row, x, y, keyboard = false) {
    const source = mobile ? shell(row.id)?.querySelector(".row") : undefined;
    if (mobile && !source) return;
    if (gesture?.id === row.id) {
      cancelHold();
      gesture.menu = true;
    }
    if (menuRow === row.id) return;
    closeSwipe();
    showMenu(row, x, y, source, keyboard);
  }

  rows.addEventListener("contextmenu", (event) => {
    const button = event.target.closest("[data-pr]");
    const row = findRow(button?.dataset.pr);
    if (!row) return;
    event.preventDefault();
    if (!mobile && !event.clientX && !event.clientY) {
      const rect = button.getBoundingClientRect();
      openRowMenu(row, rect.left, rect.bottom, true);
    } else {
      openRowMenu(row, event.clientX, event.clientY);
    }
  });
  rows.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing ||
        (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
    const button = event.target.closest("[data-pr]");
    const row = findRow(button?.dataset.pr);
    if (!row) return;
    event.preventDefault();
    const rect = button.getBoundingClientRect();
    openRowMenu(row, rect.left, rect.bottom, true);
  });
  scrim?.addEventListener("click", () => closeMenu(true));
  scrim?.addEventListener("contextmenu", (event) => event.preventDefault());
  menu?.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) menu.classList.add("keyboard-navigation");
    if (event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    menu.classList.add("keyboard-navigation");
    const buttons = [...menu.querySelectorAll("[role=menuitem]")];
    const step = event.shiftKey ? -1 : 1;
    const at = buttons.indexOf(document.activeElement);
    buttons[at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length]?.focus();
  }, true);
  rows.addEventListener("scroll", () => {
    cancelHold();
    closeMenu();
    if (!gesture?.active) closeSwipe();
  }, { passive: true });

  if (mobile) {
    document.addEventListener("pointerdown", (event) => {
      if (!menu.hidden && !scrim.contains(event.target) && !menu.contains(event.target)) closeMenu();
      if (open && !event.target.closest(`[data-swipe-row="${CSS.escape(open.id)}"]`)) closeSwipe();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.key !== "Escape" || !open) return;
      event.preventDefault();
      closeSwipe();
    });
    window.addEventListener("resize", () => closeMenu());
    rows.addEventListener("pointerdown", (event) => {
      cancelHold();
      const button = event.target.closest("[data-pr]");
      const element = button?.closest(".swipe-row");
      if (!element || !event.isPrimary || event.pointerType !== "touch") return;
      const id = button.dataset.pr;
      const prior = open?.id === id ? open.offset : 0;
      gesture = { id, element, prior, pointer: event.pointerId, x: event.clientX, y: event.clientY };
      const pressed = gesture;
      pressed.hold = setTimeout(() => {
        if (gesture !== pressed || !element.isConnected) return;
        const row = findRow(id);
        if (row) openRowMenu(row, pressed.x, pressed.y);
      }, holdDuration);
    });
    rows.addEventListener("pointermove", (event) => {
      if (!gesture || gesture.menu || event.pointerId !== gesture.pointer) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (Math.hypot(dx, dy) > 10) cancelHold();
      if (!gesture.active) {
        if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { gesture = undefined; return; }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
        const row = findRow(gesture.id);
        if (!row || (dx > 0 && !gesture.prior && !canApprove(row))) return;
        gesture.active = true;
        gesture.element.setPointerCapture?.(event.pointerId);
      }
      const canReveal = canApprove(findRow(gesture.id) ?? {});
      gesture.offset = Math.max(-2 * trailingSwipeWidth, Math.min(canReveal ? approveSwipeWidth : 0, gesture.prior + dx));
      paint(gesture.element, gesture.offset, true);
    });
    function end(event, cancelled = false) {
      if (!gesture || event.pointerId !== gesture.pointer) return;
      const { active, menu: held, offset, id, element } = gesture;
      cancelHold();
      gesture = undefined;
      if (!held && !active) return;
      suppressed = { id, until: performance.now() + 400 };
      if (held) {
        // The finger lifting after a long press must not reach the open menu as a tap: Android
        // follows touchend with emulated mouse events, a focus move and a click, and the menu
        // closes when focus leaves it. Cancelling the touchend drops those.
        swallowTouchEnd = true;
        return;
      }
      // A completed swipe only reveals controls. The action requires its own tap.
      const snap = cancelled || Math.abs(offset) < threshold ? 0 : offset > 0 ? approveSwipeWidth : -2 * trailingSwipeWidth;
      open = snap ? { id, offset: snap } : undefined;
      paint(element, snap);
    }
    rows.addEventListener("pointerup", end);
    rows.addEventListener("touchend", (event) => {
      if (!swallowTouchEnd) return;
      swallowTouchEnd = false;
      event.preventDefault();
    }, { passive: false });
    rows.addEventListener("pointercancel", (event) => end(event, true));
    rows.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      const action = button.dataset.rowAction;
      const id = button.closest(".swipe-row")?.dataset.swipeRow;
      if (action && open?.id === id && button.tabIndex === 0) {
        event.preventDefault();
        event.stopPropagation();
        closeSwipe();
        invoke(action, id);
      } else if (button.dataset.pr && ((suppressed?.id === id && performance.now() < suppressed.until) || open?.id === id)) {
        event.preventDefault();
        event.stopPropagation();
        if (open?.id === id && performance.now() >= (suppressed?.until ?? 0)) closeSwipe();
      }
    }, true);
  }

  // The rows themselves (and their swipe wrappers) are rendered by InboxList.vue.
  return { canApprove, refresh, close: () => { cancelHold(); closeSwipe(); closeMenu(); } };
}
