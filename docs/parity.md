# Where this app is not in sync with the native MergeRight

This app replaces the earlier native Swift and SwiftUI MergeRight. This page lists only what
the native app does that this one does not, or does differently. Anything not listed either
matched in the checks below or has not been compared.

**Checked and in sync** (run on 2026-11-24 ET, macOS 27.2): the bucket and tier of all 30 demo
pull requests, the sidebar counts, and the Needs my review, Mine, Watching and Drafts list
views, compared by screenshot (`--demo --snapshot`, and `make mac-shot` in the native repo).

## Behaviour

| Gap | Native | This app |
| --- | --- | --- |
| Team approval progress ("1/2 developers") in the detail pane | Live | Demo data only. Ranking still uses team minimums. |
| "Branch rules not satisfied" merge blocker | A blocker for a rule the app cannot explain | Not set |
| Diagnostic command | `--permissions` prints signature, notification, login-item and Keychain state | None. See Troubleshooting in [usage.md](usage.md). |
| Deployment floor | macOS 14, iOS 18 | macOS 27, iOS 27 |

## Build and release tooling

| Gap | Native | This app |
| --- | --- | --- |
| Notarized dmg | `make dist`, `make notarize` | `Scripts/release.sh zip` zips a signed app but does not notarize or make a dmg. See [signing.md](signing.md). |
| Separate dev bundle ID | Dev builds use `.dev`, so a build never collides with the installed app | Dev and installed builds share one ID. See [signing.md](signing.md). |
| Per-worktree iPhone simulators | `Scripts/sim.sh`, `make ios-run`, `make ios-prune-sims` | None. Use the shared simulator. |
| Window capture | `make mac-shot`, `make ios-shot` | `--snapshot` on the Mac only. No iPhone capture. |
| Accessibility dump | `Scripts/ui.swift` prints each element's position | None |
| Scroll benchmark | `make mac-scroll` | None |
| Coverage report | `make coverage` | None |
| Icon generation | `make icon` draws the icon and writes the `.icns` and asset catalog | The icons are committed. The script was not ported. |

## Not compared yet

These could be out of sync. Nobody has looked.

- **Detail pane, Files tab and context menus.** The native `--open-files` capture opened no pull
  request, so there is no native image to compare.
- **Following.** It needs a followed repository.
- **The iPhone app and widget.**
- **A real TestFlight upload, for both apps.** The release path is built, and the Mac package was
  signed and checked locally, but nothing has been uploaded. See [releasing.md](releasing.md).
- **The sandboxed Mac app with a real account.** A demo run works sandboxed. Keychain access and
  live GitHub and Linear calls inside the sandbox have not been tried.
- **Keyboard, scrolling, diffs and reason wording.** These need hands-on use of both apps.
