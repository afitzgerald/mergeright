import {icon} from "./icons.js";
import {escape} from "./markup.js";

const {invoke} = window.__TAURI__.core;
const {listen} = window.__TAURI__.event;
const refresh = document.querySelector('[data-action="refresh"]');
const updated = document.getElementById("updated");
const list = document.getElementById("pulls");
const status = document.getElementById("tray-error");
const ages = new Intl.RelativeTimeFormat("en", {style:"narrow", numeric:"auto"});
const tiers = ["merge", "warning", "cross", "refresh", "bubble", "personPlus", "overdue", "clock", "eye", "more"];
const attention = {
  failure: ["cross", "Checks failed"],
  conflict: ["conflict", "Merge conflict"],
  changes: ["bubble", "Changes requested"],
  draft: ["pencil", "Draft"],
};
let busy = false;
let syncing = false;

refresh.innerHTML = icon("refresh");

function age(timestamp) {
  if (!timestamp) return "";
  const seconds = Math.min(0, Math.round(timestamp - Date.now() / 1000));
  for (const [unit, scale] of [["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (-seconds >= scale) return ages.format(Math.round(seconds / scale), unit);
  }
  return ages.format(seconds, "second");
}

function section(title, rows, total) {
  if (!rows.length) return "";
  const name = rows.length < total ? `${title} — ${rows.length} of ${total}` : title;
  return `<section><h2>${name}</h2>${rows.map(row => `
    <button type="button" data-action="open" data-id="${escape(row.id)}" title="${escape(row.reason)}">
      <span class="tray-tier" data-tier="${row.tier}">${icon(tiers[row.tier] ?? "more")}</span>
      <span class="tray-label">${escape(row.title)}</span>
      <span class="tray-meta"><small>${escape(row.repo)} #${row.number}</small>
        ${(row.attention ?? []).filter(kind => attention[kind]).map(kind =>
          `<span class="tray-attention ${kind}" aria-label="${attention[kind][1]}">${icon(attention[kind][0])}</span>`).join("")}
        ${row.updated ? `<small>${age(row.updated)}</small>` : ""}</span>
    </button>`).join("")}</section>`;
}

function paint(state) {
  const {attentionCount: count, needsReview, mine, syncedAt} = state;
  syncing = state.syncing;
  document.getElementById("waiting").textContent = `${count} ${count === 1 ? "PR" : "PRs"} waiting`;
  updated.textContent = age(syncedAt);
  refresh.disabled = busy || syncing;
  const active = document.activeElement?.dataset.id;
  const next = section("Needs my review", needsReview, state.needsReviewTotal) + section("Mine", mine, state.mineTotal);
  list.innerHTML = next || "<p>Nothing waiting on you.</p>";
  if (active) list.querySelector(`[data-id="${CSS.escape(active)}"]`)?.focus({preventScroll:true});
}

async function run(action, id) {
  if (busy) return;
  busy = true;
  status.hidden = true;
  refresh.disabled = true;
  try {
    await invoke("desktop_tray_action", {action, id});
  } catch (cause) {
    status.textContent = String(cause);
    status.hidden = false;
  } finally {
    busy = false;
    refresh.disabled = syncing;
  }
}

document.addEventListener("click", event => {
  const control = event.target.closest("button[data-action]");
  if (!control) return;
  const {action, id} = control.dataset;
  void run(action === "open" && event.altKey ? "browser" : action, id);
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  void run("dismiss");
});

await listen("desktop://tray-state", ({payload}) => paint(payload));
const sync = () => invoke("desktop_tray_state").then(paint).catch(cause => {
  status.textContent = String(cause);
  status.hidden = false;
});
window.addEventListener("focus", sync);
await sync();
