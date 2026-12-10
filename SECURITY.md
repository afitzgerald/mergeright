# Security

## Reporting a vulnerability

Report it privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Please do not open a public issue for a security problem.

Include the version or commit, the platform (Mac, Windows, Ubuntu, Android or iPhone), the steps
to reproduce, and what an attacker gains.

## What matters most here

MergeRight has no server and no analytics. It holds credentials for your GitHub and Linear
accounts on your device, so these areas are in scope:

- **Token storage.** Provider credentials are meant to live only in the system credential
  store: the Keychain on Mac and iPhone, Credential Manager on Windows and the Secret Service
  keyring on Ubuntu. On Android they are files in the app's private storage, which the system
  keeps from other apps and leaves out of backups. Report any path that writes a credential to a
  preference file, cache or log.
- **Token reach.** A provider token is meant to go only to that provider's host. When a provider
  redirects to storage, the web view opens the HTTPS destination without the token. Report any
  request that sends a token to another host.
- **Rendered content.** The review screen renders Markdown, Mermaid diagrams, images and video
  from pull requests, which anyone can write. Report script execution, a way out of the
  rendering sandbox, or a way to read local data from that content.
- **Merge safety.** A merge must respect the branch's rules unless you confirm a bypass. Report
  a route that skips a final blocker or a bypass confirmation.

## Supported versions

Only the latest release and `main` receive fixes.
