# Using MergeRight

This page covers accounts, search, keyboard shortcuts, troubleshooting and known limitations.
Shortcuts are for the Mac app. The iPhone app has no keyboard shortcuts.

## Connecting an account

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

The token lives in the system credential store, under the service name `app.mergeright.token`: the macOS Keychain, Windows Credential Manager or the Linux Secret Service. Removing an
account deletes its token.

### Moving from the native MergeRight

On launch, a store that has never held an account or synced is filled from the native app, when
this app runs under the native app's bundle ID (`com.fitzgeraldweb.mergeright`):

- **Accounts.** The native account list is imported. Each account keeps the native app's
  Keychain account name (`github|host|login`) as its id, so the token the native app saved is
  found without a copy. Disabled accounts stay disabled.
- **Accounts, if the saved list is gone.** iOS keeps Keychain items when an app is deleted, but
  deletes the app's own data, including the account list. The app then rebuilds the accounts
  from the Keychain entries named `github|host|login`. The name carries no display name or
  avatar, so the login stands in until the next sync. Settings are not in the Keychain and
  cannot be recovered this way.
- **Linear.** The native Linear key is copied to the name this app uses. A key already saved here
  is never replaced.
- **Preferences.** They are imported as well, unless you have already changed them here.

Where the old data is read from depends on the build:

- **The unsandboxed Mac build (dmg)** looks first in the sandboxed TestFlight build's container
  (`~/Library/Containers/com.fitzgeraldweb.mergeright`), then in its own defaults. It can read
  the container because both builds have the same bundle ID and developer team. This is how a
  dmg install picks up settings made in the TestFlight build. The container wins whenever it has
  the setting, even if you used the unsandboxed build more recently, and macOS may ask before
  it allows the read. If it does not, the app falls back to its own defaults.
- **A sandboxed build** (TestFlight, and the iPhone app) reads only its own defaults. It cannot
  read an unsandboxed build's, so moving from the dmg to TestFlight needs the accounts added again.
- **Deleting the app** on the iPhone deletes its defaults, and with them the settings. The
  accounts come back from the Keychain, but the settings do not.

Nothing is deleted from the old app's data.

A store that has held an account or synced is never touched, so removing every account does not
bring the native ones back.

## Search

The search field takes plain words or a small query syntax. Select a saved filter to add
its terms to the search field, and select it again to remove them. Filters stack, and
their terms are visible and editable in the search field. Filters with overlapping terms
share those terms in the search field.

Open **Search syntax** beside the search field, in the saved-filter editor, or under an
empty search result. Select an example to add it to your query. As you type, the search and
saved-filter fields suggest qualifiers, states, and values from the loaded inbox. Use the
arrow keys and Enter to choose a suggestion, or select it directly.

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
| `login` | a substring in the title, repository, author login or display name, PR number, or a label |
| `"two words"` | a quoted phrase, spaces kept |
| `#42`, `example/widgets#42`, or a pasted GitHub PR URL | an exact PR number, optionally with a repository or host |
| `repo:acme/*` | repository. `*` is allowed only as the last part, after `owner/`. `repo:name` also matches the repository name alone |
| `org:acme` | repository owner |
| `author:priya` or `author:@priya` | author login |
| `base:main` or `target:main` | target (base) branch, exact name |
| `base:release/*` | target branches starting with `release/`; a trailing `*` matches the rest |
| `head:feature/login` or `head:feature/*` | exact source branch name or a source branch prefix |
| `label:bug` | a label, exact name |
| `body:"checkout timeout"` | text in the PR description |
| `APP-42` or `ticket:APP-42` | exact ticket key in the title, source branch, description, or known Linear link |
| `is:draft` `is:approved` `is:failing` `is:blocked` `is:mine` `is:stale` `is:conflicted` | state |
| `-is:draft` | any term negated with `-` |

`is:blocked` means a review was requested from you, or re-requested. `is:stale` means no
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

MergeRight has no `--permissions` flag. Its command-line flags are `--demo`, which runs the app
on sample data and touches no account, and `--snapshot`, which draws the window to a PNG (below).

| Check | How |
|---|---|
| Token still readable | Search your credential store for `app.mergeright.token` (Keychain Access on macOS, Credential Manager on Windows, a Secret Service client on Linux). If the app cannot read a token, the account shows an error. Open Settings and sign in to the account again. |
| Notifications | Settings → Notifications shows the permission. The button asks for it or opens System Settings if it was denied. |
| Launch at login | Settings → General → Launch at login. The toggle shows an error message if macOS refuses. Check System Settings → General → Login Items too. |
| Sync state | An "Offline" banner shows the time of the last data and a Try Again button. Other errors appear as banners under the account. |

## Known limitations

- **GitHub for pull requests.** Linear adds a ticket tab and some ticket actions. It does not
  supply pull requests.
- **Polling, not webhooks.** A desktop app has nowhere to receive a webhook. The default
  interval is 90 seconds while active and 600 seconds after 5 minutes without activity. Both
  are settings (30 s to 1 h, and 60 s to 24 h). Failures back off, and a low rate-limit budget
  slows the poll further.
  For local troubleshooting, start a desktop build with `MERGERIGHT_GITHUB_TRAFFIC=1`.
  The rotating `provider-json.log` records request attempts, latency, reported GraphQL cost,
  conditional cache hits and throttles without URLs or credentials.
- **iPhone refresh is system-scheduled** and can be tens of minutes apart. Pull down to
  refresh.
- **Inbox search limits.** Each search starts with up to 50 results per account. The review-requested
  search can fetch three more pages in the foreground or one more during iPhone background
  refresh. Each extra page must leave at least 15% of the reported GraphQL budget available
  at the previous page’s cost. If a later request fails, the inbox shows the error and saves
  the successful pages with their omitted counts.
- **Per-file patches.** The diff comes from the provider's per-file patches. Binary and very
  large files show as unavailable, with a way to open them in the browser.
- **Local file bookmarks**, kept per pull request. They do not sync to GitHub or across your
  machines.
- **Offline.** The last inbox and pull request details stay available while sync is paused.
  Cached file diffs are removed after 14 days.

### Capturing the window

`--snapshot <path>` draws the main window to a PNG and quits. It needs no Screen Recording
permission, because the web view draws itself. Use it with `--demo`:

```sh
open -n "$app" --args --demo --snapshot out.png
open -n "$app" --args --demo --snapshot out.png --command bucket:mine,next
```

`--command` takes a comma-separated list of the commands the menu sends, run in order before
the capture: `bucket:needsMyReview`, `bucket:mine`, `bucket:watching`, `bucket:following`,
`bucket:drafts`, `next`, `previous`, `diffLayout`, `open:<id>` and the rest of the menu
commands. The run waits 4 s, or 8 s when commands are given, then 3 s after each command.
`SNAPSHOT_SETTLE_MS` replaces every delay. Pass it with `open --env SNAPSHOT_SETTLE_MS=9000`
on a slow machine. The app prints `snapshot: <path>` and exits, or exits 1 with a message.
The snapshot has no title bar, because it draws only the web view.
