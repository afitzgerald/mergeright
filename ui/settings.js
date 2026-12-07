import { confirmWithControls, loadControls } from "./controls.js";
import { setSolidChrome, solidChrome } from "./chrome-pref.js";
import { android, cleanEntry, codeSizeProgress, desktopPanes, hostname } from "./settings-model.js";

// The Settings screens are Vue components (components/Settings.vue). Node tests cannot load
// .vue files, so the view loads on demand and tests pass their own `mountView`.
const loadView = (parts) => import("./settings-view.js").then(({ mountSettings }) => mountSettings(parts));

export function createSettings({ dialog, engine, desktop, mac = desktop, onUpdate, onTabVisibilityChange, standalone = false, loadPilot = loadControls, mountView = loadView }) {
  const panes = mac ? desktopPanes : desktopPanes.filter(([id]) => id !== "notifications");
  const credentialStore = mac ? "Keychain" : android ? "app's private storage" : "system credential store";
  let state;
  let generation = 0;
  let permissionRead = 0;
  let firstSyncReady = false;
  let onboardingConsent = false;
  let requestingOnboardingConsent = false;
  let foreground = 0;
  let view = "main";
  let pane = "general";
  let list;
  let timer;
  let device;
  let deviceGeneration = 0;
  let usingToken = false;
  let docs;
  let notice = "";
  let replaceLinear = false;
  let flow = "welcome";
  const signInHost = "https://github.com";
  let justSignedIn = "";
  let pending = Promise.resolve();
  let gesture;
  let returnScroll = 0;
  let tabScroll = 0;
  const article = dialog.querySelector(".settings-body");
  const header = dialog.querySelector(".settings-header");
  const message = dialog.querySelector(".settings-message");
  let ui;
  const viewReady = Promise.resolve(mountView({ header, article })).then(mounted => { ui = mounted; });

  // What the components draw: a snapshot of the state above. The state is copied so that
  // an in-place patch sees a changed value even when a field was edited on the original.
  function context(extra) {
    return {
      state: state && { ...state }, view, pane, flow, list, docs, desktop, mac, standalone, replaceLinear, device, usingToken,
      justSignedIn, credentialStore, panes, solidChrome: solidChrome(), onSheetCancel,
      ...extra,
    };
  }

  function onSheetCancel() {
    cancelDevice();
    route("main");
  }

  function tabIsVisible() {
    return !desktop && dialog.open && !dialog.hidden && view !== "onboarding";
  }

  async function presentLaunchNotes(show) {
    const releases = await engine("takeWhatsNew");
    if (!show || !Array.isArray(releases) || !releases.length) return;
    await viewReady;
    const sheet = ui.releaseSheet(releases);
    dialog.after(sheet);
    sheet.showModal();
  }

  async function open(onboarding = false, section) {
    await viewReady;
    if (desktop && !standalone && !onboarding && !section) {
      await window.__TAURI__.core.invoke("open_settings_window");
      return;
    }
    if (dialog.open) {
      if (!desktop && dialog.hidden) {
        dialog.hidden = false;
        if (!onboarding) {
          article.scrollTop = tabScroll;
          onTabVisibilityChange?.();
          await load(true);
          return;
        }
      }
      if (!desktop && onboarding && view !== "onboarding") {
        flow = "signIn";
        route("onboarding");
        if (!dialog.matches(":modal")) {
          dialog.removeAttribute("open");
          dialog.showModal();
        }
        onTabVisibilityChange?.();
      } else if (!desktop && view === "list") {
        route("main");
      }
      return;
    }
    if (section === "whatsNew") {
      const active = generation;
      const releases = await engine("whatsNew");
      if (!releases.length || dialog.open || generation !== active) return;
      docs = releases;
    }
    view = onboarding ? "onboarding" : section ?? "main";
    if (!desktop && state) state.notificationStatus = undefined;
    flow = desktop ? "welcome" : "signIn";
    setViewClass();
    if (!desktop && view === "main") dialog.show();
    else dialog.showModal();
    onTabVisibilityChange?.();
    ui.render(context({ loading: true }));
    showMessage("");
    await load();
    if (section === "acknowledgements") await loadDocument("acknowledgements");
  }

  function setViewClass() {
    dialog.className = [
      desktop ? "settings-mac" : "settings-ios", `settings-${view}`,
      desktop && view === "addAccount" ? "settings-main" : "",
      standalone ? "settings-standalone" : "",
    ].join(" ");
  }

  async function load(preserveListEntry = false) {
    const requested = ++generation;
    const values = await engine("settings");
    if (dialog.open && requested === generation) {
      state = { ...values, notificationStatus: state?.notificationStatus };
      render(preserveListEntry);
      refreshPermission(requested);
    }
  }

  async function refreshPermission(requested = generation) {
    if ((desktop && !mac) || !dialog.open || dialog.hidden || !state || view !== "main") return;
    const read = ++permissionRead;
    const status = await engine("notificationStatus").catch(() => undefined);
    if (status && dialog.open && requested === generation && read === permissionRead && status !== state.notificationStatus) {
      state.notificationStatus = status;
      if (view !== "main") return;
      if (desktop && pane === "notifications") render();
      if (!desktop) ui.render(context(), false);
    }
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  async function requestOnboardingConsent(manual = false) {
    if (desktop && !mac) return;
    if (!manual && (!onboardingConsent || !firstSyncReady || document.hidden)) return;
    if (requestingOnboardingConsent) return;
    requestingOnboardingConsent = true;
    const requestedInForeground = foreground;
    try {
      if (await engine("requestNotifications")) onboardingConsent = false;
      await refreshPermission();
    } catch (error) {
      // A window or permission service can be unavailable until the app returns.
      if (manual) throw error;
    } finally {
      requestingOnboardingConsent = false;
    }
    if (foreground !== requestedInForeground) void requestOnboardingConsent();
  }

  function observeAccounts(count, syncedAt, accounts = []) {
    if (!desktop && state) {
      let changed = false;
      for (const account of state.accounts) {
        const current = accounts.find(item => item.id === account.id);
        if (!current || current.avatarUrl === account.avatarUrl) continue;
        account.avatarUrl = current.avatarUrl;
        changed = true;
      }
      // Patch in place: a remount would drop a swiped row and unsent entries.
      if (changed && ui && view === "main") ui.render(context(), false);
    }
    const ready = Boolean(count && syncedAt);
    const firstSuccessfulSync = ready && !firstSyncReady;
    firstSyncReady = ready;
    if (!count) onboardingConsent = false;
    if (!desktop && count && dialog.open && view === "onboarding" && flow === "signIn") {
      // The account can appear while the sign-in request is still awaiting its first sync.
      advanceFromGitHub();
    }
    if (firstSuccessfulSync) void requestOnboardingConsent();
  }

  function showMessage(text) {
    notice = String(text);
    const sheetMessage = article.querySelector(".settings-account-sheet-message");
    const target = sheetMessage ?? message;
    target.textContent = notice;
    target.hidden = !notice;
    if (sheetMessage) message.hidden = true;
  }

  function updateTitlePosition() {
    if (!desktop) dialog.toggleAttribute?.("data-settings-scrolled", view === "main" && article.scrollTop >= 64);
  }

  function render(preserveListEntry = false) {
    if (!state) return;
    setViewClass();
    const oldTop = article.querySelector(".settings-content")?.scrollTop ?? article.scrollTop;
    const active = document.activeElement;
    const activeKey = active?.dataset.preference || active?.dataset.value;
    const entry = view === "list" && preserveListEntry ? article.querySelector('input[name="entry"]')?.value : "";
    ui.render(context());
    if (entry) {
      const field = article.querySelector('input[name="entry"]');
      field.value = entry;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (desktop && ["acknowledgements", "whatsNew"].includes(view)) {
      header.querySelector('[data-settings="close"]')?.focus({ preventScroll: true });
    }
    const scroll = article.querySelector(".settings-content") ?? article;
    scroll.scrollTop = oldTop;
    updateTitlePosition();
    if (activeKey && !document.contains(active)) {
      const selector = active.matches("[data-preference]") ? "preference" : "value";
      article.querySelector(`[data-${selector}="${CSS.escape(activeKey)}"]`)?.focus({ preventScroll: true });
    }
    if (view === "onboarding" && flow === "linear") {
      const target = desktop ? article.querySelector('[name="token"]') : dialog.querySelector("#settings-title");
      if (target && !desktop) target.tabIndex = -1;
      target?.focus({ preventScroll: true });
    } else if (desktop && view === "onboarding" && flow !== "signIn") {
      article.querySelector(".settings-form-footer .settings-primary")?.focus({ preventScroll: true });
    }
    showMessage(notice);
  }

  function route(next) {
    if (view === "main") returnScroll = article.scrollTop;
    view = next;
    article.scrollTop = 0;
    showMessage("");
    render();
    if (next === "main") {
      article.scrollTop = returnScroll;
      updateTitlePosition();
    }
  }

  async function save(key, value) {
    const active = generation;
    pending = pending.catch(() => {}).then(async () => {
      // An edit to the saved value (a list entry, a stepper) starts from the engine's copy:
      // the main window may have muted or watched something since this window loaded.
      const previous = typeof value === "function"
        ? (await engine("settings"))?.preferences?.[key] ?? state.preferences[key]
        : state.preferences[key];
      const next = typeof value === "function" ? value(previous) : value;
      if (next === previous) return;
      const updated = await engine("saveSettings", { preferences: { [key]: next } });
      if (dialog.open && generation === active) {
        state = { ...updated, notificationStatus: state.notificationStatus };
        if (key === "launchAtLogin") showMessage("");
        render();
      } else {
        state.preferences = updated.preferences;
      }
      await onUpdate();
    });
    try {
      await pending;
    } catch (error) {
      if (dialog.open && generation === active) {
        await load();
        showMessage(error);
      }
    }
  }

  async function run(control, perform) {
    if (!control || control.disabled) return;
    control.disabled = true;
    showMessage("");
    try { await perform(); }
    catch (error) { showMessage(error); }
    finally { control.disabled = false; }
  }

  async function update(command, payload) {
    await engine(command, payload);
    await onUpdate();
    if (dialog.open) await load();
  }

  function confirmAccountRemoval(account, control, isCurrent) {
    const title = desktop ? "Remove this account?" : "Sign out?";
    const confirmLabel = `${desktop ? "Remove" : "Sign out"} ${account.login}`;
    const description = desktop
      ? `Its token is deleted from the ${credentialStore}. You will need to sign in to ${hostname(account.host)} again to get it back.`
      : "";
    return confirmWithControls(loadPilot, {
      title, description, confirmLabel, destructive: true, trigger: control, container: dialog,
      ...(desktop ? {} : { presentation: "mobile", dismissOnOutside: true }),
    }, isCurrent);
  }

  function cancelDevice() {
    clearTimeout(timer);
    deviceGeneration++;
    device = undefined;
    usingToken = false;
  }

  function ownsSignIn(session) {
    return dialog.open && view === session.view && generation === session.generation
      && session.methodGeneration === deviceGeneration;
  }

  function updateCredentialSubmit(form) {
    const submit = form.querySelector('button[type="submit"]');
    const ready = form.elements.token?.value.trim();
    if (submit) submit.disabled = !ready || form.hasAttribute("aria-busy");
  }

  function finishOnboarding() {
    close();
    onboardingConsent = true;
    void requestOnboardingConsent();
  }

  function finishLinearStep() {
    if (desktop) {
      flow = "done";
      render();
    } else finishOnboarding();
  }

  function advanceFromGitHub() {
    cancelDevice();
    if (state?.linearConfigured) {
      finishLinearStep();
    } else {
      flow = "linear";
      render();
    }
  }

  async function signedIn(account, session) {
    if (ownsSignIn(session)) {
      cancelDevice();
      session.methodGeneration = deviceGeneration;
    }
    await onUpdate();
    if (ownsSignIn(session)) {
      if (!desktop && view === "onboarding") {
        if (flow === "signIn") advanceFromGitHub();
      } else {
        const loading = load();
        session.generation = generation;
        await loading;
        if (ownsSignIn(session)) {
          if (view === "onboarding") {
            justSignedIn = account?.login || state.accounts.at(-1)?.login || "";
            advanceFromGitHub();
          } else route("main");
        }
      }
    }
    if (!desktop) await refreshPermission();
  }

  async function requestCode() {
    if (!state.oauthAvailable) return;
    cancelDevice();
    const session = { view, generation, methodGeneration: deviceGeneration };
    const host = signInHost;
    let started;
    try {
      started = await engine("deviceCode", { host });
    } catch (error) {
      if (ownsSignIn(session)) throw error;
      return;
    }
    if (!ownsSignIn(session) || !["onboarding", "addAccount"].includes(view)) return;
    const { interval } = started;
    const lifetime = started.expiresIn ?? started.expires_in;
    const attempt = {
      deviceCode: started.deviceCode ?? started.device_code,
      userCode: started.userCode ?? started.user_code,
      verificationUri: started.verificationUri ?? started.verification_uri ?? started.verification_url,
      interval: Number.isInteger(interval) ? Math.max(1, interval) : 5,
      expires: Date.now() + (Number.isInteger(lifetime) ? lifetime : 900) * 1000,
    };
    device = attempt;
    render();
    const poll = async () => {
      if (attempt !== device || !dialog.open) return;
      try {
        if (Date.now() >= attempt.expires) throw new Error("The device code expired. Request a new code.");
        const result = await engine("devicePoll", { host, deviceCode: attempt.deviceCode });
        if (attempt !== device) return;
        const status = result.status ?? result.error;
        if (result.authorized) {
          await signedIn(undefined, session);
          return;
        }
        if (status === "slow_down") {
          const requested = Number.isInteger(result.interval) ? result.interval : 0;
          attempt.interval = Math.max(attempt.interval + 5, requested);
        } else if (status === "expired_token") throw new Error("The sign-in code expired. Start again.");
        else if (status === "access_denied") throw new Error("Sign-in was denied on the authorization page.");
        else if (status && status !== "authorization_pending" && !result.pending) {
          throw new Error(result.error_description ?? `Device flow failed: ${status}`);
        }
        timer = setTimeout(poll, attempt.interval * 1000);
      } catch (error) {
        if (attempt !== device || !ownsSignIn(session)) return;
        cancelDevice();
        render();
        showMessage(error instanceof Error ? error.message : error);
      }
    };
    timer = setTimeout(poll, attempt.interval * 1000);
  }

  async function loadDocument(command) {
    if (command === "whatsNew") {
      const active = generation;
      const releases = await engine(command);
      if (dialog.open && generation === active && view === "main" && releases.length) {
        docs = releases;
        route(command);
      }
      return;
    }
    const active = generation;
    docs = undefined;
    route(command);
    const bundle = await engine(command);
    if (!dialog.open || view !== command || generation !== active) return;
    docs = typeof bundle === "string" ? bundle : [bundle.license, bundle.notices].filter(Boolean).join("\n\n");
    render();
  }

  dialog.addEventListener("close", () => {
    generation++;
    dialog.hidden = false;
    cancelDevice();
    view = "main";
    replaceLinear = false;
    docs = undefined;
    pane = "general";
    ui?.clear();
    onTabVisibilityChange?.();
  });

  dialog.addEventListener("cancel", (event) => {
    if (view === "onboarding" && (!desktop || article.querySelector('form[data-settings-form="linear"][aria-busy]'))) {
      event.preventDefault();
      return;
    }
    if (desktop && ["acknowledgements", "whatsNew"].includes(view)) return;
    if (["list", "addAccount", "acknowledgements", "whatsNew"].includes(view)) {
      event.preventDefault();
      cancelDevice();
      route("main");
    }
  });

  dialog.addEventListener("keydown", (event) => {
    const selected = event.target.closest('.settings-sidebar button[data-settings="pane"]');
    if (!selected || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const current = panes.findIndex(([id]) => id === selected.dataset.value);
    const target = Math.max(0, Math.min(panes.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    if (target !== current) {
      pane = panes[target][0];
      article.querySelector(".settings-content").scrollTop = 0;
      render();
      article.querySelector('[aria-current="page"]')?.focus();
    }
  });

  dialog.addEventListener("change", (event) => {
    const input = event.target;
    const key = input.dataset.preference;
    if (input.dataset.chromeSolid !== undefined) {
      setSolidChrome(input.checked);
    } else if (key) {
      const original = state.preferences[key];
      const value = typeof original === "boolean" ? input.type === "checkbox" ? input.checked : input.value === "true" :
        typeof original === "number" ? Number(input.value) : input.value;
      save(key, value);
    } else if (input.dataset.account !== undefined) {
      run(input, async () => {
        try { await update("toggleAccount", { id: input.dataset.account, enabled: input.checked }); }
        catch (error) { input.checked = !input.checked; throw error; }
      });
    }
  });

  dialog.addEventListener("input", (event) => {
    const input = event.target;
    const form = input.form;
    if (input.dataset.preference === "diffFontSize") {
      const sample = input.closest(".settings-code-size").querySelector("code");
      input.style.setProperty("--settings-range-progress", `${codeSizeProgress(input.valueAsNumber)}%`);
      sample.style.fontSize = `${input.value}px`;
      sample.textContent = `let sample = "the quick brown fox"  // ${input.value} pt`;
    }
    if (["account", "linear"].includes(form?.dataset.settingsForm)) {
      updateCredentialSubmit(form);
      return;
    }
    const submit = form?.querySelector('button[type="submit"]');
    if (!submit) return;
    const valid = input.name === "entry" ? cleanEntry(form.dataset.list, input.value) :
      form.elements.token?.value.trim() && (form.elements.host?.value.trim() ?? true);
    submit.disabled = !valid;
  });

  dialog.addEventListener("click", (event) => {
    const control = event.target.closest("button[data-settings]");
    if (!control) return;
    if (control.dataset.settings === "step") {
      if (control.disabled) return;
      const { value, step } = control.dataset;
      const { min, max } = control.parentElement.dataset;
      save(value, current => Math.max(Number(min), Math.min(Number(max), current + Number(step))));
      return;
    }
    run(control, async () => {
      const value = control.dataset.value;
      switch (control.dataset.settings) {
        case "close": close(); break;
        case "back": cancelDevice(); route("main"); break;
        case "start": finishOnboarding(); break;
        case "skipLinear": finishLinearStep(); break;
        case "pane":
          pane = value;
          article.querySelector(".settings-content").scrollTop = 0;
          render();
          break;
        case "concepts": cancelDevice(); flow = "concepts"; render(); break;
        case "continue": flow = "signIn"; render(); break;
        case "welcome": cancelDevice(); flow = "welcome"; render(); break;
        case "addAccount": route("addAccount"); break;
        case "openList": list = value; route("list"); break;
        case "layout": await save("diffLayout", value); break;
        case "removeToken":
          await save(value, items => items.filter(item => item !== control.dataset.item));
          break;
        case "removeAccount": {
          const account = state.accounts.find((item) => item.id === value);
          if (!account) break;
          const active = generation;
          const isCurrent = () => dialog.open && !dialog.hidden && generation === active &&
            control.isConnected && state.accounts.includes(account);
          try {
            if (await confirmAccountRemoval(account, control, isCurrent) && isCurrent()) {
              await update("removeAccount", { id: value });
            }
          } finally {
            if (isCurrent()) {
              control.disabled = false;
              control.focus({preventScroll:true});
            }
          }
          break;
        }
        case "replaceLinear": replaceLinear = true; render(); article.querySelector('form[data-settings-form="linear"] input')?.focus(); break;
        case "removeLinear": replaceLinear = false; await update("configureLinear", { token: "" }); break;
        case "notificationSettings": await engine("notificationSettings"); break;
        case "requestNotifications": await requestOnboardingConsent(true); break;
        case "deviceCode": await requestCode(); break;
        case "chooseToken":
          cancelDevice();
          usingToken = true;
          render();
          article.querySelector("#settings-personal-token")?.focus();
          break;
        case "cancelDevice": cancelDevice(); render(); break;
        case "copyCode": if (device) await engine("copyText", { text: device.userCode }); break;
        case "pasteToken": {
          const input = control.closest("form")?.elements.token;
          if (!input) break;
          const before = input.value;
          const pasted = (await engine("pasteToken"))?.trim();
          if (pasted && dialog.open && input.isConnected && input.value === before) {
            input.value = pasted;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          break;
        }
        case "refresh": await update("refresh", {}); break;
        case "whatsNew": await loadDocument("whatsNew"); break;
        case "acknowledgements": await loadDocument("acknowledgements"); break;
      }
    });
  });

  dialog.addEventListener("submit", (event) => {
    const form = event.target.closest("form[data-settings-form]");
    if (!form) return;
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    const submit = event.submitter ?? form.querySelector('button[type="submit"]');
    if (form.dataset.settingsForm === "token") {
      const key = form.dataset.list;
      const value = cleanEntry(key, fields.entry);
      if (!value) return;
      if (state.preferences[key].includes(value)) {
        if (desktop) {
          form.reset();
          submit.disabled = true;
        }
        return;
      }
      run(submit, () => save(key, items => items.includes(value) ? items : [...items, value]));
      return;
    }
    if (form.dataset.settingsForm === "account") {
      if (!submit || submit.disabled) return;
      const paste = form.querySelector('[data-settings="pasteToken"]');
      const back = form.querySelector('[data-settings="cancelDevice"]');
      const session = { view, generation, methodGeneration: deviceGeneration };
      form.setAttribute("aria-busy", "true");
      if (paste) paste.disabled = true;
      if (back) back.disabled = true;
      run(submit, async () => {
        try {
          await signedIn(await engine("addAccount", { host: signInHost, token: fields.token.trim() }), session);
        } catch (error) {
          if (ownsSignIn(session) && form.isConnected) throw error;
        }
      }).finally(() => {
        form.removeAttribute("aria-busy");
        if (paste) paste.disabled = false;
        if (back) back.disabled = false;
        updateCredentialSubmit(form);
      });
    } else if (form.dataset.settingsForm === "linear") {
      const token = fields.token.trim();
      if (!submit || submit.disabled || !token) return;
      const onboarding = view === "onboarding";
      const skip = form.querySelector('[data-settings="skipLinear"]');
      const paste = form.querySelector('[data-settings="pasteToken"]');
      form.setAttribute("aria-busy", "true");
      if (skip) skip.disabled = true;
      if (paste) paste.disabled = true;
      run(submit, async () => {
        if (onboarding) {
          await engine("configureLinear", { token });
          if (form.isConnected) finishLinearStep();
          await onUpdate();
        } else {
          replaceLinear = false;
          await update("configureLinear", { token });
        }
      }).finally(() => {
        form.removeAttribute("aria-busy");
        if (skip) skip.disabled = false;
        if (paste) paste.disabled = false;
        updateCredentialSubmit(form);
      });
    }
  });

  if (!desktop) {
    article.addEventListener?.("scroll", updateTitlePosition, { passive: true });
    document.addEventListener("click", (event) => {
      if (!dialog.open || dialog.hidden || !["main", "list"].includes(view) ||
          !event.target.closest(".bottom-tabs [data-bucket]")) return;
      tabScroll = article.scrollTop;
      dialog.hidden = true;
      onTabVisibilityChange?.();
    }, true);
    dialog.addEventListener("touchstart", (event) => {
      const swiped = event.target.closest("[data-settings-swipe]");
      if (swiped) gesture = { swiped, x: event.touches[0].clientX, y: event.touches[0].clientY };
    }, { passive: true });
    dialog.addEventListener("touchend", (event) => {
      if (!gesture) return;
      const { clientX, clientY } = event.changedTouches[0];
      const { swiped, x, y } = gesture;
      if (Math.abs(clientY - y) < 30 && Math.abs(clientX - x) > 35) {
        if (clientX < x) {
          dialog.querySelectorAll(".settings-swiped").forEach((row) => row.classList.remove("settings-swiped"));
          swiped.classList.add("settings-swiped");
        } else swiped.classList.remove("settings-swiped");
      }
      gesture = undefined;
    }, { passive: true });
  }

  const rereadPermission = () => {
    foreground++;
    void requestOnboardingConsent();
    void refreshPermission();
  };
  window.addEventListener("focus", rereadPermission);
  if (!desktop) {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) rereadPermission();
    });
    window.__TAURI__?.event?.listen("ios://active", rereadPermission).catch(() => {});
  }
  return { open, close, observeAccounts, presentLaunchNotes, tabIsVisible };
}
