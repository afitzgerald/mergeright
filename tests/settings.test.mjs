import assert from "node:assert/strict";
import test from "node:test";
import { createSettings } from "../ui/settings.js";
import { avatarLetter, avatarSource } from "../ui/settings-model.js";
import { stubView } from "./settings-view-stub.mjs";

for (const desktop of [true, false]) test(`${desktop ? "desktop" : "mobile"} account removal confirms within Settings and rejects a stale answer`, async () => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const handlers = new Map();
  const body = { querySelector: () => null, replaceChildren() {} };
  const elements = new Map([
    [".settings-body", body], [".settings-header", {}], [".settings-message", {}],
  ]);
  const dialog = {
    open: false,
    show() { this.open = true; },
    showModal() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  const removals = [];
  const prompts = [];
  let answer;
  const settings = createSettings({
    dialog, desktop, standalone: desktop, onUpdate: async () => {}, mountView: stubView().mount,
    async engine(action, payload) {
      if (action === "removeAccount") removals.push(payload);
      if (action === "settings") return {
        accounts: [{ id: "fixture-account", host: "https://github.com", login: "fixture", scopes: [] }],
        preferences: {},
      };
    },
    loadPilot: () => ({
      confirmAction(options) {
        prompts.push(options);
        return new Promise(resolve => { answer = resolve; });
      },
    }),
  });
  const control = {
    dataset: { settings: "removeAccount", value: "fixture-account" },
    isConnected: true, focus() { this.focused = !this.disabled; },
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const click = async () => {
    handlers.get("click")({ target: { closest: () => control } });
    await flush();
  };

  await settings.open();
  await click();
  assert.equal(prompts[0].container, dialog);
  assert.equal(prompts[0].trigger, control);
  assert.equal(prompts[0].confirmLabel, desktop ? "Remove fixture" : "Sign out fixture");
  assert.equal(prompts[0].destructive, true);
  if (desktop) {
    assert.match(prompts[0].description, /token is deleted.*github\.com/);
  } else {
    assert.equal(prompts[0].presentation, "mobile");
    assert.equal(prompts[0].description, "");
  }
  answer(false);
  await flush();
  assert.equal(control.focused, true);
  assert.deepEqual(removals, []);

  await click();
  dialog.open = false;
  handlers.get("close")();
  await settings.open();
  answer(true);
  await flush();
  assert.deepEqual(removals, []);

  await click();
  await click();
  assert.equal(prompts.length, 3);
  answer(true);
  await flush();
  assert.deepEqual(removals, [{ id: "fixture-account" }]);
});

test("iPhone Settings replaces the account monogram when sync finds its avatar", async () => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.CSS = { escape: value => value };
  const account = { id: "account", host: "https://github.com", login: "example", avatarUrl: "" };
  const body = { querySelector: () => null };
  const elements = new Map([
    [".settings-body", body], [".settings-header", {}], [".settings-message", {}],
  ]);
  const dialog = {
    open: false,
    show() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener() {},
  };
  const engine = async action => action === "settings" ? { accounts: [account], preferences: {} } : undefined;
  const view = stubView();
  const settings = createSettings({ dialog, engine, desktop: false, onUpdate: async () => {}, mountView: view.mount });
  await settings.open();
  assert.equal(avatarSource(view.ctx.state.accounts[0]), undefined);
  assert.equal(avatarLetter(view.ctx.state.accounts[0]), "E");
  const avatarUrl = "https://avatars.example.test/account.png";
  settings.observeAccounts(1, undefined, [{ ...account, avatarUrl }]);
  // The view patches in place, so a swiped row and typed entries survive.
  assert.equal(view.renders.at(-1).remount, false);
  assert.equal(avatarSource(view.ctx.state.accounts[0]), avatarUrl);
});

for (const desktop of [true, false]) {
  test((desktop ? "Mac" : "iPhone") + " toggles the serialized CI notification preference", async () => {
    globalThis.document = { addEventListener() {} };
    globalThis.window = { addEventListener() {} };
    const handlers = new Map();
    const scroll = {};
    const body = { querySelector: selector => selector === ".settings-content" ? scroll : null };
    const elements = new Map([
      [".settings-body", body], [".settings-header", {}], [".settings-message", {}],
    ]);
    const dialog = {
      open: false,
      show() { this.open = true; },
      showModal() { this.open = true; },
      querySelector: selector => elements.get(selector),
      addEventListener: (name, handler) => handlers.set(name, handler),
    };
    const preferences = {notifyOnCiFailure:true, notifyOnNewComment:true};
    const changes = [];
    const engine = async (action, payload) => {
      if (action === "notificationStatus") return undefined;
      if (action === "saveSettings") {
        changes.push(payload.preferences);
        Object.assign(preferences, payload.preferences);
      }
      return {accounts:[], preferences};
    };
    const view = stubView();
    const settings = createSettings({dialog, engine, desktop, standalone:desktop, onUpdate:async () => {}, mountView: view.mount});
    await settings.open();
    if (desktop) handlers.get("click")({
      target:{closest:() => ({dataset:{settings:"pane", value:"notifications"}})},
    });
    if (desktop) assert.equal(view.ctx.pane, "notifications");
    assert.equal(view.ctx.state.preferences.notifyOnCiFailure, true);
    for (const checked of [false, true]) {
      handlers.get("change")({
        target:{type:"checkbox", checked, dataset:{preference:"notifyOnCiFailure"}},
      });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(preferences.notifyOnNewComment, true);
      assert.equal(view.ctx.state.preferences.notifyOnCiFailure, checked);
    }
    assert.deepEqual(changes, [{notifyOnCiFailure:false}, {notifyOnCiFailure:true}]);
  });
}

test("Mac Launch at Login restores a refused checkbox and clears the error on retry", async () => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const handlers = new Map();
  const body = { querySelector: () => null };
  const message = {};
  const elements = new Map([
    [".settings-body", body], [".settings-header", {}], [".settings-message", message],
  ]);
  const dialog = {
    open: false,
    showModal() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  let preferences = { launchAtLogin: false };
  let deny = true;
  const engine = async (action, payload) => {
    if (action === "notificationStatus") return undefined;
    if (action === "saveSettings") {
      if (deny) throw "The system refused login item registration.";
      preferences = { ...preferences, ...payload.preferences };
    }
    return { accounts: [], preferences };
  };
  const view = stubView();
  const settings = createSettings({ dialog, engine, desktop: true, standalone: true, onUpdate: async () => {}, mountView: view.mount });
  await settings.open();
  const enable = async () => {
    handlers.get("change")({
      target: {type: "checkbox", checked: true, dataset: {preference: "launchAtLogin"}},
    });
    await new Promise(resolve => setImmediate(resolve));
  };
  await enable();
  assert.equal(preferences.launchAtLogin, false);
  // The refusal reloads the saved values, and the remount restores the checkbox.
  assert.equal(view.renders.at(-1).remount, true);
  assert.equal(view.ctx.state.preferences.launchAtLogin, false);
  assert.equal(message.textContent, "The system refused login item registration.");
  deny = false;
  await enable();
  assert.equal(preferences.launchAtLogin, true);
  assert.equal(view.ctx.state.preferences.launchAtLogin, true);
  assert.equal(message.hidden, true);
});

test("queued Settings edits use the preceding saved preference", async () => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const handlers = new Map();
  const body = { querySelector: () => null, scrollTop: 0 };
  const elements = new Map([
    [".settings-body", body],
    [".settings-header", {}],
    [".settings-message", {}],
  ]);
  const dialog = {
    open: false,
    show() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  let preferences = { firstReviewOverdueHours: 4, urgentLabels: ["urgent", "hotfix", "p0"] };
  let pause;
  const requests = [];
  const engine = async (action, payload) => {
    if (action === "notificationStatus") return undefined;
    if (action === "saveSettings") {
      requests.push(payload.preferences);
      const previous = pause;
      pause = undefined;
      if (previous) await previous;
      preferences = { ...preferences, ...payload.preferences };
    }
    return { accounts: [], preferences };
  };
  const settings = createSettings({ dialog, engine, desktop: false, onUpdate: async () => {}, mountView: stubView().mount });
  await settings.open();

  const click = dataset => handlers.get("click")({
    target: { closest: () => ({ dataset, parentElement: { dataset: { min: "1", max: "72" } } }) },
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  async function queue(first, second) {
    let release;
    pause = new Promise(resolve => { release = resolve; });
    click(first);
    await tick();
    click(second);
    release();
    await tick();
  }

  const reviewStep = { settings: "step", value: "firstReviewOverdueHours" };
  await queue({ ...reviewStep, step: "1" }, { ...reviewStep, step: "-1" });
  const removeLabel = { settings: "removeToken", value: "urgentLabels" };
  await queue({ ...removeLabel, item: "urgent" }, { ...removeLabel, item: "hotfix" });

  assert.deepEqual(requests, [
    { firstReviewOverdueHours: 5 },
    { firstReviewOverdueHours: 4 },
    { urgentLabels: ["hotfix", "p0"] },
    { urgentLabels: ["p0"] },
  ]);
});

test("a list edit in Settings keeps entries saved elsewhere since it opened", async () => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const handlers = new Map();
  const body = { querySelector: () => null, scrollTop: 0 };
  const elements = new Map([[".settings-body", body], [".settings-header", {}], [".settings-message", {}]]);
  const dialog = {
    open: false,
    show() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  let preferences = { mutedRepos: ["acme/old"] };
  const requests = [];
  const engine = async (action, payload) => {
    if (action === "notificationStatus") return undefined;
    if (action === "saveSettings") {
      requests.push(payload.preferences);
      preferences = { ...preferences, ...payload.preferences };
    }
    return { accounts: [], preferences };
  };
  const settings = createSettings({ dialog, engine, desktop: false, onUpdate: async () => {}, mountView: stubView().mount });
  await settings.open();
  // The main window mutes another repository while Settings is open.
  preferences = { mutedRepos: ["acme/old", "acme/new"] };
  handlers.get("click")({
    target: { closest: () => ({ dataset: { settings: "removeToken", value: "mutedRepos", item: "acme/old" } }) },
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [{ mutedRepos: ["acme/new"] }]);
});

test("switching away from iPhone Settings preserves its list and scroll", async () => {
  const tabEvents = new Map();
  globalThis.document = { addEventListener: (name, handler) => tabEvents.set(name, handler) };
  globalThis.window = { addEventListener() {} };
  const handlers = new Map();
  const body = { querySelector: () => null, scrollTop: 0 };
  const elements = new Map([
    [".settings-body", body],
    [".settings-header", {}],
    [".settings-message", {}],
  ]);
  const dialog = {
    open: false,
    hidden: false,
    show() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  const engine = async action => action === "settings"
    ? { accounts: [], preferences: { mutedRepos: [] } }
    : undefined;
  const visibility = [];
  const settings = createSettings({
    dialog, engine, desktop: false, onUpdate: async () => {}, mountView: stubView().mount,
    onTabVisibilityChange: () => visibility.push(settings.tabIsVisible()),
  });
  const click = dataset => handlers.get("click")({ target: { closest: () => ({ dataset }) } });
  await settings.open();
  body.scrollTop = 240;
  click({ settings: "openList", value: "mutedRepos" });
  body.scrollTop = 18;
  tabEvents.get("click")({ target: { closest: selector => selector === ".bottom-tabs [data-bucket]" } });
  assert.equal(dialog.hidden, true);
  body.scrollTop = 0;
  await settings.open();
  assert.equal(dialog.hidden, false);
  assert.match(dialog.className, /settings-list/);
  assert.equal(body.scrollTop, 18);
  click({ settings: "back" });
  assert.match(dialog.className, /settings-main/);
  assert.equal(body.scrollTop, 240);
  assert.deepEqual(visibility, [true, false, true]);
});
