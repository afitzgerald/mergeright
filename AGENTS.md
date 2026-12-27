## Local builds and UI tests

Follow [Build and test](CONTRIBUTING.md#build-and-test). Install web dependencies
once per worktree and again when they change. Build the UI once for both engines
and reuse `web/dist/` for Cargo and test-only edits.

- [While iterating](CONTRIBUTING.md#while-iterating), pick one relevant platform
  profile. Run the same focused case once in Chromium and once in WebKit.
- [Before finalizing](CONTRIBUTING.md#before-finalizing) a UI change, run the full
  suite in both engines. Verify shared behavior on Mac, Windows, Ubuntu, iPhone
  and Android profiles in each engine. Check native integrations on the affected
  platforms and report those results separately from browser profiles.

## Shared features across platforms

Implement behavior shared across platforms in shared code. Do not add a Mac,
Windows, Ubuntu, iPhone or Android branch for behavior that applies to all of
them. Desktop and phone branches may handle different layouts and controls.
Use a platform branch only when a native API, WebView behavior or platform
convention requires it. Test shared behavior on every platform profile.

## Pull requests

When opening a pull request, follow [Pull request titles are release notes](CONTRIBUTING.md#pull-request-titles-are-release-notes).
Choose the release note label when creating the PR so What's New puts it under the right heading.
