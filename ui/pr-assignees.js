import { escape, login as actorLogin, sizedAvatar } from "./markup.js";

const collator = new Intl.Collator(undefined, { sensitivity: "base" });

export function normalizeAssignee(value) {
  return String(value ?? "").trim().replace(/^@+|@+$/g, "").trim();
}

export function assigneeChoice(value) {
  const person = typeof value === "string" ? { login: value } : value;
  const login = normalizeAssignee(person?.login);
  if (!login) return undefined;
  const name = String(person?.name || person?.displayName || "").trim() || login;
  return {
    login,
    name,
    avatarUrl: person?.avatarUrl ?? "",
  };
}

export function assigneeList(items = []) {
  const seen = new Set();
  const list = [];
  for (const item of items ?? []) {
    const person = assigneeChoice(item);
    if (!person) continue;
    const key = person.login.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(person);
  }
  return list;
}

export function nonAuthorAssignees(author, assignees = []) {
  const owner = normalizeAssignee(actorLogin(author)).toLowerCase();
  return assigneeList(assignees).filter(person => person.login.toLowerCase() !== owner);
}

export function assigneeSummary(assignees = []) {
  const list = assigneeList(assignees);
  if (!list.length) return "";
  return `Assigned to ${list.map(person => person.name).join(", ")}`;
}

export function assigneeAvatar(person) {
  const name = person.name || person.login;
  let image = "";
  try {
    const url = new URL(person.avatarUrl);
    if (url.protocol === "https:" && !url.username && !url.password) {
      image = `<img src="${escape(sizedAvatar(url))}" alt="" decoding="sync">`;
    }
  } catch {
    // Monogram covers accounts without a GitHub avatar.
  }
  return `<span class="review-avatar" aria-hidden="true">${escape(name.slice(0, 1).toUpperCase())}${image}</span>`;
}

export function buildAssigneeChoices({ current = [], matches = [], query = "" }) {
  const needle = normalizeAssignee(query).toLowerCase();
  const assignedList = assigneeList(current);
  const assignedKeys = new Set(assignedList.map(person => person.login.toLowerCase()));
  const seen = new Set();
  const choices = [];
  const matchesQuery = person =>
    !needle || person.login.toLowerCase().includes(needle) || person.name.toLowerCase().includes(needle);

  for (const person of [...assignedList].sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.login, b.login))) {
    if (!matchesQuery(person)) continue;
    const key = person.login.toLowerCase();
    seen.add(key);
    choices.push({ ...person, assigned: true });
  }
  for (const item of assigneeList(matches)) {
    const key = item.login.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ ...item, assigned: assignedKeys.has(key) });
  }
  return choices;
}

export function canDirectAssign(query, choices = []) {
  const handle = normalizeAssignee(query);
  if (!handle || /\s/u.test(handle)) return false;
  const key = handle.toLowerCase();
  return !choices.some(choice => choice.login.toLowerCase() === key);
}

export function createAssigneePicker({ mobile, engine, trigger, getContext, refresh }) {
  let screen;
  let generation = 0;
  return {
    async open(id) {
      if (!screen) {
        const request = ++generation;
        const { mountPrAssigneePicker } = await import("./screens/pr-assignee-picker-entry.js");
        if (request !== generation) return;
        const host = document.body.appendChild(document.createElement("div"));
        screen = mountPrAssigneePicker(host, {
          mode: mobile ? "sheet" : "popover",
          engine,
          trigger,
          getContext,
          refresh,
        });
      }
      return screen.open(id);
    },
    close(restoreFocus) {
      generation++;
      screen?.close(restoreFocus);
    },
    position: () => screen?.position(),
    isOpen: () => Boolean(screen?.isOpen()),
  };
}
