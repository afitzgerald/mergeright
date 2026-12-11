<p align="center"><img src="docs/icon.png" width="112" height="112" alt="MergeRight icon"></p>

<h1 align="center">MergeRight</h1>

<p align="center"><strong>Know which pull request needs you next, and why.</strong></p>

<p align="center">
  A ranked pull request inbox for GitHub, for engineers who review across several
  repositories, organizations or accounts.<br>
  Review and merge without the browser. Free and open source.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="docs/usage.md">User guide</a> ·
  <a href="docs/ranking.md">How ranking works</a> ·
  <a href="https://github.com/afitzgerald/mergeright/releases/latest">Latest release</a>
</p>

![The MergeRight inbox beside an open pull request. The header gives the reason for its rank, and a "Why this rank" note lists the rules that placed it.](docs/screenshots/inbox.png)

- **It ranks what is blocked on you, and says why.** Each pull request lands in one of five buckets. Inside a bucket, what only you can unblock comes first. Every pull request carries its reason, such as "Waiting 14 hours for your review, past the 4h budget". [How ranking works](docs/ranking.md) lists the rules.
- **It shows the lines that failed.** A failed check opens on the part of its log that failed and on the annotations GitHub reported, with links into the diff.
- **It understands stacks.** A stacked pull request sits under its base, and the Stack tab gives the order to review and merge.
- **It stays on your machine.** MergeRight has no server and no analytics. Your tokens stay in your system's credential store, and the app talks to GitHub directly.

## Why not github.com/pulls?

GitHub's page shows one account at a time and leaves the order to you. MergeRight does the sorting.

- **One inbox for every account.** Add your work and personal accounts. Filter by organization when you want less.
- **An order with a reason.** A re-review you were asked for sits above a first review. An overdue first review sits above one that is still in time. The reason is on every pull request.
- **Less noise.** A pull request with conflicts, failing checks, or a review bot still working with its author is held back until the author has fixed it. Bots and labels such as `wip` sort last.
- **The whole review in one window.** Read the conversation, queue inline comments on a unified or split diff, approve, and merge. MergeRight names each merge blocker and asks before a merge bypasses branch rules.
- **Made for the keyboard and the desktop.** `⌘1` to `⌘5` switch buckets (`Ctrl` on Windows and Ubuntu). The Mac menu bar shows the count, and notifications cover the events you choose.

## A closer look

### See why a check failed

![The Checks tab of a pull request with a failed check](docs/screenshots/checks.png)

### Review the diff

![The Files tab with the file list and a diff](docs/screenshots/files.png)

### Follow a stack

![The Stack tab, which lists a stack from its base up](docs/screenshots/stack.png)

The screenshots use the built-in sample data. They come from `--snapshot`, described in [docs/development.md](docs/development.md#capturing-the-window).

### More that it does

- **Linear.** A pull request linked to a Linear issue gets a Linear tab. Edit workflow fields, releases, labels and subscribers, open related issues, or reply in a comment thread.
- **Search and filters.** Filter by owner, search with qualifiers, follow repositories, and mute repositories, authors or labels.
- **Review tools.** Bookmark files, queue inline comments, reply to a thread or resolve it, request reviewers, and manage labels.
- **Live checks.** While the open pull request has pending checks, MergeRight polls its CI. It asks rarely at first and every 15 seconds as a check nears its usual duration, learned from finished runs in the same repository.
- **Menu bar and widget.** Open a pull request from the Mac menu bar or an iPhone widget.

## Install

| Platform | Requires | Install |
| --- | --- | --- |
| Mac | macOS 27, Apple Silicon | [Homebrew or a zip](#mac) |
| Windows | Windows 11, Intel/AMD or Arm 64-bit | [Installer](#windows-and-ubuntu) |
| Ubuntu | 24.04 LTS, Intel/AMD or Arm 64-bit | [`.deb` package](#windows-and-ubuntu) |
| Android | Android 7 or later, Arm 64-bit | [APK](#android) |
| iPhone | iOS 27 | No public build yet. [Build it from source](docs/development.md#run-on-ios). |

MergeRight connects to GitHub.com accounts. It does not support GitHub Enterprise Server.

### Mac

```sh
brew tap afitzgerald/mergeright https://github.com/afitzgerald/mergeright &&
  brew install --cask afitzgerald/mergeright/mergeright
```

For updates, run `brew update`, then upgrade:

```sh
brew upgrade --cask afitzgerald/mergeright/mergeright
```

Without Homebrew, download `MergeRight-<version>-arm64.zip` from the [latest release](https://github.com/afitzgerald/mergeright/releases/latest), unzip it, and move MergeRight to Applications. The app is signed and notarized.

### Windows and Ubuntu

Open [releases](https://github.com/afitzgerald/mergeright/releases). Choose the latest release titled **Windows and Ubuntu**. Download the asset for your system. Replace `<version>` with the release version.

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

Windows requires the WebView2 Runtime. The installer is signed with a test certificate that Windows does not trust, so Windows warns about an unknown publisher. Choose **More info**, then **Run anyway**. You do not need `MergeRight.cer` from the release; it is for test machines. On Ubuntu, run MergeRight in a desktop session with a Secret Service keyring such as GNOME Keyring. To upgrade on either system, download the installer from the newer release and repeat the install step.

### Android

Open [releases](https://github.com/afitzgerald/mergeright/releases). Choose the latest release titled **Android**, download `MergeRight-<version>-android-arm64.apk` on the phone, and open it. Android asks you to allow installs from the app you downloaded it with. A newer APK installs over the one you have.

## Try it with sample data

You can look around before you connect an account. On Mac, Windows and Ubuntu, choose **Explore with sample data first** on the sign-in screen. MergeRight restarts with built-in sample pull requests and does not contact GitHub. **Connect GitHub** in the banner takes you back to sign-in.

## Privacy

MergeRight has no server and no analytics. Your tokens stay in your system's credential store: the Keychain on Mac and iPhone, Credential Manager on Windows, the Secret Service keyring on Ubuntu, and the app's private storage on Android. The app sends a token only to the service it belongs to: GitHub, or Linear if you connect it. Images and video in a pull request load from wherever its author hosted them, as they do on github.com.

Sign-in asks for GitHub's `repo` scope, because GitHub has no narrower scope that reads private pull requests. [GitHub authentication](docs/github-authentication.md) lists what each feature needs if you prefer a fine-grained token. [SECURITY.md](SECURITY.md) says how to report a vulnerability.

## Status

MergeRight is early. The first release was in November 2026, and new versions ship often. One person, [@afitzgerald](https://github.com/afitzgerald), builds it. The Mac app is the most complete. The Windows, Ubuntu and Android apps are newer, and each release smoke-tests them. If something breaks, please [open an issue](https://github.com/afitzgerald/mergeright/issues/new).

## Documentation

| Document | Contents |
| --- | --- |
| [docs/usage.md](docs/usage.md) | Accounts and tokens, search syntax, keyboard shortcuts, troubleshooting, limits |
| [docs/ranking.md](docs/ranking.md) | How the inbox decides what you see first, in plain language |
| [docs/github-authentication.md](docs/github-authentication.md) | Token permissions for each feature, and token renewal |
| [docs/triage.md](docs/triage.md) | The full specification: buckets, tiers, order, and when a pull request is ready to merge |
| [docs/development.md](docs/development.md) | Build, run and test on each platform |
| [docs/ui.md](docs/ui.md) | How the interface is built, and its design system |
| [docs/signing.md](docs/signing.md) | Local signing, notarization, TestFlight and CI signing |
| [docs/releasing.md](docs/releasing.md) | Cutting a release: build number, What's New notes, TestFlight, GitHub release |
| [docs/migrating-from-native.md](docs/migrating-from-native.md) | Moving from the earlier native MergeRight |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Tests, pull request titles and labels, code conventions |

## Build from source

MergeRight is a Tauri 2 app. Rust handles pull request data and triage, and a web view hosts the shared interface. The iOS app adds Swift for background refresh, notifications and the widget. [docs/development.md](docs/development.md) has the commands for each platform.

| Location | Responsibility |
| --- | --- |
| `ui/` | Shared application interface |
| `src-tauri/src/` | Rust application logic, providers, storage, and desktop integration |
| `src-tauri/gen/apple/` | iOS host, widget, and Apple platform integrations |

MergeRight is released under the [MIT license](LICENSE).
