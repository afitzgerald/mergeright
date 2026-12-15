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

// A textarea doesn't expose line boxes in WebKit. Mirror its wrapping just long
// enough to locate the @, including when the draft scrolls inside the field.
function mentionRect(field, at, box) {
  const doc = field.ownerDocument;
  const style = getComputedStyle(field);
  const mirror = doc.createElement("div");
  mirror.style.cssText = "position:fixed; inset:0 auto auto 0; visibility:hidden; white-space:pre-wrap; overflow-wrap:break-word";
  mirror.style.width = `${field.clientWidth}px`;
  for (const key of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "tabSize", "padding"]) {
    mirror.style[key] = style[key];
  }
  const token = doc.createElement("span");
  token.textContent = field.value.slice(at);
  mirror.append(field.value.slice(0, at), token);
  doc.body.append(mirror);
  const line = token.getClientRects()[0];
  mirror.remove();
  const scale = field.currentCSSZoom ?? 1;
  return {
    left: box.left + (field.clientLeft + line.left - field.scrollLeft) * scale,
    top: box.top + (field.clientTop + line.top - field.scrollTop) * scale,
    bottom: box.top + (field.clientTop + line.bottom - field.scrollTop) * scale,
  };
}

function positionSuggestions(list, field, at, clear) {
  const view = field.ownerDocument.defaultView;
  const viewport = view.visualViewport;
  const events = new AbortController();
  function place() {
    if (!field.isConnected || !field.offsetWidth) return clear();
    const box = field.getBoundingClientRect();
    const anchor = mentionRect(field, at, box);
    if (anchor.top >= Math.min(box.bottom, viewport.offsetTop + viewport.height) ||
        anchor.bottom <= Math.max(box.top, viewport.offsetTop)) return clear();
    const gap = 5;
    const above = anchor.top - viewport.offsetTop - gap * 2;
    const below = viewport.offsetTop + viewport.height - anchor.bottom - gap * 2;
    list.style.setProperty("--mention-width", `${viewport.width - gap * 2}px`);
    const upwards = below <= list.scrollHeight && above > below;
    const right = Math.min(box.right, viewport.offsetLeft + viewport.width - gap);
    list.style.left = `${Math.max(viewport.offsetLeft + gap, Math.min(anchor.left, right - list.offsetWidth))}px`;
    list.style.top = `${upwards ? anchor.top - gap : anchor.bottom + gap}px`;
    list.style.translate = upwards ? "0 -100%" : "";
    list.style.setProperty("--mention-height", `${upwards ? above : below}px`);
  }
  const resize = new ResizeObserver(place);
  resize.observe(field);
  view.addEventListener("scroll", event => {
    if (event.target.contains?.(field)) place();
  }, { capture: true, signal: events.signal });
  for (const name of ["resize", "scroll"]) viewport.addEventListener(name, place, { signal: events.signal });
  return () => {
    events.abort();
    resize.disconnect();
  };
}

export function createMentionSuggestions({context, search}) {
  let list;
  let field;
  let stopPositioning;
  let timer;
  let generation = 0;
  function clear() {
    generation++;
    clearTimeout(timer);
    stopPositioning?.();
    // Removing a focused option fires focusout synchronously in Chromium.
    const previous = list;
    list = field = stopPositioning = undefined;
    previous?.remove();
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
      // Keep the keyboard choice in place if the provider responds after Tab.
      if (list?.matches(":focus-within")) return;
      if (!list && matches.length) {
        list = target.ownerDocument.createElement("div");
        list.className = "mention-suggestions";
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", "Mention suggestions");
        list.popover = "manual";
        // Keep the choices outside the form and its reading zoom, but inside any modal sheet.
        target.closest("dialog, .detail").append(list);
        list.showPopover({source: target});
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
      list.innerHTML = matches.map(({handle, name}) => {
        const label = name === handle ? "" : ` <small title="${escape(name)}">${escape(name)}</small>`;
        return `<button type="button" data-mention="${escape(handle)}"><span>@${escape(handle)}</span>${label}</button>`;
      }).join("");
      stopPositioning?.();
      stopPositioning = positionSuggestions(list, target, token.at, clear);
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
