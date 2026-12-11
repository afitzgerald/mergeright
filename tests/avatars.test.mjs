import assert from "node:assert/strict";
import test from "node:test";
import { createDetail } from "../ui/detail.js";
import { avatar, source } from "../ui/detail-model.js";
import { reviewersView } from "../ui/detail-model-phone.js";
import { conversationView } from "../ui/detail-model-conversation.js";
import { reviewerAvatar, reviewerRoster } from "../ui/reviewer-picker.js";

// The detail draws GitHub avatars wherever the engine sends one.
async function render(platform, detail, tab) {
  const classes = new Set([platform]);
  const classList = { contains: name => classes.has(name), toggle() {}, remove() {} };
  globalThis.document = { body: { classList } };
  const handlers = new Map();
  const element = { innerHTML: "", classList, style: { setProperty() {} }, querySelector: () => null,
    addEventListener: (type, handler) => handlers.set(type, handler) };
  const view = createDetail({ element, onUpdate: async () => {}, engine: async action => action === "detail" ? detail : null });
  await view.open(detail.pr.id);
  if (tab) {
    handlers.get("click")({ target: { closest: () => ({ dataset: { detail: "tab", value: tab } }) } });
    await new Promise(resolve => setImmediate(resolve));
  }
  render.state = view.state;
  return element.innerHTML;
}

const face = name => `https://avatars.githubusercontent.com/u/${name}?v=4`;
const detail = {
  pr: { id: "p", author: "ada", authorAvatarUrl: face("ada"), title: "T", state: "open", updatedSha: "h", baseRef: "main",
    mergeStatus: { reasons: [], final: false, needsApproval: false } },
  author: "ada", authorAvatar: face("ada"), body: "Body",
  reviewers: [{ login: "kim", name: "Kim", avatarUrl: face("kim") }],
  reviews: [{ id: "r1", author: "dana", authorAvatar: face("dana"), state: "approved", body: "", createdAt: "2026-11-20T10:00:00Z" }],
  comments: [{ id: "c1", author: "sam", authorAvatar: face("sam"), body: "Looks fine", createdAt: "2026-11-20T11:00:00Z" }],
  timeline: [{ __typename: "LabeledEvent", createdAt: "2026-11-20T09:00:00Z", actor: { login: "lee", avatarUrl: face("lee") }, label: { name: "bug", color: "d73a4a" } }],
  commits: [{ sha: "abc1234", message: "Fix", createdAt: "2026-11-20T08:00:00Z", author: { name: "zoe", avatarUrl: face("zoe") } }],
  preferences: { firstDetailTab: "conversation" },
};

// The PR header and the conversation are Vue sections: the avatars they draw come from
// detail-model's avatar(), the reviewer roster and the conversation model. The phone's main view
// summarises reviewers in a line of text; kim shows on its Reviewers page.
for (const platform of ["desktop", "mobile"]) {
  test(`${platform} detail shows the GitHub avatar of each person it names`, async () => {
    await render(platform, detail);
    const state = render.state;
    const timeline = conversationView(state).timeline;
    // sam's comment, dana's textless review, lee's label event and zoe's push each carry a face.
    const faces = timeline.map(entry => entry.item?.authorAvatar ?? entry.row?.avatarUrl);
    assert.deepEqual(faces.sort(), ["dana", "lee", "sam", "zoe"].map(face));
    for (const url of faces) assert.match(avatar("x", undefined, url), /<img src="https:\/\/avatars\.githubusercontent\.com\/u\/\w+\?v=4&amp;s=72"/);
    assert.match(avatar("ada", undefined, source(state).authorAvatarUrl), /<img src="https:\/\/avatars\.githubusercontent\.com\/u\/ada\?v=4&amp;s=72"/);
    const roster = reviewerRoster(source(state).author, state.data.reviewers, state.data.reviews);
    assert.match(reviewerAvatar(roster.find(person => person.login === "kim")), /<img src="https:\/\/avatars\.githubusercontent\.com\/u\/kim\?v=4&amp;s=72"/);
  });
}

test("a non-https avatar is not loaded; the monogram stays", async () => {
  const html = await render("desktop", { ...detail, pr: { ...detail.pr, authorAvatarUrl: "http://example.test/a.png" }, authorAvatar: "javascript:alert(1)" });
  assert.doesNotMatch(html, /src="(?:http:|javascript:)/);
  assert.doesNotMatch(avatar("ada", undefined, render.state.data.authorAvatar), /<img/);
  assert.doesNotMatch(avatar("ada", undefined, source(render.state).authorAvatarUrl), /<img/);
});

test("the iPhone Reviewers page shows each reviewer's avatar", async () => {
  await render("mobile", detail, "reviewers");
  const faces = reviewersView(render.state).rows.map(row => row.face).join("");
  for (const person of ["kim", "dana"]) assert.match(faces, new RegExp(`src="https://avatars\\.githubusercontent\\.com/u/${person}\\?v=4&amp;s=72"`), person);
});
