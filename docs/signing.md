# Code signing

MergeRight keeps provider tokens in the Keychain (service `app.mergeright.token`) and can
register a login item. macOS ties both to the app's code signature. How you sign decides
whether they survive a rebuild.

This page carries over what the earlier native MergeRight learned about signing. Sections
marked *carried over* come from that app's CI and were not re-run against this one.

## Why not ad hoc

An ad hoc signature (`codesign --sign -`) has no certificate. macOS then identifies the app by
its code hash, and the hash changes with every build. Effects:

- **Keychain.** Each item's access list names the apps allowed to read it by designated
  requirement. With a code hash, the rebuilt app no longer matches. macOS asks again for access
  to the token it saved yesterday, on every build.
- **Login item.** `SMAppService` checks the registered bundle's signature. Registration from an
  ad hoc build is unreliable.
- **Other Macs.** Gatekeeper blocks an ad hoc build.

A certificate changes the designated requirement from a hash to the certificate identity. The
certificate does not change when the code does, so grants hold.

Notification permission is keyed mostly by bundle identifier. It usually survives either way.

## Local builds: a self-signed certificate

[development.md](development.md) signs with `-` for a quick test. For daily work, create a self-signed code-signing
certificate once. OpenSSL 3 needs the legacy PKCS12 options, or the macOS importer fails with
"MAC verification failed".

```sh
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 3650 -nodes \
  -subj "/CN=MergeRight Dev" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning"

openssl pkcs12 -export -out cert.p12 -inkey key.pem -in cert.pem \
  -name "MergeRight Dev" -passout pass:mergeright \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1

security import cert.p12 -k ~/Library/Keychains/login.keychain-db \
  -P mergeright -T /usr/bin/codesign

# Without this the certificate imports but is not a valid signing identity.
security add-trusted-cert -r trustRoot -p codeSign \
  -k ~/Library/Keychains/login.keychain-db cert.pem

rm key.pem cert.pem cert.p12   # the identity now lives in the keychain
```

Sign the bundle with it instead of `-`:

```sh
app=src-tauri/target/debug/bundle/macos/MergeRight.app
codesign --force --sign "MergeRight Dev" "$app"
codesign -d -r- "$app"     # expect: certificate leaf = H"..."
```

Confirm the app is not ad hoc: `codesign -dv "$app"` must not print `Signature=adhoc`.

The certificate hash changes if you recreate it. The first build after that asks once more for
the stored token. Accept and it holds.

| Change | Effect |
| --- | --- |
| Editing code, rebuilding | Nothing. This is the point. |
| Changing the bundle identifier | New identity, one re-prompt |
| Recreating the certificate | New identity, one re-prompt |
| Deleting the certificate | Falls back to ad hoc, re-prompts every build |
| Certificate expiry (10 years) | Recreate and re-grant |

If the prompt keeps returning after an identity change, remove the item and sign in again
instead of clicking Allow each time:

```sh
security delete-generic-password -s app.mergeright.token
```

## Dev builds and an installed copy

A dev build and an installed copy share one bundle ID, so `open path/to/MergeRight.app` can
reactivate the installed app instead of the build you just made. LaunchServices picks by bundle
ID. Launch the binary inside the bundle (`MergeRight.app/Contents/MacOS/mergeright`), or
quit the installed app first. Never `pkill` by process name, which also kills other copies.

## Distributing the Mac app

The self-signed certificate is useless to other people. Their Macs do not trust it. Shipping
needs:

1. A paid Apple Developer account and a **Developer ID Application** certificate.
2. **Hardened runtime and a secure timestamp.** Sign with
   `codesign --force --options runtime --timestamp --sign "Developer ID Application: …" "$app"`.
   Neither option works ad hoc.
3. **Notarization.** Store credentials once, then submit, staple and verify:

```sh
xcrun notarytool store-credentials mergeright-notary \
  --apple-id you@example.com --team-id TEAMID --password <app-specific-password>
ditto -c -k --keepParent "$app" MergeRight.zip
xcrun notarytool submit MergeRight.zip --keychain-profile mergeright-notary --wait
xcrun stapler staple "$app"
spctl --assess --type execute --verbose "$app"
```

A real Apple identity also gives a `TeamIdentifier`. The designated requirement then survives
certificate renewal.

## iPhone and TestFlight

### Bundle ID and App Group must be registered first

Xcode's automatic signing builds a profile from the App ID registered on your developer
account. If the App Group on the entitlements file is not enabled on that App ID, the build
fails with:

```
Provisioning profile "iOS Team Provisioning Profile: <bundle id>" doesn't match the
entitlements file's value for the com.apple.security.application-groups entitlement.
```

Register the App Group, enable it on both the app and widget App IDs, then rebuild. The app
and widget need the same group, and the UI does not choose it. It is set in
`src-tauri/gen/apple/project.yml`, the two `.entitlements` files and `WidgetSnapshot.swift`.
Delete stale cached profiles in `~/Library/Developer/Xcode/UserData/Provisioning Profiles` if
Xcode keeps the old one.

### One App Store Connect record for both platforms (carried over)

App Store Connect carries several platforms under one record only when they share a bundle
ID. If the Mac and iPhone builds share one ID, they appear as one app in TestFlight. If the
iOS record would be created fresh, keep "Make this app available on Mac" off when a native Mac
app already holds the ID. Once any build is uploaded, a record's bundle ID is locked for good.
Deleting builds does not free it.

A widget's ID must start with its host app's ID (`<app id>.widget`).

### Uploading from CI (carried over)

The native app uploaded through a manually started workflow on a macOS runner. A macOS runner
costs about ten times a Linux one, and not every merge is worth a build. These lessons apply to
any `xcodebuild archive` plus upload job:

- **Use an App Store Connect API key with the Admin role.** Export with `signingStyle:
  automatic` uses cloud signing. Cloud signing must manage the distribution certificate itself,
  and only Account Holder and Admin may create one. With a weaker role the archive succeeds,
  then export fails with `Cloud signing permission error` and `No profiles for '<bundle id>'
  were found`. The message reads like a missing profile, not a permission problem.
- **Do not put a distribution certificate in a secret.** An automatic-signing export ignores the
  runner's keychain. Importing one only looks like it signs, and it uses up one of the account's
  three distribution certificates.
- **Do import one development certificate.** `xcodebuild archive` signs with Apple Development
  first, and it does read the keychain. On a runner's empty keychain,
  `-allowProvisioningUpdates` mints a new "Created via API" certificate on every run, then
  discards the private key. Each merge leaked one until the account hit its limit and every
  archive failed with `Choose a certificate to revoke`. Export one Apple Development identity as
  `.p12`, store it base64 in a secret, import it into a throwaway keychain at the start of the
  job, and delete that keychain at the end (`if: always()`). Check that the log's
  `Signing Identity:` lines name the imported identity, not "Created via API".
- **Strip whitespace from secrets.** A stray return in the base64 secret or the password fails
  only as "passphrase not correct". Base64 has no whitespace and a password has no line break,
  so strip both before use.
- **Queue runs.** Two runs in one minute share a build number, and App Store Connect rejects a
  repeat. Use `concurrency` with `cancel-in-progress: false`.
- **Pin actions to a commit SHA** with the version as a trailing comment. A tag like `@v7` moves
  without any change in the repo.

Secrets the workflow needs:

| Secret | What it is |
| --- | --- |
| `ASC_KEY_ID` | App Store Connect, Users and Access, Integrations: the key ID |
| `ASC_ISSUER_ID` | The issuer ID on that page, one per team |
| `ASC_KEY_P8` | The downloaded `AuthKey_*.p8`, base64 |
| `DEV_CERT_P12` | One Apple Development identity for the team, exported as `.p12`, base64 |
| `DEV_CERT_PASSWORD` | The password used for that export |

`.envrc.example` shows the same key for a laptop upload.

The workflow is `.github/workflows/release.yml`, and the script it runs is `Scripts/release.sh`.
[releasing.md](releasing.md) describes both.
