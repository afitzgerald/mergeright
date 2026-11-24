import {escape} from "./markup.js";

export function partialMention(text, dots = false) {
  const at = text.lastIndexOf("@");
  const allowed = dots ? /[a-z0-9_.-]/i : /[a-z0-9_-]/i;
  if (at < 0 || at > 0 && allowed.test(text[at - 1])) return;
  const query = text.slice(at + 1);
  if ([...query].every(character => allowed.test(character))) return {at, query};
}

export function matchingPeople(query, people, excluded = []) {
  const seen = new Set(excluded.map(handle => handle.toLowerCase()));
  const needle = query.toLowerCase();
  const prefix = [];
  const other = [];
  for (const person of people) {
    const handle = typeof person === "string" ? person : person?.login ?? person?.user?.login;
    if (!handle || !/^[a-z0-9_.-]+$/i.test(handle)) continue;
    const lower = handle.toLowerCase();
    if (seen.has(lower)) continue;
    const name = person.displayName || person.name || handle;
    if (!lower.includes(needle) && !name.toLowerCase().includes(needle)) continue;
    seen.add(lower);
    (lower.startsWith(needle) ? prefix : other).push({handle, name});
  }
  return [...prefix, ...other].slice(0, 6);
}

export function createMentionSuggestions({context, search}) {
  let list;
  let field;
  let timer;
  let generation = 0;
  function clear() {
    generation++;
    clearTimeout(timer);
    list?.remove();
    list = field = undefined;
  }

  function update(target) {
    if (!target.matches('textarea[name="body"]') ||
        !["comment", "review", "reply", "line"].includes(target.form?.dataset.write)) return;
    const token = partialMention(target.value);
    clear();
    if (!token || !target.ownerDocument) return;
    field = target;
    const {id, people, viewers} = context();
    const request = generation;
    function render(matches) {
      if (!target.isConnected || request !== generation || context().id !== id) return;
      if (!list && matches.length) {
        list = target.ownerDocument.createElement("div");
        list.className = "mention-suggestions";
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", "Mention suggestions");
        const fieldContainer = target.closest("label") ?? target;
        if (target.form.classList.contains("desktop-comment")) fieldContainer.before(list);
        else fieldContainer.after(list);
        list.addEventListener("pointerdown", event => event.preventDefault());
        list.addEventListener("click", event => {
          const option = event.target.closest("button[data-mention]");
          if (!option) return;
          const active = partialMention(target.value);
          if (!active) return clear();
          target.setRangeText(`@${option.dataset.mention} `, active.at, target.value.length, "end");
          clear();
          target.focus({preventScroll: true});
          target.dispatchEvent(new Event("input", {bubbles: true}));
        });
      }
      if (!list) return;
      list.hidden = !matches.length;
      list.innerHTML = matches.map(({handle, name}) =>
        `<button type="button" data-mention="${escape(handle)}">@${escape(handle)}${name === handle ? "" : ` <small>${escape(name)}</small>`}</button>`).join("");
    }
    const excluded = [...viewers, "ghost"];
    render(matchingPeople(token.query, people, excluded));
    if (!token.query || !id) return;
    timer = setTimeout(async () => {
      try {
        const results = await search(id, token.query);
        if (Array.isArray(results)) render(matchingPeople(token.query, [...people, ...results], excluded));
      } catch { /* Keep the local choices if the provider search fails. */ }
    }, 250);
  }

  function blur(event) {
    if ((event.target === field || list?.contains(event.target)) && event.relatedTarget !== field &&
        !list?.contains(event.relatedTarget)) clear();
  }

  function dismiss() {
    if (!field) return false;
    if (list?.contains(field.ownerDocument.activeElement)) field.focus({preventScroll: true});
    clear();
    return true;
  }

  return {update, clear, blur, dismiss};
}
