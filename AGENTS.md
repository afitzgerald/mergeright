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

## Pull requests

When opening a pull request, follow [Pull request titles are release notes](CONTRIBUTING.md#pull-request-titles-are-release-notes).
Choose the release note label when creating the PR so What's New puts it under the right heading.
