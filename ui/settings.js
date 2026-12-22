import { confirmWithControls, loadControls } from "./controls.js";
import { android, cleanEntry, desktopPanes, hostname } from "./settings-model.js";

// The Settings screens are Vue components (components/Settings.vue) that render from the `ctx`
// object createSettings owns. Node tests cannot load .vue files or resolve "vue", so the view
// loads on demand and tests pass their own `mountView`; the app passes Vue's `reactive`, and
// `ctx` stays a plain object in the tests.
const loadView = (parts) => import("./settings-view.js").then(({ mountSettings }) => mountSettings(parts));

export function createSettings({ dialog, engine, desktop, mac = desktop, onUpdate, onTabVisibilityChange, standalone = false, loadPilot = loadControls, mountView = loadView, reactive = (value) => value }) {
  const panes = mac ? desktopPanes : desktopPanes.filter(([id]) => id !== "notifications");
  const credentialStore = mac ? "Keychain" : android ? "app's private storage" : "system credential store";
  let generation = 0;
  let permissionRead = 0;
  let firstSyncReady = false;
  let onboardingConsent = false;
  let requestingOnboardingConsent = false;
  let foreground = 0;
  let timer;
  let deviceGeneration = 0;
  const signInHost = "https://github.com";
  let pending = Promise.resolve();
  let gesture;
  let returnScroll = 0;
  let tabScroll = 0;
  const article = dialog.querySelector(".settings-body");
  const header = dialog.querySelector(".settings-header");
  if (!desktop) header.classList?.add("chrome-scroll-edge");
  const message = dialog.querySelector(".settings-message");
  // The Settings state. This function mutates it and the components render from it, so a
  // change patches the DOM in place and keeps focus, scroll and typed text where they were.
  const ctx = reactive({
    state: undefined, loading: true, view: "main", pane: "general", flow: "welcome", list: undefined, docs: undefined,
    device: undefined, usingToken: false, replaceLinear: false, justSignedIn: "", notice: "", chromeLevel: "default",
    desktop, mac, standalone, credentialStore, panes, onSheetCancel,
  });
  ctx.savePathRules = change => save("pathRules", change);
  // The view mounts when something first shows it. On the desktop that is the Settings window,
  // so the main window loads it only for onboarding and the sheets it opens itself.
  let ui;
  let viewReady;
  const view = () => viewReady ??= Promise.resolve(mountView({ header, article, message, ctx })).then(mounted => { ui = mounted; });

  function onSheetCancel() {
    cancelDevice();
    route("main");
  }

  function tabIsVisible() {
    return !desktop && dialog.open && !dialog.hidden && ctx.view !== "onboarding";
  }

  async function presentLaunchNotes(show) {
    const releases = await engine("takeWhatsNew");
    if (!show || !Array.isArray(releases) || !releases.length) return;
    await view();
    const sheet = ui.releaseSheet(releases);
    dialog.after(sheet);
    sheet.showModal();
  }

  async function open(onboarding = false, section) {
    if (desktop && !standalone && !onboarding && !section) {
      await window.__TAURI__.core.invoke("open_settings_window");
      return;
    }
    await view();
    if (dialog.open) {
      if (!desktop && dialog.hidden) {
        dialog.hidden = false;
        if (!onboarding) {
          article.scrollTop = tabScroll;
          onTabVisibilityChange?.();
          await load();
          return;
        }
      }
      if (!desktop && onboarding && ctx.view !== "onboarding") {
        ctx.flow = "signIn";
        route("onboarding");
        if (!dialog.matches(":modal")) {
          dialog.removeAttribute("open");
          dialog.showModal();
        }
        onTabVisibilityChange?.();
      } else if (!desktop && ctx.view === "list") {
        route("main");
      }
      return;
    }
    if (section === "whatsNew") {
      const active = generation;
      const releases = await engine("whatsNew");
      if (!releases.length || dialog.open || generation !== active) return;
      ctx.docs = releases;
    }
    ctx.view = onboarding ? "onboarding" : section ?? "main";
    if (!desktop && ctx.state) ctx.state.notificationStatus = undefined;
    ctx.flow = desktop ? "welcome" : "signIn";
    setViewClass();
    if (!desktop && ctx.view === "main") dialog.show();
    else dialog.showModal();
    onTabVisibilityChange?.();
    ctx.loading = true;
    showMessage("");
    await load();
    if (section === "acknowledgements") await loadDocument("acknowledgements");
  }

  function setViewClass() {
    dialog.className = [
      desktop ? "settings-mac" : "settings-ios", `settings-${ctx.view}`,
      desktop && ctx.view === "addAccount" ? "settings-main" : "",
      standalone ? "settings-standalone" : "",
    ].join(" ");
  }

  // The transparency level comes from the shared controls; chrome-boot.js applies it at page load.
  // Linux starts solid (WebKitGTK's blur is slow); the boot script tags pass the same fallback.
  let chromePref;
  const chromePreference = () => chromePref ??= Promise.resolve(loadPilot()).then(pilot =>
    pilot?.chromePreference?.("mergeright.solidChrome", { fallback: "solid", fallbackPlatforms: ["Linux"] }));

  async function load() {
    const requested = ++generation;
    const [values, pref] = await Promise.all([engine("settings"), chromePreference()]);
    if (dialog.open && requested === generation) {
      ctx.state = { ...values, notificationStatus: ctx.state?.notificationStatus };
      ctx.chromeLevel = pref?.level() ?? "default";
      ctx.loading = false;
      void ui.flush().then(updateTitlePosition);
      refreshPermission(requested);
    }
  }

  async function refreshPermission(requested = generation) {
    if ((desktop && !mac) || !dialog.open || dialog.hidden || !ctx.state || ctx.view !== "main") return;
    const read = ++permissionRead;
    const status = await engine("notificationStatus").catch(() => undefined);
    if (status && dialog.open && requested === generation && read === permissionRead) ctx.state.notificationStatus = status;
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
    if (!desktop && ctx.state) {
      for (const account of ctx.state.accounts) {
        const current = accounts.find(item => item.id === account.id);
        if (current && current.avatarUrl !== account.avatarUrl) account.avatarUrl = current.avatarUrl;
      }
    }
    const ready = Boolean(count && syncedAt);
    const firstSuccessfulSync = ready && !firstSyncReady;
    firstSyncReady = ready;
    if (!count) onboardingConsent = false;
    if (!desktop && count && dialog.open && ctx.view === "onboarding" && ctx.flow === "signIn") {
      // The account can appear while the sign-in request is still awaiting its first sync.
      advanceFromGitHub();
    }
    if (firstSuccessfulSync) void requestOnboardingConsent();
  }

  function showMessage(text) {
    ctx.notice = String(text);
  }

  function updateTitlePosition() {
    if (!desktop) dialog.toggleAttribute?.("data-settings-scrolled", ctx.view === "main" && article.scrollTop >= 64);
  }

  async function route(next) {
    if (ctx.view === "main") returnScroll = article.scrollTop;
    ctx.view = next;
    article.scrollTop = 0;
    showMessage("");
    setViewClass();
    await ui.flush();
    if (next === "main") article.scrollTop = returnScroll;
    updateTitlePosition();
  }

  async function save(key, value) {
    const active = generation;
    pending = pending.catch(() => {}).then(async () => {
      // An edit to the saved value (a list entry, a stepper) starts from the engine's copy:
      // the main window may have muted or watched something since this window loaded.
      const previous = typeof value === "function"
        ? (await engine("settings"))?.preferences?.[key] ?? ctx.state.preferences[key]
        : ctx.state.preferences[key];
      const next = typeof value === "function" ? value(previous) : value;
      if (next === previous) return;
      const updated = await engine("saveSettings", { preferences: { [key]: next } });
      if (dialog.open && generation === active) {
        ctx.state = { ...updated, notificationStatus: ctx.state.notificationStatus };
        if (key === "launchAtLogin") showMessage("");
      } else {
        ctx.state.preferences = updated.preferences;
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
    ctx.device = undefined;
    ctx.usingToken = false;
  }

  function ownsSignIn(session) {
    return dialog.open && ctx.view === session.view && generation === session.generation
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
    if (desktop) ctx.flow = "done";
    else finishOnboarding();
  }

  function advanceFromGitHub() {
    cancelDevice();
    if (ctx.state?.linearConfigured) finishLinearStep();
    else ctx.flow = "linear";
  }

  async function signedIn(account, session) {
    if (ownsSignIn(session)) {
      cancelDevice();
      session.methodGeneration = deviceGeneration;
    }
    await onUpdate();
    if (ownsSignIn(session)) {
      if (!desktop && ctx.view === "onboarding") {
        if (ctx.flow === "signIn") advanceFromGitHub();
      } else {
        const loading = load();
        session.generation = generation;
        await loading;
        if (ownsSignIn(session)) {
          if (ctx.view === "onboarding") {
            ctx.justSignedIn = account?.login || ctx.state.accounts.at(-1)?.login || "";
            advanceFromGitHub();
          } else route("main");
        }
      }
    }
    if (!desktop) await refreshPermission();
  }

  async function requestCode() {
    if (!ctx.state.oauthAvailable) return;
    cancelDevice();
    const session = { view: ctx.view, generation, methodGeneration: deviceGeneration };
    const host = signInHost;
    let started;
    try {
      started = await engine("deviceCode", { host });
    } catch (error) {
      if (ownsSignIn(session)) throw error;
      return;
    }
    if (!ownsSignIn(session) || !["onboarding", "addAccount"].includes(ctx.view)) return;
    const { interval } = started;
    const lifetime = started.expiresIn ?? started.expires_in;
    const attempt = {
      deviceCode: started.deviceCode ?? started.device_code,
      userCode: started.userCode ?? started.user_code,
      verificationUri: started.verificationUri ?? started.verification_uri ?? started.verification_url,
      interval: Number.isInteger(interval) ? Math.max(1, interval) : 5,
      expires: Date.now() + (Number.isInteger(lifetime) ? lifetime : 900) * 1000,
    };
    ctx.device = attempt;
    // Cancelling or restarting the sign-in bumps deviceGeneration and ends this attempt.
    const mine = deviceGeneration;
    const poll = async () => {
      if (mine !== deviceGeneration || !dialog.open) return;
      try {
        if (Date.now() >= attempt.expires) throw new Error("The device code expired. Request a new code.");
        const result = await engine("devicePoll", { host, deviceCode: attempt.deviceCode });
        if (mine !== deviceGeneration) return;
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
        if (mine !== deviceGeneration || !ownsSignIn(session)) return;
        cancelDevice();
        showMessage(error instanceof Error ? error.message : error);
      }
    };
    timer = setTimeout(poll, attempt.interval * 1000);
  }

  async function loadDocument(command) {
    if (command === "whatsNew") {
      const active = generation;
      const releases = await engine(command);
      if (dialog.open && generation === active && ctx.view === "main" && releases.length) {
        ctx.docs = releases;
        route(command);
      }
      return;
    }
    const active = generation;
    ctx.docs = undefined;
    route(command);
    const bundle = await engine(command);
    if (!dialog.open || ctx.view !== command || generation !== active) return;
    ctx.docs = typeof bundle === "string" ? bundle : [bundle.license, bundle.notices].filter(Boolean).join("\n\n");
  }

  dialog.addEventListener("close", () => {
    generation++;
    dialog.hidden = false;
    cancelDevice();
    ctx.view = "main";
    ctx.replaceLinear = false;
    ctx.docs = undefined;
    ctx.pane = "general";
    ctx.loading = true;
    onTabVisibilityChange?.();
  });

  dialog.addEventListener("cancel", (event) => {
    if (ctx.view === "onboarding" && (!desktop || article.querySelector('form[data-settings-form="linear"][aria-busy]'))) {
      event.preventDefault();
      return;
    }
    if (desktop && ["acknowledgements", "whatsNew"].includes(ctx.view)) return;
    if (["list", "addAccount", "acknowledgements", "whatsNew"].includes(ctx.view)) {
      event.preventDefault();
      cancelDevice();
      route("main");
    }
  });

  function selectPane(id) {
    ctx.pane = id;
    const content = article.querySelector(".settings-content");
    if (content) content.scrollTop = 0;
  }

  dialog.addEventListener("keydown", async (event) => {
    const selected = event.target.closest('.settings-sidebar button[data-settings="pane"]');
    if (!selected || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const current = panes.findIndex(([id]) => id === selected.dataset.value);
    const target = Math.max(0, Math.min(panes.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    if (target !== current) {
      selectPane(panes[target][0]);
      await ui.flush();
      article.querySelector('[aria-current="page"]')?.focus();
    }
  });

  dialog.addEventListener("change", (event) => {
    const input = event.target;
    const key = input.dataset.preference;
    if (input.dataset.chromeLevel !== undefined) {
      void chromePreference().then(pref => pref?.setLevel(input.value));
      ctx.chromeLevel = input.value;
    } else if (key) {
      const original = ctx.state.preferences[key];
      const value = typeof original === "boolean" ? input.type === "checkbox" ? input.checked : input.value === "true" :
        typeof original === "number" ? Number(input.value) : input.value;
      // Vue patches a control only when its saved value changes, so a refused save would leave
      // the control showing the value the user picked.
      save(key, value).then(() => {
        if (ctx.state.preferences[key] === value) return;
        if (input.type === "checkbox") input.checked = Boolean(ctx.state.preferences[key]);
        else input.value = String(ctx.state.preferences[key]);
      });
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
        case "pane": selectPane(value); break;
        case "continue": ctx.flow = "signIn"; break;
        case "welcome": cancelDevice(); ctx.flow = "welcome"; break;
        case "addAccount": route("addAccount"); break;
        case "openList": ctx.list = value; route("list"); break;
        case "layout": await save("diffLayout", value); break;
        case "removeToken":
          await save(value, items => items.filter(item => item !== control.dataset.item));
          break;
        case "removeAccount": {
          const account = ctx.state.accounts.find((item) => item.id === value);
          if (!account) break;
          const active = generation;
          const isCurrent = () => dialog.open && !dialog.hidden && generation === active &&
            control.isConnected && ctx.state.accounts.includes(account);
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
        case "replaceLinear":
          ctx.replaceLinear = true;
          await ui.flush();
          article.querySelector('form[data-settings-form="linear"] input')?.focus();
          break;
        case "removeLinear": ctx.replaceLinear = false; await update("configureLinear", { token: "" }); break;
        case "notificationSettings": await engine("notificationSettings"); break;
        case "requestNotifications": await requestOnboardingConsent(true); break;
        case "deviceCode": await requestCode(); break;
        case "sampleData": await engine("relaunch", { sampleData: true }); break;
        case "chooseToken":
          cancelDevice();
          ctx.usingToken = true;
          await ui.flush();
          article.querySelector("#settings-personal-token")?.focus();
          break;
        case "cancelDevice": cancelDevice(); break;
        case "copyCode": if (ctx.device) await engine("copyText", { text: ctx.device.userCode }); break;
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
      const resetForm = () => {
        form.reset();
        submit.disabled = true;
      };
      if (ctx.state.preferences[key].includes(value)) {
        if (desktop) resetForm();
        return;
      }
      run(submit, () => save(key, items => items.includes(value) ? items : [...items, value])).then(resetForm);
      return;
    }
    if (form.dataset.settingsForm === "account") {
      if (!submit || submit.disabled) return;
      const paste = form.querySelector('[data-settings="pasteToken"]');
      const back = form.querySelector('[data-settings="cancelDevice"]');
      const session = { view: ctx.view, generation, methodGeneration: deviceGeneration };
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
      const onboarding = ctx.view === "onboarding";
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
          ctx.replaceLinear = false;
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
      if (!dialog.open || dialog.hidden || !["main", "list"].includes(ctx.view) ||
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
