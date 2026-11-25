import { icon } from "./icons.js";
import { escape, markdown, mediaFigure } from "./markup.js";
import { activityFeed, actor, age, eventSummary, groupChanges, https, linkMentions, nodes, priorities, relations, showMentions, ticketFields } from "./ticket-data.js";

const dash = "—";
const videoFile = /\.(?:mov|mp4|m4v|webm)$/i;
const color = (value) => /^#[\da-f]{6}$/i.test(value) ? value : "var(--muted)";
const stateGlyph = (type) => ({ started: "halfCircle", completed: "doneFilled", canceled: "cross", backlog: "dottedCircle", triage: "down" })[type] ?? "circle";
const stateIcon = (item) => `<span class="ticket-state" style="color:${color(item?.color)}">${icon(stateGlyph(item?.type))}</span>`;
const newState = (mac = true) => ({
  fields: new Map(), drafts: new Map(), sending: new Set(), errors: new Map(), unfolded: new Set(),
  commentRequests: new Map(), mac,
  busy: false, picking: false,
});
function commentUUID() {
  // getRandomValues is available on WebKit's local app scheme even when randomUUID is not.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
const row = (name, value) => `<div class="ticket-row"><span class="ticket-key">${escape(name)}</span><div class="ticket-value">${value}</div></div>`;
const named = (value) => value ? escape(value) : `<span class="muted">${dash}</span>`;
const pill = (value, tint) => `<span class="ticket-pill${value ? "" : " muted"}"${tint ? ` style="--ticket-color:${color(tint)}"` : ""}>${escape(value || dash)}</span>`;
const option = (id, text, selected) => `<option value="${escape(id)}"${selected ? " selected" : ""}>${escape(text)}</option>`;
const options = (items, current) => items.map(item => option(item.id, item.name, current === item.id)).join("");
const action = (name, content, title, disabled = false) => `<button type="button" class="ticket-action" data-ticket-action="${name}" aria-label="${escape(title)}" title="${escape(title)}"${disabled ? " disabled" : ""}>${content}</button>`;
const link = (value, content, title) => {
  const url = https(value);
  return url ? `<a href="${escape(url.href)}" data-external aria-label="${escape(title)}" title="${escape(title)}">${content}</a>` : content;
};

function menu(key, title, face, choices, group) {
  return `<span class="ticket-menu">${face}<select aria-label="${escape(title)}" data-ticket-field="${key}"${group ? ` data-group="${escape(group)}"` : ""}>${choices}</select></span>`;
}

function anchoredMenu(key, title, face, description, choices, group) {
  const buttons = choices.map(({ id, name, checked }) => `<button type="button" tabindex="-1"
    role="${checked === undefined ? "menuitem" : "menuitemcheckbox"}"${checked === undefined ? "" : ` aria-checked="${checked}"`}
    data-ticket-menu-choice="${escape(id)}">${checked ? '<span aria-hidden="true">✓ </span>' : ""}${escape(name)}</button>`).join("");
  return `<span class="ticket-menu">
    <button type="button" class="ticket-menu-trigger" aria-haspopup="menu" aria-expanded="false"
      aria-label="${escape(title)}" aria-description="${escape(description || dash)}"
      data-ticket-menu-trigger="${escape(group ?? key)}">${face}</button>
    <div popover tabindex="-1" class="ticket-popup phone-menu-surface" role="menu" aria-label="${escape(title)}"
      data-ticket-field="${key}"${group ? ` data-group="${escape(group)}"` : ""}>${buttons}
      ${group ? '<hr role="separator"><button type="button" tabindex="-1" role="menuitem" data-ticket-menu-choice="">Clear</button>' : ""}</div>
    </span>`;
}

function peopleName(people) {
  const shown = people.slice(0, 2).map(person => person.name).join(", ");
  return people.length > 2 ? `${shown} +${people.length - 2}` : shown;
}

function editor(field, anchoredMenus) {
  const value = field.values.map(item => item.name).join(", ");
  const face = pill(value, field.values[0]?.color ?? field.values[0]?.stage?.color);
  if (!field.options.length) return face;
  if (anchoredMenus) return anchoredMenu("group", field.name, face, value, field.options, field.id);
  const current = field.values[0];
  const absent = current && !field.options.some(({id}) => id === current.id);
  const fallback = absent ? `<option selected disabled>${escape(current.name)}</option>` : "";
  return menu("group", field.name, face, `${fallback}${options(field.options, current?.id)}${option("", "Clear", !current)}`, field.id);
}

function addable(fields) {
  if (!fields.length) return "";
  return menu("addGroup", "Add label", '<span class="muted">＋ Add label</span>',
    `<option disabled selected value="">Add label</option>${fields.map(field => `<optgroup label="${escape(field.name)}">${field.options.map(item => option(JSON.stringify([field.id, item.id]), item.name)).join("")}</optgroup>`).join("")}`);
}

function dateRow(issue, state) {
  const date = state.dueDraft ?? issue.dueDate ?? "";
  if (!date && !state.picking) return action("pickDue", dash, "Set a date");
  const mac = typeof document !== "undefined" && document.body?.classList.contains("mac");
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const stepper = mac ? `<span class="ticket-date-stepper" role="group" aria-label="Adjust due date">
    ${action("nextDue", icon("up", "", "chevron.up"), "Next day")}
    ${action("previousDue", icon("down", "", "chevron.down"), "Previous day")}</span>` : "";
  return `<div class="ticket-date${date && date < today && !completed(issue) ? " negative" : ""}">
    <input type="date" aria-label="Due date" data-ticket-field="dueDate" value="${escape(date || (mac ? today : ""))}">
    ${stepper}
    ${action("clearDue", icon("cross", "", "xmark.circle.fill"), issue.dueDate ? "Clear date" : "Cancel date selection")}</div>`;
}

const completed = (issue) => ["completed", "canceled"].includes(issue.state?.type);

function properties(issue, state) {
  const anchoredMenus = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function" &&
    document.body?.matches(".mac, .mobile");
  const { states, members, visible, unused, loose } = ticketFields(issue, state.fields);
  const status = pill(issue.state?.name, issue.state?.color);
  const stateId = issue.state?.id ?? states.find(item => item.name === issue.state?.name)?.id;
  const statusSelect = states.length ? menu("stateId", "Status", status,
    `${states.some(item => item.id === stateId) ? "" : `<option disabled selected>${escape(issue.state?.name ?? dash)}</option>`}${options(states, stateId)}`) : status;
  const priority = menu("priority", "Priority", pill(issue.priorityLabel ?? priorities[issue.priority] ?? priorities[0]),
    priorities.map((name, index) => option(index, name, (issue.priority ?? 0) === index)).join(""));
  const assigneeId = issue.assignee?.id ?? members.find(person => person.name === issue.assignee?.name)?.id;
  const unknownAssignee = Boolean(issue.assignee?.name && !members.some(member => member.id === assigneeId));
  const assignee = named(issue.assignee?.name);
  const assigneeSelect = members.length ? menu("assigneeId", "Assignee", assignee,
    `${unknownAssignee ? `<option disabled selected>${escape(issue.assignee.name)}</option>` : ""}${options(members, assigneeId)}${option("", "Unassign", !issue.assignee)}`) : assignee;
  const creator = actor(issue.creator?.name, issue.botActor);
  const subscribers = nodes(issue.subscribers);
  const subscribed = new Set(subscribers.map(person => person.id));
  const otherFollowers = subscribers.filter(person => {
    const samePerson = (user) => user?.id ? user.id === person.id : user?.name === person.name;
    return !samePerson(issue.assignee) && !samePerson(issue.creator);
  });
  const people = [...members, ...subscribers.filter(person => !members.some(member => member.id === person.id))];
  const subscriberSummary = peopleName(otherFollowers);
  const subscriberFace = named(subscriberSummary);
  const subscriberTitle = "Add or remove subscribers";
  let subscriberChoices = subscriberFace;
  if (issue.subscribers && people.length) {
    if (anchoredMenus && members.length) {
      subscriberChoices = anchoredMenu("subscriber", subscriberTitle, subscriberFace, subscriberSummary,
        people.map(person => ({ ...person, checked: subscribed.has(person.id) })));
    } else if (!anchoredMenus) {
      subscriberChoices = menu("subscriber", subscriberTitle, subscriberFace,
        `<option disabled selected value="">Add or remove subscribers</option>${people.map(person => option(person.id, `${subscribed.has(person.id) ? "✓ " : ""}${person.name}`)).join("")}`);
    }
  }
  const linked = relations(issue).map(([kind, entries]) => row(kind, entries.map(other => link(other.url,
    `<span class="ticket-relation">${stateIcon(other.state)}<span class="muted">${escape(other.identifier)}</span><span>${escape(other.title)}</span></span>`,
    `${other.identifier} ${other.title}`)).join(""))).join("");
  return `<fieldset class="ticket-fields"${state.busy ? " disabled" : ""}>
    <div class="ticket-pair">${row("Status", statusSelect)}${row("Priority", priority)}</div>
    <div class="ticket-pair">${row("Assignee", assigneeSelect)}${row("Due date", dateRow(issue, state))}</div>
    ${row("Created by", named(creator.name))}<hr>
    ${issue.project?.name ? row("Project", pill(issue.project.name)) : ""}
    ${visible.map(field => row(field.name, editor(field, anchoredMenus))).join("")}
    ${loose.length ? row("Labels", pill(loose.map(item => item.name).join(", "), loose[0].color)) : ""}
    ${addable(unused)}<hr>${row("Subscribers", subscriberChoices)}${linked}
  </fieldset>`;
}

function placeTicketMenu(trigger, popup) {
  const bounds = trigger.getBoundingClientRect();
  const scrollPane = document.body.classList.contains("mobile") && trigger.closest(".review-content");
  if (scrollPane) {
    const viewport = scrollPane.getBoundingClientRect();
    const gutter = 8;
    popup.style.maxHeight = `${viewport.height - gutter * 2}px`;
    const isSubscribers = popup.dataset.ticketField === "subscriber";
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    const left = isSubscribers ? bounds.right - width : bounds.left - gutter;
    const top = isSubscribers ? bounds.bottom - height : bounds.top;
    popup.style.left = `${Math.max(gutter, Math.min(left, innerWidth - width - gutter))}px`;
    popup.style.top = `${Math.max(viewport.top + gutter, Math.min(top, viewport.bottom - height - gutter))}px`;
    return;
  }
  const gutter = 6;
  const below = innerHeight - bounds.bottom - gutter * 2;
  const above = bounds.top - gutter * 2;
  const openAbove = below < popup.offsetHeight && above > below;
  popup.style.maxHeight = `${Math.max(24, openAbove ? above : below)}px`;
  popup.style.left = `${Math.max(gutter, Math.min(bounds.left - 5, innerWidth - popup.offsetWidth - gutter))}px`;
  popup.style.top = `${openAbove ? bounds.top - 4 - popup.offsetHeight : bounds.bottom + 4}px`;
}

function attachment(item) {
  const url = https(item.url);
  if (!url) return "";
  const title = item.title || "Attachment";
  const image = [title, url.pathname].some(value => /\.(?:png|jpe?g|gif|webp|avif|heic|tiff?|bmp)$/i.test(value));
  if (image) return mediaFigure(url.href, title, "image");
  if ([title, url.pathname].some(value => videoFile.test(value))) return mediaFigure(url.href, title, "video");
  return `<div>${link(url.href, `<span class="ticket-attachment">${icon("paperclip")}<span>${escape(title)}</span></span>`, title)}</div>`;
}

function ticketAvatar(name, url) {
  const initials = name.split(/[\s_-]+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  const photo = https(url);
  return `<span class="review-avatar ticket-avatar" aria-hidden="true">${escape(initials || "?")}${photo ? `<img src="${escape(photo.href)}" alt="" decoding="sync" referrerpolicy="no-referrer">` : ""}</span>`;
}

const phrase = (parts) => [parts].flat().map(part => typeof part === "string" ? escape(part) : `<strong>${escape(part.strong)}</strong>`).join("");

function commentMarkup(comment) {
  const {name = "Someone", via} = actor(comment.user?.name ?? comment.externalUser?.name, comment.botActor);
  return `<div class="ticket-comment"><header>${ticketAvatar(name, comment.user?.avatarUrl)}
    <strong>${escape(name)}</strong>${via ? `<span class="muted">via ${escape(via)}</span>` : ""}
    <time datetime="${escape(comment.createdAt)}" title="${escape(comment.createdAt)}">${escape(age(comment.createdAt))}</time>
    ${comment.editedAt ? '<span class="muted">(edited)</span>' : ""}</header>
    <div class="markdown">${markdown(showMentions(comment.body))}</div></div>`;
}

function composer(state, parent = "", viewer) {
  const reply = Boolean(parent);
  const draft = state.drafts.get(parent) ?? "";
  const placeholder = reply ? "Leave a reply…" : "Leave a comment…";
  const disabled = !draft.trim() || state.sending.has(parent) ? " disabled" : "";
  return `<form class="ticket-composer${reply ? " ticket-reply" : ""}" data-ticket-comment="${escape(parent)}">
    ${reply ? ticketAvatar(viewer?.name || "You", viewer?.avatarUrl) : ""}
    <div class="ticket-draft"><textarea rows="${reply ? 1 : 2}" aria-label="${placeholder}" placeholder="${placeholder}"${state.sending.has(parent) ? " readonly" : ""}>${escape(draft)}</textarea>
      <div class="ticket-mentions" hidden></div></div>
    ${reply ? `<button type="submit" class="ticket-send" aria-label="Send reply" title="Reply"${disabled}>${icon("arrowUp")}</button>` :
      `<div class="ticket-comment-actions"><button type="submit" class="ticket-send" aria-label="Comment" title="Comment (${state.mac !== false ? "⌥⌘↵" : "Ctrl+Alt+Enter"})"${disabled}>${icon("arrowUp")}</button></div>`}
    ${state.errors.has(parent) ? `<p class="negative" role="status">${escape(state.errors.get(parent))}</p>` : ""}
  </form>`;
}

function feedMarkup(issue, state) {
  const feed = activityFeed(issue);
  const failure = issue.activityError ?? issue.extrasError;
  if (failure) return `<p class="muted">Activity did not load: ${escape(failure)} ${action("reload", "Retry", "Retry activity")}</p>`;
  if (!feed.length) return `<p class="muted">${issue.comments ? "No activity on this issue." : "Activity is unavailable."}</p>`;
  return feed.map((item) => {
    if (item.comment) return `<article class="ticket-thread">${[item.comment, ...item.replies].map(commentMarkup).join("")}${composer(state, item.comment.id, issue.viewer)}</article>`;
    const records = item.events.map(event => {
      const who = event.name ? `${event.name}${event.via ? ` (via ${event.via})` : ""} ` : "";
      const text = event.states ? ["moved ", ...(event.fromState ? ["from ", { strong: event.fromState }, " "] : []),
        "to ", ...event.states.flatMap((name, index) => [...(index ? [", then to "] : []), { strong: name }])] : event.text;
      const glyph = event.states ? stateIcon(event.state) : event.glyph === "person" ? ticketAvatar(event.name || "Linear", event.avatarUrl) : icon(event.glyph);
      return `<div class="ticket-event" title="${escape(event.createdAt)}"><span class="ticket-event-glyph${event.glyph === "pull" ? " positive" : ""}">${glyph}</span>
        <span>${escape(who)}${phrase(text)} <time datetime="${escape(event.createdAt)}">· ${escape(age(event.createdAt))}</time></span></div>`;
    }).join("");
    if (item.collapsed && !state.unfolded.has(item.id)) {
      return `<button type="button" class="ticket-event-group" data-ticket-action="expandRun" data-ticket-run="${escape(item.id)}">
        ${icon("selector")}<span>Show ${item.events.length} events: ${escape(eventSummary(item.events))}</span></button>`;
    }
    const expanded = item.collapsed ? ` data-ticket-expanded="${escape(item.id)}" tabindex="-1"` : "";
    return `<div class="ticket-events"${expanded}>${records}</div>`;
  }).join("");
}

export function renderTicket(issue, state = newState(), error, fallback = {}) {
  if (!issue) return `<section class="review-block ticket-panel ticket-unloaded"><h3>Linear ticket</h3>
    <p class="muted">${escape(error ?? "No linked ticket.")}</p>
    ${fallback.url ? link(fallback.url, "Open in Linear", "Open in Linear") : ""}
    ${error ? action("reload", "Retry", "Retry Linear ticket") : ""}</section>`;
  const title = [issue.identifier, issue.title].filter(Boolean).join(" ") || "Linear issue";
  const done = completed(issue);
  const targetType = done ? "unstarted" : "completed";
  const workflow = ticketFields(issue).states.some(state => state.type === targetType);
  const mark = `<span class="${done ? "positive" : "muted"}">${icon(done ? "doneFilled" : "circle")}</span>`;
  const attachments = nodes(issue.attachments).map(attachment).join("");
  return `<section class="review-block ticket-panel">
    <header class="ticket-heading">${action("complete", mark, done ? "Reopen issue" : "Mark complete", state.busy || !workflow)}
      <h3${done ? ' class="ticket-completed"' : ""}>${escape(title)}</h3>${issue.url ? link(issue.url, icon("external"), "Open in Linear") : ""}</header>
    ${state.error ? `<p class="negative" role="status">${escape(state.error)}</p>` : ""}
    ${properties(issue, state)}
    ${issue.description?.trim() ? `<section class="ticket-section"><h3>Description</h3><div class="markdown">${markdown(issue.description)}</div></section>` : ""}
    ${attachments ? `<section class="ticket-section ticket-attachments"><h3>Attachments</h3>${attachments}</section>` : ""}
    <section class="ticket-section ticket-activity"><h3>Activity</h3><div class="ticket-feed">${feedMarkup(issue, state)}</div>${issue.id ? composer(state) : ""}</section>
  </section>`;
}

export function createTicketView({ element, getIssue, getPullRequest, write, reload, mac = true }) {
  let state = newState(mac);
  let rendered;

  function reset() {
    clearTimeout(state.dateTimer);
    state = newState(mac);
    rendered = undefined;
  }

  function render(issue, error, fallback) {
    if (rendered?.issue?.id !== issue?.id) reset();
    rendered = { issue, error, fallback };
    return renderTicket(issue, state, error, fallback);
  }

  function preserveCaret(paint) {
    const focused = document.activeElement;
    const draft = focused?.tagName === "TEXTAREA" && element.contains(focused) ? focused.form?.dataset.ticketComment : undefined;
    const selection = draft === undefined ? undefined : [focused.selectionStart, focused.selectionEnd, focused.selectionDirection];
    paint();
    if (!selection || focused.isConnected) return;
    const field = element.querySelector(`[data-ticket-comment="${CSS.escape(draft)}"] textarea`);
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(...selection);
  }

  function redraw() {
    const panel = element.querySelector(".ticket-panel");
    if (!panel || !rendered) return;
    preserveCaret(() => { panel.outerHTML = renderTicket(rendered.issue, state, rendered.error, rendered.fallback); });
  }

  async function submit(kind, fields, parent) {
    const pr = getPullRequest();
    const issue = getIssue();
    const active = state;
    const comment = typeof parent === "string";
    if (!issue?.id || !pr || (comment ? active.sending.has(parent) : active.busy)) return;
    const menuTrigger = document.activeElement?.dataset?.ticketMenuTrigger;
    if (comment) {
      const previous = active.commentRequests.get(parent);
      const commentId = previous?.body === fields.body ? previous.id : commentUUID();
      active.commentRequests.set(parent, { body: fields.body, id: commentId });
      fields = { ...fields, commentId };
      active.sending.add(parent);
      active.errors.delete(parent);
    } else { active.busy = true; active.error = ""; }
    redraw();
    let succeeded = false;
    try {
      await write(kind, { id: pr, ticketId: issue.id, ...fields });
      succeeded = true;
      if (comment) {
        active.drafts.delete(parent);
        active.commentRequests.delete(parent);
      }
    } catch (error) {
      if (comment) active.errors.set(parent, String(error));
      else active.error = String(error);
    }
    const currentIssue = () => {
      if (getPullRequest() !== pr) return false;
      const current = getIssue()?.id;
      return !current || current === issue.id;
    };
    const sameView = () => active === state && currentIssue();
    try {
      if (succeeded ? currentIssue() : !comment && sameView()) {
        await reload(active === state ? undefined : preserveCaret);
      }
    } catch (error) {
      active.error ||= String(error);
    } finally {
      if (comment) active.sending.delete(parent);
      else active.busy = false;
      if (sameView()) {
        redraw();
        if (menuTrigger && document.activeElement === document.body) {
          element.querySelector(`[data-ticket-menu-trigger="${CSS.escape(menuTrigger)}"]`)?.focus({ preventScroll: true });
        }
      }
    }
  }

  function update(input) {
    if (Object.keys(input).length) return submit("linear:update", { input });
  }

  function setGroup(id, value) {
    const { visible, unused } = ticketFields(getIssue(), state.fields);
    const field = [...visible, ...unused].find(field => field.id === id);
    if (!field) return;
    const input = groupChanges(field, value);
    if (Object.keys(input).length) state.fields.set(field.id, field.name);
    return update(input);
  }

  function toggleSubscriber(value, issue) {
    if (!value) return;
    const subscribed = nodes(issue.subscribers).some(person => person.id === value);
    submit(subscribed ? "linear:unsubscribe" : "linear:subscribe", { userId: value });
  }

  function clearDate() {
    clearTimeout(state.dateTimer);
    state.dateTimer = undefined;
    state.dueDraft = undefined;
    state.picking = false;
    if (getIssue()?.dueDate) return update({ dueDate: null });
    redraw();
  }

  function mentionRange(field) {
    const end = field.selectionStart;
    const token = /(?:^|[^\w.-])@([\w.-]*)$/.exec(field.value.slice(0, end));
    return token ? { start: end - token[1].length - 1, end, handle: token[1].toLowerCase() } : null;
  }

  function showSuggestions(field) {
    const suggestions = field.form.querySelector(".ticket-mentions");
    const mention = mentionRange(field);
    const matches = mention && getIssue() ? ticketFields(getIssue()).members.filter(person =>
      person.displayName && https(person.url) && [person.displayName, person.name].some(value => value?.toLowerCase().startsWith(mention.handle))).slice(0, 6) : [];
    suggestions.innerHTML = matches.map(person => `<button type="button" data-ticket-mention="${escape(person.displayName)}">${escape(person.name)} <small>@${escape(person.displayName)}</small></button>`).join("");
    suggestions.hidden = !matches.length;
  }

  element.addEventListener("click", (event) => {
    const trigger = event.target.closest?.("[data-ticket-menu-trigger]");
    if (trigger) {
      const popup = trigger.nextElementSibling;
      if (popup.matches(":popover-open")) {
        popup.hidePopover();
      } else {
        popup.style.maxHeight = "";
        popup.showPopover({ source: trigger });
        placeTicketMenu(trigger, popup);
        popup.focus({ preventScroll: true });
      }
      return;
    }
    const choice = event.target.closest?.("[data-ticket-menu-choice]");
    if (choice) {
      const popup = choice.closest(".ticket-popup");
      const { ticketField, group } = popup.dataset;
      const issue = getIssue();
      popup.hidePopover();
      popup.previousElementSibling.focus({ preventScroll: true });
      if (!issue || state.busy || state.dateTimer) return;
      if (ticketField === "group") setGroup(group, choice.dataset.ticketMenuChoice);
      else toggleSubscriber(choice.dataset.ticketMenuChoice, issue);
      return;
    }
    const mention = event.target.closest?.("[data-ticket-mention]");
    if (mention) {
      const field = mention.form.querySelector("textarea");
      const token = mentionRange(field);
      if (token) {
        field.setRangeText(`@${mention.dataset.ticketMention} `, token.start, token.end, "end");
        field.focus();
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    const button = event.target.closest?.("[data-ticket-action]");
    if (!button) return;
    const issue = getIssue();
    switch (button.dataset.ticketAction) {
      case "reload": reload(); break;
      case "expandRun": {
        const { ticketRun } = button.dataset;
        state.unfolded.add(ticketRun);
        redraw();
        element.querySelector(`[data-ticket-expanded="${CSS.escape(ticketRun)}"]`)?.focus({ preventScroll: true });
        break;
      }
      case "complete": {
        if (state.dateTimer) return;
        const target = ticketFields(issue).states.find(({type}) => type === (completed(issue) ? "unstarted" : "completed"));
        if (target) update({ stateId: target.id });
        break;
      }
      case "pickDue": {
        state.picking = true;
        redraw();
        const input = element.querySelector('[data-ticket-field="dueDate"]');
        input?.focus();
        try { input?.showPicker?.(); } catch { /* The date input remains focused. */ }
        break;
      }
      case "clearDue": clearDate(); break;
      case "nextDue":
      case "previousDue": {
        const input = element.querySelector('[data-ticket-field="dueDate"]');
        if (!input || state.busy) return;
        const previous = input.value;
        // The browser owns segment selection. The public date stepping methods move by days.
        if (button.dataset.ticketAction === "nextDue") input.stepUp();
        else input.stepDown();
        if (input.value !== previous) input.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
    }
  });

  element.addEventListener("change", (event) => {
    const { ticketField, group } = event.target.dataset ?? {};
    const issue = getIssue();
    if (!ticketField || !issue || state.busy) return;
    const { value } = event.target;
    if (ticketField === "dueDate") {
      clearTimeout(state.dateTimer);
      state.dueDraft = value;
      const active = state;
      state.dateTimer = setTimeout(async () => {
        active.dateTimer = undefined;
        if (active !== state || (issue.dueDate ?? null) === (value || null)) return;
        const focus = document.activeElement?.dataset;
        const restoreFocus = focus?.ticketField === "dueDate" ? '[data-ticket-field="dueDate"]'
          : ["nextDue", "previousDue"].includes(focus?.ticketAction) ? `[data-ticket-action="${focus.ticketAction}"]` : "";
        await update({ dueDate: value || null });
        if (active === state) {
          active.dueDraft = undefined;
          redraw();
          if (restoreFocus && document.activeElement === document.body) {
            element.querySelector(restoreFocus)?.focus({ preventScroll: true });
          }
        }
      }, 700);
      return;
    }
    if (state.dateTimer) { redraw(); return; }
    switch (ticketField) {
      case "stateId": if (value && issue.state?.id !== value) update({ stateId: value }); break;
      case "priority": if (issue.priority !== Number(value)) update({ priority: Number(value) }); break;
      case "assigneeId": if ((issue.assignee?.id ?? null) !== (value || null)) update({ assigneeId: value || null }); break;
      case "group": setGroup(group, value); break;
      case "addGroup": if (value) setGroup(...JSON.parse(value)); break;
      case "subscriber": toggleSubscriber(value, issue); break;
    }
  });

  element.addEventListener("beforetoggle", (event) => {
    if (event.target.classList.contains("ticket-popup")) {
      event.target.previousElementSibling.setAttribute("aria-expanded", String(event.newState === "open"));
    }
  }, true);

  element.addEventListener("scroll", (event) => {
    if (event.target.classList.contains("ticket-popup")) return;
    element.querySelector('.ticket-menu-trigger[aria-expanded="true"]')?.nextElementSibling.hidePopover();
  }, true);

  element.addEventListener("input", (event) => {
    const field = event.target;
    const parent = field.form?.dataset.ticketComment;
    if (parent === undefined) return;
    state.drafts.set(parent, field.value);
    field.form.querySelector('[type="submit"]').disabled = !field.value.trim() || state.sending.has(parent);
    showSuggestions(field);
  });

  element.addEventListener("keydown", (event) => {
    const popup = event.target.closest?.(".ticket-popup");
    if (popup) {
      if (event.key === "Escape" || event.key === "Tab") {
        popup.hidePopover();
        popup.previousElementSibling.focus({ preventScroll: true });
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        const choices = [...popup.querySelectorAll("button")];
        const current = choices.indexOf(event.target);
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const next = current < 0 ? (event.key === "ArrowUp" || event.key === "End" ? choices.length - 1 : 0) : event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
          (current + direction + choices.length) % choices.length;
        choices[next]?.focus();
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    const form = event.target.form;
    if (form?.dataset.ticketComment === undefined) return;
    if (event.key === "Escape") form.querySelector(".ticket-mentions").hidden = true;
    if (event.key !== "Enter" || !event.altKey || !(mac ? event.metaKey : event.ctrlKey) || form.dataset.ticketComment !== "") return;
    event.preventDefault();
    form.requestSubmit();
  });

  element.addEventListener("focusout", (event) => {
    const form = event.target.form;
    if (form?.dataset.ticketComment !== undefined && !form.contains(event.relatedTarget)) {
      form.querySelector(".ticket-mentions").hidden = true;
    }
  });

  element.addEventListener("submit", (event) => {
    const parent = event.target.dataset?.ticketComment;
    if (parent === undefined) return;
    event.preventDefault();
    const text = event.target.querySelector("textarea").value.trim();
    const issue = getIssue();
    if (!text || !issue) return;
    const body = linkMentions(text, ticketFields(issue).members);
    submit("linear:comment", { body, ...(parent ? { parentId: parent } : {}) }, parent);
  });

  return { render, reset };
}
