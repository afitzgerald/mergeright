# Releasing

Run these commands from the repository root on your Mac:

| Command | Result |
| --- | --- |
| `./desktop` | Build the next version from the working tree. Write the notarized Mac ZIP, four Windows and Ubuntu installers, and the Android APK together under `dist/`, and export the signed TestFlight builds there without uploading them. |
| `./desktop publish` | Build all six packages from a temporary checkout of `origin/main`, then publish the Mac release, update Homebrew, and publish the matching Windows and Ubuntu release and the Android release, and upload the iPhone and Mac apps to TestFlight, all at one version and build number. |
| `./desktop publish-windows` | Publish the two Windows installers for the version already live on Homebrew. |
| `./desktop publish-ubuntu` | Publish the two Ubuntu packages for the version already live on Homebrew. |
| `./desktop publish-android` | Publish the Android APK for the version already live on Homebrew. |

The three single-kind commands also complete a release whose Mac publication succeeded
before a later upload failed. Windows and Ubuntu share one release: the first one
published creates it, and the other is added to it. Republishing a kind replaces its files.

Run `./desktop --help` for a reminder. The wrapper selects the sole Developer ID
Application identity in your keychain. If you have several, set `MAC_SIGN_IDENTITY`.
It uses the existing notarization profile and GitHub CLI login. It starts and stops
Colima (2 CPUs, 4 GB, `vz` with Rosetta) when the Ubuntu packages need it. The signing and cross-build toolchain setup is below.

The three releases use `mac-vX.Y.Z`, `desktop-vX.Y.Z` and `android-vX.Y.Z`.
`./desktop publish` also uploads the iPhone and Mac apps to TestFlight, so every platform
ships one version and one build number. `SKIP_TESTFLIGHT=1` or `SKIP_ANDROID=1` leaves that
part out. Only `./desktop publish` takes a new version. `Scripts/release.sh both` (and `ios`,
`macos` or `zip`) ships the newest `mac-v` version again under a new build number, so an
Apple-only release never uses a version the other platforms skip. `MAC_VERSION` overrides it.
`./desktop publish` takes the newest `mac-v` version one patch up. For a minor or major release,
set `version` in `src-tauri/tauri.conf.json` (for example to `0.2.0`) in the pull request that
warrants it: a version there that is newer than every tag ships as written.

Every release of a version carries the same notes: GitHub's generated notes since the previous
version's `mac-v` tag. What's New shows them, then one section for each older version.

## Configure Sign in with GitHub

Register a GitHub OAuth App for MergeRight or use the existing MergeRight registration.
Enable **Device Flow** in the OAuth App settings. Set its public **Client ID** as
`MERGERIGHT_GITHUB_CLIENT_ID` in your local build environment (for example, `.envrc`) and
as a repository Actions variable for the manual Release workflow. The local and Actions
builds embed the same setting so installed apps can use it without a shell environment.
No client secret, PAT, or GitHub Actions token belongs in this variable.

Without a configured ID, a build explains why **Sign in with GitHub** is unavailable and
still offers **Use a personal access token**. Installing a build does not register an OAuth App.

## What a release does

`Scripts/release.sh [both|macos|ios|zip|desktop|windows-ubuntu|windows|ubuntu|android]` runs from the repository root. The manual Release workflow uses the same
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
     export, which uploads to TestFlight. When shipping both Apple platforms, the iPhone
     archive and export run while the Mac export is in progress. The script prints the
     directory with the completed archives and export options for upload retries.
   - Direct download (`zip`): the unsandboxed Mac app, signed and zipped into the GitHub
     release. Not part of `both`.
   - Homebrew (`brew`): signs and notarizes the Mac app for the tap.
   - Windows and Ubuntu (`windows-ubuntu`, or `windows` or `ubuntu` alone): builds the
     installers locally and publishes them with GitHub-generated notes.
   - Android (`android`): builds the signed 64-bit ARM APK and publishes it on its own release.
6. **Creates the GitHub release** after every selected build succeeds. A failed run leaves no release
   behind, so the next run's generated notes still cover the same pull requests.

`WhatsNew.md` at the repository root is a placeholder, so local builds have a file to bundle and
show no What's New sheet. The script swaps the real notes in for the builds and restores the
placeholder on exit.

## Running it

From a laptop, on a clean `origin/main`:

```sh
git switch --detach origin/main
Scripts/release.sh            # iOS and Mac to TestFlight, and the release
RELEASE=0 Scripts/release.sh ios   # one platform, no release
Scripts/release.sh zip                                    # the direct-download Mac app
```

The team comes from the Apple Development certificate in your keychain. Set
`DEVELOPMENT_TEAM` to use another team.

TestFlight requires an App Store Connect team API key with the Admin role. Set
`ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` as shown in `.envrc.example`.
The release script checks App Store Connect access before it builds or signs a package.

To check the signing without publishing a build, set `EXPORT_DESTINATION=export`. The signed
package or ipa then lands in a folder instead of going to App Store Connect:

```sh
RELEASE=0 EXPORT_DESTINATION=export Scripts/release.sh macos
```

Or start **Actions, Release, Run workflow**, or `gh workflow run release.yml`. The workflow needs
the repository variable `DEVELOPMENT_TEAM`, and for iOS the five secrets listed in
[signing.md](signing.md). A run from a branch other than `main` never creates a release.

The `zip` build is signed with `MAC_SIGN_IDENTITY` (a Developer ID Application identity) when
set, and ad hoc otherwise. The script does not notarize it. See [signing.md](signing.md) for the
`notarytool` steps.

## Publish to the Homebrew tap

`./desktop publish` publishes the Homebrew build with the rest. It needs `MAC_SIGN_IDENTITY`
(the wrapper finds the only Developer ID Application identity in your keychain) and the
`mergeright-notary` keychain profile described in [signing.md](signing.md).

Each release ships the version in `src-tauri/tauri.conf.json` when it is newer than every
published `mac-vX.Y.Z` tag. Otherwise it takes the highest tag one patch up. Every package, the
cask, and the GitHub releases use that version. The numeric build number still identifies the bundled What's New notes.

The script staples and validates the app before creating the final ZIP. It publishes that
ZIP to the GitHub release, then writes `Casks/mergeright.rb` on `main` through the GitHub
contents API, with the asset's download URL and GitHub's SHA-256. The repository doubles as the
tap:

```sh
brew tap afitzgerald/mergeright https://github.com/afitzgerald/mergeright
brew install --cask afitzgerald/mergeright/mergeright
```

The repository was named `mergeright-tauri` until December 2026. GitHub redirects the old
address, so a tap or link made before then keeps working. Never create a repository with the old
name: that ends the redirect.

The write is a compare-and-swap on the file's blob, and it refuses to replace a newer version. The publishing identity needs Contents write access and permission
to update that file on `main`.

If the release succeeded but the cask write failed, run `Scripts/publish-cask.sh X.Y.Z` from
this checkout with an authorized GitHub CLI login. Use the version from tag `mac-vX.Y.Z`. The
command can be retried. TestFlight-only and direct-download releases leave the cask at its last
build.

## Publish the Windows and Ubuntu installers

Run the release from your Mac. Install the Tauri CLI and the Windows cross-build
toolchain once:

```sh
brew install llvm lld cmake makensis osslsigncode
cargo install tauri-cli --version '^2' --locked
cargo install cargo-xwin --version '=0.24.1' --locked
rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc
```

Start a local Docker engine with Buildx support for `linux/amd64` and `linux/arm64`.
On Apple Silicon, turn on Rosetta for the amd64 build (Colima: `rosetta: true` with
`vmType: vz` in `~/.colima/default/colima.yaml`). Under QEMU the build is slow and crashes:
esbuild segfaults (exit 139) or rustc is killed while compiling `gtk`.
The first build downloads the Ubuntu toolchains. Later releases reuse Docker and Cargo caches.

```sh
RELEASE=0 Scripts/release.sh windows-ubuntu   # Build and inspect without publishing
Scripts/release.sh windows-ubuntu             # Build and publish from clean origin/main
```

The command cross-builds and signs the Windows installers and builds and checks each
Debian package inside Ubuntu 24.04. All four installers use the version in the published Homebrew cask and build
from its `mac-vX.Y.Z` commit. Publish the Mac release first. The separate
`desktop-vX.Y.Z` release then points to the same commit. Rebuilding before the
next Mac release keeps the same version. The command
prints the output directory under `dist/`. Publishing uses your local GitHub CLI login
and starts only after all four builds succeed.

### Check the locally built installers

Before publishing, install the packages from `RELEASE=0 Scripts/release.sh windows-ubuntu` on a
Windows and an Ubuntu test machine and run `tests/desktop-smoke.py` against each.
[Desktop UI smoke tests](development.md#desktop-ui-smoke-tests) has the commands, including the
Ubuntu suite in Docker and the Windows suite over SSH.

### Windows test signing

Local releases look for the test identity and Tauri signing config in
`~/.local/share/mergeright/windows-test-signing/`. Keep `key.pem`, `cert.pem`,
`sign`, and `tauri.json` together outside the checkout. The signing config
must point to the local signing helper. Windows builds fail if signing is
unavailable.

On GitHub, set the `WINDOWS_TEST_SIGNING` Actions secret to a JSON object
with `pfx` (the base64-encoded, password-protected PKCS#12 containing the
same certificate and private key) and `password`. The Windows runners use
it to sign and verify both the installer and the installed executable.

The Windows release assets include `MergeRight.cer`. On each Windows test
machine, open the certificate and select **Install Certificate**, then
**Current User**. Choose **Place all certificates in the following store**
and select **Trusted Root Certification Authorities**. The test identity
is self-signed and trust must be configured on each test machine.

**Manual GitHub fallback.** Select **Actions → Release → Run workflow → windows-ubuntu**
to use native Windows and Ubuntu runners. Each runner installs its package and checks the
executable. On `main`, leave **release** checked to publish. A branch run or an unchecked
**release** leaves the installers in the workflow's Artifacts section. Pushes and tags
do not start a release.

## Publish the Android APK

Install Android Studio, then the SDK, an NDK and the Android Rust targets once:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

The release script finds Android Studio's JDK and the newest NDK under
`~/Library/Android/sdk`. Set `JAVA_HOME`, `ANDROID_HOME` or `NDK_HOME` to override them.

**The release keystore.** Every update must be signed with the same key, or Android refuses
to install it over the previous version. Create the key once, keep it outside the
repository, and back up the file and its password together. Losing either means users
must uninstall and reinstall.

```sh
keytool=("/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool")
"${keytool[@]}" -genkeypair -storetype PKCS12 -keystore ~/.private_keys/mergeright-android.p12 \
  -alias mergeright -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=MergeRight"
security add-generic-password -a "$USER" -s mergeright-android-keystore -w   # prompts for it
```

The script uses `~/.private_keys/mergeright-android.p12` when it exists, or
`ANDROID_KEYSTORE_PATH` (see `.envrc.example`). It reads the password from
`ANDROID_KEYSTORE_PASSWORD` or the `mergeright-android-keystore` keychain item, and
`ANDROID_KEY_ALIAS` defaults to `mergeright`. `./desktop` builds an unsigned APK, with a
warning, when no keystore is set. Publishing refuses to.

```sh
RELEASE=0 Scripts/release.sh android   # Build and inspect without publishing
./desktop publish-android              # Build and publish from clean origin/main
```

Like the Windows and Ubuntu installers, the APK uses the Homebrew version and builds from its
`mac-vX.Y.Z` commit, so the first Android release needs a Mac release that includes the
Android project. Android's version code comes from the version: 0.1.4 becomes 1004. The APK
holds only 64-bit ARM code, which covers current phones. Install it by opening the file on
the phone, which asks once to allow installs from that app, or with `adb install`.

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

## Seeing who visits and downloads

`Scripts/traffic.sh` prints the repository's views, referrers and clones for the last 14 days,
and the download count of every release asset. GitHub keeps traffic for 14 days only, so run it
every week or two if you want a record.

## Not done here

- **Notarization and a dmg for the `zip` build.** See [signing.md](signing.md).
- **An upload to App Store Connect.** The Mac package was built and exported locally with
  `EXPORT_DESTINATION=export`, and its signature, entitlements and profile were checked. The
  iPhone app was archived locally, but its export was not run. Nothing was uploaded, so Apple's
  own validation has not run. The first real upload may report App Store Connect requirements this repository has not
  met, such as screenshots or a privacy policy on the record.
