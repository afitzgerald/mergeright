import assert from "node:assert/strict";
import test from "node:test";
import { createSettings } from "../ui/settings.js";

test("device authorization waits before polling GitHub.com and honors slow down", async (t) => {
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const scheduled = [];
  t.mock.method(globalThis, "setTimeout", (poll, delay) => scheduled.push({ poll, delay }));
  t.mock.method(globalThis, "clearTimeout", () => {});
  const article = { querySelector: () => null };
  const message = {};
  const elements = new Map([[".settings-body", article], [".settings-header", {}], [".settings-message", message]]);
  const handlers = new Map();
  const dialog = {
    open: false,
    showModal() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (event, handler) => handlers.set(event, handler),
  };
  const responses = [
    { error: "authorization_pending" },
    { error: "slow_down", interval: 7 },
    { error: "access_denied" },
  ];
  const calls = [];
  const engine = async (action, payload) => {
    if (action === "settings") return { accounts: [], preferences: {}, oauthAvailable: true };
    calls.push([action, payload]);
    if (action === "deviceCode") return {
      device_code: "fixture-device", user_code: "ABCD-1234",
      verification_url: "https://github.com/login/device", interval: 1,
    };
    return responses.shift();
  };
  await createSettings({ dialog, engine, desktop: true }).open(true);
  const click = settings => handlers.get("click")({ target: { closest: () => ({ dataset: { settings } }) } });
  click("continue");
  assert.doesNotMatch(article.innerHTML, /name="host"/);
  assert.match(article.innerHTML, /data-settings="deviceCode"[^>]*>Sign in with GitHub<\/button>\s*<button[^>]*data-settings="chooseToken"[^>]*>Use a personal access token<\/button>/);
  assert.match(article.innerHTML, /grant MergeRight access to each organization/);
  click("deviceCode");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(article.innerHTML, /ABCD-1234/);
  assert.match(article.innerHTML, /Organization access[\s\S]*<strong>Grant<\/strong>[\s\S]*<strong>Request<\/strong>/);
  assert.equal(scheduled[0].delay, 1_000);
  assert.equal(calls.length, 1);
  await scheduled[0].poll();
  assert.equal(scheduled[1].delay, 1_000);
  await scheduled[1].poll();
  assert.equal(scheduled[2].delay, 7_000);
  await scheduled[2].poll();
  assert.equal(message.textContent, "Sign-in was denied on the authorization page.");
  assert.deepEqual(calls, [
    ["deviceCode", { host: "https://github.com" }],
    ...Array.from({ length: 3 }, () => ["devicePoll", { host: "https://github.com", deviceCode: "fixture-device" }]),
  ]);
});

test("phone onboarding stays modal through GitHub sign-in and lets users skip Linear", async () => {
  globalThis.document = {addEventListener() {}};
  globalThis.window = {addEventListener() {}};
  const body = {scrollTop:0, querySelector:()=>null, replaceChildren() {}};
  const elements = new Map([
    [".settings-body", body],
    [".settings-header", {}],
    [".settings-message", {}],
  ]);
  const dialog = Object.assign(new EventTarget(), {
    open:false,
    modal:false,
    querySelector: selector => elements.get(selector),
    matches(selector) {
      assert.equal(selector, ":modal");
      return this.modal;
    },
    removeAttribute(attribute) {
      assert.equal(attribute, "open");
      assert.equal(this.modal, false);
      this.open = false;
    },
    show() {
      this.open = true;
    },
    showModal() {
      assert.equal(this.open, false);
      this.open = true;
      this.modal = true;
    },
    close() {
      this.open = false;
      this.modal = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  let linearConfigured = false;
  const calls = [];
  const engine = async action => {
    if (action === "settings") return {accounts:[], preferences:{}, linearConfigured};
    calls.push(action);
    assert.equal(action, "requestNotifications");
    return true;
  };
  const settings = createSettings({dialog, engine, desktop:false, onUpdate:async()=>{}});
  await settings.open(true);
  assert.equal(dialog.modal, true);
  assert.match(body.innerHTML, /data-settings="deviceCode"[^>]* disabled>Sign in with GitHub<\/button>/);
  assert.match(body.innerHTML, /data-settings="chooseToken"[^>]*>Use a personal access token<\/button>/);
  assert.match(body.innerHTML, /MERGERIGHT_GITHUB_CLIENT_ID/);
  assert.equal(dialog.dispatchEvent(new Event("cancel", {cancelable:true})), false);
  settings.observeAccounts(0);
  assert.equal(dialog.open, true);
  settings.observeAccounts(1, "synced");
  assert.equal(dialog.modal, true);
  assert.match(body.innerHTML, /data-settings="skipLinear"/);
  settings.observeAccounts(1, "synced");
  assert.equal(dialog.open, true);
  assert.deepEqual(calls, []);
  dialog.closest = () => ({dataset: {settings: "skipLinear"}});
  dialog.dispatchEvent(new Event("click"));
  assert.equal(dialog.open, false);
  assert.deepEqual(calls, ["requestNotifications"]);

  linearConfigured = true;
  await settings.open();
  assert.equal(dialog.open, true);
  assert.equal(dialog.modal, false);
  await settings.open(true);
  assert.equal(dialog.modal, true);
  assert.equal(dialog.dispatchEvent(new Event("cancel", {cancelable:true})), false);
  settings.observeAccounts(1);
  assert.equal(dialog.open, false);
});

for (const [formKind, actionName] of [["account", "addAccount"], ["linear", "configureLinear"]]) {
  test(`editing the ${formKind} credential while verification is pending keeps submit disabled`, async (t) => {
    globalThis.document = { addEventListener() {} };
    globalThis.window = { addEventListener() {} };
    const original = globalThis.FormData;
    t.after(() => { globalThis.FormData = original; });
    globalThis.FormData = class {
      constructor(form) { return [["token", form.elements.token.value]]; }
    };

    const message = {};
    const elements = new Map([
      [".settings-body", { querySelector: () => null }],
      [".settings-header", {}],
      [".settings-message", message],
    ]);
    const handlers = new Map();
    const dialog = {
      open: false,
      show() { this.open = true; },
      showModal() { this.open = true; },
      querySelector: selector => elements.get(selector),
      addEventListener: (event, handler) => handlers.set(event, handler),
    };
    const pending = Promise.withResolvers();
    const attempts = [];
    const engine = async (action, payload) => {
      if (action === "settings") return { accounts: [], preferences: {} };
      if (action === "notificationStatus") return undefined;
      assert.equal(action, actionName);
      attempts.push(payload.token);
      return pending.promise;
    };
    await createSettings({ dialog, engine, desktop: false, onUpdate: async () => {} }).open(formKind === "account");
    const submit = { disabled: true };
    const attributes = new Set();
    const token = { name: "token", value: "", dataset: {} };
    const form = {
      dataset: { settingsForm: formKind }, elements: { token }, isConnected: true,
      closest() { return this; },
      querySelector: selector => selector === 'button[type="submit"]' ? submit : null,
      hasAttribute: name => attributes.has(name),
      setAttribute: name => attributes.add(name),
      removeAttribute: name => attributes.delete(name),
    };
    token.form = form;
    const fill = (value) => {
      token.value = value;
      handlers.get("input")({ target: token });
    };
    const send = () => handlers.get("submit")({ target: form, submitter: submit, preventDefault() {} });
    fill("fixture-invalid");
    send();
    fill("fixture-replacement");
    assert.equal(submit.disabled, true);
    send();
    assert.deepEqual(attempts, ["fixture-invalid"]);
    fill("");
    pending.reject("Token refused");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(message.textContent, "Token refused");
    assert.equal(submit.disabled, true);
    fill("fixture-replacement");
    assert.equal(submit.disabled, false);
  });
}

test("desktop onboarding explains the five buckets and offers Linear after device sign-in", async (t) => {
  const scheduled = [];
  t.mock.method(globalThis, "setTimeout", callback => scheduled.push(callback));
  t.mock.method(globalThis, "clearTimeout", () => {});
  globalThis.document = { addEventListener() {} };
  globalThis.window = { addEventListener() {} };
  const article = { querySelector: () => null };
  const elements = new Map([[".settings-body", article], [".settings-header", {}], [".settings-message", {}]]);
  const handlers = new Map();
  const dialog = {
    open: false,
    showModal() { this.open = true; },
    querySelector: selector => elements.get(selector),
    addEventListener: (event, handler) => handlers.set(event, handler),
  };
  let accounts = [];
  const engine = async command => {
    if (command === "settings") return { accounts, preferences: {}, oauthAvailable: true };
    if (command === "deviceCode") return { deviceCode: "fixture-device", verificationUri: "https://github.com/login/device" };
    assert.equal(command, "devicePoll");
    accounts = [{ login: "octocat" }];
    return { authorized: true };
  };
  await createSettings({ dialog, engine, desktop: true, onUpdate: async () => {} }).open(true);
  const click = settings => handlers.get("click")({ target: { closest: () => ({ dataset: { settings } }) } });
  click("concepts");
  for (const bucket of ["Needs my review", "My pull requests", "Watching", "Following", "Drafts"]) {
    assert.match(article.innerHTML, new RegExp(bucket));
  }
  click("continue");
  assert.match(article.innerHTML, /Connect GitHub/);
  click("concepts");
  click("welcome");
  assert.match(article.innerHTML, /One inbox for every pull request/);
  click("continue");
  click("deviceCode");
  await new Promise(resolve => setImmediate(resolve));
  await scheduled.shift()();
  assert.match(article.innerHTML, /Connect Linear/);
  assert.match(article.innerHTML, /Step 4 of 4/);
  click("skipLinear");
  assert.match(article.innerHTML, /You're in, octocat/);
});
