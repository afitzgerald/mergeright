import assert from "node:assert/strict";
import test from "node:test";
import { createReviewerSearch, normalizeReviewer, reviewerFields, reviewerRoster } from "../ui/reviewer-picker.js";

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

test("reviewer picks keep explicit person and team requests distinct from exact typed input", () => {
  assert.equal(normalizeReviewer("  @team@ "), "team");
  assert.equal(reviewerFields(" @" ), undefined);
  assert.deepEqual(reviewerFields("@sam "), {login:"sam"});
  assert.deepEqual(reviewerFields({login:"Ada", name:"Ada"}), {users:["Ada"]});
  assert.deepEqual(reviewerFields({slug:"developers", name:"Developers"}), {teams:["developers"]});
});

test("reviewer roster orders verdicts, re-requests and first requests", () => {
  const review = (author, state, day) => ({author, state, createdAt:`2026-09-${String(day).padStart(2, "0")}`});
  const roster = reviewerRoster("owner", [{login:"Kim"}, {login:"Zoë"}, {login:"reviewers", isTeam:true}], [
    review("ada", "COMMENTED", 5), review("ada", "APPROVED", 4), review("kim", "APPROVED", 4),
    review("zoë", "COMMENTED", 5), review("bot[bot]", "CHANGES_REQUESTED", 4),
    review("owner", "APPROVED", 5), review("lee", "CHANGES_REQUESTED", 1),
    review("lee", "DISMISSED", 8), review("sam", "CHANGES_REQUESTED", 7),
  ]);
  assert.deepEqual(roster.map(({login, status, priorVerdict}) => [login, status, priorVerdict]), [
    ["sam", "changes_requested", undefined], ["ada", "approved", undefined],
    ["Kim", "re_review_requested", "approved"], ["lee", "dismissed", undefined],
    ["reviewers", "pending", undefined], ["Zoë", "pending", undefined],
  ]);
});

test("reviewer search debounces and rejects results from a prior query or PR", async () => {
  const pending = new Map();
  const search = createReviewerSearch({
    search: (id, text) => new Promise(resolve => pending.set(id + ":" + text, resolve)),
    onChange() {},
    delay: 0,
  });
  search.open("first");
  search.update(" @a ");
  await tick();
  assert.equal(pending.size, 0);
  search.update(" @ad ");
  await tick();
  search.update("de");
  await tick();
  assert.deepEqual([...pending.keys()], ["first:ad", "first:de"]);
  pending.get("first:ad")([{login:"ada"}]);
  await Promise.resolve();
  assert.deepEqual(search.state().matches, []);
  search.open("second");
  search.update("de");
  await tick();
  pending.get("first:de")([{login:"old"}]);
  pending.get("second:de")([{login:"Developers", isTeam:true}, {login:"developers"}]);
  await Promise.resolve();
  assert.deepEqual(search.state().matches.map(({login,isTeam}) => [login,isTeam]), [["Developers",true]]);
  search.close();
  assert.equal(search.state(), undefined);
});
