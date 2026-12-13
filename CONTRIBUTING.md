# Contributing

## Build and test

Run these commands from the repository root. Install web dependencies once per worktree
and again when they change. Install the browsers on first use and after a Playwright
upgrade. On Ubuntu, add `--with-deps` to the browser install command.

```sh
npm --prefix web ci
(cd web && npx playwright install chromium webkit)
```

### While iterating

Pick one [platform profile](web/contracts/platforms.js) that exercises the change.
Match the file, profile and full test title. This builds the UI once and runs one
case in each engine. Check for one pass in Chromium and one in WebKit.

```sh
pattern='iPhone the built app opens the inbox and switches buckets$'
npm --prefix web test -- built-app.spec.js --grep "$pattern"
```

After editing only the test, reuse the same build and pattern.

```sh
npm --prefix web run test:contracts -- built-app.spec.js --grep "$pattern"
```

For Rust work, run `npm --prefix web run build` if `web/dist/` is missing or the UI
has changed. Plain Cargo commands embed that build. `cargo tauri dev` and
`cargo tauri build` run the UI build themselves.

### Before finalizing

For UI changes, run the full suite with one fresh build. Run the Node and Rust
tests before opening a pull request. The Rust tests reuse the UI build.

```sh
npm --prefix web test
node --test 'tests/*.test.mjs'
RUSTFLAGS="-D warnings" cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Verify shared UI behavior on Mac, Windows, Ubuntu, iPhone and Android in both
engines. A shared case should produce ten passes. Use the
[browser contracts](docs/ui.md#testing) for rendering and platform branches.
For behavior that depends on a native API or WebView, run the relevant
[native checks](docs/development.md#desktop-ui-smoke-tests) and report them separately.

CI builds the UI once. Separate Ubuntu jobs run Chromium and WebKit against that build.
The same files go to the macOS Rust tests, including the WKWebView integration test,
and to `cargo check --all-targets` on Windows and Ubuntu. All three deny Rust warnings.
The Node tests run once, independently of the UI build.

[docs/development.md](docs/development.md) has the build commands for each platform.
`docs/signing.md` covers code signing and TestFlight.

Put new logic that can fail without anyone noticing under a test: ranking rules, diff parsing,
response mapping, caches. Trivial code needs none.

## Hunkwork

MergeRight vendors Hunkwork
[`v0.2.0`](https://github.com/afitzgerald/hunkwork/releases/tag/v0.2.0).
The Rust files come from tag commit `e5a26dca671b5e14da80089a85917aa2ff3253e4`.
The web files come from the release tarball, with SHA-256
`dfb312de31971e8e210e5881eeac6dd35d7932913cc45dd1ee37fb35353e4778`.
Normal builds use these copies directly.

To update, run this from the MergeRight root with the desired release tag:

```sh
tag=v0.2.0
asset="afitzgerald-hunkwork-web-${tag#v}.tgz"
scratch=$(mktemp -d)
git clone --depth 1 --branch "$tag" https://github.com/afitzgerald/hunkwork.git "$scratch/hunkwork" &&
  gh release download "$tag" --repo afitzgerald/hunkwork --pattern "$asset" --dir "$scratch" &&
  tar -xzf "$scratch/$asset" -C "$scratch"
```

Verify the checkout revision and tarball checksum against the release before
copying the files:

```sh
git -C "$scratch/hunkwork" rev-parse HEAD
shasum -a 256 "$scratch/$asset"
rsync -a --delete --exclude=LICENSE "$scratch/package/src/" ui/vendor/hunkwork/ &&
  cp "$scratch/package/LICENSE" ui/vendor/hunkwork/LICENSE
rsync -a --delete --exclude=target --exclude=Cargo.lock --exclude=.gitignore --exclude=tests \
  "$scratch/hunkwork/rust/" src-tauri/vendor/hunkwork/
```

Update the exact dependency version in `src-tauri/Cargo.toml` and the release
details above. Refresh the lock file with
`cargo update --manifest-path src-tauri/Cargo.toml -p hunkwork`, then run the
[final checks](#before-finalizing) against the new web and Rust files.

Keep provider fetching and review state in MergeRight. GitHub already returns
per-file patches; raw Git output can use `hunkwork::parse_git_diff` to produce the
same file-change shape.

## Dependencies

[DEPENDENCIES.md](DEPENDENCIES.md) has the update steps and what is held back now, with the reasons.

- **72-hour hold.** No crate, npm package or action newer than 72 hours goes in. `web/.npmrc` sets `min-release-age=3`, so `npm install` skips newer releases itself. Cargo has no such setting. CI runs `Scripts/dependency_age.sh` on every change to `Cargo.lock`, `web/package-lock.json` and the workflows. Run it locally after `cargo update`. An urgent security fix goes through with `MIN_AGE_HOURS=0`, and the pull request says so.
- **Advisories.** `Scripts/audit.sh` runs `cargo audit` and `npm audit`. CI runs it on every change and weekly (`.github/workflows/audit.yml`). Install the tool once with `cargo install cargo-audit --version 0.23.0 --locked`. An advisory you accept for now goes in `.cargo/audit.toml`, with the reason and the date it goes.

## Ranking rules live in `docs/triage.md`

Change that document in the same commit as any change to buckets, tiers, ordering, the merge
blocker or the row and detail layout.

## Screenshots for UI changes

Capture screenshots of visible UI changes by browser engine, not by operating system: Chromium
(WebView2 on Windows, Android) and WebKit (Mac, iPhone, WebKitGTK on Linux), each in light and
dark. Show the affected screen in the state that demonstrates the change. Include the screenshots
when sharing the result for review and in the pull request description.

Take them from a local contract run. Several contracts save one when a `*_SHOT` or `*_SHOTS`
variable names the output, for example `SELECT_SHOTS=/tmp/shots npm --prefix web test`
(`rg -n '_SHOT' web/contracts`). CI never sets these. A simulator, emulator or native-window
capture (`--snapshot`) is an optional extra check for native or device-specific visuals, not a
requirement.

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
  - Choose the label when opening the PR (for example, `gh pr create --label bug`). The
    **Check release note label** check fails if the category is missing or ambiguous, and
    runs again when labels change. Unrelated labels such as `accessibility` are fine alongside it.

## Code and comments

- Comments explain why, not what. Keep them sparing.
- Mark a deliberate shortcut with a plain comment that names its ceiling and the upgrade path.
- Describe the shape of a case in comments, commit messages and docs ("a push dismissed every
  approval and re-requested nobody"). Do not cite the private repository, pull request or ticket
  where you found it. Readers outside that project cannot open the link, and it goes stale.

## Decisions, not oversights

- **No webhooks.** A desktop and phone app has nowhere to receive one. Polling is the design.
- **Cached patches expire after 14 days.** See [docs/usage.md](docs/usage.md#offline-and-size-limits) for the offline limits.
