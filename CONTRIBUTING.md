# Contributing

## Build and test

```sh
cargo test --manifest-path src-tauri/Cargo.toml   # Rust engine
node --test 'tests/*.test.mjs'                    # shared UI logic
```

Run both before you open a pull request. `ui/` is plain JavaScript with no bundler, so there
is no install step. The README has the macOS and iOS build commands. `docs/signing.md` covers
code signing and TestFlight.

Put new logic that can fail without anyone noticing under a test: ranking rules, diff parsing,
response mapping, caches. Trivial code needs none.

## Ranking rules live in `docs/triage.md`

Change that document in the same commit as any change to buckets, tiers, ordering, the merge
blocker or the row and detail layout.

## Screenshots for UI changes

Capture a screenshot of each affected platform for visible UI changes. Show the affected screen
in the state that demonstrates the change. Include the screenshots when sharing the result for
review and in the pull request description.

## Pull request titles are release notes

Releases use GitHub's generated notes, and the app shows them as What's New
([docs/releasing.md](docs/releasing.md)). Each pull request's title is its line, and its label
picks the heading (`.github/release.yml`). Titles are final at merge. Retitling afterwards does
not change a published release.

- **Title.** Say what a user can now do, or no longer suffers, as an imperative sentence:
  "Let sidebar filters stack". No `feat:` or `fix:` prefix, no file or type names, no ticket
  numbers, no trailing period. Say which platform it affects when it is not both.
- **Label, exactly one.**
  - `enhancement` goes under **New**.
  - `bug` goes under **Fixed**.
  - `internal` is for anything a user cannot notice, such as CI or refactors. It is left out.
  - `documentation` is for docs. It is left out.
  - An unlabelled pull request ships under **Other changes**. That is a sign a label was missed.

## Code and comments

- Comments explain why, not what. Keep them sparing.
- Mark a deliberate shortcut with a plain comment that names its ceiling and the upgrade path.
- Describe the shape of a case in comments, commit messages and docs ("a push dismissed every
  approval and re-requested nobody"). Do not cite the private repository, pull request or ticket
  where you found it. Readers outside that project cannot open the link, and it goes stale.

## Decisions, not oversights

- **No webhooks.** A desktop and phone app has nowhere to receive one. Polling is the design.
- **Cached patches expire after 14 days.** See the README for the offline limits.
