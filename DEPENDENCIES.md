# Dependencies

How MergeRight takes dependency updates, and what is held back right now and why.

## The 72-hour hold

No crate, npm package or GitHub Action goes in until its release is at least 72 hours old.

**Why:** a compromised or broken release is usually caught and yanked within a day or two. Waiting that long costs nothing for an update you chose to make, and it keeps a poisoned release out of the build and the signed packages.

**How it is enforced:**

| Ecosystem | At install time | In CI |
| --- | --- | --- |
| npm (`web/`) | `web/.npmrc` sets `min-release-age=3`, so `npm install` resolves only releases at least 3 days old | `Scripts/dependency_age.sh` dates every package that `web/package-lock.json` adds or changes |
| Cargo (`src-tauri/`) | No Cargo setting exists. Run the script after `cargo update` | `Scripts/dependency_age.sh` dates every crate that `src-tauri/Cargo.lock` adds or changes |
| GitHub Actions | Pin to a commit SHA with the version as a comment (`uses: actions/checkout@<sha> # v7.0.1`) | The same script dates the commit, its tag and its GitHub release. A moving tag such as `@v7` fails |

Releases from your own repositories (`afitzgerald/*`, such as glass-controls and Hunkwork) are exempt. The hold guards against someone else's release going bad, and your own release is often the reason for the bump.

An urgent security fix that cannot wait goes through with `MIN_AGE_HOURS=0 Scripts/dependency_age.sh`. Say so in the pull request.

## Advisories

`Scripts/audit.sh` runs `cargo audit` (RustSec) against `src-tauri/Cargo.lock` and `npm audit` against `web/package-lock.json`. A vulnerability fails it. An unmaintained or unsound crate prints a warning and passes. CI runs it on every pull request, on every push to `main` and weekly (`.github/workflows/audit.yml`), because a new advisory can land on a lock file that has not changed.

Install the tool once:

```sh
cargo install cargo-audit --version 0.23.0 --locked
```

An advisory you accept for now goes in `.cargo/audit.toml` as an `ignore` entry, with a comment saying why and when it comes out. Remove the entry when the fix lands.

## Updating

### npm (`web/`)

```sh
npm --prefix web install --save-exact <package>@<version>   # .npmrc refuses releases under 3 days old
Scripts/dependency_age.sh
node --test 'tests/*.test.mjs' && CONTRACT_PORT=4250 npm --prefix web test
```

Versions are exact (`--save-exact`), so a lock refresh never moves a package by itself.

### Cargo (`src-tauri/`)

```sh
(cd src-tauri && cargo update -p <crate>)          # or --precise <version>
Scripts/dependency_age.sh                         # fails if anything new is under 72 hours old
RUSTFLAGS="-D warnings" cargo test --locked --manifest-path src-tauri/Cargo.toml
```

If the age check fails, pin the crate back with `cargo update -p <crate> --precise <older version>` and try again once the release is old enough. CI denies warnings, so a deprecation in an update has to be fixed in the same change.

Then build the app and run the desktop smoke suite (see [docs/development.md](docs/development.md#desktop-ui-smoke-tests)).

### Your own packages

- **glass-controls** (shared Vue controls and chrome tokens): a git tag dependency, `github:afitzgerald/glass-controls#vX.Y.Z` in `web/package.json`. Tag a release in that repository, change the tag here, and run `npm --prefix web install`.
- **Hunkwork** (diff engine): vendored. See [CONTRIBUTING.md › Hunkwork](CONTRIBUTING.md#hunkwork) for the checksum-checked update steps.

### Tooling pinned outside the lock files

- `Scripts/ubuntu.Dockerfile`: `rust:1.99-bookworm`.
- `Scripts/ubuntu.Dockerfile` and `Scripts/desktop-installers.sh`: `@tauri-apps/cli@2.12.1`. Update both pins and the [local install command](docs/releasing.md#build-on-a-fresh-mac) with the `tauri` crate.
- `.github/workflows/audit.yml`: `cargo-audit` 0.23.0.

## Held back now

| What | Waiting for | Why |
| --- | --- | --- |
| Tauri 2.13 | A stable `tauri-plugin-wdio-webdriver` 2.0 | Every 1.5.x release of the smoke-test WebDriver plugin pins GTK 0.18, and 2.13 needs GTK 0.19. Only the pre-release `2.0.0-next.1` supports 2.13. The upgrade then also needs `gtk` 0.19 and `libsecret` 0.5 on Linux, the tray's `icon_as_template` moved to the `_templated` API (CI denies the deprecation), `TrayIconBuilder::autosave_name`, and `@tauri-apps/cli` 2.13 for Docker and the native release runners. Check the installed Ubuntu package with the [desktop smoke test](docs/development.md#desktop-ui-smoke-tests) |
| `glib` 0.18 (unsound, RUSTSEC-2024-0429) | Tauri 2.13 | It comes with GTK 0.18, so it moves with the Tauri upgrade. Linux only |
| `zbus` 5 (RUSTSEC-2026-0724) | Tauri plugins to adopt patched `zbus` 6 | The single-instance and opener plugins require `zbus` 5. A malicious local D-Bus peer can disconnect the app. The accepted audit exception comes out when the plugins can use a patched release; review it by 2027-01-27 |
| Playwright 1.66 | A fix for mention popup positioning in its WebKit browser | The desktop mention popup falls below the review editor in WebKit 1.66; the same contract passes with 1.65.2 |
| `chrono` (unmaintained, RUSTSEC-2026-0543) | A decision to move to `time` or `jiff` | MergeRight uses it directly in 14 places. There is no known vulnerability, so `cargo audit` warns and passes |
| `proc-macro-error`, `zbus_names`, `zvariant` (unmaintained) | Upstream | They are transitive, through the GTK 0.18 macros and the Linux secret-service stack. They go away with upstream updates |
| The Android `TauriActivity` workaround in `Scripts/android.sh` | A Tauri release with [tauri#16763](https://github.com/tauri-apps/tauri/pull/16763) ([issue #16762](https://github.com/tauri-apps/tauri/issues/16762)) | Tauri's build script doesn't declare the `WRY_ANDROID_*` and `TAURI_ANDROID_PROJECT_PATH` variables it reads. So a build sharing a target directory, or kache replaying a run from another checkout, never writes `TauriActivity.kt`. Once a release with the fix is in `Cargo.lock`, delete the `TauriActivity.kt` check from `Scripts/android.sh` and the matching note in the Android steps of [docs/development.md](docs/development.md#desktop-ui-smoke-tests), and build the release APK in a fresh checkout to confirm |

Mermaid is the npm "tiny" build (`@mermaid-js/tiny`), which the build copies to `vendor/mermaid.min.js`. It leaves out mindmap and architecture diagrams and KaTeX. Switch to the full `mermaid` package if those are needed.
