import assert from "node:assert/strict";
import test from "node:test";

import { inboxNotices, reasonSummary } from "../ui/inbox-format.js";

test("inbox notices name the omitted results, the offline state and the engine warnings once", () => {
  const snapshot = { reviewOmitted: 1, teamSearchLimited: true, offline: true, banner: ["Paused", "Paused"] };
  assert.deepEqual(inboxNotices(snapshot, "needsMyReview"), {
    limit: "Inbox results limited. About 1 more search result on GitHub. Some team review requests may be missing.",
    offline: "Offline — sync is paused and no data has been fetched yet.",
    pending: ["Paused"],
    sample: "",
  });
  assert.equal(inboxNotices({ authoredOmitted: 3 }, "mine").limit, "Inbox results limited. About 3 more search results on GitHub.");
  assert.deepEqual(inboxNotices(undefined, "mine"), { limit: "", offline: "", pending: [], sample: "" });
  // Only a launch from "Explore with sample data" says so; a plain demo launch stays quiet.
  assert.equal(inboxNotices({ demo: true }, "mine").sample, "");
  assert.match(inboxNotices({ demo: true, sampleData: true }, "mine").sample, /^Sample data\./);
});

test("the reason summary is the first clause of the reason, and empty for a plain last-touched one", () => {
  assert.equal(reasonSummary({ reason: "Waiting 14 hours for your review, past the 4h budget · 12 lines" }),
    "Waiting 14 hours for your review, past the 4h budget");
  assert.equal(reasonSummary({ reason: "Yours, with failing checks" }), "Yours, with failing checks");
  assert.equal(reasonSummary({ reason: "Reviewed, last touched 5 hours ago · 12 lines" }), "");
  assert.equal(reasonSummary({ reason: "Draft, last touched 5 hours ago · 12 lines" }), "");
  assert.equal(reasonSummary({}), "");
});
