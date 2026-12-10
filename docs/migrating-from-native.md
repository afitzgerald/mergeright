# Moving from the earlier native MergeRight

MergeRight began as a native Swift app that was never published. This page is for the few people who ran that build. Everyone else can skip it.

On launch, a store that has never held an account or synced is filled from the native app, when
this app runs under the native app's bundle ID (`com.fitzgeraldweb.mergeright`):

- **Accounts.** The native account list is imported. Each account keeps the native app's
  Keychain account name (`github|host|login`) as its id, so the token the native app saved is
  found without a copy. Disabled accounts stay disabled.
- **Accounts, if the saved list is gone.** iOS keeps Keychain items when an app is deleted, but
  deletes the app's own data, including the account list. The app then rebuilds the accounts
  from the Keychain entries named `github|host|login`. The name carries no display name or
  avatar, so the login stands in until the next sync. Settings are not in the Keychain and
  cannot be recovered this way.
- **Linear.** The native Linear key is copied to the name this app uses. A key already saved here
  is never replaced.
- **Preferences.** They are imported as well, unless you have already changed them here.

Where the old data is read from depends on the build:

- **The unsandboxed Mac build (dmg)** looks first in the sandboxed TestFlight build's container
  (`~/Library/Containers/com.fitzgeraldweb.mergeright`), then in its own defaults. It can read
  the container because both builds have the same bundle ID and developer team. This is how a
  dmg install picks up settings made in the TestFlight build. The container wins whenever it has
  the setting, even if you used the unsandboxed build more recently, and macOS may ask before
  it allows the read. If it does not, the app falls back to its own defaults.
- **A sandboxed build** (TestFlight, and the iPhone app) reads only its own defaults. It cannot
  read an unsandboxed build's, so moving from the dmg to TestFlight needs the accounts added again.
- **Deleting the app** on the iPhone deletes its defaults, and with them the settings. The
  accounts come back from the Keychain, but the settings do not.

Nothing is deleted from the old app's data.

A store that has held an account or synced is never touched, so removing every account does not
bring the native ones back.

