# How MergeRight ranks your pull requests

The inbox answers one question: which pull request needs you next. The order comes from a fixed set of rules. It does not come from a model, and it does not learn from your past behaviour. Every row carries a one-line reason for its place. This page lists the rules.

## Each pull request goes in one bucket

A pull request appears in exactly one bucket.

| Bucket | What lands there |
|---|---|
| Needs my review | Someone else's pull request that waits on you: you were asked, owe a re-review, have a review pending, or nobody has been asked yet. |
| My pull requests | Pull requests you opened. |
| Watching | Open pull requests that need nothing from you right now. |
| Following | Pull requests in a repository you follow, where you are not involved. |
| Drafts | Pull requests that are still drafts. |

When more than one bucket could apply, the first rule that matches wins. The app tries Following first (a followed repository, and you owe no review), then Drafts, My pull requests and Needs my review. Watching takes the rest.

## Inside a bucket, what only you can unblock comes first

Pull requests with an urgent label form an Urgent section above everything else. Below that, the app tests these situations in order, and the first match decides the group. The top of the list sorts highest.

1. Your pull request is ready to merge. Reason: "Yours, approved and mergeable".
2. Your pull request waits only on running checks. Reason: "Yours — checks still running". It sits below the ready ones.
3. Your pull request has conflicts. Reason: "Yours, with merge conflicts to resolve".
4. Your pull request has failing checks. Reason: "Yours, with failing checks".
5. A re-review is asked of you, or someone pushed after you approved or requested changes. Reason: "Re-review requested 3 hours ago after you approved".
6. Your pull request has unresolved threads or changes requested. Reason: "Yours, with 3 unresolved threads". After a fix, the reason can read "changes requested — fixed, waiting on Dana", and the row sorts last in its group.
7. Your pull request has no reviewer. Reason: "Yours, no reviewer requested".
8. A review has waited longer than your first-review budget. Reason: "Waiting 6 hours for your review, past the 4h budget".
9. The pull request has had no activity for longer than the overdue limit. Reason: "No activity for 30 hours".
10. A review is still within the budget. Reason: "Waiting 2 hours for your review".
11. Everything else. Reason: "Reviewed, last touched 5 hours ago".

Within a group, the pull request that has waited longest goes first. The app compares waits in 4-hour bands. Inside a band, fewer changed lines go first, then the longer exact wait, then the lower pull request number. Drafts, bot authors, deprioritized labels, held-back pull requests and checks-running rows sort last in their group.

## Held back: when the author has to act first

Someone else's open pull request is held back in these cases:

- It has conflicts.
- Its checks are failing.
- Its checks are still running.
- A review bot is still going back and forth with the author.

A held-back pull request does not go to Needs my review. It goes to Watching and shows a reason such as "Held back: failing checks for dana to fix first".

A review bot counts as still going back and forth for 2 hours (7200 seconds). That means the latest commit is newer than the bot's last review and under 2 hours old, or threads are unresolved and the bot's last review is under 2 hours old. A bot review with nothing open settles at once. Holding back applies to other people's pull requests only. An urgent label overrides it.

## When a pull request counts as ready to merge

A pull request is ready when none of these blocks it:

- It is a draft.
- It has conflicts.
- Required checks are failing.
- Changes are requested.
- It needs an approving review.
- It has unresolved threads, and the branch requires resolving them.
- Checks are still running.
- It is behind the base branch.
- Branch rules are not satisfied.
- GitHub is still computing mergeability.

A pull request in a merge queue is not ready either. MergeRight reads branch rules to approximate GitHub's, so treat that part as an estimate. GitHub enforces its own rules on each merge request.

## Stacks

MergeRight reads GitHub's own stack data. Without it, MergeRight matches each base branch to another open pull request's head branch. A chain needs at least two pull requests. A stacked pull request sits directly under its base. Only the lowest open pull request in a stack can be ready to merge.

## What you can change

These are in Settings, under Triage and Filters.

| Setting | Effect |
|---|---|
| Urgent labels | These labels move a pull request to the Urgent section and override holding back. Defaults: `urgent`, `hotfix`, `p0`, `security`. |
| Deprioritized labels | A pull request with one of these labels sorts last in its group. Defaults: `wip`, `do-not-merge`, `on-hold`. |
| Review overdue after | The first-review budget: the hours a review may wait before it counts as overdue. The default is 4. |
| Overdue after | The overdue limit: the hours without activity before a pull request counts as overdue. The default is 24. |
| Muting | Muted repositories, authors and labels get no row. A pull request you are asked to review stays visible. |
| Followed repositories | Pull requests in these repositories appear in Following. |

## Where to see the reason

Each row carries a one-line reason. On Mac, Windows and Ubuntu, hover a row to read it. When you open a pull request, the reason is printed beside the rank at the top. Select it to read the full explanation: which bucket rule matched, and which ordering rule placed it. The iPhone and Android apps print the reason on each row.

## The full specification

The complete rules are in [docs/triage.md](triage.md). The implementation is in [triage.rs](../src-tauri/src/triage.rs). Tests cover the ranking code, and a change to the rules changes `docs/triage.md` in the same commit.
