import assert from "node:assert/strict";
import test from "node:test";
import { createSettings } from "../ui/settings.js";

test("device authorization polls immediately, keeps the grant host, and honors slow down", async (t) => {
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
      verification_url: "https://enterprise.example.test/login/device", interval: 1,
    };
    return responses.shift();
  };
  await createSettings({ dialog, engine, desktop: true }).open(true);
  const click = settings => handlers.get("click")({ target: { closest: () => ({ dataset: { settings } }) } });
  const link = { href: "" };
  const form = { dataset: { settingsForm: "account" }, elements: {}, querySelector: selector => selector === "a[data-external]" ? link : null };
  const input = value => handlers.get("input")({ target: {
    name: "host", value, dataset: {}, form,
  } });
  click("continue");
  input("enterprise.example.test");
  click("deviceCode");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(article.innerHTML, /ABCD-1234/);
  assert.equal(scheduled[0].delay, 1_000);
  link.href = "https://enterprise.example.test/login/device";
  input("other.example.test");
  assert.equal(link.href, "https://enterprise.example.test/login/device");
  await scheduled[0].poll();
  assert.equal(scheduled[1].delay, 7_000);
  await scheduled[1].poll();
  assert.equal(message.textContent, "Sign-in was denied on the authorization page.");
  assert.deepEqual(calls, [
    ["deviceCode", { host: "enterprise.example.test" }],
    ...Array.from({ length: 3 }, () => ["devicePoll", { host: "enterprise.example.test", deviceCode: "fixture-device" }]),
  ]);
});

test("the signed-out phone root stays modal until an account appears", async () => {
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
  const engine = async action => {
    if (action === "settings") return {accounts:[], preferences:{}};
    assert.equal(action, "notificationStatus");
    return undefined;
  };
  const settings = createSettings({dialog, engine, desktop:false, onUpdate:async()=>{}});
  await settings.open(true);
  assert.equal(dialog.modal, true);
  assert.equal(dialog.dispatchEvent(new Event("cancel", {cancelable:true})), false);
  settings.observeAccounts(0);
  assert.equal(dialog.open, true);
  settings.observeAccounts(1);
  assert.equal(dialog.open, false);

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

test("desktop onboarding explains the five buckets before sign-in", async () => {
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
  const engine = async () => ({ accounts: [], preferences: {}, oauthAvailable: false });
  await createSettings({ dialog, engine, desktop: true }).open(true);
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
});
