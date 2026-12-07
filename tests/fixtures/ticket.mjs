export const nodes = (...nodes) => ({ nodes });
export const parent = { id: "group", name: "Priority", isGroup: true };
export const first = { id: "first", name: "Internal", parent, color: "#a781cc" };
export const second = { id: "second", name: "External", parent };
export const untouched = { id: "unrelated", name: "Documentation" };
export const issue = {
  id: "ticket", identifier: "APP-101", title: "Finish work", url: "https://linear.app/example/issue/APP-101",
  project: { id: "project", name: "Billing" }, description: "A **Markdown** description.", priority: 2,
  state: { id: "progress", name: "In Progress", type: "started", color: "#ecbd23" },
  labels: nodes(first, untouched), releases: nodes({ id: "release1", name: "Release 1" }),
  subscribers: nodes({ id: "b", name: "Bea" }),
  teamChoices: {
    states: nodes({ id: "completed", type: "completed", name: "Done" }, { id: "progress", type: "started", name: "In Progress" }, { id: "todo", type: "unstarted", name: "Todo" }),
    labels: nodes(parent, first, second, untouched),
    releases: nodes({ id: "release1", name: "Release 1" }, { id: "release2", name: "Release 2" }),
    members: nodes({ id: "b", name: "Bea", displayName: "bea", url: "https://linear.app/example/profiles/bea" }, { id: "c", name: "Cohen" }),
  },
  relations: nodes({ type: "blocks", relatedIssue: { identifier: "APP-102", title: "Deploy", url: "https://linear.app/example/issue/APP-102" } }),
  inverseRelations: nodes({ type: "blocks", issue: { identifier: "APP-100", title: "Prerequisite", url: "https://linear.app/example/issue/APP-100" } }),
  attachments: nodes({ id: "a", title: "Mockup.png", url: "https://example.test/archive/a" }, { id: "b", title: "PR #1", url: "https://github.com/example/repo/pull/1" }),
};

const time = minute => new Date(Date.UTC(2026, 10, 21, 10, minute)).toISOString();
export const discussion = {
  ...issue, createdAt: time(0), creator: { name: "Bea" },
  viewer: { name: "Pat Lee", avatarUrl: "https://avatars.example.test/pat.png" },
  comments: nodes({
    id: "root", createdAt: time(20), user: { name: "Bea", avatarUrl: "https://avatars.example.test/bea.png" },
    body: "First comment\n\n[Screen Recording.mov](https://uploads.linear.app/a/b)\n\nSee [clip](https://example.test/y.mov) inline",
  }, { id: "reply", createdAt: time(58), parentId: "root", body: "First reply" },
  { id: "nested", createdAt: time(59), parentId: "reply", body: "Nested reply" },
  { id: "orphan", createdAt: time(40), parentId: "not-fetched", body: "Unfetched parent" }),
  history: nodes({ id: "a", createdAt: time(3), toPriority: 1 }, { id: "b", createdAt: time(4), toTitle: "New title" },
    { id: "c", createdAt: time(25), actor: { name: "Bea" }, fromState: { name: "Todo" }, toState: { name: "In progress" } },
    { id: "d", createdAt: time(28), actor: { name: "Bea" }, toState: { name: "In review" } },
    { id: "e", createdAt: time(29), actor: { name: "Bea" }, fromTeam: { name: "Ops" }, toTeam: { name: "Engineering" } }),
};
