import assert from "node:assert/strict";
import test from "node:test";

import { inboxNotices } from "../ui/inbox-format.js";

test("inbox notices name the omitted results, the offline state and the engine warnings once", () => {
  const snapshot = { reviewOmitted: 1, teamSearchLimited: true, offline: true, banner: ["Paused", "Paused"] };
  assert.deepEqual(inboxNotices(snapshot, "needsMyReview"), {
    limit: "Inbox results limited. About 1 more search result on GitHub. Some team review requests may be missing.",
    offline: "Offline — sync is paused and no data has been fetched yet.",
    pending: ["Paused"],
  });
  assert.equal(inboxNotices({ authoredOmitted: 3 }, "mine").limit, "Inbox results limited. About 3 more search results on GitHub.");
  assert.deepEqual(inboxNotices(undefined, "mine"), { limit: "", offline: "", pending: [] });
});
