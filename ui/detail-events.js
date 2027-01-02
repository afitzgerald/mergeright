import { reviewerStatuses } from "./reviewer-picker.js";
import { filePreviewKind } from "./file-preview.js";
import { zoomKeyStep } from "./reading-zoom.js";

// The delegated listeners on #detail (and the Mac document shortcuts). Buttons carry
// data-detail; a click runs its command. Typing, toggles, keys and submits keep the drafts and
// open/closed memory in the shared state.
export function installEvents(ctx) {
  const {
    element, mobile, mac, command, session, shared, switchFile, onClose, showMessage, labelPicker, assigneePicker, reviewerPicker,
    currentRoster, run, menu: detailMenu, expandedThreads, applyPendingContext, mentions, drafts, inlineDrafts,
    inlineKey, repaint, scrollPosition, diffSearch, applyDiffFind, stepDiffFind, selectDiffScope, readingZoom,
    isFolded, scopedFiles, shortcut, submit,
  } = ctx;
  element.addEventListener("submit", submit);
  const copiedTimers = new WeakMap();
  element.addEventListener("click", (event) => {
    if (mobile && event.target.matches?.(".pr-action-menu[open]")) {
      event.target.open = false;
      event.target.querySelector("summary")?.focus({preventScroll:true});
      return;
    }
    if (event.target.matches?.("dialog.merge-confirmation")) {
      const bounds = event.target.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) {
        void command("cancelCompose");
        return;
      }
    }
    const control = event.target.closest("button[data-detail]");
    const commentLine = !control && (mobile || event.target.closest(".diff-number"))
      ? event.target.closest(".diff-row")?.querySelector(".diff-comment") : undefined;
    if (mobile && session.suppressedFileSwipe && performance.now() < session.suppressedFileSwipe.until &&
        control?.dataset.detail === "file" && event.target.closest(".phone-file-row") === session.suppressedFileSwipe.row) return;
    const section = event.target.closest("[data-stream-file]");
    if (section?.dataset.streamFile && section.dataset.streamFile !== shared.path && (control || commentLine)) {
      switchFile(section.dataset.streamFile);
    }
    if (control?.dataset.detail === "back") onClose().catch((cause) => showMessage(String(cause)));
    else if (control?.dataset.detail === "manageLabels") {
      if (shared.selected && !shared.busy) labelPicker.open(shared.selected);
    }
    else if (control?.dataset.detail === "manageAssignees") {
      if (shared.selected && !shared.busy) assigneePicker.open(shared.selected);
    }
    else if (control?.dataset.detail === "openReviewerPicker") {
      if (shared.selected && shared.data && !shared.busy) reviewerPicker.open(shared.selected);
    }
    else if (control?.dataset.detail === "askReviewer") {
      if (!shared.selected || shared.busy) return;
      const person = currentRoster().find(person => person.login === control.dataset.value);
      if (person && reviewerStatuses[person.status].ask) reviewerPicker.open(shared.selected, person.login, person);
    }
    else if (control) run(control, async () => {
      // A disclosure menu closes when one of its commands runs: the menus persist across repaints.
      const disclosure = (mobile && control.closest?.(".pr-action-menu")) ||
        control.closest?.(".pr-action-menu, .merge-methods, .file-scope, .pull-diff-options");
      const trigger = disclosure?.querySelector("summary") ?? control;
      if (disclosure) {
        disclosure.open = false;
        trigger.focus({preventScroll:true});
      }
      const result = await command(control.dataset.detail, control.dataset.value, false, trigger);
      if (control.dataset.detail === "toggleFailure") {
        const next = [...element.querySelectorAll?.('[data-detail="toggleFailure"]') ?? []]
          .find(button => button.dataset.value === control.dataset.value);
        next?.focus({preventScroll:true});
      }
      if (control.dataset.detail === "copyFailure" && result) {
        clearTimeout(session.copiedTimer);
        shared.copied = control.dataset.value;
        session.copiedTimer = setTimeout(() => { shared.copied = undefined; }, 1200);
      }
      if (!control.matches?.(".branch-pill, .pr-number")) return;
      clearTimeout(copiedTimers.get(control));
      control.dataset.copied = "";
      copiedTimers.set(control, setTimeout(() => delete control.dataset.copied, 1200));
    }, ["updateBranch", "rerunVerifiedJob"].includes(control.dataset.detail));
    else if (!mobile && event.target.closest(".mac-file-row")) {
      const row = event.target.closest(".mac-file-row");
      return run(row.querySelector('[data-detail="file"]'), () => command("file", row.dataset.fileRow));
    } else if (commentLine) run(commentLine, () => command("inlineForm", commentLine.dataset.value, event.shiftKey));
  });
  element.addEventListener("contextmenu", event => detailMenu.openContext(event));
  if (!mobile) {
    element.addEventListener("scroll", event => {
      if (!event.target.matches?.(".mac-file-rows")) return;
      if (event.target.closest(".mac-file-list")?.dataset.fileListPr !== shared.selected) return;
      shared.fileListState.scroll = event.target.scrollTop;
      if (detailMenu.current()?.value) detailMenu.close();
    }, true);
    document.addEventListener?.("pointerdown", event => {
      if (!event.target.closest(".file-scope")) element.querySelector(".file-scope[open]")?.removeAttribute("open");
      if (!event.target.closest(".pull-diff-options")) element.querySelector(".pull-diff-options[open]")?.removeAttribute("open");
      if (!event.target.closest(".merge-methods")) element.querySelector(".merge-methods[open]")?.removeAttribute("open");
      if (!event.target.closest(".pr-action-menu")) element.querySelector(".pr-action-menu[open]")?.removeAttribute("open");
      if (!event.target.closest(".rank-info")) document.querySelector(".desktop-header .rank-info[open]")?.removeAttribute("open");
    }, true);
  }
  element.addEventListener("toggle", (event) => {
    const disclosure = event.target;
    if (!disclosure.isConnected) return;
    if (mobile && !disclosure.open && disclosure.matches(".pr-action-menu")) {
      disclosure.querySelector(".merge-methods[open]")?.removeAttribute("open");
    }
    if (disclosure.dataset.outdatedPath) shared.outdatedExpanded.set(disclosure.dataset.outdatedPath, disclosure.open);
    if (disclosure.dataset.resolvedThread) {
      if (disclosure.open) expandedThreads.add(disclosure.dataset.resolvedThread);
      else expandedThreads.delete(disclosure.dataset.resolvedThread);
    }
    if (session.contextRenderPending && !disclosure.open && disclosure.matches(".pull-diff-options")) applyPendingContext();
  }, true);
  element.addEventListener("cancel", (event) => {
    if (event.target.matches(".iphone-inline-sheet")) {
      event.preventDefault();
      showMessage("");
      void command("inlineForm");
      return;
    }
    if (event.target.matches(".outdated-sheet")) {
      shared.outdatedSheetPath = undefined;
      return;
    }
    if (!event.target.matches(".review-sheet")) return;
    shared.composer = undefined;
    shared.mergeVisible = false;
  }, true);
  element.addEventListener("input", (event) => {
    if (!event.isComposing) mentions.update(event.target);
    if (event.target.matches("[data-write=reply] textarea")) {
      const form = event.target.form;
      const {thread} = form.dataset;
      drafts.get(shared.selected)?.replies.set(thread, {open:true, body:event.target.value});
      if (form.matches(".diff-thread-reply")) {
        form.querySelector('button[type="submit"]').disabled = !event.target.value.trim();
      }
    }
    if (event.target.matches("[data-write=line] textarea")) {
      const file = event.target.closest?.("[data-stream-file]")?.dataset.streamFile;
      const target = file && file !== shared.path ? inlineDrafts.get(inlineKey(file)) : shared.inlineTarget;
      if (target) {
        target.body = event.target.value;
        for (const submit of event.target.form.querySelectorAll("[name=mode]")) submit.disabled = !target.body.trim();
      }
    }
    if (event.target.matches("[data-file-filter]")) {
      shared.fileListState.filter = event.target.value;
      shared.fileListState.scroll = 0;
      void repaint(scrollPosition());
      return;
    }
    if (event.target.matches("[data-diff-find]")) {
      diffSearch.setQuery(event.target.value);
      applyDiffFind();
    }
    if (event.target.matches(".review-composer [data-write=comment] textarea")) shared.draftQuote = event.target.value;
    if (event.target.matches(".desktop-comment textarea")) {
      const draft = drafts.get(shared.selected);
      if (draft) draft.comment = event.target.value;
      event.target.form.querySelector("button").disabled = !event.target.value.trim();
    }
    if (event.target.matches("[data-write=review] textarea")) {
      const draft = drafts.get(shared.selected);
      if (draft) draft.summary = event.target.value;
    }
  });
  element.addEventListener("focusout", mentions.blur);
  element.addEventListener("focusout", () => {
    if (session.contextRenderPending) queueMicrotask(applyPendingContext);
  });
  element.addEventListener("keydown", (event) => {
    if (!event.defaultPrevented && !event.isComposing &&
        (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") &&
        detailMenu.openContext(event, true)) return;
    if (mobile && event.key === "Escape") {
      if (shared.diffMenuVisible) {
        event.preventDefault();
        command("diffMenu");
        return;
      }
      const menu = event.target.closest(".merge-methods[open], .pr-action-menu[open]");
      if (menu) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector("summary")?.focus({preventScroll:true});
        return;
      }
    }
    if (event.key === "Escape" && mentions.dismiss()) {
      event.preventDefault();
      return;
    }
    if (!mobile && event.target.matches(".mac-inline-composer textarea")) {
      if (event.key === "Escape") {
        event.preventDefault();
        const file = event.target.closest("[data-stream-file]")?.dataset.streamFile;
        if (file && file !== shared.path) switchFile(file);
        command("inlineForm");
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        const queue = event.target.form.querySelector("[value=queue]");
        if (!queue.disabled) event.target.form.requestSubmit(queue);
      }
    }
    if (event.key === "Enter" && (mac ? event.metaKey : event.ctrlKey) && event.altKey && event.target.matches(".desktop-comment textarea")) {
      event.preventDefault();
      event.target.form.requestSubmit();
    }
    if (!mobile && !mac && !event.isComposing && event.key === "Enter" && event.ctrlKey &&
        !event.altKey && event.target.matches('.desktop-review-composer textarea')) {
      const form = event.target.form;
      const submit = form.querySelector('button[type="submit"].primary:not(:disabled)');
      if (submit) {
        event.preventDefault();
        form.requestSubmit(submit);
      }
    }
    if (event.key === "Enter" && !event.isComposing && event.target.matches("[data-diff-find]")) {
      event.preventDefault();
      stepDiffFind(event.shiftKey ? -1 : 1);
    }
  });
  element.addEventListener("change", (event) => {
    if (event.target.dataset.detailInput !== "commit") return;
    const control = event.target;
    run(control, () => selectDiffScope(control.value));
  });

  if (!mobile) {
    let diffZoomQueue = Promise.resolve();
    document.addEventListener?.("keydown", (event) => {
      const step = zoomKeyStep(event);
      if (step !== undefined && shared.selected && shared.data && !shared.busy && !document.querySelector("dialog[open]:not([hidden])")) {
        if (readingZoom.shortcut(step)) {
          event.preventDefault();
          return;
        }
        if (shared.tab === "files" && shared.path) {
          event.preventDefault();
          const id = shared.selected;
          diffZoomQueue = diffZoomQueue.then(() => {
            if (shared.selected === id && shared.tab === "files" && shared.path) return command("codeSize", step);
          }).catch(cause => {
            if (shared.selected === id) showMessage(String(cause));
          });
          return;
        }
      }
      if (event.defaultPrevented || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) ||
          !event.shiftKey || event.altKey || event.key.toLowerCase() !== "p") return;
      if (shared.tab !== "files" || !shared.path || isFolded(shared.path) || filePreviewKind(scopedFiles().find(item => item.path === shared.path), shared.commit) !== "markdown") return;
      event.preventDefault();
      shortcut("toggleMarkdownPreview");
    });
  }
}
