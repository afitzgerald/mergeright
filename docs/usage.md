# Using MergeRight

This page covers accounts, search, keyboard shortcuts, troubleshooting and known limitations.
Shortcuts are for the Mac app. The iPhone app has no keyboard shortcuts.

## Connecting an account

Use Settings → Accounts → Add Account, or the first-run sheet. Enter the host
(`github.com` by default) and a personal access token. The "Create a token with the right
scopes" link opens that host's token page with the scopes already selected.

- **Classic personal access token:** `repo`, `read:org`, `read:user`. This is the tested path.
  MergeRight rejects a classic token that lacks `repo`, or lacks all of `read:org`,
  `write:org` and `admin:org`. The error names the missing scope.
- **Fine-grained token:** MergeRight does not check fine-grained permissions when you add the
  account. A token that cannot read what the app asks for fails later, at sync time. The token
  needs the same access as the classic scopes above.
- **Sign in with device flow:** the button appears only when a GitHub OAuth app client ID is
  set in `MERGERIGHT_GITHUB_CLIENT_ID`, at run time or at build time. It is not set by default,
  so a token is the only path. Personal access tokens work without it.
- **Linear (optional):** Settings → Linear takes a personal API key. Create one at
  linear.app under Settings → Account → Security & access. It adds a Linear tab to each pull
  request that Linear's GitHub integration links to an issue. GitHub stays the only source of
  pull requests.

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

The search field takes plain words or a small query syntax. The sidebar has four saved
filters. Each one is a stored query term. Click one to add its term to the field, and click
again to remove it. So filters stack, and you can see and edit what they did. You cannot
create your own saved filters.

| Saved filter | Term |
|---|---|
| Failing CI | `is:failing` |
| Approved & ready | `is:approved` |
| Stale > 3 days | `is:stale` |
| Blocked on me | `is:blocked` |

| Term | Matches |
|---|---|
| `login` | a bare word, as a substring: title, repo, author, `#number` or a label |
| `"two words"` | a quoted phrase, spaces kept |
| `repo:acme/*` | repository. `*` is allowed only as the last part, after `owner/`. `repo:name` also matches the repository name alone |
| `org:acme` | repository owner |
| `author:priya` | author login |
| `label:bug` | a label, exact name |
| `is:draft` `is:approved` `is:failing` `is:blocked` `is:mine` `is:stale` `is:conflicted` | state |
| `-is:draft` | any term negated with `-` |

`is:blocked` means a review was requested from you, or re-requested. `is:stale` means no
activity for more than 3 days. An unknown `is:` value matches nothing. Matching ignores case.

Repeated terms on the same field combine with OR: `label:bug label:p1` matches either.
Different fields combine with AND. Bare words and `is:` terms always combine with AND:
`fix login` needs both words, and `is:failing is:stale` needs both states. Repeated negated
terms on one field exclude every listed value.

The sidebar also has an organization scope menu. Use it to show one organization, or to hide
one.

## Re-reviewing a pull request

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
If a submission response is lost, MergeRight checks the pull request on subsequent
refreshes. You can also open the pull request on GitHub to check its status.

## Keyboard

The `Pull Request`, `View` and `MergeRight` menus list the shortcuts that are menu items.
Actions on the selected pull request need a selection, and they stay off until you select one.

### Anywhere in the app

| Key | Action |
|---|---|
| `⌘R` | Refresh every account now |
| `⌘F` | Focus the search field. In the Files tab with a file open, it finds in the diff instead |
| `⌘1`–`⌘5` | Needs my review / My pull requests / Watching / Following / Drafts |
| `⌘↓` `⌘↑` | Next / previous pull request in the current bucket |
| `↓` `↑` `Home` `End` | Move through the pull request list (no modifier keys; focus on the list or page) |
| `⇧⌘D` | Switch between unified and split diff |
| `⌃⌘S` | Shrink the sidebar to icons, or widen it again |
| `⌥⌘S` | Focus mode: hide the sidebar and pull request list to read one pull request, or bring them back |
| `⌘,` | Settings |
| `⌘Q` | Quit |

### On the selected pull request

| Key | Action |
|---|---|
| `⇧⌘A` | Approve |
| `⇧⌘R` | Request changes |
| `⌥⌘↵` | Post a comment (in the comment box) |
| `⇧⌘↵` | Merge. It opens the merge form. |
| `⌘↵` | Open in browser |
| `⇧⌘M` | Mute this repository |
| `⇧⌘K` | Show the stack. When the stack tab is open, walk the stack |
| `⌘+` `⌘−` `⌘0` | Zoom the conversation in / out / back to actual size |

Approve, request changes and mute also have buttons and a context menu on each list row.
The row menu approves and mutes without opening the pull request. The keyboard shortcuts act
on the selected pull request.

### Reading a diff

| Key | Action |
|---|---|
| `⌘L` `⌘H` | Next / previous file |
| `⇧⌘B` | Bookmark this file |
| `⌘K` `⌘J` | Next / previous change, then the next / previous file; collapsed files are passed over |
| `⌘+` `⌘−` `⌘0` | Larger / smaller / default code size (Files tab with a file open) |
| `⇧⌘L` | Expand or collapse the open file |
| `⇧⌘J` | Next unresolved comment thread. It wraps around |
| `⌘F` | Find in the diff |
| `⌘G` `⇧⌘G` | Next / previous match |
| `↵` `⇧↵` | In the find field: next / previous match |
| `⎋` | Close find |
| `⇧⌘P` | Switch a Markdown file between source and rendered preview |

### Inline comment box

| Key | Action |
|---|---|
| `⌘↵` or `Ctrl+↵` | Add the comment to your review |
| `⎋` | Cancel the comment |

The "Add single comment" button posts at once and has no shortcut. A slip would notify the
author. `↵` alone adds a new line.

### Review composer

The footer says `⌘↵ to submit`. The code binds no handler for it in this composer.
`⌘↵` is also the menu shortcut for Open in Browser. Use the Comment, Request changes or
Approve button to submit.

### Shortcuts that look free but are taken

- **Comment is `⌥⌘↵`, not `⌘↵`.** `⌘↵` is Open in Browser.
- **Merge is `⇧⌘↵`, not `⇧⌘M`.** `⇧⌘M` is Mute repository.
- **`⌘R` is Refresh.** Request changes is `⇧⌘R`.
- **`⌘F` and `⌘G` change meaning** in the Files tab: they search the diff, not the list.
- **`⌘H` is Previous File.** Hide MergeRight is `⇧⌘H`.

Some actions are bound twice: in a menu and on the button that performs them. Both do the
same thing.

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
