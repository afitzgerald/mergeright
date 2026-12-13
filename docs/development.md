# Building and testing MergeRight

This page has the build, run, test and release commands for each platform. [CONTRIBUTING.md](../CONTRIBUTING.md) has the conventions for changes and pull requests.

## Local development

Install Node.js and npm. Run the commands from the repository root so Tauri finds
`web/package.json`. Run `npm --prefix web ci` once per worktree and again after
dependency changes. The Tauri CLI builds the web UI automatically.

For UI work, [run one focused case per engine](../CONTRIBUTING.md#while-iterating).
Use `npm --prefix web test` for a fresh build and both full browser suites.
After editing only tests, `npm --prefix web run test:contracts` reuses `web/dist/`.

To build the desktop binary locally, install Rust and the platform prerequisites
below. Reuse the UI from the browser run or run `npm --prefix web run build` first.
Keep the same Rust flags as the tests so Cargo can reuse compiled dependencies.

```sh
RUSTFLAGS="-D warnings" cargo build --locked --manifest-path src-tauri/Cargo.toml
```

Follow the [final checks](../CONTRIBUTING.md#before-finalizing) before opening a pull request.

## Build and publish desktop releases

On your Mac, run `./desktop` to build all five packages and the Android APK locally. Run
`./desktop publish` to publish a new version, or `./desktop publish-windows`,
`publish-ubuntu` or `publish-android` to publish one kind for the current Homebrew version.
See [one-time setup and release details](releasing.md).

## Build and run on macOS

Install Xcode, Rust, and the Tauri 2 CLI (`cargo install tauri-cli --version '^2' --locked`). From the repository root:

```sh
cargo tauri build --debug --bundles app --no-sign
app=src-tauri/target/debug/bundle/macos/MergeRight.app
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
open "$app" --args --demo
```

The ad hoc signature seals the local bundle for testing. It changes every build, so macOS asks for Keychain access again each time. See [signing.md](signing.md) for a stable local certificate. Use a build signed by the intended team for distribution and signed acceptance. The debug build includes a fixture inbox. Launch the app without `--demo` to connect a GitHub account in onboarding.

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

On a Mac, run the Ubuntu suite in Docker under [Colima](https://github.com/abiosoft/colima). Give the Colima profile `vmType: vz` and `rosetta: true`. Building the package needs 4 GB, which is what `./desktop` starts Colima with. `Scripts/ubuntu-smoke.Dockerfile` installs the package with `webkit2gtk-driver`, `xvfb` and `xauth`. Run it with `--init`: without it, `xvfb-run` runs as PID 1 and hangs.

```sh
colima start --activate=false --vm-type vz --vz-rosetta --cpus 4 --memory 8
docker --context colima buildx build --platform linux/arm64 -f Scripts/ubuntu.Dockerfile \
  --build-arg VERSION=0.0.0 -o dist/ubuntu-smoke .
docker --context colima build -f Scripts/ubuntu-smoke.Dockerfile -t mergeright-ubuntu-smoke .
docker --context colima run --rm --init mergeright-ubuntu-smoke
colima stop
```

The package is a release build. WebKitWebDriver drives it because the harness sets `TAURI_WEBVIEW_AUTOMATION`. Build `linux/arm64` on Apple Silicon. An amd64 build needs Rosetta and is slow; see [releasing](releasing.md#publish-the-windows-and-ubuntu-installers).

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

With that build installed on a booted simulator, `python3 tests/iphone_reduce_transparency.py --udid <udid>` checks that Settings follows the system's Reduce Transparency setting. It needs AXe and tesseract.

To build the working tree and install it on a connected phone, run `Scripts/dev-install.sh ios`
or `Scripts/dev-install.sh android`. The iPhone build signs with the team of the Apple
Development certificate in your keychain, or `DEVELOPMENT_TEAM`.

For an iPhone from Xcode, set your development team for the app and widget. Both targets need the `group.com.fitzgeraldweb.mergeright` App Group for the shared widget snapshot. The app uses the `mergeright://` scheme for widget links.

## Make it your own

The bundle ID, App Group and team belong to the original author. To build your own copy:

1. Pick a bundle ID and an App Group you control, then replace `com.fitzgeraldweb.mergeright` in `src-tauri/tauri.conf.json`, `src-tauri/Info.plist`, `src-tauri/gen/apple/project.yml`, `src-tauri/gen/apple/mergeright_iOS/Info.plist`, `src-tauri/gen/apple/mergeright.xcodeproj/project.pbxproj` and `src-tauri/gen/apple/Sources/Platform.swift`. The same string covers the `.widget` and `.refresh` identifiers, and the App Group files below.
2. Replace `group.com.fitzgeraldweb.mergeright` in `src-tauri/gen/apple/project.yml`, both `.entitlements` files and `src-tauri/gen/apple/Shared/WidgetSnapshot.swift`.
3. Register both IDs and the App Group on your Apple developer account, and enable the group on the app and widget App IDs. [signing.md](signing.md) has the error you get if you skip this.
4. Set your development team for the app and widget targets.
5. `src-tauri/src/platform.rs` copies saved preferences from an app with the original bundle ID when the bundle ID matches. With your own ID it does nothing, which is correct.

The Keychain service name (`app.mergeright.token` in `src-tauri/src/storage.rs`) and the `mergeright://` link scheme are not tied to your account. Change them only if you want to. Another app that uses the same service name can read the stored tokens, subject to Keychain access rules.

## Capturing the window

`--snapshot <path>` draws the main window to a PNG and quits. It needs no Screen Recording
permission, because the web view draws itself. Use it with `--demo`:

```sh
open -n "$app" --args --demo --snapshot out.png
open -n "$app" --args --demo --snapshot out.png --command bucket:mine,next
```

`--command` takes a comma-separated list of the commands the menu sends, run in order before
the capture: `bucket:needsMyReview`, `bucket:mine`, `bucket:watching`, `bucket:following`,
`bucket:drafts`, `next`, `previous`, `diffLayout`, `open:<id>` and the rest of the menu
commands. `tab:conversation`, `tab:files`, `tab:checks` and `tab:stack` switch the open pull
request's tab, and `whyRank` opens its "Why this rank" explanation. The run waits 4 s, or 8 s when commands are given, then 3 s after each command.
`SNAPSHOT_SETTLE_MS` replaces every delay. Pass it with `open --env SNAPSHOT_SETTLE_MS=9000`
on a slow machine. The app prints `snapshot: <path>` and exits, or exits 1 with a message.
The snapshot has no title bar, because it draws only the web view.
