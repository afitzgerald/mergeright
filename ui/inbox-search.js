import { escape } from "./markup.js";

const fields = [
  ["repo", "Repository name, owner/repo, or every repository under owner/*", ["repo:widgets", "repo:example/*"]],
  ["org", "Repository owner", ["org:example"]],
  ["author", "Author login, with an optional @", ["author:@priya"]],
  ["assignee", "Assignee login, with an optional @, or @me", ["assignee:@priya", "assignee:@me"]],
  ["base", "Target branch. A trailing * matches a branch prefix. target: also works.", ["base:main", "base:release/*"]],
  ["head", "Source branch. A trailing * matches a branch prefix.", ["head:feature/login", "head:feature/*"]],
  ["label", "Exact label name", ['label:"needs review"']],
  ["touches", "Changes files that match one of your path rules", ['touches:"Migrations"']],
  ["path", "Changes a file whose path matches. * stays in a folder, ** crosses folders.", ["path:*.sql", "path:db/**"]],
  ["body", "Text in the PR description", ['body:"checkout timeout"']],
  ["ticket", "Exact ticket key in the title, source branch, description, or known Linear link", ["ticket:APP-42", "APP-42"]],
  ["target", "Alias for base:", ["target:main"]],
  ["is", "Pull request state", []],
];
const states = [
  ["draft", "Draft"],
  ["approved", "Approved"],
  ["failing", "Failing checks"],
  ["blocked", "Review requested or re-requested from you"],
  ["mine", "Your pull request"],
  ["assigned", "Has at least one assignee"],
  ["stale", "No activity for more than 3 days"],
  ["conflicted", "Merge conflicts"],
];
const references = [
  ["Keywords", "Search the title, repository, author or assignee, and labels", ["login", '"checkout timeout"']],
  ["Pull request", "Find an exact PR number, a PR in a specific repository, or a PR from its URL",
    ["#42", "example/widgets#42", "https://github.com/example/widgets/pull/42"]],
];

function tokenAt(query, caret) {
  let start = 0;
  let quoted = false;
  for (let end = 0; end < query.length; end++) {
    if (query[end] === '"') quoted = !quoted;
    if (!quoted && /\s/u.test(query[end])) {
      if (end >= caret) return { start, end };
      start = end + 1;
    }
  }
  return { start, end: query.length };
}

function completions(input, values) {
  const { value, selectionStart, selectionEnd } = input;
  if (selectionStart !== selectionEnd) return [];
  const { start } = tokenAt(value, selectionStart);
  const token = value.slice(start, selectionStart);
  const sign = token.startsWith("-") ? "-" : "";
  const text = token.slice(sign.length).toLowerCase();
  const colon = text.indexOf(":");
  if (colon < 0) {
    return fields.filter(([field]) => field.startsWith(text))
      .map(([field, description]) => ({ term: `${sign}${field}:`, description, qualifier: true }));
  }

  const field = text.slice(0, colon);
  const valueField = field === "target" ? "base" : field;
  const rawPrefix = text.slice(colon + 1).replaceAll('"', "");
  const handle = (field === "author" || field === "assignee") && rawPrefix.startsWith("@") ? "@" : "";
  const prefix = rawPrefix.slice(handle.length);
  const fieldValues = Object.hasOwn(values, valueField) ? values[valueField] : [];
  const candidates = field === "is"
    ? states
    : field === "assignee"
      ? [["@me", "Assigned to you"], ...fieldValues.map(value => [value, ""])]
      : fieldValues.map(value => [value, ""]);
  const choices = [];
  const seen = new Set();
  for (const [value, description] of candidates) {
    const key = value.toLowerCase();
    const isMe = field === "assignee" && value === "@me";
    const matches = isMe ? value.startsWith(rawPrefix) || "me".startsWith(prefix) && handle === "@" : key.startsWith(prefix);
    if (!matches || value.includes('"') || seen.has(key)) continue;
    seen.add(key);
    const term = isMe ? "@me" : `${handle}${value}`;
    choices.push({ term: `${sign}${field}:${/\s/u.test(term) ? `"${term}"` : term}`, description });
    if (choices.length === 8) break;
  }
  return choices;
}

function installCompletion(input, list, getValues) {
  let choices = [];
  let active = -1;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");

  function highlight(index) {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const option = list.children[index];
    if (!option) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }

  function close() {
    choices = [];
    highlight(-1);
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function update() {
    const next = completions(input, getValues());
    if (!next.length) {
      close();
      return;
    }
    if (choices.length === next.length && choices.every(({ term }, index) => term === next[index].term)) return;
    highlight(-1);
    choices = next;
    list.innerHTML = choices.map(({ term, description }, index) =>
      `<li id="${list.id}-${index}" role="option" aria-selected="false" data-search-option="${index}">
        <code>${escape(term)}</code>${description ? `<span>${escape(description)}</span>` : ""}
      </li>`).join("");
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function choose(index) {
    const { term, qualifier } = choices[index];
    const { start, end } = tokenAt(input.value, input.selectionStart);
    const trailingSpace = !qualifier && end === input.value.length ? " " : "";
    input.setRangeText(term + trailingSpace, start, end, "end");
    if (!qualifier && !trailingSpace) {
      const next = input.selectionStart + 1;
      input.setSelectionRange(next, next);
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (!qualifier) close();
  }

  input.addEventListener("focus", update);
  input.addEventListener("blur", close);
  input.addEventListener("click", update);
  input.addEventListener("input", event => { if (!event.isComposing) update(); });
  input.addEventListener("compositionend", update);
  input.addEventListener("keyup", event => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) && !event.isComposing) update();
  });
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (list.hidden) update();
      if (!choices.length) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      highlight(active < 0 ? (step === 1 ? 0 : choices.length - 1) : (active + step + choices.length) % choices.length);
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape" && !list.hidden) {
      event.preventDefault();
      close();
    }
  });
  list.addEventListener("mousedown", event => event.preventDefault());
  list.addEventListener("click", event => {
    const option = event.target.closest("[data-search-option]");
    if (option && !list.hidden) choose(Number(option.dataset.searchOption));
  });
  return { refresh: () => { if (!list.hidden) update(); }, close };
}

// The syntax dialog (Toolbar.vue) renders these rows.
export const searchStates = states;
export const syntaxReference = [...references, ...fields.slice(0, -1).map(([field, description, terms]) =>
  [`${field}:`, description, terms])];

export function createInboxSearch({ search, editor, dialog, lists, getValues }) {
  const controls = [search, editor].map((input, index) => installCompletion(input, lists[index], getValues));
  let target = search;
  dialog.addEventListener("click", event => {
    const example = event.target.closest("[data-search-example]");
    if (!example) return;
    const query = target.value.trimEnd();
    target.value = [query, example.dataset.searchExample].filter(Boolean).join(" ");
    dialog.close();
    target.focus();
    target.setSelectionRange(target.value.length, target.value.length);
    target.dispatchEvent(new Event("input", { bubbles: true }));
    controls.forEach(control => control.close());
  });

  return {
    open(fromEditor) {
      target = fromEditor ? editor : search;
      dialog.showModal();
    },
    refresh() {
      controls.forEach(control => control.refresh());
    },
    closeSuggestions() {
      controls.forEach(control => control.close());
    },
  };
}
