# Triage: what shows where

A live reference for how the Rust engine places a pull request and what the UI shows about it.
It describes the code as it is. Change it in the same commit as any change to buckets, tiers,
ordering, merge blockers, notifications or the row layout.

Where the rules live:

| Area | Code |
|---|---|
| Hiding, bucket, tier, order, merge blockers, search | `src-tauri/src/triage.rs` (`rank`, `muted`, `merge_blockers`, `stacks`) |
| Inputs read from GitHub | `src-tauri/src/github.rs` (`map_pull_request`, `branch_rules`) |
| Setting defaults | `src-tauri/src/model.rs` (`Preferences::default`) |
| Merge check, menu bar, widget, notifications | `src-tauri/src/engine.rs` |
| Linear ticket links | `src-tauri/src/linear.rs` |
| Rows, corner, detail pane | `ui/app.js`, `ui/detail.js` |
| Demo fixtures | `src-tauri/src/demo.rs` (`fixtures`) |

No Rust test checks the scenario tables in section 10. Those rows were derived by hand from
`fixtures` and `rank`.

## 1. The inputs

Everything comes from what GitHub reports about a pull request, plus the viewer's settings:

- **whose it is** - yours (`mine`: authored by any enabled account, or assigned to any enabled
  account when no review is owed by you), or someone else's. A bot author counts as someone else
  and sorts low.
- **assignees** - GitHub users assigned to the pull request. Being assigned exempts a pull request
  from *Hide bots*, *Hide drafts*, and the *Watched repositories* filter. When no review is owed by
  you, an assigned pull request moves into **My pull requests** while keeping review actions
  available whenever you did not author it.
- **state** - open, merged, closed. Draft or not.
- **conflicts** - `mergeable == CONFLICTING`.
- **checks** - `success`, `failure` (also `failed`, `error`), pending (also `queued`,
  `in_progress`, `expected`), none.
- **reviews** - each person's latest verdict (`approved`, `changes_requested`, `dismissed`).
  Bots are ignored for verdicts. Your own latest review sets `viewer_review_state`.
- **requests** - the review request list (`requested_logins`), and whether you owe a review
  (section 3).
- **the branch ruleset** - required approvals, required teams, whether threads must be
  resolved, whether you can bypass (section 4).
- **threads** - how many are unresolved. Outdated ones count. A `+` follows the count when
  GitHub returned only part of the list (`unresolved_count_is_partial`).
- **labels** - urgent: `urgent`, `hotfix`, `p0`, `security`. Deprioritized: `wip`,
  `do-not-merge`, `on-hold`. Both lists are editable in Settings > Triage.
- **stacks** - whether its base is another open pull request's head branch.
- **review bots** - when a bot last reviewed, against the head commit's date.

Ages are plain hours (`now - timestamp`). There are no working hours.

## 2. Hidden pull requests

`muted` runs before any bucket. A hidden pull request gets no row. A pull request you are asked to review (`requested` or `rerequested`) is never
hidden.

A pull request is hidden when any of these hold:

- it came from the followed slice and its repository is no longer in Following;
- its repository matches Muted repositories, its author matches Muted authors, or a label
  matches Muted labels;
- *Hide bots* is on and the author is a bot (`bot`, a `[bot]` login, or a known bot name such as
  `dependabot`, `renovate`, `github-actions`), unless an enabled account is assigned;
- *Hide drafts* is on (default **on**), it is a draft, and it is neither authored by nor assigned
  to you;
- Watched repositories is not empty, and it is not followed, not yours, none of your accounts
  is an assignee or requested reviewer, and its repository is not in the watch list.

Repository entries are `owner/name` or `owner/*`. The match ignores case.

## 3. Bucket - which column

The first rule that matches wins. The five buckets are `needsMyReview`, `mine`, `watching`,
`following`, `drafts`.

| # | Rule | Bucket |
|---|---|---|
| 1 | From a followed repo, no review is owed by you, and rule 4 does not apply | Following |
| 2 | Any draft, requested or not | Drafts |
| 3 | You opened it, or you are assigned to it and no review is owed by you | My pull requests |
| 4 | A review is owed by you, or it is open to review (below), and the author is not holding it back (below) or it has an urgent label | Needs my review |
| 5 | Anything else that is not hidden | Watching |

**A review is owed by you** (`obligation`) when any of these hold:

- you are on the request list directly;
- a team request of yours is still pending (the pull request came from the review-requested
  search and you have not given a verdict);
- a required team you are on is short of its ruleset minimum and you have not given a verdict
  (`owed_by_team`). GitHub clears a team request on the first member's review. This keeps it
  yours while more approvals are needed;
- you asked again after a verdict, or your review was dismissed (`rerequested`);
- you have a started, unsubmitted review on it (`review_pending`).

Submitting an approval or requesting changes clears your pending review and removes the pull
request from Needs my review. It also moves a pull request from Following to Watching, since
the followed search skips pull requests that involve you. An approval leaves Needs my review or
Following as soon as you make it, while Undo still shows; Undo or a failed send brings it back.
An open pull request can still appear in Watching. Once GitHub confirms a merge, MergeRight
removes the pull request from the inbox and closes its detail view. The confirmation survives
restarts and applies across signed-in accounts on the same host, so a stale search result can't
bring the pull request back.

**Open to review** (`open_to_review`) means someone else's open, non-draft pull request with no
review request (person or team), no human review, no approval, and no verdict of yours. It is
the same test (`unclaimed`) that puts your own pull request in Needs a reviewer. The inbox finds
these in followed repositories, in pull requests that involve you, and in the org-wide search
across your organizations (`github.inbox.team_search`), which otherwise keeps only team requests.

**The author is holding it back** (`author_blocked`) on someone else's open pull request when
it has conflicts, failing or running checks, or a review bot is still settling. An urgent label overrides this.

**A review bot is still settling** when a bot has reviewed it and either:

- the head commit is newer than the bot's last review, and that commit is under 2 hours old; or
- threads are unresolved, and the bot's last review is under 2 hours old.

The window is fixed at 7200 seconds. A bot review with nothing open settles at once. A bot is an
author with `__typename == Bot` or a login ending in `[bot]` or `-bot`. The rule applies to
someone else's pull request only. The demo can also force it with a fixture flag
(`bot_settling`).

## 4. Ready to merge - one definition

`merge_blockers` is the only definition of "ready to merge". It returns every blocker in this
order. Ready means the list is empty. If optional checks fail on an otherwise ready PR,
the inbox and detail header show an amber “Optional checks failing” warning.

| # | Blocker | Final? |
|---|---|---|
| 1 | Merged or closed (`Finished`, returned alone) | yes |
| 2 | In the merge queue, or a merge request still in progress (`ActiveMerge`, returned alone) | yes |
| 3 | Draft | yes |
| 4 | Conflicts | yes |
| 5 | Required checks failing | no |
| 6 | Changes requested | no |
| 7 | Needs an approving review | no |
| 8 | Unresolved threads | no |
| 9 | Checks still running (required or optional) | no |
| 10 | Behind the base branch | no |
| 11 | Branch rules not satisfied (`Rules`) | no |
| 12 | GitHub still computing (`Computing`) | no |

An app-only wait for checks does not hide a GitHub `Blocked` or `Computing` state. Otherwise
rules 11 and 12 supply a reason when no more specific blocker was found.

- **Needs an approving review** applies when the decision is `review_required`, or the decision
  is empty or `none` and approvals are not known to be unneeded. `approvals_required` is
  `Some(false)` only when the app read the branch rules and they require none. Unknown keeps
  "ready means approved".
- **Unresolved threads** in the inbox counts only threads started by someone other than the
  PR author. Fresh merge preflight counts every open thread because GitHub's branch rule can
  require all conversations to be resolved. It blocks only when the ruleset requires resolution
  (`requires_resolving_threads == Some(true)`). A partial thread count cannot establish
  that all requested changes are fixed and the PR is waiting for re-review.
- The merge decision uses required checks on the test merge revision when applicable, and waits
  for unfinished checks on either revision. Preview and submission re-read the check results,
  including any additional pages. A red rollup with complete results and only passing, neutral,
  skipped, and unfinished checks reads as pending. A failure in the results stays red.
- GitHub's detailed merge state supplies `Behind` and `Blocked`. For the merge action, `CLEAN`,
  `UNSTABLE` and `HAS_HOOKS` distinguish a mergeable PR from one that needs a bypass, even if
  it has a failing optional check. `UNKNOWN` waits for GitHub to finish computing. Triage still
  surfaces failing checks.

"Final" means nothing the viewer presses gets it through. Regular Merge also waits when checks
are unfinished. `merge_status` returns the reasons, verdict icon, whether checks are running,
and whether the viewer can override the wait.

**Bypass.** `branch_rules` reads the branch ruleset rules, then each ruleset's
`current_user_can_bypass`. The viewer can bypass when every ruleset on the branch allows it
(`always`, `pull_requests_only` or `exempt`). Rulesets that hold only `deletion`, `creation` or
`non_fast_forward` rules are skipped. Only rulesets are read, not classic branch protection.

- The inbox fetches rules for your own pull requests and for others' non-draft pull requests that
  are not from the followed slice. Merge preview and submission recheck GitHub's merge state
  and look up the target branch's rules when GitHub reports a blocked or behind PR.
- Rules are cached for 1 hour, teams for 1 hour, per-ruleset bypass answers for 1 hour. A failed
  or rate-limited fetch is retried after 5 minutes.
- A 403 or 404 on the branch rules endpoint reads as "no rules". A missing bypass answer on a
  ruleset stays unknown; an explicit `never` is a denial.
- `requires_bypass` applies to GitHub blockers when bypass has not been explicitly denied and
  no final or computing blocker applies. GitHub decides whether to accept a bypass if the caller's
  permission could not be determined.
- With `requiresBypass`, the UI offers no plain Merge. The merge menu says "Merge, bypassing
  rules...". The confirmation lists every blocker being skipped and appears whatever *Ask before
  merging* says.
- `check_merge` runs on every merge, including from menu commands. It rejects a final blocker,
  rejects `Computing`, and checks confirmed reasons against the current reasons.
- **More actions → Merge with unfinished checks…** always requires confirmation. If GitHub says
  the merge can proceed, the action only overrides MergeRight’s wait. If GitHub rules must be
  bypassed, the action and confirmation say so and an explicit permission denial removes the option.
- A pull request stacked on another open one is not "ready" (`looks_ready` uses
  `stacked_on_open`). Merged members below it do not count. Its reason reads "Merge its base first" when no blocker is listed.

## 5. Tier - which section, which icon

The first rule that matches wins. Tier index is the position in `TIERS`.

| # | Condition | Tier (index) |
|---|---|---|
| 1 | Closed | Everything else (9) |
| 2 | Yours and ready (section 4), not stacked on an open PR | Ready to merge (0) |
| 3 | Yours, not stacked, no failing checks, and the only blocker is **checks still running** (not a blocked ruleset) | Separate Checks running section, after Ready to merge |
| 4 | Yours, not a draft, conflicted | Merge conflicts (1) |
| 5 | Yours, not a draft, red build | Checks failing (2) |
| 6 | Someone else's, held back by the author, no urgent label, not a draft | Everything else (9), held back |
| 7 | Re-review owed (`rerequested`), or you decided and a push followed, and not held back (or urgent) | Re-review requested (3) |
| 8 | Yours, not a draft: unresolved threads started by someone else, or a request for changes | Unresolved comments (4) |
| 9 | Yours, not a draft, no reviewer requested, no human review (other than yours), not approved | Needs a reviewer (5) |
| 10 | Awaiting review for more than 4 hours, not a draft | Review overdue (6) |
| 11 | No activity for more than 24 hours, not a draft | Overdue (7) |
| 12 | Awaiting review, not a draft | Awaiting review (8) |
| 13 | Anything else | Everything else (9) |

**Awaiting review** means *your* verdict when you were asked (`requested`, and you have not
approved or requested changes). Otherwise it means *anyone's* decisive review: no approval or
change request on record, and the decision is not `approved` or `changes_requested`.

**Ages.** Review age counts from `review_requested_at`. GitHub's latest request for you starts your clock. For team
requests, the oldest outstanding request to one of your teams starts it. For the author's PR,
the oldest outstanding request starts it. Returning a draft to ready starts a new clock.
MergeRight starts with the last 50 request and ready events. If an outstanding reviewer is missing,
it reads older pages until it finds the request, reaches a ready event, or exhausts the history.
If it finds no applicable request, it
uses the last ready event or, if neither is available, PR creation. Overdue age counts from the last activity: the latest of
`updatedAt`, the head commit date and the newest review. Both comparisons are strict (`>`).
Tier 3 counts its own age from the push or from your review.

**A push after your verdict** gives tier 3 even when nobody asked again. If you are not asked,
the row stays in Watching. Only Needs my review rows count as waiting on you.

**Unresolved comments** has four reasons, in this order:

1. unresolved threads ("3 unresolved threads", with `+` when partial);
2. `awaiting_rereview`: threads are all resolved, a push followed every standing request, and
   every requester is on the request list again ("changes requested - fixed, waiting on kim");
3. `changes_addressed`: pushed, not asked again;
4. no push since the request.

Reason 2 is "in transit" (`re_review_pending`). The row is demoted and shows an hourglass.

**Colours** (`tierTone` in `ui/app.js`):

| Tone | Rows |
|---|---|
| green | tier 0 |
| red | tiers 1, 2, 4, 5 |
| blue | tiers 3, 6, 8, only in Needs my review |
| grey | everything else, and any draft in tier 9 |
| pink | the Urgent section header |

**Icons** by tier index 0 to 9: merge, warning, cross, refresh, bubble, person-plus, overdue
clock, clock, eye, more. A section of only drafts uses a pencil. The Urgent section uses a flame.
The section header takes the icon of its first row.

The 4 h and 24 h budgets are `first_review_overdue_hours` and `overdue_hours`. Settings >
Triage edits them (steppers 1 to 72 and 2 to 240). Stored values clamp to 0.5 to 168 and 0.5 to
336 hours.

## 6. Order within a section

`rank` sorts by this key. A stack then follows its base.

1. **Urgent label** first. These rows form an **Urgent** section above the tiers. Each keeps its
   real tier's gutter colour. Any bucket can hold an urgent row.
2. The tier index.
3. Demoted rows last (`demoted`): drafts, deprioritized labels, bot authors, held-back pull
   requests (`author_blocked`), checks-running rows, and awaiting-re-review
   rows in Unresolved comments.
4. Longest waiting first, in 4-hour bands (`WAITING_BAND_HOURS`). The wait is the review age for
   tiers 5, 6, 8 and the activity age for the rest.
5. Within a band, fewer changed lines (additions + deletions) first.
6. Then the exact wait, longest first, then the pull request number.
7. A stacked pull request sits directly under its base, in stack order. It sorts by the base's
   key. In **Needs my review**, members shown together use the lowest visible member's section
   so a higher tier or urgent label cannot move a dependent review ahead of its base.

**Stacks** (`stacks`) use GitHub's stack ID and position within each account and repository.
The badge shows the position and total size even when only part of the stack appears in the inbox.
For pull requests without native membership, MergeRight matches each base branch to an open head
branch. The newest pull request wins a duplicate head. A fork uses the deepest open path.
A branch chain needs at least two pull requests.

The Mac Stack tab lists the base first and links to the next PR to review. On your own branch
stacks, the merge controls point to the lowest open PR and disable merging dependents. GitHub
native stacks also link to the lowest open PR, when it is in the inbox, while keeping GitHub's grouped merge confirmation.

## 7. Where it shows

### List row (Mac)

- **Section header** - the tier icon and name.
- **Row gutter** - the tone colour.
- **Line 1** - the author avatar (hidden on pull requests you authored when only one account is
  signed in), the title (up to three lines), the number.
- **Line 2** - the unread dot, the stack badge, non-author assignees (when someone other than the
  author is assigned), the corner, the age.
- **Line 3** - the first three labels, then `+N`. Only when there are labels.

The row's tooltip is `reason`. The detail header prints the first clause of `reason` beside the
rank pill, unless it is a "Reviewed, last touched" or "Draft, last touched" reason. Selecting it
opens the "Why this rank" popover, which lists `rankExplanation`.

### List row (iPhone)

- **Line 1** - a pencil for a draft, `repo #1234`, the stack badge, the age.
- **Line 2** - the title (up to three lines).
- **Line 3** - author, then the first clause of `reason` (for example "Held back: failing
  checks for priya to fix first"), then the corner. A "Reviewed, last touched" or "Draft, last
  touched" reason is not shown.
- **Line 4** - non-author assignees (when someone other than the author is assigned) and path rule
  chips, when present.

A held-back row in the Mac list says why only through `reason` in its tooltip; the detail header
spells it out once the row is selected. The phone spells it out in the list.

### Path rules

A row shows a chip for each path rule (Settings) that at least one changed file matches, with the file count:
before the labels on desktop, on its own line on a phone. A row whose paths are not loaded shows none. Path
rules never change a row's bucket, tier or order.

### Row corner (`rowCorner`)

| Row | Corner |
|---|---|
| Watching, Following | Merged or Closed text when finished. A merge icon when `looksReadyToMerge`. Otherwise: check result (passed, failed, running), conflict, changes requested, approval seal (human approvals only), unresolved thread count. |
| Needs my review | A clock for running checks. Running or failed checks and conflicts show only on an urgent row, since otherwise those rows go to Watching. Changes requested has its own indicator. |
| My pull requests | Only `inTransit`: a checks clock or an hourglass (waiting on the named reviewer's re-review). |
| Drafts | Nothing. |

### Age label

Hidden in My pull requests, and on Needs my review rows other than Everything else. Shown on
Drafts, Watching, Following, and Needs my review rows in Everything else.

### Counts and badges

"Waiting on you" (`waiting_on_viewer`) is the Needs my review bucket, non-draft, tiers 0 to 8.
Everything else is excluded.

| Surface | Number |
|---|---|
| Sidebar Needs my review badge, menu bar count (`attentionCount`) | waiting on you |
| Sidebar My pull requests badge | `readyCount`: rows where `ready` is true |
| Mac dock badge | waiting on you (`waiting - ready` from the widget snapshot) |
| iPhone icon badge, widget count | waiting on you plus `ready` rows in My pull requests (tier 0 and `ready`, so parked checks-running rows do not count) |

The menu bar lists up to 8 Needs my review rows and up to 5 of your rows that are `ready` or
have `checks == failure`. The widget shows the first 3 rows: waiting rows first, then ready rows.
The widget adds "as of HH:MM" once its snapshot is 30 minutes old.

### Detail pane

- **Security banner** - on a pull request that resolves Dependabot alerts: "Merging this pull
  request will resolve a **high** severity Dependabot alert on aws-sdk", or "N Dependabot alerts,
  up to **severity**, on ..." for several. The worst severity tints it. It opens the alert or the
  repository's alert list. The engine fetches alerts that point at this pull request. Demo: #104.
- **Action bar** - Approve (only where you can review), Submit review, Merge, and a
  `merge-reason` line beside Merge showing the first blocker (`mergeStatus.reasons[0]`). A re-review
  arrow shows when your re-review was requested. Merge is disabled only by a final blocker.
  Approve and Request changes need `viewerCanReview`: open, not a draft, not yours per account.
- **Review and comments** - typing `@` opens a list of people next to the mention. The list
  floats above or below the text and scrolls when space is tight. On desktop, the review
  editor shrinks in short windows. In narrow panes the labels wrap below the title and
  review actions wrap as needed. Long previews and queued comments scroll inside the form.
- **Conversation** - standing change requests are pinned first: the latest non-bot review per
  person, where it is `changes_requested`. Their own threads sit in the card. A request answered
  since (a commit landed after it, or all its threads resolved) says "Answered since - stands
  until <reviewer> reviews again". Unresolved threads started by someone else follow, then author
  comments and the timeline. Author comments have no resolution badge. On desktop,
  thread cards fit the pane. Comments wrap and long diff lines scroll within the diff snippet.
  In descriptions and comments, sections marked `<details open>` start expanded. Images in
  Markdown tables open in the same viewer as standalone images.
- **Files** - a file the base branch also changed since the fork carries a "conflict is likely"
  mark (`baseChangedPaths`).
- **Path rules** - under the title, a button per matching rule opens the next matching file. The Files list shows
  a dot in the rule's color, and the diff header shows the rule's name.
- **Team progress** (`n/m team`) - drawn from `teamApproval`. Only the demo supplies it. The live
  engine does not compute it.

### Detail page (iPhone)

When your re-review is due, the pull request overview shows "Re-review requested" directly under
Files, above the other status rows.

`verdict` folds status into rows. The loud rows show. The rest fold into one line ("Checks 17
passed - Reviews 1 waiting - Ready to merge") that opens on a tap.

| Row | Loud when |
|---|---|
| Reviews | a review was dismissed, a change request has no card, or approval is needed, you cannot approve, and it is not a draft |
| Checks | checks are still running without a failure, the rollup is cancelled, or the check list is truncated |
| Merge | `showInVerdict` (running checks, Behind, Rules or Computing), or stacked with no reason |

The Merge row icon comes from `verdictIcon`: merge (ready), conflict, pencil (draft or
finished), down-circle (behind), clock (running checks), circle (computing), lock (anything else). The primary button
(`phonePrimary`) is Merge, Approve, See the failing build, Ask for a review, or Comment.

## 8. Linear

Linear does not change a bucket, tier or order. It adds a ticket link.

- `linear::mentions_issue` matches a key like `APP-12` in the title or head branch. With Linear
  configured, the row gets `ticketExpected` so the detail knows a ticket is likely.
- The engine batches `lookup_references` for the visible pull requests. It prefers a Linear
  attachment on the PR URL, then the issue found by the key. A match sets `ticketUrl`.
- A row with `ticketUrl` gets "Copy Linear Link". The detail opens on the Ticket tab by default
  (`first_detail_tab`).

## 9. Notifications

`notifications` compares the previous and the new sync. It skips the first sync (empty
snapshot) and pull requests not in the previous snapshot. It does not apply the hide rules
(section 2). Each event has a key (`id|kind|signature`) and fires once.

On your own pull requests (authored by you, or assigned to you with no review owed):

- **comment** - the comment count or unresolved thread count rose;
- **ciFailure** - checks turned red ("CI failed: Unit, Lint +2 more");
- **approval** - the decision became `approved` ("Approved by Ada");
- **mergeable** - it became ready (section 4) and is not stacked on an open base. Not while CI
  runs, and not on the sync that first read the branch rules.

On any pull request:

- **assigned** - an enabled account was newly added to the pull request's assignees ("Assigned to you").
  Each sync that detects an addition sends one notice for that pull request, even if the commit
  did not change. Older saved inboxes without assignee data establish a baseline on the first sync.

On others':

- **reviewRequest** - you are newly on the request list (after a deferral, below);
- **reReview** - `rerequested` turned on.

Neither fires while the author is held back by conflicts or failing or running checks. Once the block clears,
the request fires then. The settings `notify_on_*` toggle each kind, all on by default.

More than 4 notices in one sync collapse into one summary ("N pull requests need your
attention"). There are no quiet hours. Use macOS or iOS Focus.

## 10. Every scenario in the demo

The demo fixtures live in `src-tauri/src/demo.rs` (`fixtures`, `pull_requests`). The viewer is
`octocat`. `acme/platform`, `acme/web` and `acme/infra` have rules: approvals required, threads
must be resolved, and the viewer may bypass. `acme/docs` and `openkit/*` have no rules and no
bypass. Soft-blocked pull requests of yours in the protected repositories offer only a confirmed
bypass merge. Conflicts (#205) and drafts offer none.

Pull requests #401 to #403 are in the followed slice. They show only once `openkit/*` is added
under Following, because the default settings follow nothing.

### Needs my review

| # | Situation | Tier |
|---|---|---|
| 107 | `security` label, asked through your team, 2 h old | Urgent section, Awaiting review |
| 102 | Asked through your team, 3 h old | Awaiting review, blue |
| 110 | Asked, a colleague approved, 3 h old | Awaiting review, blue |
| 109 | Your approval was dismissed, asked again | Re-review requested |
| 106 | You approved, asked again | Re-review requested |
| 105 | Asked, a colleague approved, open 60 h | Review overdue, blue |
| 108 | `on-hold` label, open 30 h | Review overdue, sorts last |
| 104 | Dependabot, open 14 h | Review overdue, sorts low (bot) |

### Mine and Drafts

| # | Situation | Tier |
|---|---|---|
| 201 | Approved, green; base of a two-deep stack (1/2) | Ready to merge |
| 209 | Approved, 2 checks running and 4 passed | Checks running |
| 205 | Approved but conflicted | Merge conflicts |
| 203 | Red build, and a request for changes behind it | Checks failing |
| 206 | Approved, three open threads | Unresolved comments |
| 207 | Changes requested in the review summary alone | Unresolved comments |
| 210 | Changes requested, fixed, kim asked again | Unresolved comments, at the bottom (hourglass) |
| 202 | Top of the stack (2/2), nobody asked | Needs a reviewer |
| 208 | Waiting 52 h on its reviewer | Review overdue, grey |
| 204, 211 | Your drafts, 211 with a red build | Everything else, Drafts (pencil) |
| 111 | Someone else's draft, and you were asked | Everything else, Drafts (pencil) |

### Watching and Following

| # | Situation | Bucket, tier |
|---|---|---|
| 100 | Every reviewer status at once | Watching, Everything else |
| 301 | You approved, ready | Watching, Everything else (merge icon) |
| 304 | Approved, quiet for 170 h | Watching, Overdue |
| 302 | You only commented, 34 h old, no decisive review | Watching, Review overdue (grey) |
| 103 | You were asked, but it is conflicted | Watching, Everything else (held back) |
| 101 | You requested changes, asked again, their build is red | Watching, Everything else (held back) |
| 112 | You were asked, a review bot has not settled | Watching, Everything else (held back) |
| 303 | Merged | Hidden |
| 305 | Closed | Watching, Everything else ("Closed") |
| 401 | Followed repo, fresh, checks running | Following, Awaiting review (grey) |
| 402 | Followed repo, approved, green | Following, Everything else (merge icon) |
| 403 | Followed repo, Renovate with a red build | Following, Everything else (held back) |

`demo.rs` hard-codes the detail pane's team progress per number (for example #109 and #110 show
`code-owners 0/1`, #105 and #106 show `developers 1/2`). The live app has no equivalent.

## 11. Known gaps

- **Team progress** - the live app shows none. `owed_by_team` uses the team minimums for the
  bucket decision only.
- **Conflicting hunks** - not shown. The Files tab marks every file both sides touched since the
  fork, including ones whose edits merge cleanly. GitHub's compare stops at 300 files.
- **Classic branch protection** - not read. Only rulesets set approvals, thread rules and bypass.
- **Not verified here:** the iPhone detail page's Files button, Blocking cards and quote-reply
  behaviour, and the Siri answer.
