# Releasing

Run these commands from the repository root on your Mac:

| Command | Result |
| --- | --- |
| `./desktop` | Build the next version from the working tree. Write the notarized Mac ZIP, four Windows and Ubuntu installers, and the Android APK together under `dist/`, and export the signed TestFlight builds locally without uploading them. |
| `./desktop publish` | Build the selected packages from a temporary checkout of `origin/main`, upload to TestFlight, publish the Mac release and Homebrew cask, then publish the installers and APK at the same version and build number. |
| `./desktop publish-windows` | Publish the two Windows installers for the version already live on Homebrew. |
| `./desktop publish-ubuntu` | Publish the two Ubuntu packages for the version already live on Homebrew. |
| `./desktop publish-android` | Publish the Android APK for the version already live on Homebrew. |

The three single-kind commands also complete a release whose Mac publication succeeded
before a later upload failed. Windows and Ubuntu share one release: the first one
published creates it, and the other is added to it. Republishing replaces only missing or changed files.

If a step fails after the Mac release goes live, the script prints the remaining commands
in order. After the Mac release and cask succeed, you can reuse the original package
directory printed by `./desktop publish`. For example, run `./desktop publish-ubuntu "$package_dir"`.
The same option works for Windows and Android. Use only your own trusted output directory.
The script checks `release.json` against the repository, live version, tagged commit, build
number and published Mac ZIP digest. It checks each selected file's SHA-256 before upload.
Missing or changed packages stop the retry. GitHub keeps files that already have the
right SHA-256. An interrupted draft can finish if its tag, commit and title match and
it contains only files selected for this upload. Review other drafts on GitHub.
Omit the directory to rebuild from the tag.
A rebuild uses the published Mac build number and notes, including on the native Actions
runners. The tag itself only contains placeholder notes.

Run `./desktop --help` for a reminder. The wrapper selects the sole Developer ID
Application identity in your keychain. If you have several, set `MAC_SIGN_IDENTITY`.
It uses the App Store Connect key or the existing notarization profile and GitHub CLI login.

The three releases use `mac-vX.Y.Z`, `desktop-vX.Y.Z` and `android-vX.Y.Z`.
`./desktop publish` also uploads the iPhone and Mac apps to TestFlight, so every platform
ships one version and one build number. `SKIP_INSTALLERS=1`, `SKIP_TESTFLIGHT=1` or `SKIP_ANDROID=1` leaves that
part out. Only `./desktop publish` takes a new version. `Scripts/release.sh both` (and `ios`,
`macos` or `zip`) ships the newest `mac-v` version again under a new build number, so an
Apple-only release never uses a version the other platforms skip. `MAC_VERSION` overrides it.
`./desktop publish` takes the newest `mac-v` version one patch up. For a minor or major release,
set `version` in `src-tauri/tauri.conf.json` (for example to `0.2.0`) in the pull request that
warrants it: a version there that is newer than every tag ships as written.

What's New includes GitHub's generated notes since the previous version's `mac-v` tag.
It prefers the Mac release for each older version, since the installer and Android
releases on the same commit can have empty notes.

## Build on a fresh Mac

Use an Apple Silicon Mac with Xcode, the iOS SDK, Rust and the `aarch64-apple-ios`
target, Node.js and npm, Git, GitHub CLI, Python 3, Ruby, jq, ripgrep and rsync.
Bash 3.2 works. Install the [installer toolchains](#publish-the-windows-and-ubuntu-installers)
and [Android tools](#publish-the-android-apk) for the platforms you select.
Run `gh auth login` and set the signing variables from `.envrc.example` in your shell.
`./desktop` resolves relative key paths from the repository root before switching
checkouts. It does not load `.envrc` itself.
A stock Cargo installation works with an empty cache. No agent tools are required.
Install the Tauri CLI with `cargo install tauri-cli --version '=2.12.1' --locked`.
The native release workflow builds the UI once from the Mac tag, then sends it and
the release notes to all four installer runners. Each runner installs the prebuilt
CLI with npm in its temporary directory. To use a standalone CLI locally, set `TAURI_CLI` to
its command name or path. Android uses `cargo tauri`.

For an offline test with no Apple account, signing keys, Rust toolchain or Docker engine,
run `python3 tests/test_release.py`. It uses a local Git repository and substitutes test
commands for the build and publishing tools. It needs Bash, Git, Python 3, Ruby, jq,
ripgrep and rsync.

## Build order, logs and caches

`./desktop` builds the UI once after preparing the version and notes. Windows and
Ubuntu start in separate source trees while the Mac app builds. Each installer pair
builds one architecture at a time. Developer ID and TestFlight sign separate copies of
the same Mac app. Mac notarization can run while Android and the Apple archives build.
The two TestFlight exports start together after all selected packages and archives pass.
GitHub publication waits for both exports to succeed. If either fails, the other finishes
and records its result. A local `./desktop build` always exports to
disk, even if `EXPORT_DESTINATION` is set to `upload`.

The terminal shows each stage's elapsed time and log path. Redirecting the command
to a file also records live tool output from all stages. Look in `dist/<package>/logs/`
for build details. Each row of `logs/stages.tsv` gives a stage, seconds from the start of the
release script, duration in seconds, and exit code. Overlapping durations do not add up
to the total time. The TestFlight line gives the separate archive and export directory.
Use `RELEASE_SERIAL=1 ./desktop build` to run one job at a time on a smaller machine.
Set `CARGO_BUILD_JOBS` to limit each Cargo invocation. By default the two concurrent
host builds each use half the logical CPUs.

Linked worktrees share a publish cache under `~/Library/Caches/mergeright/release-<id>/target`.
The ID comes from the common Git directory. `XDG_CACHE_HOME` changes the cache root and
`CARGO_TARGET_DIR` overrides the target path. Windows has its own `windows/` subdirectory.
A lock prevents two `./desktop` runs on the same clone from racing. New releases
reuse compiled dependencies and build the selected source revision.

Docker Desktop or another working Buildx engine is sufficient. `DOCKER_HOST`,
`DOCKER_CONTEXT` and `BUILDX_BUILDER` work as usual. If Docker is unavailable in the
default context and Colima is installed, `./desktop` tries the default Colima VM.
On that context, unless a host or builder was supplied, it creates or reuses
`mergeright-release-<id>`. It stops this builder on exit and keeps its cache.
It only stops a VM it started when no containers are running. To reclaim the
builder's disk space, find its name with `docker buildx ls` and use
`docker buildx rm <builder-name>` while idle. The next Ubuntu build will be cold.
For its managed Colima builder, the wrapper checks that Rosetta is enabled,
disables BuildKit's bundled x64 QEMU inside that builder and verifies the x64
Rust compiler before starting the release. If an existing Colima VM lacks
Rosetta, enable it before retrying. A caller-selected builder is left unchanged.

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

1. **Checks the tree.** Publishing from a laptop requires a clean `origin/main`.
   The `./desktop publish` commands create that checkout automatically.
2. **Checks dependency age.** `Scripts/dependency_age.sh` checks changed dependencies and
   each distinct action pin once. The default minimum age is 72 hours.
3. **Picks the build number.** Minutes since an arbitrary epoch. It becomes the tag `build-<N>`
   and the apps' `CFBundleVersion`. What's New keys on that number, so the two must agree.
4. **Writes the release notes** (`Scripts/release_notes.sh`). GitHub generates notes for the new tag,
   grouped by `.github/release.yml`. The script adds the previous nine versions' notes, each under
   `# build-N 0.1.3`, newest first. Every build type ships the same version. A user who skips a few updates then sees all of them.
5. **Builds the selected apps.**
   - Mac (`macos`): `cargo tauri build`, then sets `CFBundleVersion` and verifies the notes are
     in `Contents/Resources/WhatsNew.md`. It signs the app ad hoc with the sandbox entitlements
     in `src-tauri/macos-appstore.entitlements`, assembles an `.xcarchive` around it by hand,
     and exports that with `ExportOptions-testflight.plist`. Export re-signs the app with the
     team's distribution certificate, embeds the Mac App Store profile, wraps it in a package
     signed with the Mac installer certificate, and uploads it to TestFlight.
   - iPhone (`ios`): `xcodebuild archive` with `CURRENT_PROJECT_VERSION=<N>`, then the same
     export, which uploads to TestFlight. The script prints the directory with the
     completed archives and export options for upload retries.
   - Direct download (`zip`): the unsandboxed Mac app, signed and zipped into the GitHub
     release. Not part of `both`.
   - Homebrew (`desktop`): signs and notarizes the Mac app for the tap.
   - Windows and Ubuntu (`windows-ubuntu`, or `windows` or `ubuntu` alone): builds the
     installers locally and publishes them with GitHub-generated notes.
   - Android (`android`): builds the signed 64-bit ARM APK and publishes it on its own release.
6. **Publishes to GitHub** after every selected build and export succeeds. If a later publication
   fails, use the cask retry or the single-platform commands for that version.

`WhatsNew.md` at the repository root is a placeholder, so local builds have a file to bundle and
show no What's New sheet. The script swaps the real notes in for the builds and restores the
placeholder on exit.

## Running it

A local `RELEASE=0` build without an `origin` remote uses the working tree at the
configured version. It skips the tag lookup, dependency age check and release notes.

From a laptop, on a clean `origin/main`:

```sh
git switch --detach origin/main
Scripts/release.sh            # iOS and Mac to TestFlight, and the release
RELEASE=0 Scripts/release.sh ios   # upload this build to TestFlight only
Scripts/release.sh zip                                    # the direct-download Mac app
```

The team comes from the Apple Development certificate in your keychain. Set
`DEVELOPMENT_TEAM` to use another team.

TestFlight requires an App Store Connect team API key with the Admin role. Set
`ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` as shown in `.envrc.example`.
The release script checks App Store Connect access before it builds or signs a package.

On the Apple-only commands, `RELEASE=0` skips GitHub publication. The TestFlight
destination still defaults to upload. To check signing locally, also set
`EXPORT_DESTINATION=export`. The signed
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

Install the Windows cross-build tools on your Mac.

```sh
brew install llvm lld cmake makensis osslsigncode
cargo install cargo-xwin --version '=0.24.1' --locked
rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc
```

Start a local Docker engine with Buildx support for `linux/amd64` and `linux/arm64`.
On Apple Silicon, use Rosetta for the amd64 build when available. The UI runs on
the host. Only the Linux packaging tools and Rust compiler need emulation.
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

Keep `key.pem` and `cert.pem` outside the checkout. Set `MERGERIGHT_WINDOWS_SIGN_DIR`
to the directory that contains them. The default is `~/.local/share/mergeright/windows-test-signing/`.
`Scripts/sign-windows.sh` uses `osslsigncode` from `PATH` and verifies the signed copy before
replacing the executable or installer. An existing `tauri.json` in the directory overrides
the bundled helper. Set `MERGERIGHT_WINDOWS_SIGN_CONFIG` to a separate Tauri config file or
inline JSON to supply your own signing command. Only the local certificate setup adds
`MergeRight.cer` to the local build's release assets.

To create a new test identity, run this once. It stops if the signing directory already exists.
Reuse the existing identity when moving an established release setup.

```sh
(
  set -e
  umask 077
  mkdir -p "$HOME/.local/share/mergeright"
  cd "$HOME/.local/share/mergeright"
  mkdir windows-test-signing
  cd windows-test-signing
  openssl req -x509 -newkey rsa:3072 -nodes -days 730 -subj "/CN=MergeRight" \
    -addext "extendedKeyUsage=codeSigning" -addext "keyUsage=critical,digitalSignature" \
    -keyout key.pem -out cert.pem
)
```

For the manual Windows workflow, set `WINDOWS_TEST_SIGNING` in the target repository.
Its JSON has two fields, `pfx` (the base64-encoded PKCS#12) and `password`.
The following command replaces the Actions secret using the same test identity.
Run it from the repository root when setting up or rotating that identity.

```sh
(
  set -euo pipefail
  identity="${MERGERIGHT_WINDOWS_SIGN_DIR:-$HOME/.local/share/mergeright/windows-test-signing}"
  PFX_PASSWORD=$(openssl rand -base64 24)
  export PFX_PASSWORD
  payload=$(openssl pkcs12 -export -name MergeRight -inkey "$identity/key.pem" \
    -in "$identity/cert.pem" -passout env:PFX_PASSWORD | base64 | tr -d '\r\n' |
    jq -Rs '{pfx: ., password: env.PFX_PASSWORD}')
  printf '%s' "$payload" | gh secret set WINDOWS_TEST_SIGNING
)
```

The test certificate above expires after 730 days. When rotating the identity,
update the secret and install the new certificate on each test machine.

When using `MergeRight.cer`, on each Windows test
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
mkdir -p "$HOME/.private_keys"
keytool=("${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}/bin/keytool")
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
