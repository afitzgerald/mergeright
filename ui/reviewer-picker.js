import {icon} from "./icons.js";
import {escape, sizedAvatar} from "./markup.js";
import {positionPicker} from "./position-picker.js";

export function normalizeReviewer(value) {
  return String(value ?? "").trim().replace(/^@+|@+$/g, "").trim();
}

function reviewerChoice(value) {
  const person = typeof value === "string" ? {login:value} : value;
  const login = normalizeReviewer(person?.slug ?? person?.login);
  if (!login) return;
  return {login, name:person.name || person.displayName || login, avatarUrl:person.avatarUrl,
    asCodeOwner: person.asCodeOwner === true, isAuthor: person.isAuthor === true, isCommenter: person.isCommenter === true,
    isTeam:Boolean(person.isTeam || person.team || person.slug), isBot:Boolean(person.isBot || person.__typename === "Bot" || /\[bot\]$/i.test(login))};
}

export function reviewerFields(value) {
  if (typeof value === "string") {
    const login = normalizeReviewer(value);
    return login ? {login} : undefined;
  }
  const choice = reviewerChoice(value);
  if (!choice) return;
  return choice.isTeam ? {teams:[choice.login]} : {users:[choice.login]};
}

export const reviewerStatuses = {
  changes_requested: {label:"Requested changes", glyph:"warning", tone:"warning", ask:true},
  approved: {label:"Approved", glyph:"done", tone:"positive", ask:true},
  re_review_requested: {label:"Re-review requested", glyph:"refresh", tone:"accent", ask:false},
  dismissed: {label:"Review dismissed", glyph:"cross", tone:"muted", ask:true},
  pending: {label:"Waiting on review", glyph:"clock", tone:"muted", ask:false},
  commented: {label:"Commented", glyph:"bubble", tone:"muted", ask:true},
};
const statusOrder = Object.keys(reviewerStatuses);

// The avatar badge, drawn as vector so it stays sharp at 12px. A bitmap SF Symbol scaled down
// that far goes soft; the badge is 9pt bold. The glyph is cut out in the page colour.
const cut = (d) => `<path d="${d}" fill="none" stroke="var(--detail)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`;
const disc = '<circle cx="12" cy="12" r="11" fill="currentColor"/>';
const badges = {
  changes_requested: disc + cut("M12 6.8v6.2M12 17.2v.1"),
  approved: disc + cut("m7.2 12.4 3.2 3.2 6.4-6.8"),
  re_review_requested: disc + cut("M16.6 12a4.6 4.6 0 1 1-1.6-3.5M15.4 5.8v3h-3"),
  dismissed: disc + cut("m8.6 8.6 6.8 6.8m0-6.8-6.8 6.8"),
  pending: disc + cut("M12 6.8V12l3.4 2.2"),
  commented: '<path d="M5 3.5h14a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5h-8l-5.5 4v-4H5A2.5 2.5 0 0 1 2.5 15V6A2.5 2.5 0 0 1 5 3.5Z" fill="currentColor"/>',
};
export const statusBadge = (status) => `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${badges[status] ?? ""}</svg>`;
const reviewerNames = new Intl.Collator(undefined, {sensitivity:"base"});
const loginKey = login => login.toLowerCase();
const reviewTime = review => Date.parse(review.submittedAt ?? review.createdAt) || 0;

export function reviewerRoster(author, requests = [], reviews = []) {
  const standing = new Map();
  const owner = loginKey(reviewerChoice(author)?.login ?? "");
  const person = (event, actor) => reviewerChoice(typeof actor === "string"
    ? {login:actor, name:event.authorName, avatarUrl:event.authorAvatar, isBot:event.authorIsBot} : actor);
  function include(choice) {
    return choice && !choice.isBot && loginKey(choice.login) !== owner;
  }
  for (const review of [...(reviews ?? [])].sort((a,b) => reviewTime(a) - reviewTime(b))) {
    const entry = person(review, review.author);
    const status = String(review.state ?? "").toLowerCase();
    if (!include(entry) || !["approved", "changes_requested", "dismissed", "commented"].includes(status)) continue;
    const key = loginKey(entry.login);
    if (status === "commented" && standing.has(key)) continue;
    standing.set(key, {...entry, status});
  }
  for (const request of requests ?? []) {
    const choice = reviewerChoice(request);
    if (!include(choice)) continue;
    const key = loginKey(choice.login);
    const prior = standing.get(key);
    const priorVerdict = prior?.priorVerdict ?? prior?.status;
    const askedAgain = priorVerdict && !["pending", "commented"].includes(priorVerdict);
    const entry = {...choice, status:askedAgain ? "re_review_requested" : "pending"};
    if (askedAgain) entry.priorVerdict = priorVerdict;
    standing.set(key, entry);
  }
  return [...standing.values()].sort((a,b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status) ||
    reviewerNames.compare(a.login, b.login));
}

export function reviewerSummary(roster, draft) {
  if (draft) return "Draft. Nobody asked yet.";
  if (!roster.length) return "Nobody asked yet";
  const counts = new Map();
  for (const {status} of roster) counts.set(status, (counts.get(status) ?? 0) + 1);
  const changes = counts.get("changes_requested");
  const approved = counts.get("approved");
  const waiting = (counts.get("pending") ?? 0) + (counts.get("re_review_requested") ?? 0);
  return [changes && `${changes} requested changes`, approved && `${approved} approved`, waiting && `${waiting} waiting`]
    .filter(Boolean).join(", ") || `${roster.length} commented`;
}

export function createReviewerSearch({search, onChange, delay = 250}) {
  let active;
  let timer;
  let generation = 0;

  function close() {
    clearTimeout(timer);
    generation++;
    active = undefined;
  }

  function open(id) {
    close();
    active = {id, query:"", matches:[]};
  }

  function update(raw) {
    if (!active) return;
    clearTimeout(timer);
    const query = normalizeReviewer(raw);
    const session = active;
    const request = ++generation;
    session.query = query;
    session.matches = [];
    onChange(session);
    if (query.length === 1) return;
    timer = setTimeout(async () => {
      let result;
      try {
        result = await search(session.id, query);
      } catch {
        // A typed login remains available when search cannot load suggestions.
      }
      if (session !== active || generation !== request) return;
      const seen = new Set();
      for (const item of Array.isArray(result) ? result : result?.items ?? []) {
        const match = reviewerChoice(item);
        if (!match || seen.has(loginKey(match.login))) continue;
        seen.add(loginKey(match.login));
        session.matches.push(match);
      }
      onChange(session);
    }, delay);
  }

  return {open, close, update, state:() => active};
}

export function reviewerAvatar(person) {
  const name = person.name || person.login;
  let image = "";
  try {
    const url = new URL(person.avatarUrl);
    if (url.protocol === "https:" && !url.username && !url.password) image = `<img src="${escape(sizedAvatar(url))}" alt="" decoding="sync">`;
  } catch {
    // Initials cover people and teams without a GitHub avatar.
  }
  return `<span class="review-avatar" aria-hidden="true">${escape(name.slice(0,1))}${image}</span>`;
}

export function createReviewerPicker({mobile, search, submit, trigger}) {
  let dialog;
  let session;
  const query = createReviewerSearch({search, onChange: renderMatches});

  function position() {
    if (!session) return;
    const anchor = trigger(session.target);
    if (!anchor) { close(); return; }
    if (mobile || session.confirming) return;
    positionPicker(dialog, anchor, {gap:6, bottomInset:6});
  }

  function escapeKey(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  function outside(event) {
    if (!dialog.contains(event.target) && !trigger(session.target)?.contains(event.target)) close();
  }

  function close(restoreFocus = false) {
    if (!session) return;
    const target = session.target;
    session = undefined;
    query.close();
    dialog.close();
    document.removeEventListener("keydown", escapeKey, true);
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", position);
    if (restoreFocus) trigger(target)?.focus({preventScroll:true});
  }

  function pick(value) {
    const fields = reviewerFields(value);
    if (!session || !fields) return;
    const {id, target} = session;
    close(true);
    void submit(id, fields, target);
  }

  function renderMatches(result) {
    if (!session || session.confirming) return;
    const direct = dialog.querySelector("[data-reviewer-direct]");
    direct.disabled = !result.query;
    if (mobile) {
      direct.hidden = !result.query;
      direct.textContent = `Request review from “${result.query}”`;
    }
    dialog.querySelector("[data-reviewer-matches]").innerHTML = result.matches.map((candidate, index) =>
      `<button type="button" class="reviewer-match" data-reviewer-index="${index}">
        ${reviewerAvatar(candidate)}<span><span>${escape(candidate.name)}</span>
        ${candidate.login !== candidate.name ? `<small>${escape(candidate.login)}</small>` : ""}
        ${candidate.isAuthor || candidate.isCommenter ? `<small class="reviewer-suggestion-reason">${[candidate.isAuthor && "Contributed commits", candidate.isCommenter && "Joined the discussion"].filter(Boolean).join(" · ")}</small>` : ""}
      </span></button>`).join("");
    position();
  }

  function mount() {
    dialog = document.createElement("dialog");
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(true); });
    dialog.addEventListener("input", event => {
      if (event.target.matches("input") && !event.isComposing) query.update(event.target.value);
    });
    dialog.addEventListener("compositionend", event => query.update(event.target.value));
    dialog.addEventListener("submit", event => {
      event.preventDefault();
      pick(dialog.querySelector("input")?.value ?? "");
    });
    dialog.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (button?.hasAttribute("data-reviewer-cancel")) close(true);
      else if (button?.hasAttribute("data-reviewer-confirm")) pick(session?.confirming);
      else if (button?.dataset.reviewerIndex !== undefined) pick(query.state()?.matches[Number(button.dataset.reviewerIndex)]);
      else if (event.target === dialog && (mobile || session?.confirming)) {
        const bounds = dialog.getBoundingClientRect();
        if (event.clientY < bounds.top || event.clientY > bounds.bottom ||
            event.clientX < bounds.left || event.clientX > bounds.right) close(true);
      }
    });
    dialog.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key) || session?.confirming) return;
      const choices = [...dialog.querySelectorAll("[data-reviewer-index]")];
      if (!choices.length) return;
      const input = dialog.querySelector("input");
      const targets = [input, ...choices];
      const current = targets.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      targets[(current + (event.key === "ArrowDown" ? 1 : -1) + targets.length) % targets.length]?.focus();
    });
    document.body.append(dialog);
  }

  function open(id, target, confirming) {
    if (session) {
      close(true);
      return;
    }
    if (!dialog) mount();
    session = {id, target, confirming};
    const title = confirming ? `Request another review from ${confirming.name}?` : "Add Reviewer";
    const surface = mobile ? (confirming ? "reviewer-sheet phone-material-surface" : "reviewer-sheet reviewer-search-sheet")
      : confirming ? "reviewer-confirmation mac-popover" : "reviewer-popover mac-popover";
    dialog.className = `reviewer-picker ${surface}`;
    dialog.style.removeProperty("left");
    dialog.style.removeProperty("top");
    dialog.setAttribute("aria-label", title);
    const input = `<input type="search" placeholder="Name, GitHub login, or team" aria-label="Name, GitHub login, or team"
      enterkeyhint="go" autocomplete="off" autocapitalize="none" spellcheck="false">`;
    dialog.innerHTML = confirming ?
      `<section class="reviewer-confirm-body"><h2>${escape(title)}</h2>
      <p>${confirming.status === "approved" ? "They approved this pull request. Asking again supersedes that approval, so it stops counting." :
        "They will be notified that this pull request needs another look."}</p>
      <div class="reviewer-confirm-actions"><button type="button" data-reviewer-cancel>Cancel</button>
        <button type="button" class="primary" data-reviewer-confirm>Request Review</button></div></section>` :
      `${mobile ? '<header><button type="button" data-reviewer-cancel>Cancel</button><h2 tabindex="-1" autofocus>Add Reviewer</h2></header>' : ""}
      <form class="reviewer-query">${mobile ? `<label class="reviewer-search-field">${icon("search")}${input}</label>` : input}
        <button type="submit" class="primary" data-reviewer-direct ${mobile ? "hidden" : ""} disabled>Request</button>
      </form><div class="reviewer-matches" data-reviewer-matches></div>`;
    if (!confirming) query.open(id);
    if (mobile || confirming) {
      dialog.showModal();
      if (confirming) dialog.querySelector("[data-reviewer-cancel]")?.focus({preventScroll:true});
    } else {
      dialog.show();
      position();
      dialog.querySelector("input")?.focus({preventScroll:true});
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", position);
    }
    document.addEventListener("keydown", escapeKey, true);
    if (!confirming) query.update("");
  }

  return {open, close, position};
}
