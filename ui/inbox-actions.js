import { escape } from "./markup.js";
import { icon } from "./icons.js";

const trailingSwipeWidth = 78;
const approveSwipeWidth = 70;
const threshold = 40;
const holdDuration = 500;

export function createInboxActions({ rows, menu, mobile, findRow, hasQueuedDraft, run }) {
  let open;
  let gesture;
  let suppressed;
  let menuRow;
  const scrim = mobile ? document.createElement("div") : undefined;
  if (scrim) {
    scrim.className = "row-menu-scrim";
    scrim.hidden = true;
    scrim.setAttribute("aria-hidden", "true");
    menu.before(scrim);
  }
  const invoke = (action, id) => {
    const row = findRow(id);
    if (!row || (action === "approve" && !canApprove(row))) return;
    return run(action, row);
  };
  const canApprove = (row) => row.viewerCanReview === true && !hasQueuedDraft(row.id);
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

  function wrap(row, markup) {
    if (!mobile) return markup;
    const action = (id, title, glyph) => `<button type="button" data-row-action="${id}" tabindex="-1">${glyph}<span>${title}</span></button>`;
    return `<div data-swipe-row="${escape(row.id)}" class="swipe-row">
      ${canApprove(row) ? `<div class="swipe-actions leading" aria-hidden="true">${action("approve", "Approve",
        `<span class="swipe-approve-icon">${icon("done", "", "checkmark.seal.fill")}</span>`)}</div>` : ""}
      <div class="swipe-actions trailing" aria-hidden="true">${action("browser", "Open", icon("compass"))}${action("muteRepo", "Mute repo", icon("bell"))}</div>
      ${markup}</div>`;
  }

  function refresh() {
    if (mobile && menuRow && !shell(menuRow)) closeMenu();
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

    const { paddingTop, paddingBottom } = getComputedStyle(scrim);
    const top = parseFloat(paddingTop);
    const bottom = innerHeight - parseFloat(paddingBottom);
    const gap = 16;
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    const inset = preview.offsetHeight * (1 - scale) / 2;
    const previewHeight = preview.offsetHeight - 2 * inset;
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
    menu.style.left = `${clamp(left, gap, innerWidth - menu.offsetWidth - gap)}px`;
    menu.style.top = `${clamp(menuTop, top, bottom - menuHeight)}px`;
  }

  function showMenu(row, x, y, source) {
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
    menu.innerHTML = items.map(([id, title, glyph, symbol], index) =>
      `${!mobile && index && group(id) !== group(items[index - 1][0]) ? '<hr role="separator">' : ""}<button type="button" role="menuitem" data-menu-action="${id}">${mobile ? icon(glyph, "", symbol) : ""}<span>${escape(title)}</span></button>`).join("");
    menu.classList.remove("keyboard-navigation");
    menu.hidden = false;
    if (mobile) {
      placePhoneMenu(source);
    } else {
      menu.style.left = `${Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 6))}px`;
      menu.style.top = `${Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6))}px`;
    }
    if (mobile) menu.querySelector("button")?.focus({ preventScroll: true });
    else {
      menu.tabIndex = -1;
      menu.focus({ preventScroll: true });
      rows.querySelector(`[data-pr="${CSS.escape(row.id)}"]`)?.classList.add("menu-open");
    }
  }

  function closeMenu(restoreFocus = false) {
    const id = menuRow;
    menu.hidden = true;
    rows.querySelector(".menu-open")?.classList.remove("menu-open");
    menuRow = undefined;
    if (scrim && !scrim.hidden) {
      scrim.hidden = true;
      scrim.replaceChildren();
    }
    if (restoreFocus && id) rows.querySelector(`[data-pr="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  function cancelHold() {
    clearTimeout(gesture?.hold);
  }

  function openRowMenu(row, x, y) {
    const source = mobile ? shell(row.id)?.querySelector(".row") : undefined;
    if (mobile && !source) return;
    if (gesture?.id === row.id) {
      cancelHold();
      gesture.menu = true;
    }
    if (menuRow === row.id) return;
    closeSwipe();
    showMenu(row, x, y, source);
  }

  rows.addEventListener("contextmenu", (event) => {
    const button = event.target.closest("[data-pr]");
    const row = findRow(button?.dataset.pr);
    if (!row) return;
    event.preventDefault();
    openRowMenu(row, event.clientX, event.clientY);
  });
  scrim?.addEventListener("click", () => closeMenu(true));
  scrim?.addEventListener("contextmenu", (event) => event.preventDefault());
  menu.addEventListener("click", (event) => {
    const action = event.target.closest("[data-menu-action]")?.dataset.menuAction;
    if (!action || !menuRow) return;
    const id = menuRow;
    closeMenu(mobile);
    invoke(action, id);
  });
  menu.addEventListener("keydown", (event) => {
    const tab = mobile && event.key === "Tab";
    if (!tab && !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    menu.classList.add("keyboard-navigation");
    const buttons = [...menu.querySelectorAll("button")];
    const step = event.key === "ArrowDown" || (tab && !event.shiftKey) ? 1 : -1;
    const at = buttons.indexOf(document.activeElement);
    buttons[at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length]?.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !scrim?.contains(event.target) && !menu.contains(event.target)) closeMenu();
    if (open && !event.target.closest(`[data-swipe-row="${CSS.escape(open.id)}"]`)) closeSwipe();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (menu.hidden && !open)) return;
    event.preventDefault();
    closeMenu(true);
    closeSwipe();
  });
  rows.addEventListener("scroll", () => {
    cancelHold();
    closeMenu();
    if (!gesture?.active) closeSwipe();
  }, { passive: true });

  if (mobile) {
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
      if (held) return;
      // A completed swipe only reveals controls. The action requires its own tap.
      const snap = cancelled || Math.abs(offset) < threshold ? 0 : offset > 0 ? approveSwipeWidth : -2 * trailingSwipeWidth;
      open = snap ? { id, offset: snap } : undefined;
      paint(element, snap);
    }
    rows.addEventListener("pointerup", end);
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

  return { wrap, refresh, close: () => { cancelHold(); closeSwipe(); closeMenu(); } };
}
