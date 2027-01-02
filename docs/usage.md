# Using MergeRight

This page covers accounts, search, keyboard shortcuts, troubleshooting and known limitations.
Shortcuts are for the Mac app. The iPhone app has no keyboard shortcuts.

## Connecting an account

To look around before you connect an account, choose **Explore with sample data first** on the
sign-in screen, or **Explore with sample data** in the empty inbox (Mac, Windows and Ubuntu).
MergeRight restarts with built-in sample pull requests and does not contact GitHub. **Connect
GitHub** in the banner returns to sign-in.

Open Settings → Accounts → Add Account, or the first-run sheet. Choose how to connect GitHub.com:

1. **Sign in with GitHub.** Open GitHub in your browser, enter the displayed code, and authorize
   MergeRight. The app finishes sign-in after GitHub confirms authorization. This choice requires
   a configured GitHub OAuth app; when it is unavailable, the sign-in screen explains why.
2. **Use a personal access token.** Paste a token you already have, or use **Create a token with the
   right scopes** to open GitHub's token page with the scopes selected.

Accounts on other GitHub hosts are paused and remain removable in Settings. Their tokens
stay associated with their original accounts until you remove them. To connect GitHub.com,
add a separate account with a GitHub.com credential.

- **Classic personal access token:** `repo`, `read:org`, `read:user`. This is the tested path.
  MergeRight rejects a classic token that lacks `repo`, or lacks all of `read:org`,
  `write:org` and `admin:org`. The error names the missing scope.
- **Fine-grained token:** MergeRight does not check fine-grained permissions when you add the
  account. A token that cannot read what the app asks for fails later, at sync time. The token
  needs the same access as the classic scopes above.
- **Linear (optional):** Settings → Linear takes a personal API key. Create one at
  linear.app under Settings → Account → Security & access. It adds a Linear tab to each pull
  request that Linear's GitHub integration links to an issue. GitHub stays the only source of
  pull requests.

See [GitHub authentication](github-authentication.md) for feature-specific permissions, token renewal,
and when to choose a fine-grained token or optional device sign-in.

The token lives in the system credential store, under the service name `app.mergeright.token`: the Keychain on Mac and iPhone, Windows Credential Manager or the Linux Secret Service. On
Android it is a file in the app's private storage. MergeRight has no server and no analytics: a
token goes only to the service it belongs to. Removing an account deletes its token.

If you ran the earlier native MergeRight build, see [Moving from the earlier native MergeRight](migrating-from-native.md).

## Search

The search field takes plain words or a small query syntax. Select a saved filter to add
its terms to the search field, and select it again to remove them. Filters stack, and
their terms are visible and editable in the search field. Filters with overlapping terms
share those terms in the search field.

Open **Search syntax** beside the search field, in the saved-filter editor, or under an
empty search result. Select an example to add it to your query. As you type, the search and
saved-filter fields suggest qualifiers, states, and values from the loaded inbox. Use the
arrow keys and Enter to choose a suggestion, or select it directly.

Two terms look at the files a pull request changes:

- `touches:"Migrations"` finds pull requests that match a path rule, by its name.
- `path:db/**/*.sql` finds pull requests that change a file on that path.

The app reads changed paths in the background, the first time a rule or a `path:` search needs them.
Until then such a pull request matches neither the term nor its negation.

### Path rules

A path rule marks pull requests that change certain files, such as database migrations. Add one in
**Settings > Path rules** (on a phone, the **Path rules** section in Settings). Give it a name, a color
and one pattern per line:

| Pattern | Matches |
|---|---|
| `*.sql` | A file name, in any folder |
| `db/*.sql` | Files directly in `db` |
| `db/**/*.sql` | Files in `db` and every folder below it |
| `db/` | Everything below `db` |
| `!*_rollback.sql` | Excludes files that another pattern matched, wherever this line is |

Patterns ignore case. A renamed file matches on its old or new path. Set a repository (`owner/name` or
`owner/*`) to limit the rule. Matching pull requests show the rule and a file count in the inbox and in the
review header, where a click opens the next matching file. The Files list and the diff header mark the
files. Rules are kept on this device.

To save a search for reuse, open **Manage filters** in the desktop sidebar or tap the
bookmark button beside search on mobile. Choose **New filter**, name it, and check the
query (it starts with your current search). Custom filters are saved on the device. Use
**Edit** in the same list to update or delete a custom filter. Drag a filter by its
handle to reorder it. You can also focus the handle and use the Up and Down arrow keys.
The desktop sidebar follows the saved order.

| Saved filter | Term |
|---|---|
| Failing CI | `is:failing` |
| Approved & ready | `is:approved` |
| Stale > 3 days | `is:stale` |
| Blocked on me | `is:blocked` |

| Term | Matches |
|---|---|
| `login` | a substring in the title, repository, author or assignee login or display name, PR number, or a label |
| `"two words"` | a quoted phrase, spaces kept |
| `#42`, `example/widgets#42`, or a pasted GitHub PR URL | an exact PR number, optionally with a repository or host |
| `repo:acme/*` | repository. `*` is allowed only as the last part, after `owner/`. `repo:name` also matches the repository name alone |
| `org:acme` | repository owner |
| `author:priya` or `author:@priya` | author login |
| `assignee:priya`, `assignee:@priya`, or `assignee:@me` | assignee login, or any enabled signed-in account with `@me` |
| `base:main` or `target:main` | target (base) branch, exact name |
| `base:release/*` | target branches starting with `release/`; a trailing `*` matches the rest |
| `head:feature/login` or `head:feature/*` | exact source branch name or a source branch prefix |
| `label:bug` | a label, exact name |
| `body:"checkout timeout"` | text in the PR description |
| `APP-42` or `ticket:APP-42` | exact ticket key in the title, source branch, description, or known Linear link |
| `is:draft` `is:approved` `is:failing` `is:blocked` `is:mine` `is:assigned` `is:stale` `is:conflicted` | state |
| `-is:draft` | any term negated with `-` |

`is:blocked` means a review was requested from you, or re-requested. `is:assigned` means the
pull request has at least one assignee (use `-is:assigned` for unassigned pull requests). `is:stale` means no
activity for more than 3 days. An unknown `is:` value matches nothing. Matching ignores case.

Repeated terms on the same field combine with OR: `label:bug label:p1` matches either.
Different fields, bare words, and `is:` terms all combine with AND. For example,
`label:bug label:p1 base:release/* -is:draft` matches either label on a release target
branch and excludes drafts. Repeated negated terms on one field exclude every listed value.

The sidebar also has an organization scope menu. Use it to show one organization, or to hide
one.

## Reviewing a pull request

Use **Load more replies** on a long thread or **Load more** at the end of a partial conversation.
In Files, **Comment on file** opens a comment on the whole file. Line threads whose anchors have
moved remain under changed-code comments. The reviewer picker starts with GitHub's suggestions
for this pull request; type to search for other people or teams.

In Checks, expand a check to load any annotations GitHub reported for it. An annotation links to
the Files diff when its exact path and line range match the current revision. Log-derived
file warnings are marked as inferred. Where GitHub verifies an Actions job and the viewer has access,
**Re-run job and dependents** requests another attempt.

### Re-reviewing a pull request

A re-review opens Files at **Changes since my last review** when the head has changed.
The comparison shows the net changes from your reviewed commit to the current head.
Choose **Show full diff** to see the entire PR or add an inline comment. The commit picker
lets you return to the comparison. If GitHub cannot provide a complete comparison, such
as after a force-push that replaced the reviewed history, MergeRight explains why and opens the full diff.

## Merging pull requests

Merging a native GitHub stack opens a confirmation with every open pull request from the base
through the selected pull request. This confirmation also appears when routine merge confirmation
is off. On a branch with a merge queue, GitHub chooses the queue's merge method.

A pending request stays in the inbox while GitHub checks the merge. An enqueued pull request
stays open until the queue merges it. Refresh checks the result and shows any failure from GitHub.
The selected PR shows its queue position and wait estimate when GitHub provides them.
If a submission response is lost, MergeRight checks the pull request on subsequent
refreshes. You can also open the pull request on GitHub to check its status.

Checks shows CI on the PR head. GitHub can use the test merge revision for its merge decision;
optional failures are not merge blockers. **Update branch** requests an update and waits for
the refreshed revision. **Merge when ready** enables GitHub auto-merge for the selected PR.

## Keyboard

On macOS, open **Help → Keyboard Shortcuts** or press `⌘/` to see the
[keyboard shortcut reference](keyboard.md). Actions on the selected pull request need a selection.

## Troubleshooting

The Mac **Help** menu opens this guide and the form to report a problem. On Windows, Ubuntu,
iPhone and Android the same two links are in Settings.

MergeRight has two command-line flags. `--demo` runs the app on sample data and touches no
account. `--snapshot` draws the window to a PNG; see
[Capturing the window](development.md#capturing-the-window).

| Check | How |
|---|---|
| Token still readable | Search your credential store for `app.mergeright.token` (Keychain Access on macOS, Credential Manager on Windows, a Secret Service client on Linux). If the app cannot read a token, the account shows an error. Open Settings and sign in to the account again. |
| Notifications | Settings → Notifications shows the permission. The button asks for it or opens System Settings if it was denied. |
| Launch at login | Settings → General → Launch at login. The toggle shows an error message if macOS refuses. Check System Settings → General → Login Items too. |
| Sync state | An "Offline" banner shows the time of the last data and a Try Again button. Other errors appear as banners under the account. |

## Offline and size limits

The app caches the inbox, file bookmarks, and PR patches for the current head and base branch. Cached patches are available offline for up to 14 days on disk. The app keeps previously loaded PR conversations in memory until it closes. A connection is needed for fresh conversation and checks, new patches, and whole-file previews. On Mac, click a diff gutter and Shift-click a second line on the same side to review a range. On iPhone, tap a row to review one line. Both platforms can search changed lines across files. Opening a changed text file whose patch GitHub omitted rebuilds its diff from both revisions, up to 8 MiB per side.

The web review screen renders Markdown, bundled Mermaid diagrams and authenticated inline images and video. Invalid diagrams fall back to source text. When the provider redirects to storage, the webview opens the HTTPS destination without the provider token. Direct authenticated downloads are limited to 8 MiB for images and 32 MiB for video. Branch-rule ranking is approximate for complex rulesets. GitHub enforces its merge rules on each request.

## Known limitations

- **GitHub for pull requests.** Linear adds a ticket tab and some ticket actions. It does not
  supply pull requests.
- **Polling, not webhooks.** A desktop app has nowhere to receive a webhook. The default
  interval is 90 seconds while active and 600 seconds after 5 minutes without activity. Both
  are settings (30 s to 1 h, and 60 s to 24 h). Failures back off, and a low rate-limit budget
  slows the poll further. When GitHub is slow or failing, a background poll keeps the saved inbox
  and shows the error only after three failures in a row. A manual refresh shows it at once. Each search returns only
  pull request ids, and each pull request then loads once, 15 at a time. A timed poll asks
  for the state, head, review decision, mergeability and check result of the ones it has,
  and reloads only those that changed or loaded more than 10 minutes ago. Opening
  the app loads the full inbox, and so does a manual refresh unless one ran in the last minute.
  Your own actions reload the pull request you acted on, at most every 15 seconds.
  For local troubleshooting, start a desktop build with `MERGERIGHT_GITHUB_TRAFFIC=1`.
  The rotating `provider-json.log` records request attempts, latency, reported GraphQL cost,
  conditional cache hits and throttles without URLs or credentials. Replies GitHub cut short are
  always logged.
- **iPhone refresh is system-scheduled** and can be tens of minutes apart. Pull down to
  refresh.
- **Inbox search limits.** Each search starts with up to 50 results per account. The review-requested
  search can fetch three more pages in the foreground or one more during iPhone background
  refresh. Each extra page must leave at least 15% of the reported GraphQL budget available
  at the previous page’s cost. If a later request fails, the inbox shows the error and saves
  the successful pages with their omitted counts.
- **Path rules on very large pull requests.** GitHub lists at most the first 300 files here. If none of
  those match a rule, the app shows nothing, because it cannot tell.
- **Per-file patches.** The diff comes from the provider's per-file patches. Binary and very
  large files show as unavailable, with a way to open them in the browser.
- **Local file bookmarks**, kept per pull request. They do not sync to GitHub or across your
  machines.
- **Offline.** The last inbox and pull request details stay available while sync is paused.
  Cached file diffs are removed after 14 days.
