import { login, quoteReply } from "./markup.js";
import * as fileModel from "./detail-model-files.js";
import { checkState, failingCheck } from "./detail-model.js";
import { failureText } from "./detail-model-phone.js";
import { confirmWithControls } from "./controls.js";
import { fileScopes } from "./file-tree.js";
import { filePreviewKind } from "./file-preview.js";
import { lineTarget } from "./diff-comment.js";
import { fileTreeRows, stepFile } from "./vendor/hunkwork/index.js";
import { clearSentDraft, isOpen, resetDraft } from "./detail-model-drafts.js";
import { threadNeedsResolution } from "./review-thread.js";

// The detail pane's commands: every data-detail action, form submit and keyboard shortcut. They
// change the shared state and call back into detail.js (the load layer) through `ctx`; each
// ends in repaint(), which resolves after the pane has patched its DOM.
export function createCommands(ctx) {
  const {
    shared, source, engine, onUpdate, load, session, mobile, loadPilot, element, drafts, canReview, repaint,
    onApprovalHeld, onApprovalUndone, scrollPosition, onClose, changeTab, switchFile, diffSearch, onSelect,
    stackItems, saveReadingPreference, isFolded, scopedFiles, filePreview, stepDiffFind, stepChange,
    fileList, commentTargets, searchableFiles, outdatedThreads, stream, loadConversationPage, diagnosticKey,
    expandedCheckDetails, diagnosticFor, loadCheckDiagnostics, refreshFailureAndFileIndicators,
    annotationTarget, finalMergeBlock, stackMergeBlock, hasRunningChecks, mergeBlock, mergeMethods, rebuilt,
    diffContext, streamScope, fileRef, toggledFailures, fileIndicators, authoredByViewer, scrollPages,
    scrollKey, reviewRange, scopePaths, changeGroupCache, initialStreamPath, mergeConfirmationBlock,
    canJumpToThread, revealFileRow, syncTestFileSelection,
  } = ctx;
  async function write(kind, fields, { reload = true } = {}) {
    const id = shared.selected;
    if (kind === "review" && fields.comments) {
      const pr = source();
      if (fields.comments.some(({ revision }) => revision &&
        (revision.head !== pr.updatedSha || revision.base !== pr.baseRef))) {
        throw new Error("The pull request revision changed. Remove and re-add any queued comments on the previous diff.");
      }
      fields = { ...fields, comments: fields.comments.map(({ revision, ...comment }) => comment) };
    }
    if (kind === "review" || kind === "inlineComment") {
      const pr = source();
      if (pr.updatedSha) fields = { ...fields, head: pr.updatedSha, base: pr.baseRef };
    }
    const result = await engine("write", { id, kind, ...fields });
    if (id !== shared.selected) return result;
    if (reload) {
      await onUpdate();
      // Held approvals haven't changed the pull request yet; move on while Undo is available.
      if (id === shared.selected && !result?.approval) await load();
    }
    return result;
  }
  async function confirmPullRequestAction(options, trigger) {
    const id = shared.selected;
    const generation = session.request;
    const pr = source();
    const isCurrent = () => {
      const current = source();
      return id === shared.selected && generation === session.request && trigger?.isConnected !== false &&
        current.updatedSha === pr.updatedSha && current.baseRef === pr.baseRef &&
        current.state === pr.state && current.draft === pr.draft;
    };
    if (!mobile) return confirmWithControls(loadPilot, { ...options, trigger }, isCurrent);

    const anchor = element.querySelector(options.destructive ? ".pr-action-menu > summary" : ".phone-actions .review-actions-row")
      ?? trigger;
    const bounds = anchor?.getBoundingClientRect?.();
    const phoneOptions = { ...options, trigger, presentation: "mobile", dismissOnOutside: true };
    if (!bounds?.height) return confirmWithControls(loadPilot, phoneOptions, isCurrent);

    // More actions has room to its left; other actions anchor above the action row.
    const beside = options.destructive && bounds.left > 210;
    const container = document.createElement("div");
    container.className = beside ? "phone-pr-prompt phone-pr-prompt-beside" : "phone-pr-prompt";
    container.style.setProperty("--pr-prompt-x", `${bounds.left}px`);
    container.style.setProperty("--pr-prompt-y", `${beside ? bounds.top + bounds.height / 2 : bounds.top}px`);
    document.body.append(container);
    try {
      return await confirmWithControls(loadPilot, { ...phoneOptions, container }, isCurrent);
    } finally {
      container.remove();
    }
  }

  function showMessage(text) {
    shared.message = text;
    // The phone's line-comment sheet is drawn inside the diff stream, outside Vue.
    const target = element.querySelector(".iphone-inline-sheet .iphone-inline-error");
    if (target) {
      target.textContent = text;
      target.hidden = !text;
    }
  }

  async function run(control, operation, restoreFocus = false) {
    if (shared.busy) return;
    shared.busy = true;
    // aria-busy, not disabled: Vue owns the control's disabled state.
    control?.setAttribute?.("aria-busy", "true");
    showMessage("");
    try {
      await operation();
    } catch (cause) {
      showMessage(String(cause));
    } finally {
      control?.removeAttribute?.("aria-busy");
      shared.busy = false;
      if (restoreFocus && control.isConnected && document.activeElement === document.body) {
        control.focus({preventScroll:true});
      }
    }
  }

  async function approve(text = drafts.get(shared.selected)?.summary) {
    if (!canReview(source()) || !isOpen(source())) return;
    const id = shared.selected;
    const sent = { summary: text, lines: [...shared.queued] };
    const result = await write("review", { event:"APPROVE", body:sent.summary, comments:sent.lines, head:source().updatedSha });
    shared.composer = undefined;
    if (!result?.approval) resetDraft(shared, id);
    if (id === shared.selected) void repaint();
    // The approval waits behind Undo. Keep the draft until it is really sent, so Undo or a
    // failed send leaves the summary and line comments in place.
    // Move on while Undo shows; Undo brings the pull request back.
    if (result?.approval) void onApprovalHeld?.(id);
    if (result?.approval) void engine("awaitApproval", { approval: result.approval }).then(outcome => {
      if (outcome === "cancelled") void onApprovalUndone?.(id);
      if (outcome !== "sent") return;
      clearSentDraft(shared, id, sent);
      if (id === shared.selected) void repaint();
    }, () => {});
  }

  async function command(action, value, extend = false, trigger) {
    const id = shared.selected;
    const generation = session.request;
    const position = scrollPosition();
    let moved = false;
    let jumpFile;
    switch (action) {
      case "back": return onClose();
      case "reload": {
        session.resynced = undefined;
        const errors = shared.data?.errors;
        const retry = [shared.error, errors?.detail, errors?.files]
          .some(error => error?.includes("GitHub rate limited"));
        return retry ? load(undefined, { retry: true }) : load();
      }
      case "fullDiff": return selectDiffScope("", shared.path);
      case "failingRun": {
        const failed = shared.data?.checks?.find(item => failingCheck.test(checkState(item)));
        const url = failed?.url || failed?.detailsUrl;
        return url ? engine("openURL", {url}) : engine("openBrowser", {id});
      }
      case "browse": return engine("openBrowser", {id});
      case "browseFiles": {
        if (!source().url) return;
        const url = new URL(source().url);
        url.pathname = url.pathname.replace(/\/$/, "") + "/files";
        return engine("openURL", {url: url.href});
      }
      case "copyFilePath": return engine("copyText", {text:value});
      case "copyLink":
        if (source().url) return engine("copyText", {text:source().url});
        return;
      case "copyBranch": {
        const head = shared.data?.headRef ?? source().headRef;
        if (head) return engine("copyText", {text:head});
        return;
      }
      case "copyTitle": {
        const title = source().title ?? shared.data?.title;
        if (title) return engine("copyText", {text:title});
        return;
      }
      case "approve": return approve();
      case "quoteComment": {
        const draft = drafts.get(id);
        const text = quoteReply(value, mobile ? "" : draft?.comment);
        if (!text || !draft) return;
        if (mobile) {
          shared.composer = "comment";
          shared.draftQuote = text;
          shared.mergeVisible = false;
        } else {
          draft.comment = text;
        }
        break;
      }
      case "compose":
        shared.composer = value || "review";
        shared.draftQuote = "";
        shared.mergeVisible = false;
        break;
      case "cancelCompose":
        shared.composer = undefined;
        shared.mergeVisible = false;
        break;
      case "description": shared.descriptionExpanded = !shared.descriptionExpanded; break;
      case "resolvedConversation": shared.showingResolved = !shared.showingResolved; break;
      case "quiet": shared.quiet = !shared.quiet; break;
      case "focusFold": shared.focusFolded = !shared.focusFolded; break;
      case "tab":
        changeTab(value, {openDiff: mobile && value === "files"});
        moved = true;
        break;
      case "backDetail":
        changeTab(session.previousPage);
        if (mobile) shared.bookmarkFilter = false;
        moved = true;
        break;
      case "file":
        switchFile(value);
        diffSearch.clearPosition();
        moved = true;
        jumpFile = value;
        break;
      case "ruleFile":
        // The rule counts the whole pull request, so leave a commit scope or a filter that hides the file.
        if (shared.commit) await selectDiffScope("", value);
        if (shared.selected !== id) return;
        shared.bookmarkFilter = false;
        if (!scopedFiles().some(file => file.path === value)) shared.hideTestFilesOverride = false;
        changeTab("files");
        switchFile(value);
        diffSearch.clearPosition();
        moved = true;
        jumpFile = value;
        break;
      case "backFiles":
        switchFile(undefined);
        diffSearch.clearPosition();
        moved = true;
        break;
      case "finishFiles": {
        const reviewBookmarks = fileModel.hasBookmarksToReview(shared);
        switchFile(undefined);
        if (!reviewBookmarks) shared.tab = session.previousPage;
        shared.bookmarkFilter = reviewBookmarks;
        shared.diffFind = false;
        diffSearch.setQuery("");
        moved = true;
        break;
      }
      case "openPR": return onSelect(value);
      case "walkStack": {
        if (shared.tab !== "stack") return;
        const chain = stackItems().map(item => item.id ?? item);
        if (chain.length < 2) return;
        const next = (chain.indexOf(id) + 1) % chain.length;
        return onSelect(chain[next]);
      }
      case "split": return mobile ? undefined : saveReadingPreference("diffLayout", shared.split ? "unified" : "split");
      case "wrap": return saveReadingPreference("wrapLongLines", !shared.wrap);
      case "whitespace": return saveReadingPreference("showWhitespaceChanges", shared.hideWhitespace);
      case "syntaxHighlighting": return saveReadingPreference("syntaxHighlightingEnabled", shared.settings.syntaxHighlightingEnabled === false);
      case "codeSize": {
        const step = Number(value);
        const size = step ? Number(shared.settings.diffFontSize ?? 12) + step : 12;
        return saveReadingPreference("diffFontSize", Math.max(mobile ? 8 : 9, Math.min(mobile ? 18 : 20, size)));
      }
      case "foldFile":
        if (!isFolded(shared.path) && (shared.inlineTarget?.path === shared.path || shared.data.threads?.some(thread =>
          thread.path === shared.path && drafts.get(id)?.replies.get(thread.id)?.body.trim()))) return;
        shared.fileFolds.set(shared.path, !isFolded(shared.path));
        shared.changePosition = undefined;
        session.changeLanding = undefined;
        break;
      case "diffMenu": shared.diffMenuVisible = !shared.diffMenuVisible; break;
      case "toggleMarkdownPreview": {
        const file = scopedFiles().find(item => item.path === shared.path);
        if (isFolded(shared.path) || filePreviewKind(file, shared.commit) !== "markdown") return;
        if (shared.renderedMarkdown.has(shared.path) && shared.fileContents === undefined) shared.renderedMarkdown.delete(shared.path);
        else shared.renderedMarkdown.add(shared.path);
        shared.fileContents = undefined;
        shared.diffMenuVisible = false;
        shared.diffFind = false;
        diffSearch.clearPosition();
        break;
      }
      case "retryFilePreview": {
        const file = scopedFiles().find(item => item.path === value);
        const pr = source();
        if (shared.tab !== "files" || !filePreviewKind(file, shared.commit) || isFolded(file.path)
            || filePreview.state(pr, file).status !== "error") return;
        if (file.path !== shared.path) {
          switchFile(file.path);
          moved = true;
          jumpFile = file.path;
        }
        filePreview.retry(pr, file);
        break;
      }
      case "find":
        if (!shared.commit && !mobile) shared.renderedMarkdown.clear();
        shared.diffFind = true;
        shared.diffMenuVisible = false;
        break;
      case "closeFind":
        shared.diffFind = false;
        diffSearch.clearPosition();
        break;
      case "diffStep": return stepDiffFind(Number(value));
      case "previousChange": return stepChange(-1);
      case "nextChange": return stepChange(1);
      case "fileScope":
        if (!fileScopes.has(value)) return;
        shared.fileListState.scope = value;
        shared.fileListState.scroll = 0;
        break;
      case "toggleTestFiles": {
        const hide = !fileModel.hidesTestFiles(shared);
        shared.hideTestFilesOverride = hide === (shared.settings.hideTestFiles === true) ? undefined : hide;
        shared.fileListState.scroll = 0;
        moved = syncTestFileSelection();
        if (moved && shared.path) jumpFile = shared.path;
        break;
      }
      case "flatFiles":
        shared.fileListState.flat = !shared.fileListState.flat;
        shared.fileListState.scroll = 0;
        break;
      case "fileFolder":
        if (!shared.fileListState.collapsed.delete(value)) shared.fileListState.collapsed.add(value);
        break;
      case "allFolders": {
        if (shared.fileListState.collapsed.size) shared.fileListState.collapsed.clear();
        else for (const row of fileTreeRows(fileList(), shared.fileListState)) {
          if (row.directory) shared.fileListState.collapsed.add(row.directory);
        }
        break;
      }
      case "clearFileFilter":
        shared.fileListState.filter = "";
        shared.fileListState.scroll = 0;
        break;
      case "fileComments": {
        if (mobile || !scopedFiles().some(file => file.path === value)) return;
        switchFile(value);
        shared.fileFolds.set(shared.path, false);
        shared.renderedMarkdown.delete(shared.path);
        diffSearch.clearPosition();
        const target = !shared.commit && commentTargets(searchableFiles().find(file => file.path === shared.path), true)[0];
        if (!shared.commit && !target && outdatedThreads(shared.path).some(thread =>
          threadNeedsResolution(thread, shared.data?.author ?? source().author))) shared.outdatedExpanded.set(shared.path, true);
        if (target) session.lastCommentAnchor = target.key;
        await repaint();
        stream.jump(shared.path, target?.row, target?.side);
        return;
      }
      case "nextComment": {
        if (element.querySelector(".diff-stream-scroll")) {
          const anchors = commentTargets(searchableFiles().find(file => file.path === shared.path));
          if (!anchors.length) return;
          const target = anchors[(anchors.findIndex(anchor => anchor.key === session.lastCommentAnchor) + 1) % anchors.length];
          session.lastCommentAnchor = target.key;
          stream.jump(shared.path, target.row, target.side);
          return;
        }
        const anchors = [...element.querySelectorAll(".file-panel .patch > [data-thread-anchor]")];
        if (!anchors.length) return;
        const previous = anchors.findIndex(item => item.dataset.threadAnchor === session.lastCommentAnchor);
        const next = anchors[(previous + 1) % anchors.length];
        session.lastCommentAnchor = next.dataset.threadAnchor;
        next.scrollIntoView({block:"center", inline:"nearest"});
        return;
      }
      case "outdated": shared.outdatedSheetPath = shared.path; break;
      case "outdatedDone": shared.outdatedSheetPath = undefined; break;
      case "conversationPage": await loadConversationPage(value); break;
      case "threadComments": await loadConversationPage("threadComments", value); break;
      case "fileComment":
        if (shared.commit || !value) return;
        if (value !== shared.path) switchFile(value);
        session.scopeRequest++;
        shared.inlineTarget = {path: shared.path, subjectType: "FILE", body: ""};
        break;
      case "toggleCheckDetails": {
        const check = shared.data?.checks?.find(item => item.id === value);
        if (!check) return;
        const key = diagnosticKey(source(), check);
        if (!expandedCheckDetails.delete(key)) {
          expandedCheckDetails.add(key);
          if (!diagnosticFor(value)) await loadCheckDiagnostics(value);
        }
        refreshFailureAndFileIndicators();
        return;
      }
      case "checkDiagnostics":
        await loadCheckDiagnostics(value);
        refreshFailureAndFileIndicators();
        return;
      case "jumpAnnotation": {
        const [checkId, index] = JSON.parse(value);
        const item = diagnosticFor(checkId)?.value?.annotations?.[index];
        const line = annotationTarget(item);
        if (!line) return;
        if (shared.commit) await selectDiffScope("");
        if (shared.selected !== id || diagnosticFor(checkId)?.value?.annotations?.[index] !== item) return;
        changeTab("files");
        shared.fileListState.scope = "all";
        shared.fileListState.filter = "";
        shared.bookmarkFilter = false;
        if (fileModel.isTestFile(item.path) && fileModel.hidesTestFiles(shared)) shared.hideTestFilesOverride = false;
        switchFile(item.path);
        shared.fileFolds.set(shared.path, false);
        shared.renderedMarkdown.delete(shared.path);
        await repaint();
        stream.jump(shared.path, line.id, "RIGHT");
        return;
      }
      case "rerunVerifiedJob": {
        const entry = diagnosticFor(value);
        if (!entry?.value?.canRerun) return;
        const pr = source();
        const check = shared.data.checks.find(item => item.id === value);
        if (!await confirmPullRequestAction({title: "Re-run job and dependents?", confirmLabel: "Re-run job",
          description: `${check.name ?? ""}\nGitHub will start another attempt for this job and jobs that depend on it.`}, trigger) ||
          generation !== session.request || diagnosticFor(value) !== entry) return;
        await write("rerunVerifiedJob", {checkId: value, head: pr.updatedSha, base: pr.baseRef}, {reload: false});
        if (diagnosticFor(value) === entry) {
          entry.value.canRerun = false;
          showMessage("GitHub accepted the re-run request.");
          await onUpdate();
        }
        break;
      }
      case "inlineForm": {
        if (!value) shared.inlineTarget = undefined;
        else if (!shared.commit && shared.fileContents === undefined) {
          const [side, number] = value.split(":");
          const next = lineTarget(shared.inlineTarget, shared.path, side, Number(number), extend && !mobile);
          if (next === shared.inlineTarget) return;
          // A cached diff can be edited while its automatic re-review comparison is loading.
          session.scopeRequest++;
          shared.inlineTarget = next;
        }
        break;
      }
      case "replyForm": {
        const root = element.querySelector(".iphone-inline-sheet[open]") ?? element;
        const composer = root.querySelector(`[data-reply="${CSS.escape(value)}"]`);
        if (composer) {
          composer.hidden = !composer.hidden;
          const replies = drafts.get(id)?.replies;
          replies?.set(value, {open:!composer.hidden, body:replies.get(value)?.body ?? ""});
          if (!composer.hidden) composer.querySelector("textarea")?.focus();
        }
        return;
      }
      case "removeLine": shared.queued.splice(Number(value), 1); break;
      case "updateBranch":
      case "autoMerge": {
        const pr = source();
        const revision = {head: pr.updatedSha, base: pr.baseRef};
        const update = action === "updateBranch";
        const title = update ? "Update the pull request branch?" : "Merge when ready?";
        const confirmation = update ? "Update branch" : "Enable auto-merge";
        const description = update ? `GitHub will merge ${pr.baseRef} into ${pr.headRef}.` :
          `GitHub will merge only #${pr.number} once its requirements pass.`;
        if (!await confirmPullRequestAction({title, confirmLabel: confirmation, description}, trigger) ||
            generation !== session.request || id !== shared.selected || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        const result = await write(action, {...revision, method: value}, {reload: false});
        if (id !== shared.selected || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        shared.mergeLater = {...shared.mergeLater, ...revision, ...result, [action]:false};
        await onUpdate();
        if (id === shared.selected) await load();
        return;
      }
      case "mergeForm":
      case "mergeWithUnfinishedChecks": {
        const pr = source();
        const override = action === "mergeWithUnfinishedChecks";
        const blocker = finalMergeBlock(pr) || stackMergeBlock(pr) ||
          (!override && hasRunningChecks(pr) ? mergeBlock(pr) : "");
        if (blocker) {
          showMessage(blocker);
          return;
        }
        const preferences = (await engine("settings"))?.preferences;
        if (shared.selected !== id || source().updatedSha !== pr.updatedSha || source().baseRef !== pr.baseRef) return;
        const revision = { head: pr.updatedSha, base: pr.baseRef };
        const checkRevision = shared.data?.checkRevision;
        const preview = await engine("mergePreview", {id});
        if (preview?.merged) {
          await onUpdate();
          return;
        }
        if (shared.selected !== id || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        if (checkRevision !== shared.data?.checkRevision) {
          showMessage("The checks changed. Open the merge confirmation again.");
          return;
        }
        const changedBlock = finalMergeBlock(source()) || stackMergeBlock(source());
        if (changedBlock) { showMessage(changedBlock); return; }
        if (preview?.mergeStatus) {
          if (shared.data) shared.data.pr = { ...shared.data.pr, mergeStatus: preview.mergeStatus };
          else shared.summary = { ...shared.summary, mergeStatus: preview.mergeStatus };
        }
        const current = source();
        const status = current.mergeStatus;
        if (finalMergeBlock(current) || status?.computing || (!override && hasRunningChecks(current)) ||
            (override && !status?.canOverrideChecks)) {
          shared.message = mergeBlock(current) || "The checks changed. Open the merge confirmation again.";
          await repaint(position);
          return;
        }
        const methods = mergeMethods();
        if (!methods.length) {
          showMessage("No merge methods are available in this repository.");
          return;
        }
        if (value && !methods.includes(value)) return;
        const preferred = preferences?.defaultMergeMethod;
        const method = value || (methods.includes(preferred) ? preferred : methods[0]);
        const bypassReasons = status?.requiresBypass ? status.reasons : undefined;
        const checksOverride = override ? status.reasons : undefined;
        if (!preview?.queue && method === "queue") { showMessage("Merge queue settings changed. Reload the pull request."); return; }
        if (preview?.stack) revision.stack = preview.stack;
        if (preview?.queue) revision.queue = true;
        if (!revision.stack && !revision.queue && !bypassReasons && !checksOverride && preferences?.confirmBeforeMerge === false) {
          await write("merge", {method, ...revision});
          return;
        }
        shared.mergeVisible = { ...revision, method, bypassReasons, ...(checksOverride && {checksOverride}) };
        shared.composer = undefined;
        break;
      }
      case "bookmark":
        await engine("bookmark", { id, path: value });
        if (shared.selected === id && session.request === generation) await load();
        return;
      case "muteRepo":
      case "muteAuthor":
        await engine(action, { id });
        await onUpdate();
        return;
      case "retryPatch": {
        const file = scopedFiles().find(item => item.path === value);
        const pr = source();
        if (rebuilt.state(pr, file, {commit: shared.commit}).status !== "error") return;
        if (file.path !== shared.path) {
          switchFile(file.path);
          moved = true;
          jumpFile = file.path;
        }
        rebuilt.retry(pr, file, {commit: shared.commit});
        break;
      }
      case "revealContext": {
        const file = searchableFiles().find(item => item.path === shared.path);
        const [index, edge] = value.split(":");
        if (!diffContext.reveal(streamScope(), file, Number(index), edge, shared.hideWhitespace)) return;
        break;
      }
      case "fileContents": {
        if (shared.fileContents !== undefined) { shared.fileContents = undefined; break; }
        const ref = fileRef();
        const output = await write("fileContents", { path: value, ref }, { reload: false });
        if (id !== shared.selected || value !== shared.path || ref !== fileRef()) return;
        shared.fileContents = output?.content ?? output?.text ?? "No text preview is available for this file.";
        break;
      }
      case "toggleFailure": {
        const key = `${shared.tab === "checks" ? "checks" : "phone"}:${value}`;
        if (toggledFailures.has(key)) toggledFailures.delete(key);
        else toggledFailures.add(key);
        break;
      }
      case "copyFailure": {
        const report = fileIndicators.failureState()?.value.find(item => String(item.checkId) === value);
        if (failureText(report)) {
          await engine("copyText", {text: failureText(report)});
          return true;
        }
        return false;
      }
      case "resolveThread":
      case "unresolveThread": return write(action, { threadId: value });
      case "close": {
        const pr = source();
        const confirmed = await confirmPullRequestAction({
          title:`Close ${pr.repo} #${pr.number}?`, confirmLabel:"Close pull request", destructive:true,
          description:`${pr.title ?? ""}\nIt can be reopened on GitHub.`,
        }, trigger);
        if (confirmed && id === shared.selected && generation === session.request) return write(action, {});
        return;
      }
      case "draft":
      case "ready": {
        const pr = source();
        const ref = `${pr.repo} #${pr.number}`;
        const toDraft = action === "draft";
        const confirmed = authoredByViewer(pr) || await confirmPullRequestAction({
          title:toDraft ? `Convert ${ref} to a draft?` : `Mark ${ref} ready for review?`,
          confirmLabel:toDraft ? "Convert to draft" : "Ready for review",
          description:`${pr.title ?? ""}\nOpened by ${login(pr.author)}.`,
        }, trigger);
        if (confirmed && id === shared.selected && generation === session.request) return write(action, {});
        return;
      }
    }
    if (shared.selected === id) {
      await repaint(moved ? scrollPages.get(scrollKey()) ?? 0 : position);
      if (jumpFile) stream.jump(jumpFile);
      if (action === "find" && shared.diffFind) element.querySelector("[data-diff-find]")?.focus();
      if (action === "closeFind") element.querySelector('[data-detail="find"]')?.focus({ preventScroll: true });
      if (action === "diffMenu") {
        element.querySelector(shared.diffMenuVisible ? ".diff-menu-panel button" : ".phone-diff-navigation [data-detail=diffMenu]")
          ?.focus({preventScroll:true});
      }
      if (action === "clearFileFilter") element.querySelector("[data-file-filter]")?.focus();
      if (["fileScope", "flatFiles", "allFolders"].includes(action)) {
        element.querySelector(".file-scope summary")?.focus({preventScroll:true});
      }
      if (action === "fileFolder") {
        [...element.querySelectorAll("[data-detail=fileFolder]")].find(folder =>
          folder.dataset.value === value)?.focus({preventScroll:true});
      }
      if (action === "revealContext") {
        const item = [...element.querySelectorAll('[data-detail="revealContext"]')].find(control =>
          control.dataset.value === value && control.closest("[data-stream-file]")?.dataset.streamFile === shared.path);
        item?.focus({preventScroll: true});
      }
      if (action === "quoteComment") {
        const field = element.querySelector(mobile ? '.review-composer [data-write="comment"] textarea' : ".desktop-comment textarea");
        field?.focus();
        if (field) field.setSelectionRange(field.value.length, field.value.length);
      }
      if ((action === "fileComment" || !mobile && action === "inlineForm") && shared.inlineTarget) {
        const current = [...element.querySelectorAll(".mac-inline-composer")].find(form =>
          (form.closest("[data-stream-file]")?.dataset.streamFile ?? shared.path) === shared.inlineTarget.path);
        current?.scrollIntoView({ block: "nearest", inline: "nearest" });
        current?.querySelector("textarea")?.focus({ preventScroll: true });
      }
    }
  }

  async function selectDiffScope(ref, preferredPath) {
    session.openPendingDiff = false;
    const generation = ++session.scopeRequest;
    const range = reviewRange();
    let output;
    shared.scopeNotice = "";
    if (ref && ref === range) {
      const {lastReviewedSha, updatedSha} = source();
      try {
        output = await write("reviewChanges", {reviewed: lastReviewedSha, head: updatedSha}, {reload:false});
      } catch (cause) {
        if (generation !== session.scopeRequest || range !== reviewRange()) return;
        shared.scopeNotice = `Couldn’t compare with your last review. Showing the full diff. ${String(cause)}`;
        ref = "";
      }
      if (range !== reviewRange()) return;
    } else if (ref) {
      output = await write("commitFiles", {sha:ref}, {reload:false});
    }
    if (generation !== session.scopeRequest) return;
    scrollPages.set(scrollKey(), scrollPosition());
    if (shared.path) scopePaths.set(shared.commit ?? "", shared.path);
    shared.inlineTarget = undefined;
    shared.fileContents = undefined;
    shared.commit = ref || undefined;
    shared.changePosition = undefined;
    session.changeLanding = undefined;
    changeGroupCache.clear();
    shared.commitFiles = Array.isArray(output) ? output : output?.files;
    const files = scopedFiles();
    const remembered = preferredPath ?? scopePaths.get(shared.commit ?? "");
    const matchingPath = files.find(file => file.path === remembered)?.path;
    shared.path = mobile ? (preferredPath && matchingPath) : matchingPath ?? initialStreamPath();
    diffSearch.clearPosition();
    await repaint(scrollPages.get(scrollKey()) ?? 0);
  }

  function submit(event) {
    const form = event.target.closest("form[data-write]");
    if (!form) return;
    const targetFile = form.closest?.("[data-stream-file]")?.dataset.streamFile;
    if (targetFile && targetFile !== shared.path) switchFile(targetFile);
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form, event.submitter));
    const control = event.submitter ?? form.querySelector("button");
    run(control, async () => {
      const id = shared.selected;
      switch (form.dataset.write) {
        case "line": {
          const target = shared.inlineTarget;
          if (!target || shared.commit || target.path !== shared.path || !fields.body?.trim()) return;
          const {side, line, startLine, subjectType} = target;
          const anchor = subjectType === "FILE" ? {subjectType} : {side, line, ...(startLine ? {startLine} : {})};
          const item = {path: shared.path, ...anchor, body: fields.body.trim()};
          if (fields.mode === "queue") {
            shared.queued.push({ ...item, revision: { head: source().updatedSha, base: source().baseRef } });
          }
          else await write("inlineComment", item, { reload: false });
          if (id !== shared.selected || target !== shared.inlineTarget) return;
          if (mobile && fields.mode === "send" && subjectType !== "FILE") target.body = "";
          else shared.inlineTarget = undefined;
          if (fields.mode === "send") await load();
          else await repaint();
          break;
        }
        case "review":
          if (fields.event === "APPROVE") return approve(fields.body);
          if (fields.event === "REQUEST_CHANGES" && !fields.body?.trim() && (!mobile || !shared.queued.length)) {
            throw new Error(mobile ? "Add a summary or an inline comment to request changes." : "Add a summary to request changes.");
          }
          if (fields.event === "COMMENT" && !fields.body?.trim() && !shared.queued.length) throw new Error("Write a comment first.");
          await write("review", { ...fields, comments: shared.queued, head: source().updatedSha });
          resetDraft(shared, id);
          if (id === shared.selected) {
            shared.composer = undefined;
            void repaint();
          }
          break;
        case "reply": {
          const body = fields.body?.trim();
          if (!body) return;
          const thread = form.dataset.thread;
          const replies = drafts.get(id)?.replies;
          const sending = replies?.get(thread);
          await write("reply", {body, threadId:thread}, {reload:false});
          if (replies?.get(thread) === sending) replies?.delete(thread);
          if (id === shared.selected) {
            await onUpdate();
            if (id === shared.selected) await load();
          }
          break;
        }
        case "merge":
          if (!shared.mergeVisible || !mergeMethods().includes(shared.mergeVisible.method)) return;
          if (mergeConfirmationBlock(source())) {
            void repaint();
            return;
          }
          await write("merge", shared.mergeVisible);
          if (id === shared.selected) { shared.mergeVisible = false; void repaint(); }
          break;
        case "comment":
          await write("comment", fields);
          if (form.classList.contains("desktop-comment")) drafts.get(id).comment = "";
          if (id === shared.selected) {
            shared.composer = undefined;
            shared.draftQuote = "";
            void repaint();
          }
          break;
        default: await write(form.dataset.write, fields);
      }
    });
  }
  async function shortcut(action) {
    if (!shared.selected || !shared.data || shared.busy) return;
    // `--snapshot --command tab:checks` draws a tab that no menu command opens.
    if (action.startsWith("tab:")) return command("tab", action.slice(4));
    switch (action) {
      case "approve": return approve();
      case "requestChanges": return command("compose", "REQUEST_CHANGES");
      case "merge": return command("mergeForm");
      case "muteRepo": return command("muteRepo");
      case "nextComment": return canJumpToThread() ? command("nextComment") : undefined;
      case "previousChange": return stepChange(-1);
      case "nextChange": return stepChange(1);
      case "foldFile": return shared.tab === "files" && shared.path ? command("foldFile") : undefined;
      case "bookmarkFile": return shared.tab === "files" && shared.path ? command("bookmark", shared.path) : undefined;
      case "previousFile":
      case "nextFile": {
        if (shared.tab !== "files") return;
        const delta = action === "nextFile" ? 1 : -1;
        const next = stepFile(fileList(), shared.path, delta).path;
        if (next && next !== shared.path) {
          await command("file", next);
          revealFileRow();
        }
        return;
      }
      case "toggleMarkdownPreview": return shared.tab === "files" ? command("toggleMarkdownPreview") : undefined;
      case "diffLayout":
        if (mobile) return;
        await command("tab", "files");
        return command("split");
      case "stack":
        if (mobile || !stackItems().length) return;
        if (shared.tab !== "stack") return command("tab", "stack");
        if (authoredByViewer(source())) {
          const base = source().stackBase;
          if (base) return command("openPR", base.id);
          return;
        }
        return command("walkStack");
      case "focusMode":
        shared.focusFolded = true;
        if (document.body.classList.contains("focus-mode")) return command("tab", "files");
        await repaint();
        break;
    }
  }

  function search() {
    if (shared.tab !== "files" || !shared.path) return false;
    if (shared.diffFind) element.querySelector("[data-diff-find]")?.focus();
    else command("find");
    return true;
  }

  return { command, approve, write, run, showMessage, selectDiffScope, submit, shortcut, search };
}
