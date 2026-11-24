# MergeRight

MergeRight gathers open pull requests from your GitHub and GitHub Enterprise accounts. Its inbox groups them by who needs to act and explains why each pull request has its rank.

MergeRight runs on macOS 27 and iOS 27. Rust handles pull request data and triage. A Tauri webview hosts the shared interface.

| Location | Responsibility |
| --- | --- |
| `ui/` | Shared application interface |
| `src-tauri/src/` | Rust application logic, providers, storage, and desktop integration |
| `src-tauri/gen/apple/` | iOS host, widget, and Apple platform integrations |

## What you can do

- Triage multiple GitHub accounts in one ranked inbox. Filter by owner, search with qualifiers, follow repositories, or review a stack.
- Read the conversation, inspect failed checks, and review files in a unified or split diff. Bookmark files, queue inline comments, submit a review, reply to a thread, or resolve it. While the selected PR has pending checks, the Rust engine polls its CI every 15 seconds.
- Merge or close a pull request, request reviewers, and manage repository labels. On a linked Linear issue, edit workflow fields, releases, grouped labels and subscribers, open related issues, or reply in a comment thread. Provider credentials live in the Apple Keychain.
- Open a PR from the Mac menu bar or an iPhone widget. iOS uses a small native adapter for background refresh, notifications, and sharing the ranked snapshot with WidgetKit.

The Rust engine and shared web interface implement these workflows. The iOS app includes Swift for Apple platform integrations and the widget.

## Offline and limits

The app caches the inbox, file bookmarks, and PR patches for the current head and base branch. Cached patches are available offline for up to 14 days on disk. The app keeps previously loaded PR conversations in memory until it closes. A connection is needed for fresh conversation and checks, new patches, and whole-file previews. On Mac, click a diff gutter and Shift-click a second line on the same side to review a range. On iPhone, tap a row to review one line. Both platforms can search changed lines across files. Opening a changed text file whose patch GitHub omitted rebuilds its diff from both revisions, up to 8 MiB per side.

The web review screen renders Markdown, bundled Mermaid diagrams and authenticated inline images and video. Invalid diagrams fall back to source text. When the provider redirects to storage, the webview opens the HTTPS destination without the provider token. Direct authenticated downloads are limited to 8 MiB for images and 32 MiB for video. Branch-rule ranking is approximate for complex rulesets. GitHub enforces its merge rules on each request.

## Run on macOS

Install Xcode, Rust, and the Tauri 2 CLI (`cargo install tauri-cli --version '^2' --locked`). From the repository root:

```sh
cargo tauri build --debug --bundles app --no-sign
app=src-tauri/target/debug/bundle/macos/MergeRight.app
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
open "$app" --args --demo
```

The ad hoc signature seals the local bundle for testing. Use a build signed by the intended team for distribution and signed acceptance. The debug build includes a fixture inbox. Launch the app without `--demo` to connect a GitHub account in onboarding.

## Run on iOS

On an Apple Silicon Mac, install the simulator and device Rust targets:

```sh
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
open src-tauri/gen/apple/mergeright-tauri.xcodeproj
```

Choose the `mergeright-tauri_iOS` scheme and an iPhone simulator, then run. For the fixture inbox, add `--demo` under **Edit Scheme → Run → Arguments**. The Xcode project builds the Rust library and embeds the widget.

For a command-line simulator build:

```sh
xcodebuild -project src-tauri/gen/apple/mergeright-tauri.xcodeproj \
  -scheme mergeright-tauri_iOS -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath src-tauri/gen/apple/build ARCHS=arm64 build
```

For an iPhone, set your development team for the app and widget. Both targets need the `group.com.fitzgeraldweb.mergeright.tauri` App Group for the shared widget snapshot. The app uses the `mergeright-tauri://` scheme for widget links.
