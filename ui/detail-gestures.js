// iPhone touch gestures on the detail pane: hold the title for its menu, swipe a file row to
// bookmark it, swipe from the left edge to go back and swipe the conversation to change pull request.
export function installPhoneGestures(ctx) {
  const { shared, element, session, menu, run, command, onClose, onSwipePR, showMessage } = ctx;
  let navigationSwipe;
  let fileSwipe;
  let revealedFile;
  let titleHold;
  const revealWidth = 76;

  function cancelTitleHold() {
    clearTimeout(titleHold?.timer);
    titleHold?.heading.classList.remove("title-touch-hold");
    titleHold = undefined;
  }
  element.addEventListener("pointerdown", event => {
    const heading = event.target.closest(".header-title h2");
    if (!heading || event.pointerType !== "touch" || !event.isPrimary) return;
    const {clientX: x, clientY: y, pointerId} = event;
    cancelTitleHold();
    heading.classList.add("title-touch-hold");
    titleHold = {heading, x, y, pointerId, timer:setTimeout(() => {
      if (heading.isConnected) menu.showTitleMenu(heading, x, y);
    }, 500)};
  });
  element.addEventListener("pointermove", event => {
    if (titleHold?.pointerId === event.pointerId &&
        Math.hypot(event.clientX - titleHold.x, event.clientY - titleHold.y) > 10) cancelTitleHold();
  });
  for (const event of ["pointerup", "pointercancel"]) element.addEventListener(event, cancelTitleHold);
  element.addEventListener("scroll", event => {
    if (!event.target.matches?.(".review-content")) return;
    cancelTitleHold();
    menu.close();
  }, true);

  function showFileAction(row, offset) {
    row.style.setProperty("--bookmark-offset", `${offset}px`);
    const action = row.querySelector(".phone-file-bookmark");
    action.tabIndex = offset ? 0 : -1;
    action.setAttribute("aria-hidden", String(!offset));
  }
  element.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const row = event.target.closest(".phone-file-row");
    if (revealedFile && revealedFile !== row) {
      showFileAction(revealedFile, 0);
      revealedFile = undefined;
    }
    if (!row || !event.target.closest('[data-detail="file"]')) return;
    fileSwipe = {row, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      initial: row === revealedFile ? revealWidth : 0};
  });
  element.addEventListener("pointermove", event => {
    if (fileSwipe?.pointer !== event.pointerId) return;
    const dx = event.clientX - fileSwipe.x;
    const dy = event.clientY - fileSwipe.y;
    if (!fileSwipe.active) {
      if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { fileSwipe = undefined; return; }
      if (Math.abs(dx) < 12 || dx < 0 && !fileSwipe.initial) return;
      fileSwipe.active = true;
      fileSwipe.row.setPointerCapture(event.pointerId);
    }
    fileSwipe.offset = Math.max(0, fileSwipe.initial + dx);
    showFileAction(fileSwipe.row, Math.min(revealWidth, fileSwipe.offset));
  });
  function settleFileSwipe(event) {
    if (fileSwipe?.pointer !== event.pointerId) return;
    const swipe = fileSwipe;
    fileSwipe = undefined;
    if (!swipe.active) return;
    const cancelled = event.type === "pointercancel";
    const open = cancelled ? Boolean(swipe.initial) : swipe.offset >= revealWidth / 2;
    revealedFile = open ? swipe.row : undefined;
    showFileAction(swipe.row, open ? revealWidth : 0);
    session.suppressedFileSwipe = {row: swipe.row, until: performance.now() + 400};
    if (cancelled || swipe.offset < 144) return;
    const action = swipe.row.querySelector(".phone-file-bookmark");
    // The row persists through the reload; close it here rather than rely on a repaint.
    revealedFile = undefined;
    showFileAction(swipe.row, 0);
    void run(action, () => command("bookmark", action.dataset.value));
  }
  element.addEventListener("pointerup", settleFileSwipe);
  element.addEventListener("pointercancel", settleFileSwipe);

  function resetNavigationSwipe() {
    navigationSwipe = undefined;
    element.style.removeProperty("--back-swipe-offset");
    element.classList.remove("back-swiping");
  }
  const swipeOverlay = "dialog[open], .review-more[open]";
  element.addEventListener("touchstart", event => {
    if (navigationSwipe) resetNavigationSwipe();
    const horizontalDiff = event.target.closest(".diff-stream-scroll");
    if (!shared.selected || event.defaultPrevented || event.touches.length !== 1 || menu.current() || element.querySelector(swipeOverlay) ||
        event.target.closest("button, input, textarea, select, a, summary, [contenteditable]") ||
        (horizontalDiff && horizontalDiff.scrollWidth > horizontalDiff.clientWidth)) return;
    const {clientX: x, clientY: y} = event.touches[0];
    const back = x - element.getBoundingClientRect().left <= 22;
    if (!back) {
      if (!onSwipePR || (shared.tab !== "conversation" && shared.tab !== "ticket")) return;
      // Let wide code blocks, tables and other carousels keep their own horizontal scroll.
      for (let target = event.target; target && target !== element; target = target.parentElement) {
        if (target.scrollWidth > target.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(target).overflowX)) return;
      }
    }
    navigationSwipe = {x, y, back, route: shared.tab, file: shared.path, id: shared.selected};
  }, {passive: true});
  element.addEventListener("touchmove", event => {
    const swipe = navigationSwipe;
    if (!swipe) return;
    if (menu.current()) return resetNavigationSwipe();
    if (event.defaultPrevented || !event.cancelable || event.touches.length !== 1) return resetNavigationSwipe();
    const dx = event.touches[0].clientX - swipe.x;
    const dy = event.touches[0].clientY - swipe.y;
    if (!swipe.active) {
      if (swipe.back ? Math.abs(dy) > 12 || dx < -10 : Math.abs(dy) >= 12 && Math.abs(dy) >= Math.abs(dx)) {
        return resetNavigationSwipe();
      }
      if (Math.abs(dx) < 12 || (!swipe.back && Math.abs(dx) < 1.5 * Math.abs(dy))) return;
      swipe.active = true;
      if (swipe.back) element.classList.add("back-swiping");
    }
    event.preventDefault();
    if (swipe.back) element.style.setProperty("--back-swipe-offset", `${Math.max(0, dx)}px`);
  }, {passive: false});
  element.addEventListener("touchend", event => {
    const swipe = navigationSwipe;
    if (!swipe) return;
    resetNavigationSwipe();
    if (!swipe.active || event.defaultPrevented || event.touches.length) return;
    event.preventDefault();
    if (swipe.id !== shared.selected || swipe.route !== shared.tab || swipe.file !== shared.path || menu.current() || element.querySelector(swipeOverlay)) return;
    const {clientX: x, clientY: y} = event.changedTouches[0];
    const dx = x - swipe.x;
    const distance = Math.min(96, element.clientWidth / 4);
    const report = cause => showMessage(String(cause));
    if (!swipe.back) {
      if (Math.abs(dx) >= distance && Math.abs(dx) >= 1.5 * Math.abs(y - swipe.y)) {
        onSwipePR(shared.selected, dx < 0 ? 1 : -1).catch(report);
      }
      return;
    }
    if (dx < distance) return;
    if (shared.tab === "conversation" || shared.tab === "ticket") onClose().catch(report);
    else command(shared.tab === "files" && shared.path ? "backFiles" : "backDetail").catch(report);
  }, {passive: false});
  element.addEventListener("touchcancel", () => {
    if (navigationSwipe) resetNavigationSwipe();
  }, {passive: true});
}
