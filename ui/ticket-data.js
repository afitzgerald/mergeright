export const nodes = (connection) => Array.isArray(connection) ? connection : connection?.nodes ?? [];
export const priorities = ["No priority", "Urgent", "High", "Medium", "Low"];
const stateOrder = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
const relationOrder = ["Blocked by", "Blocks", "Related", "Duplicate of", "Duplicated by", "Similar"];
const groupName = (name) => ["Status", "Priority", "Project", "Release", "Labels"].includes(name) ? `${name} (label)` : name;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function ticketFields(issue, remembered = new Map()) {
  const team = issue.teamChoices ?? issue.team;
  const states = [...nodes(team?.states)].sort((a, b) => {
    const index = (type) => stateOrder.includes(type) ? stateOrder.indexOf(type) : stateOrder.length;
    return index(a.type) - index(b.type) || (a.position ?? 0) - (b.position ?? 0);
  });
  const members = nodes(team?.members).filter((member) => member.active !== false && member.id).sort(byName);
  const labels = nodes(issue.labels);
  const choices = nodes(team?.labels);
  const groups = new Map();
  const groupFor = (parent) => {
    const id = `label:${parent.id}`;
    if (!groups.has(id)) groups.set(id, { id, name: groupName(parent.name ?? "Labels"), options: [], values: [] });
    return groups.get(id);
  };
  for (const item of labels) {
    if (item.parent?.id) groupFor(item.parent).values.push(item);
  }
  for (const item of choices) {
    if (item.isGroup && item.id) groupFor(item);
    if (item.parent?.id) groupFor(item.parent).options.push(item);
  }
  for (const group of groups.values()) group.options.sort(byName);
  for (const [id, name] of remembered) {
    if (id.startsWith("label:") && !groups.has(id)) groups.set(id, { id, name, options: [], values: [] });
  }
  const releases = { id: "release", name: "Release", options: nodes(team?.releases), values: nodes(issue.releases) };
  const visible = [releases, ...groups.values()].filter((field) => field.values.length || remembered.has(field.id));
  const unused = [releases, ...[...groups.values()].sort(byName)].filter((field) => field.options.length && !visible.includes(field));
  const loose = labels.filter((item) => !item.parent?.id);
  return { states, members, visible, unused, loose };
}

export function groupChanges(field, optionId) {
  const options = new Set(field.options.map(({ id }) => id));
  if (optionId && !options.has(optionId)) return {};
  const current = field.values.map(({ id }) => id).filter(Boolean);
  const release = field.id === "release";
  const removed = current.filter((id) => id !== optionId && (release || options.has(id)));
  const suffix = release ? "ReleaseIds" : "LabelIds";
  return {
    ...(optionId && !current.includes(optionId) ? { [`added${suffix}`]: [optionId] } : {}),
    ...(removed.length ? { [`removed${suffix}`]: [...new Set(removed)] } : {}),
  };
}

export function relations(issue) {
  const outward = { blocks: "Blocks", duplicate: "Duplicate of", related: "Related", similar: "Similar" };
  const inward = { ...outward, blocks: "Blocked by", duplicate: "Duplicated by" };
  const combined = [
    ...nodes(issue.relations).map((entry) => [outward[entry.type], entry.relatedIssue]),
    ...nodes(issue.inverseRelations).map((entry) => [inward[entry.type], entry.issue]),
  ];
  return relationOrder.map((kind) => [kind, combined.filter(([name, other]) => name === kind && other)
    .map(([, other]) => other).sort((a, b) => (a.identifier ?? "").localeCompare(b.identifier ?? ""))])
    .filter(([, related]) => related.length);
}

export function actor(name, bot) {
  const person = name || bot?.userDisplayName;
  return person ? { name: person, via: bot?.name } : { name: bot?.name };
}

const listed = (items) => new Intl.ListFormat().format(items);
// Event text is a list of parts; { strong } parts are the changed values, drawn brighter as Linear does.
const strong = (value) => ({ strong: value });
const listedStrong = (items) => new Intl.ListFormat().formatToParts(items).map(part => part.type === "element" ? strong(part.value) : part.value);

function events(issue) {
  const created = issue.createdAt ? [{ id: "created", createdAt: issue.createdAt,
    ...actor(issue.creator?.name, issue.botActor), avatarUrl: issue.creator?.avatarUrl, topic: "created the issue", text: "created the issue", glyph: "person" }] : [];
  return [...created, ...nodes(issue.history).flatMap((item) => {
    const entries = [];
    const who = { ...actor(item.actor?.name, item.botActor), avatarUrl: item.actor?.avatarUrl };
    const add = (topic, text, glyph, extra = {}) => entries.push({
      id: `${item.id}-${entries.length}`, createdAt: item.createdAt, ...who, topic, text, glyph, ...extra,
    });
    if (item.toState) add("status", "", "circle", { states: [item.toState.name], state: item.toState, fromState: item.fromState?.name });
    if (item.toAssignee?.name) add("assignee", item.toAssignee.name === who.name ? "self-assigned the issue" : ["assigned the issue to ", strong(item.toAssignee.name)], "person");
    else if (item.fromAssignee) add("assignee", "removed the assignee", "person");
    const labelChanges = [["added", item.addedLabels], ["removed", item.removedLabels]].filter(([, entries]) => entries?.length)
      .map(([verb, entries]) => [`${verb} ${entries.length === 1 ? "label" : "labels"} `, ...listedStrong(entries.map(({name}) => name))]);
    if (labelChanges.length) add("labels", labelChanges.flatMap((parts, index) => index ? [" and ", ...parts] : parts), "tag");
    if (item.toPriority != null && item.toPriority !== item.fromPriority) add("priority", ["set priority to ", strong(priorities[item.toPriority] ?? priorities[0])], "priority");
    if (item.toTitle) add("title", ["changed the title to ", strong(`“${item.toTitle}”`)], "pencil");
    if ((item.toDueDate ?? null) !== (item.fromDueDate ?? null)) add("due date", item.toDueDate ? ["set the due date to ", strong(displayDay(item.toDueDate))] : "removed the due date", "calendar");
    if (item.toProject?.name) add("project", ["added the issue to ", strong(item.toProject.name)], "stack");
    else if (item.fromProject) add("project", "removed the issue from its project", "stack");
    if (item.toTeam?.name) add("team", item.fromTeam?.name ? ["changed team from ", strong(item.fromTeam.name), " to ", strong(item.toTeam.name)] : ["moved the issue to ", strong(item.toTeam.name)], "people");
    if (item.attachment) add("added links", ["linked ", strong(item.attachment.title || "a link")],
      /(^|\.)github\.com$/.test(https(item.attachment.url)?.hostname ?? "") ? "pull" : "link");
    if (item.relationChanges?.length) add("updated related issues", "Updated related issues", "relatedIssues", { name: undefined, via: undefined });
    return entries;
  })];
}

export function activityFeed(issue) {
  const comments = nodes(issue.comments).filter(({body}) => body?.trim());
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const replies = new Map();
  const roots = [];
  for (const comment of comments) {
    let parent = byId.get(comment.parentId);
    const visited = new Set([comment.id]);
    while (parent && !visited.has(parent.id) && byId.has(parent.parentId)) {
      visited.add(parent.id);
      parent = byId.get(parent.parentId);
    }
    if (!parent || visited.has(parent.id)) roots.push(comment);
    else {
      if (!replies.has(parent.id)) replies.set(parent.id, []);
      replies.get(parent.id).push(comment);
    }
  }
  const dateOrder = (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
  const entries = [...events(issue).map(event => ({ ...event, event: true })), ...roots].sort(dateOrder);
  const feed = [];
  let run;
  for (const entry of entries) {
    if (!entry.event) {
      feed.push({ comment: entry, replies: (replies.get(entry.id) ?? []).sort(dateOrder) });
      run = undefined;
      continue;
    }
    if (!run) {
      run = { id: entry.id, events: [] };
      feed.push(run);
    }
    const previous = entry.states && run.events.findLast(event => event.name !== entry.name || event.states);
    if (previous?.states && previous.name === entry.name && previous.via === entry.via && dateOrder(entry, previous) < 600_000) {
      previous.states.push(...entry.states);
      previous.state = entry.state;
    } else run.events.push(entry);
  }
  const lastRun = feed.findLast(item => item.events);
  for (const item of feed) item.collapsed = Boolean(item.events?.length >= 3 && item !== lastRun);
  return feed;
}

export function eventSummary(events) {
  const standalone = new Set(["created the issue", "added links", "updated related issues"]);
  const topics = [...new Set(events.map(({topic}) => topic))];
  const changed = topics.filter(topic => !standalone.has(topic));
  return [...(changed.length ? [`changed ${listed(changed)}`] : []), ...topics.filter(topic => standalone.has(topic))].join(", ");
}

function displayDay(value) {
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : value;
}

export function age(value, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  const days = Math.floor(seconds / 86400);
  if (days < 7) return `${days}d ago`;
  if (days < 91) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function https(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url;
  } catch {
    // Linear links may be absent.
  }
}

export function linkMentions(text, members) {
  return text.replace(/(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)/gu, (match, handle) => {
    const user = members.find(member => member.displayName?.toLowerCase() === handle.toLowerCase());
    return https(user?.url)?.href ?? match;
  });
}

export const showMentions = (text) => text.replace(/(?<![(<\[])https:\/\/linear\.app\/[^/\s]+\/profiles\/([\w.-]*\w)/g, "[@$1]($&)");
