# Releasing

Run these commands from the repository root on your Mac:

| Command | Result |
| --- | --- |
| `./desktop` | Build the next version from the working tree. Write the notarized Mac ZIP and four Windows and Ubuntu installers together under `dist/`. |
| `./desktop publish` | Build all five packages from a temporary checkout of `origin/main`, then publish the Mac release, update Homebrew, and publish the matching Windows and Ubuntu release. |
| `./desktop publish-installers` | Publish Windows and Ubuntu for the version already live on Homebrew. This also completes a release if the Mac publication succeeded before the Windows and Ubuntu upload failed. |

Run `./desktop --help` for a reminder. The wrapper selects the sole Developer ID
Application identity in your keychain. If you have several, set `MAC_SIGN_IDENTITY`.
It uses the existing notarization profile and GitHub CLI login. It starts and stops
Colima when needed. The signing and cross-build toolchain setup is below.

The two private releases use `mac-vX.Y.Z` and `desktop-vX.Y.Z`. TestFlight remains a
separate command, `Scripts/release.sh both`.

## What a release does

`Scripts/release.sh [both|macos|ios|zip|brew|windows-ubuntu]` runs from the repository root. The manual Release workflow uses the same
installer names, versions, and publishing commands.

1. **Checks the tree.** On a laptop it must be a clean `origin/main`.
2. **Checks dependency age.** Nothing under 72 hours old ships (`Scripts/dependency_age.sh`).
3. **Picks the build number.** Minutes since an arbitrary epoch. It becomes the tag `build-<N>`
   and the apps' `CFBundleVersion`. What's New keys on that number, so the two must agree.
4. **Writes the Apple release notes** (`Scripts/release_notes.sh`). GitHub generates notes for the new tag,
   grouped by `.github/release.yml`. The script adds the last nine releases' notes, each under
   `# build-N 0.1.3`, newest first. Every build type ships the same version. A user who skips a few updates then sees all of them.
5. **Builds the selected apps.**
   - Mac (`macos`): `cargo tauri build`, then sets `CFBundleVersion` and verifies the notes are
     in `Contents/Resources/WhatsNew.md`. It signs the app ad hoc with the sandbox entitlements
     in `src-tauri/macos-appstore.entitlements`, assembles an `.xcarchive` around it by hand,
     and exports that with `ExportOptions-testflight.plist`. Export re-signs the app with the
     team's distribution certificate, embeds the Mac App Store profile, wraps it in a package
     signed with the Mac installer certificate, and uploads it to TestFlight.
   - iPhone (`ios`): `xcodebuild archive` with `CURRENT_PROJECT_VERSION=<N>`, then the same
     export, which uploads to TestFlight.
   - Direct download (`zip`): the unsandboxed Mac app, signed and zipped into the GitHub
     release. Not part of `both`.
   - Homebrew (`brew`): signs and notarizes the Mac app for the private tap.
   - Windows and Ubuntu (`windows-ubuntu`): builds four installers locally and publishes
     them together with GitHub-generated notes.
6. **Creates the GitHub release** after every selected build succeeds. A failed run leaves no release
   behind, so the next run's generated notes still cover the same pull requests.

`WhatsNew.md` at the repository root is a placeholder, so local builds have a file to bundle and
show no What's New sheet. The script swaps the real notes in for the builds and restores the
placeholder on exit.

## Running it

From a laptop, on a clean `origin/main`:

```sh
git switch --detach origin/main
DEVELOPMENT_TEAM=YOURTEAMID Scripts/release.sh            # iOS and Mac to TestFlight, and the release
RELEASE=0 DEVELOPMENT_TEAM=YOURTEAMID Scripts/release.sh ios   # one platform, no release
Scripts/release.sh zip                                    # the direct-download Mac app
```

To check the signing without publishing a build, set `EXPORT_DESTINATION=export`. The signed
package or ipa then lands in a folder instead of going to App Store Connect:

```sh
RELEASE=0 EXPORT_DESTINATION=export DEVELOPMENT_TEAM=YOURTEAMID Scripts/release.sh macos
```

Or start **Actions, Release, Run workflow**, or `gh workflow run release.yml`. The workflow needs
the repository variable `DEVELOPMENT_TEAM`, and for iOS the five secrets listed in
[signing.md](signing.md). A run from a branch other than `main` never creates a release.

The `zip` build is signed with `MAC_SIGN_IDENTITY` (a Developer ID Application identity) when
set, and ad hoc otherwise. The script does not notarize it. See [signing.md](signing.md) for the
`notarytool` steps.

## Publish to the private Homebrew tap

On your Mac, set `MAC_SIGN_IDENTITY`, configure the `mergeright-notary` keychain profile
as described in [signing.md](signing.md), and run `Scripts/release.sh brew` on a clean
`origin/main`. Set `RELEASE=0` to exercise signing and notarization without publishing.

For the optional manual Actions build, select **brew** on `main` and leave **release**
checked. Use an Apple Silicon runner with the macOS 27 SDK and these repository settings:

| Setting | Value |
| --- | --- |
| Variable `MAC_SIGN_IDENTITY` | Full Developer ID Application identity from `security find-identity -v -p codesigning` |
| Secrets `DEVELOPER_ID_P12`, `DEVELOPER_ID_PASSWORD` | Base64-encoded Developer ID Application certificate and private key exported as PKCS#12, and its password |
| Secrets `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID` | Base64-encoded App Store Connect team API key and its key and issuer IDs for notarization |

Each Homebrew release increments the patch component of the higher of the configured app
version and the highest published `mac-vX.Y.Z` tag. The app, ZIP, cask, and GitHub release
use that version. The numeric build number still identifies the bundled What's New notes.

The script staples and validates the app before creating the final ZIP. It publishes that
ZIP to the private GitHub release, then writes `Casks/mergeright.rb` on `main` using the
uploaded asset ID and GitHub's SHA-256. The repository doubles as the tap. Installers need
repository read access. The publishing identity needs Contents write access and permission
to update that file on `main`.

If the release succeeded but the cask write failed, run `Scripts/publish-cask.sh X.Y.Z` from
this checkout with an authorized GitHub CLI login. Use the version from tag `mac-vX.Y.Z`. The
command can be retried. TestFlight and direct-download releases leave the cask at its last
Homebrew build.

## Publish the Windows and Ubuntu installers

Run the release from your Mac. Install the Tauri CLI and the Windows cross-build
toolchain once:

```sh
brew install llvm lld cmake makensis
cargo install tauri-cli --version '^2' --locked
cargo install cargo-xwin --version '=0.24.1' --locked
rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc
```

Start a local Docker engine with Buildx support for `linux/amd64` and `linux/arm64`.
On Apple Silicon, an engine with Rosetta support speeds up the amd64 build.
The first build downloads the Ubuntu toolchains. Later releases reuse Docker and Cargo caches.

```sh
RELEASE=0 Scripts/release.sh windows-ubuntu   # Build and inspect without publishing
Scripts/release.sh windows-ubuntu             # Build and publish from clean origin/main
```

The command cross-builds the unsigned Windows installers and builds and checks each
Debian package inside Ubuntu 24.04. All four installers use the version in the published Homebrew cask and build
from its `mac-vX.Y.Z` commit. Publish the Mac release first. The separate
`desktop-vX.Y.Z` release then points to the same commit. Rebuilding before the
next Mac release keeps the same version. The command
prints the output directory under `dist/`. Publishing uses your local GitHub CLI login
and starts only after all four builds succeed.

**Manual GitHub fallback.** Select **Actions → Release → Run workflow → windows-ubuntu**
to use native Windows and Ubuntu runners. Each runner installs its package and checks the
executable. On `main`, leave **release** checked to publish. A branch run or an unchecked
**release** leaves the installers in the workflow's Artifacts section. Pushes and tags
do not start a release.

## The Mac TestFlight build is sandboxed

App Store distribution requires the sandbox, so the TestFlight Mac build gets its own container
and Keychain scope. It starts signed out, with no cached inbox and no preferences, and never
shares them with an unsandboxed build beside it. That is the sandbox working, not a bug, but it
looks like one the first time. The sandbox needs only network access. The app starts no
subprocess and has no open or save panel.

## Writing notes that read well

Each pull request's title is its line in the notes, and its label picks the heading. Titles are
final at merge. [CONTRIBUTING.md](../CONTRIBUTING.md) has the rules.

The notes parser (`src-tauri/src/whats_new.rs`) accepts GitHub's generated format:
`# build-N 0.1.3` for each release (shown as Version 0.1.3; older headings without a version show
as Build N), `###` headings for the sections, and bullets. It removes the trailing
`by @author in <url>` credit and shows no release that is newer than the running build.

## Checking a build

- **Mac:** `ls MergeRight.app/Contents/Resources` must list `WhatsNew.md`, and
  `/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' MergeRight.app/Contents/Info.plist` must
  match the tag's number. With a release, the file's first heading is `# build-<N>`. For the
  TestFlight package, run `pkgutil --expand-full MergeRight.pkg out` and check the app inside.
  It must carry `com.apple.security.app-sandbox`, `com.apple.application-identifier` and
  `com.apple.developer.team-identifier` (`codesign -d --entitlements - <app>`), and an
  `embedded.provisionprofile`. `pkgutil --check-signature` must show the installer certificate.
- **iPhone:** the same two checks on `Products/Applications/MergeRight.app` inside the
  `.xcarchive`, and on `PlugIns/MergeRightWidget.appex/Info.plist`.
- **Seeing the sheet:** launch a build whose `CFBundleVersion` is at or above a release in the
  file. The sheet opens once per build. Help, What's New opens it again. With `--demo
  --snapshot out.png` it draws into the capture.

## Not done here

- **Notarization and a dmg for the `zip` build.** See [signing.md](signing.md).
- **An upload to App Store Connect.** The Mac package was built and exported locally with
  `EXPORT_DESTINATION=export`, and its signature, entitlements and profile were checked. The
  iPhone app was archived locally, but its export was not run. Nothing was uploaded, so Apple's
  own validation has not run. The first real upload may report App Store Connect requirements this repository has not
  met, such as screenshots or a privacy policy on the record.
- **A first run of the workflow on GitHub.**
