# MergeRight

MergeRight gathers open pull requests from your GitHub.com accounts. Its inbox groups them by who needs to act and explains why each pull request has its rank.

MergeRight runs on macOS 27, Windows 11, Ubuntu 24.04 LTS, and iOS 27. Rust handles pull request data and triage. A Tauri webview hosts the shared interface.

| Location | Responsibility |
| --- | --- |
| `ui/` | Shared application interface |
| `src-tauri/src/` | Rust application logic, providers, storage, and desktop integration |
| `src-tauri/gen/apple/` | iOS host, widget, and Apple platform integrations |

![The inbox, grouped by who needs to act](docs/screenshots/inbox.png)

![A pull request open in the detail pane](docs/screenshots/detail.png)

Both screenshots use the built-in demo data (`--demo`). They come from `--snapshot`, described in [docs/usage.md](docs/usage.md).

## What you can do

- Triage multiple GitHub accounts in one ranked inbox. Filter by owner, search with qualifiers, follow repositories, or review a stack.
- Read the conversation, inspect failed checks, and review files in a unified or split diff. Bookmark files, queue inline comments, submit a review, reply to a thread, or resolve it. While the selected PR has pending checks, the Rust engine polls its CI every 15 seconds.
- Merge or close a pull request, request reviewers, and manage repository labels. On a linked Linear issue, edit workflow fields, releases, grouped labels and subscribers, open related issues, or reply in a comment thread. Provider credentials live in Apple Keychain or Ubuntu's Secret Service keyring.
- Open a PR from the Mac menu bar or an iPhone widget. iOS uses a small native adapter for background refresh, notifications, and sharing the ranked snapshot with WidgetKit.

The Rust engine and shared web interface implement these workflows. The iOS app includes Swift for Apple platform integrations and the widget.

## Offline and limits

The app caches the inbox, file bookmarks, and PR patches for the current head and base branch. Cached patches are available offline for up to 14 days on disk. The app keeps previously loaded PR conversations in memory until it closes. A connection is needed for fresh conversation and checks, new patches, and whole-file previews. On Mac, click a diff gutter and Shift-click a second line on the same side to review a range. On iPhone, tap a row to review one line. Both platforms can search changed lines across files. Opening a changed text file whose patch GitHub omitted rebuilds its diff from both revisions, up to 8 MiB per side.

The web review screen renders Markdown, bundled Mermaid diagrams and authenticated inline images and video. Invalid diagrams fall back to source text. When the provider redirects to storage, the webview opens the HTTPS destination without the provider token. Direct authenticated downloads are limited to 8 MiB for images and 32 MiB for video. Branch-rule ranking is approximate for complex rulesets. GitHub enforces its merge rules on each request.

## Install on macOS with Homebrew

The private tap serves Apple Silicon Macs running macOS 27 or later. Use a GitHub account with read access. Git uses your SSH key to clone the tap, and GitHub CLI downloads the private release.

```sh
brew install gh
gh auth login --hostname github.com --git-protocol ssh
brew tap afitzgerald/mergeright git@github.com:afitzgerald/mergeright-tauri.git &&
  brew install --cask afitzgerald/mergeright/mergeright
```

For updates, run `brew update`, then upgrade while signed in to GitHub CLI:

```sh
brew upgrade --cask afitzgerald/mergeright/mergeright
```

## Install or upgrade on Windows and Ubuntu

Open [private releases](https://github.com/afitzgerald/mergeright-tauri/releases) with a GitHub account that can read the repository. Choose the latest release titled **Windows and Ubuntu**. Download the asset for your system. Replace `<version>` with the release version.

| System | Release asset | Install or upgrade |
| --- | --- | --- |
| Windows 11, Intel or AMD 64-bit | `MergeRight-<version>-windows-x64-setup.exe` | Close MergeRight and run the installer. |
| Windows 11, Arm64 | `MergeRight-<version>-windows-arm64-setup.exe` | Close MergeRight and run the installer. |
| Ubuntu 24.04 LTS, Intel or AMD 64-bit | `MergeRight-<version>-ubuntu-amd64.deb` | Run the command below in the download directory. |
| Ubuntu 24.04 LTS, Arm64 | `MergeRight-<version>-ubuntu-arm64.deb` | Run the command below in the download directory. |

```sh
sudo apt-get update
sudo apt install "./MergeRight-<version>-ubuntu-$(dpkg --print-architecture).deb"
```

`apt install` fetches dependencies from your package mirror, so `apt-get update` must finish with no `E:` lines first. If it says "Mirror sync in progress", wait 15–30 minutes and run it again.

Windows requires the WebView2 Runtime. The installer is unsigned, so Windows may show an unknown publisher. On Ubuntu, run MergeRight in a desktop session with a Secret Service keyring such as GNOME Keyring. To upgrade on either system, download the installer from the newer release and repeat the install step.

## Build and publish desktop releases

On your Mac, run `./desktop` to build all five packages and the Android APK locally. Run
`./desktop publish` to publish a new version, or `./desktop publish-windows`,
`publish-ubuntu` or `publish-android` to publish one kind for the current Homebrew version.
See [one-time setup and release details](docs/releasing.md).

## Build and run on macOS

Install Xcode, Rust, and the Tauri 2 CLI (`cargo install tauri-cli --version '^2' --locked`). From the repository root:

```sh
cargo tauri build --debug --bundles app --no-sign
app=src-tauri/target/debug/bundle/macos/MergeRight.app
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
open "$app" --args --demo
```

The ad hoc signature seals the local bundle for testing. It changes every build, so macOS asks for Keychain access again each time. See [docs/signing.md](docs/signing.md) for a stable local certificate. Use a build signed by the intended team for distribution and signed acceptance. The debug build includes a fixture inbox. Launch the app without `--demo` to connect a GitHub account in onboarding.

## Build and run on Ubuntu

From an Ubuntu 24.04 desktop session, install Rust, then run these commands from the repository root.

```sh
sudo apt update
sudo apt install build-essential cmake file pkg-config libwebkit2gtk-4.1-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev libsecret-1-dev gnome-keyring
cargo install tauri-cli --version '^2' --locked
cargo tauri build --debug -- --locked
sudo apt install ./src-tauri/target/debug/bundle/deb/*.deb
mergeright --demo
```

The debug package includes a fixture inbox. Launch MergeRight from the application menu to connect GitHub or Linear. Sign-in requires a running Secret Service provider such as GNOME Keyring. Build on the architecture you intend to run.

## Build and test on Windows

Use Windows 11 with Microsoft Edge WebView2, Rust with the MSVC toolchain, and [Visual Studio C++ Build Tools](https://v2.tauri.app/start/prerequisites/#windows). On Arm64, include the ARM64 C++ tools and a Windows SDK.

```powershell
cargo install tauri-cli --version '^2' --locked
cargo tauri build --debug -- --locked
.\src-tauri\target\debug\mergeright.exe --demo
```

The build produces an executable and an NSIS installer under `src-tauri/target/debug/bundle/nsis/`. The demo uses fixture data and keeps settings in memory. The regular app stores GitHub and Linear tokens in Windows Credential Manager. It saves preferences and inbox data to `%APPDATA%\com.fitzgeraldweb.mergeright\inbox.json`.

### Windows 11 Arm VM on Apple Silicon

Lima 2.3 provides an experimental Windows template. The template installs from an English (United States) Arm64 ISO, uses QEMU and TPM emulation, and opens a console window. Download the ISO from [Microsoft](https://www.microsoft.com/en-us/software-download/windows11arm64) and verify its SHA-256 against the language entry on that page. [Lima Windows guest guide](https://github.com/lima-vm/lima/blob/v2.3.0/website/content/en/docs/usage/guests/windows.md)

```sh
brew install qemu swtpm
windows_iso="$HOME/.lima/_downloads/Windows11-Arm64-en-us.iso"
shasum -a 256 "$windows_iso"
limactl start --yes --timeout=45m --name=mergeright-windows --arch=aarch64 --cpus=2 --memory=4 --disk=64 \
  --set ".images = [{\"location\": \"$windows_iso\", \"arch\": \"aarch64\"}]" template:windows-11
```

Set `windows_iso` to the path of the verified ISO. The VM is sized at Windows 11's minimum (2 cores, 4 GB, 64 GB); raise it only when a build needs more. Rosetta does not reach Windows guests. Windows' own x64 emulation runs the x64 builds. First boot runs Windows Setup and can reboot several times before SSH is ready. Use `limactl screenshot mergeright-windows -o /tmp/windows-setup.png` to check the installer. After Setup finishes, reuse the VM with `limactl start mergeright-windows` and shut it down with `limactl stop mergeright-windows`.

Keep host storage available for both the ISO and the expanding guest disk during Setup. Lima configures a virtual disk of 64 GiB in the example. To keep the VM on another volume, set `LIMA_HOME` to a directory on that volume before creating it.

### Cross-build the Windows Arm64 installer from macOS

This produces an unsigned installer and a standalone debug executable for a Windows test machine with WebView2.

```sh
brew install llvm lld cmake makensis
rustup target add aarch64-pc-windows-msvc
cargo install cargo-xwin --version '=0.24.1' --locked
export PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$PATH"
XWIN_ARCH=aarch64 CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 \
  cargo tauri build --debug --runner cargo-xwin --target aarch64-pc-windows-msvc -- --locked
```

The executable is `src-tauri/target/aarch64-pc-windows-msvc/debug/mergeright.exe`. The installer is in the `bundle/nsis/` directory alongside it.

Windows guests use Lima's plain mode. Once SSH is ready, copy the executable, installer, and smoke script to the guest's user directory.

```sh
windows_build=src-tauri/target/aarch64-pc-windows-msvc/debug
limactl copy --backend=scp "$windows_build/mergeright.exe" \
  "$windows_build"/bundle/nsis/*-setup.exe tests/desktop-smoke.py mergeright-windows:./
```

## Desktop UI smoke tests

The same WebDriver suite runs against the desktop app in `--demo` mode. It covers inbox navigation and search, pull request details and diffs, comments, reviewer requests, labels, a Linear issue, and Settings. It needs Python 3 and closes the test process when it finishes.

On Ubuntu, install the driver once. Run the suite against the installed debug package or pass the path to a debug executable.

```sh
sudo apt install webkit2gtk-driver xvfb xauth
xvfb-run -a -s '-screen 0 1440x1000x24' python3 tests/desktop-smoke.py /usr/bin/mergeright
```

On a Mac, run the Ubuntu suite in Docker under [Colima](https://github.com/abiosoft/colima). Give the Colima profile `vmType: vz` and `rosetta: true`. A Linux VM starts at 2 CPUs and 4 GB; raise it only when a step needs more. Building the package does: like `./desktop`, start Colima with 8 GB and 4 CPUs for it. `Scripts/ubuntu-smoke.Dockerfile` installs the package with `webkit2gtk-driver`, `xvfb` and `xauth`. Run it with `--init`: without it, `xvfb-run` runs as PID 1 and hangs.

```sh
colima start --activate=false --vm-type vz --vz-rosetta --cpus 4 --memory 8
docker --context colima buildx build --platform linux/arm64 -f Scripts/ubuntu.Dockerfile \
  --build-arg VERSION=0.0.0 -o dist/ubuntu-smoke .
docker --context colima build -f Scripts/ubuntu-smoke.Dockerfile -t mergeright-ubuntu-smoke .
docker --context colima run --rm --init mergeright-ubuntu-smoke
colima stop
```

The package is a release build. WebKitWebDriver drives it because the harness sets `TAURI_WEBVIEW_AUTOMATION`. Build `linux/arm64` on Apple Silicon. An amd64 build needs Rosetta and is slow; see [releasing](docs/releasing.md#publish-the-windows-and-ubuntu-installers).

To watch the suite, run it from a terminal in the desktop session without Xvfb. Add `--step-delay 0.8` to pause after each click.

```sh
GDK_BACKEND=wayland python3 tests/desktop-smoke.py /usr/bin/mergeright --step-delay 0.8
```

On macOS, use a desktop session and build with the optional embedded driver and a separate app identifier.

```sh
cargo tauri build --debug --no-bundle --features desktop-webdriver \
  --config '{"identifier":"com.fitzgeraldweb.mergeright.smoke"}' -- --locked
caffeinate -d python3 tests/desktop-smoke.py src-tauri/target/debug/mergeright
```

The macOS driver starts on loopback when the feature is enabled in a debug build and the harness supplies a port in demo mode.

Keep the Mac unlocked and awake while the suite runs. `caffeinate -d` keeps the display on. WebKit stops painting behind the lock screen, so every wait would time out. The harness checks the lock first. On a locked screen it prints `SKIP (needs a human)` and exits with status 77. To check the lock yourself, run `ioreg -n Root -d1 -a | rg -A1 CGSSessionScreenIsLocked`; no output means the screen is unlocked.

When a wait times out, the harness prints the open dialogs and inert elements. This includes glass-controls' shared alert, a Reka dialog with `role="alertdialog"` rather than a native `<dialog>`. Its OK button is `[data-pilot-confirm-accept]`.

On Android, the suite runs a shorter phone flow: tabs, search, a pull request and its diff, a label, and Settings. Start one emulator or attach one device, and put `adb` on `PATH`. Run one emulator at a time, headless and small. 2048 MB is enough; raise it only with evidence. List the emulators with `emulator -list-avds`. If a phone is also connected, set `ANDROID_SERIAL` to the emulator (for example `emulator-5554`) so the harness never installs onto the phone.

```sh
emulator -avd <name> -no-window -no-audio -no-boot-anim -no-snapshot-save -memory 2048 -cores 2 &
adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'
# afterwards: adb emu kill
```

Use the [ChromeDriver](https://googlechromelabs.github.io/chrome-for-testing/) that matches the device's Android System WebView major version. Android apps take no arguments, so build demo mode into a debug APK with `MERGERIGHT_ANDROID_DEMO`. The harness installs the APK over a debug build of MergeRight. Android refuses to install it over a release APK, which is signed with another key. Uninstall that first, which also removes its sign-in.

```sh
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk" NDK_HOME="$ANDROID_HOME/ndk/<version>"
npm --prefix web ci   # once; run the build from the repository root so Tauri finds web/package.json
MERGERIGHT_ANDROID_DEMO=1 cargo tauri android build --debug --apk --target aarch64
# If Gradle reports "Unresolved reference 'TauriActivity'" in a new checkout with kache:
#   cargo clean --manifest-path src-tauri/Cargo.toml --target aarch64-linux-android -p tauri
#   and rerun the build with KACHE_BUILD_SCRIPT_CACHE=0 once (see Scripts/android.sh).
python3 tests/desktop-smoke.py --android --native-driver /path/to/chromedriver \
  src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

On Windows, run the suite from the signed-in desktop session. If starting it over SSH, run the command as a scheduled task with **Run only when user is logged on**. Put `tauri-driver.exe` on `PATH`. The cross-built driver also needs the [Microsoft Visual C++ Redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/) for the guest's architecture.

msedgedriver opens WebView2's DevTools port through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, but wry always sets its own browser arguments, which win. Without a fix, every session fails with `DevToolsActivePort file doesn't exist`. Once per machine, from an administrator PowerShell, add a WebView2 policy that opens the port for `mergeright.exe` only:

```powershell
foreach ($root in 'HKLM:', 'HKCU:') {
    $key = "$root\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
    New-Item -Path $key -Force | Out-Null
    New-ItemProperty -Path $key -Name 'mergeright.exe' -Value '--remote-debugging-port=0' -PropertyType String -Force | Out-Null
}
```

Close any running MergeRight first. The app is single-instance, so a new launch hands off to the open window and exits.

Use the Microsoft Edge WebDriver version that matches the installed WebView2 Runtime. Check the [runtime registry entry](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution#detect-if-a-webview2-runtime-is-already-installed) again after Windows updates. [Microsoft WebView2 test guide](https://learn.microsoft.com/microsoft-edge/webview2/how-to/webdriver)

```powershell
cargo install tauri-driver --locked
py -3 tests/desktop-smoke.py src-tauri/target/debug/mergeright.exe --native-driver C:/path/to/msedgedriver.exe
```

If you copied the build into the VM, run `py -3 desktop-smoke.py mergeright.exe --native-driver C:/path/to/msedgedriver.exe` from the guest's user directory. Open the NSIS installer separately to check installation and the Start menu entry. To check settings persistence, launch the installed app without `--demo`, change the diff layout in Settings, and reopen the app.

To run the suite from the Mac over SSH, start it as a scheduled task in the signed-in session. A plain SSH command has no desktop, so the app never paints. `limactl shell` runs commands through `cmd.exe`, so put the PowerShell in a file, copy it to the guest, and run it with `powershell -NoProfile -ExecutionPolicy Bypass -File <script>`. This script assumes the build, `desktop-smoke.py` and the drivers sit in the guest's user directory. Change the paths if yours differ.

```powershell
$dir = $HOME
Remove-Item "$dir\smoke.log", "$dir\smoke.exit" -ErrorAction SilentlyContinue
$run = "Set-Location '$dir'; `$env:PATH = '$dir;' + `$env:PATH; " +
    "& py -3 -u desktop-smoke.py mergeright.exe --native-driver '$dir\msedgedriver.exe' *> smoke.log; " +
    "`"`$LASTEXITCODE`" | Out-File smoke.exit -Encoding ascii"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -Command $run"
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
Register-ScheduledTask mergeright-smoke -Action $action -Principal $principal -Force | Out-Null
Start-ScheduledTask mergeright-smoke
$deadline = (Get-Date).AddMinutes(15)
while (-not (Test-Path "$dir\smoke.exit") -and (Get-Date) -lt $deadline) { Start-Sleep 3 }
Unregister-ScheduledTask mergeright-smoke -Confirm:$false
Get-Content "$dir\smoke.log"
'exit ' + (Get-Content "$dir\smoke.exit" -ErrorAction SilentlyContinue)
```

Delete the old exit file before starting the task. Otherwise the wait loop can read the previous run's result. Run `limactl screenshot <vm> -o shot.png` to see the guest desktop when a step hangs.

## Run on iOS

On an Apple Silicon Mac, install the simulator and device Rust targets:

```sh
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
open src-tauri/gen/apple/mergeright.xcodeproj
```

Choose the `mergeright_iOS` scheme and an iPhone simulator, then run. For the fixture inbox, add `--demo` under **Edit Scheme → Run → Arguments**. The Xcode project builds the Rust library and embeds the widget.

For a command-line simulator build:

```sh
xcodebuild -project src-tauri/gen/apple/mergeright.xcodeproj \
  -scheme mergeright_iOS -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath src-tauri/gen/apple/build ARCHS=arm64 build
```

To build the working tree and install it on a connected phone, run `Scripts/dev-install.sh ios`
or `Scripts/dev-install.sh android`. The iPhone build signs with the team of the Apple
Development certificate in your keychain, or `DEVELOPMENT_TEAM`.

For an iPhone from Xcode, set your development team for the app and widget. Both targets need the `group.com.fitzgeraldweb.mergeright` App Group for the shared widget snapshot. The app uses the `mergeright://` scheme for widget links.

## Make it your own

The bundle ID, App Group and team belong to the original author. To build your own copy:

1. Pick a bundle ID and an App Group you control, then replace `com.fitzgeraldweb.mergeright` in `src-tauri/tauri.conf.json`, `src-tauri/Info.plist`, `src-tauri/gen/apple/project.yml`, `src-tauri/gen/apple/mergeright_iOS/Info.plist`, `src-tauri/gen/apple/mergeright.xcodeproj/project.pbxproj` and `src-tauri/gen/apple/Sources/Platform.swift`. The same string covers the `.widget` and `.refresh` identifiers, and the App Group files below.
2. Replace `group.com.fitzgeraldweb.mergeright` in `src-tauri/gen/apple/project.yml`, both `.entitlements` files and `src-tauri/gen/apple/Shared/WidgetSnapshot.swift`.
3. Register both IDs and the App Group on your Apple developer account, and enable the group on the app and widget App IDs. [docs/signing.md](docs/signing.md) has the error you get if you skip this.
4. Set your development team for the app and widget targets.
5. `src-tauri/src/platform.rs` copies saved preferences from an app with the original bundle ID when the bundle ID matches. With your own ID it does nothing, which is correct.

The Keychain service name (`app.mergeright.token` in `src-tauri/src/storage.rs`) and the `mergeright://` link scheme are not tied to your account. Change them only if you want to. Another app that uses the same service name can read the stored tokens, subject to Keychain access rules.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/usage.md](docs/usage.md) | Accounts and tokens, search syntax, keyboard shortcuts, troubleshooting, limits |
| [docs/triage.md](docs/triage.md) | How the engine places and ranks a pull request, and when it is ready to merge |
| [docs/signing.md](docs/signing.md) | Local signing, notarization, TestFlight and CI signing |
| [docs/releasing.md](docs/releasing.md) | Cutting a release: build number, What's New notes, TestFlight, GitHub release |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Tests, pull request titles and labels, code conventions |
