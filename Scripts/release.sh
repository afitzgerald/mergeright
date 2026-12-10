#!/usr/bin/env bash
# Cuts a release: one build number for both apps, the generated notes bundled into them as
# What's New, and the GitHub release `build-<N>` cut once the builds are done.
# .github/workflows/release.yml runs this, and so does a laptop.
#
#   Scripts/release.sh [both|macos|ios|zip|desktop|windows-ubuntu|windows|ubuntu|android]
#
# both   ios and macos, under one build number. This is the normal release.
# ios    archives and uploads the iPhone app to TestFlight.
# macos  builds the sandboxed Mac app and uploads it to TestFlight, under the same App Store
#        Connect record as the iPhone app.
# zip    builds the unsandboxed Mac app and zips it into the GitHub release for direct
#        download. It is signed with MAC_SIGN_IDENTITY (a Developer ID Application identity)
#        or, when that is unset, ad hoc. Notarization is not done here; see docs/signing.md.
#        Not part of `both`.
#
# desktop builds the notarized Mac ZIP, four installers and the Android APK, and uploads the
#        iPhone and Mac apps to TestFlight, all at one version and one build number.
#        SKIP_ANDROID=1 or SKIP_TESTFLIGHT=1 leaves that part out. With RELEASE=0 the
#        TestFlight builds are exported into a folder instead of uploaded.
# windows-ubuntu builds four installers on a Mac and publishes them together.
# windows, ubuntu and android each build and publish one kind, at the Homebrew version.
#
# ios, macos and both need DEVELOPMENT_TEAM (your Apple team ID). On a Mac it defaults to the
# team of the Apple Development certificate in the login keychain. TestFlight requires
# ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID for automatic signing and upload.
# EXPORT_DESTINATION=export writes the signed package or ipa into a
# folder instead of uploading it, to check the signing without publishing a build.
# RELEASE=0 skips the notes and the GitHub release. Needs `gh` signed in (GH_TOKEN on a runner).
set -euo pipefail
tools_dir=$(cd "$(dirname "$0")" && pwd)
output_root=${DIST_DIR:-$tools_dir/../dist}
cd "${2:-$tools_dir/..}"

platform=${1:-both}
case $platform in both|macos|ios|zip|desktop|windows-ubuntu|windows|ubuntu|android) ;; *) echo "usage: $0 [both|macos|ios|zip|desktop|windows-ubuntu|windows|ubuntu|android]" >&2; exit 2 ;; esac
# Builds that follow the Homebrew version from its mac-vX.Y.Z commit, and the installers each builds.
case $platform in
    windows-ubuntu) follows_mac=true; installers=both ;;
    windows|ubuntu) follows_mac=true; installers=$platform ;;
    android) follows_mac=true; installers= ;;
    *) follows_mac=false; installers= ;;
esac
RELEASE=${RELEASE:-1}
with_testflight=false
if [[ $platform = both || $platform = macos || $platform = ios ]]; then with_testflight=true; fi
if [[ $platform = desktop && ${SKIP_TESTFLIGHT:-0} != 1 ]]; then with_testflight=true; fi
# A desktop dry run must not upload: it checks the TestFlight signing into a folder instead.
if [[ $platform = desktop && $RELEASE != 1 ]]; then EXPORT_DESTINATION=${EXPORT_DESTINATION:-export}; fi
EXPORT_DESTINATION=${EXPORT_DESTINATION:-upload}

# A release names the commit it was built from, so a laptop must be building main itself,
# not a feature branch and not a stale main. A runner checks out exactly the pushed commit.
if [[ -z ${GITHUB_ACTIONS:-} && $RELEASE = 1 ]]; then
    git fetch -q origin main
    if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
        echo "HEAD is not origin/main. Run git switch --detach origin/main, or set RELEASE=0." >&2
        exit 1
    fi
    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo "uncommitted changes would ship in the build" >&2
        exit 1
    fi
fi
if [[ $platform = desktop ]]; then
    : "${MAC_SIGN_IDENTITY:?set MAC_SIGN_IDENTITY to your Developer ID Application identity}"
    if [ "$(uname -m)" != arm64 ]; then
        echo "The Homebrew cask requires an Apple Silicon build." >&2
        exit 1
    fi
    if [[ $with_testflight = true ]]; then DEVELOPMENT_TEAM=$("$tools_dir/apple-team.sh"); fi
elif [[ "$platform" != zip && $follows_mac = false ]]; then
    # A runner passes DEVELOPMENT_TEAM. A Mac can take it from its Apple Development certificate.
    DEVELOPMENT_TEAM=$("$tools_dir/apple-team.sh")
fi
if [[ $with_testflight = true ]]; then
    : "${ASC_KEY_PATH:?TestFlight requires ASC_KEY_PATH; see .envrc.example}"
    : "${ASC_KEY_ID:?TestFlight requires ASC_KEY_ID; see .envrc.example}"
    : "${ASC_ISSUER_ID:?TestFlight requires ASC_ISSUER_ID; see .envrc.example}"
    if [[ ! -r $ASC_KEY_PATH || ! -f $ASC_KEY_PATH || ! -s $ASC_KEY_PATH ]]; then
        echo 'ASC_KEY_PATH must point to a readable, nonempty App Store Connect private key.' >&2
        exit 1
    fi
    bundle_id=$(jq -er .identifier src-tauri/tauri.conf.json)
    if ! xcrun altool --list-apps --provider-public-id "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH" \
        --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --filter-bundle-id "$bundle_id" \
        --output-format json | jq -e --arg bundle "$bundle_id" 'any(.[]; .bundleId == $bundle)' >/dev/null; then
        echo "The App Store Connect API key could not access $bundle_id." >&2
        exit 1
    fi
    asc_auth=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID"
        -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi

# Nothing under 72 hours old ships.
Scripts/dependency_age.sh

# One number for both builds and the tag, so the tag names the CFBundleVersion the apps
# report, which is what What's New keys on. Minutes since an arbitrary epoch: monotonic,
# needs no stored state, and stays well inside the field.
export XC_BUILD=${XC_BUILD:-$(( ($(date +%s) - 1750000000) / 60 ))}
GITHUB_REPOSITORY=${GITHUB_REPOSITORY:-$(gh repo view "$(git remote get-url origin)" --json nameWithOwner -q .nameWithOwner)}
export GITHUB_REPOSITORY
if [[ $follows_mac = true || $platform = desktop ]]; then
    # shellcheck source=Scripts/desktop-installers.sh
    source "$tools_dir/desktop-installers.sh"
fi
with_android=false
if [[ $platform = android || ( $platform = desktop && ${SKIP_ANDROID:-0} != 1 ) ]]; then
    with_android=true
    # shellcheck source=Scripts/android.sh
    source "$tools_dir/android.sh"
    # Before the Mac build, so a missing keystore fails in seconds, not after notarization.
    android_env
fi
if [[ $follows_mac = true ]]; then
    version=$(homebrew_release_version)
    commit=$(mac_release_commit "$version")
    source_dir=$(mktemp -d)
    trap 'rm -rf "$source_dir"' EXIT
    git archive "$commit" | tar -x -C "$source_dir"
    export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target}"
    mkdir -p "$output_root"
    dir=$(mktemp -d "$output_root/MergeRight-$version.XXXXXX")
    cd "$source_dir"
    [[ -d web/node_modules ]] || npm --prefix web ci
    if [ "$platform" = android ]; then
        build_android_apk "$version" "$dir"
        echo "Android $version APK: $dir"
        if [ "$RELEASE" = 1 ]; then
            publish_android_apk "$XC_BUILD" "$version" "$dir" "$commit"
        fi
        exit 0
    fi
    build_desktop_installers "$version" "$dir" "$installers"
    echo "$platform $version installers: $dir"
    if [ "$RELEASE" = 1 ]; then
        publish_desktop_installers "$XC_BUILD" "$version" "$dir" "$commit" "$installers"
    fi
    exit 0
fi
dir=${RUNNER_TEMP:-$(mktemp -d)}
# cargo tauri build runs `npm run build` and needs the web dependencies.
[[ -d web/node_modules ]] || npm --prefix web ci
# Every build type ships one version. Only desktop, which publishes every platform, takes the
# next one: the newest mac-v tag's, one patch up, or tauri.conf.json's version when that is newer
# (how a minor or major release is cut). An Apple-only release (both, ios, macos, zip)
# ships the newest mac-v version again under a new build number, so it never uses a version
# the other platforms skip. MAC_VERSION overrides both. Remote tags also cover releases whose
# cask update still needs a retry. The notes start after the newest tag below that version.
read -r mac_version previous_tag < <(git ls-remote --tags --refs origin 'refs/tags/mac-v*' |
    MAC_VERSION=${MAC_VERSION:-} PLATFORM=$platform python3 -c '
import json, os, re, sys
configured = tuple(map(int, json.load(open("src-tauri/tauri.conf.json"))["version"].split(".")))
versions = [configured]
tagged = []
for line in sys.stdin:
    match = re.fullmatch(r"[0-9a-f]+\s+refs/tags/mac-v(\d+)\.(\d+)\.(\d+)", line.strip())
    if match:
        tagged.append(tuple(map(int, match.groups())))
if os.environ["MAC_VERSION"]:
    version = tuple(map(int, os.environ["MAC_VERSION"].split(".")))
elif os.environ["PLATFORM"] != "desktop" and tagged:
    version = max(tagged)
elif configured > max(tagged, default=(0, 0, 0)):
    # A minor or major bump, or a first release: the version in tauri.conf.json ships as written.
    version = configured
else:
    major, minor, patch = max(versions + tagged)
    version = (major, minor, patch + 1)
older = [v for v in tagged if v < version]
previous = "mac-v%d.%d.%d" % max(older) if older else ""
print("%d.%d.%d" % version, previous)')
tag="build-$XC_BUILD"
title="MergeRight $mac_version (build $XC_BUILD)"
echo "Building $title"
if [[ $platform = desktop ]]; then
    tag="mac-v$mac_version"
    if [ "$platform" = desktop ]; then
        mkdir -p "$output_root"
        desktop_dir=$(mktemp -d "$output_root/MergeRight-$mac_version.XXXXXX")
    fi
fi

mac_export_pid=
cleanup_release() {
    if [[ -n $mac_export_pid ]]; then
        kill "$mac_export_pid" 2>/dev/null || true
        wait "$mac_export_pid" 2>/dev/null || true
    fi
    if [[ $RELEASE = 1 ]]; then
        printf '%s\n' "$placeholder" > WhatsNew.md
    fi
}

# WhatsNew.md is tracked as a placeholder so every build has a file to bundle. A release swaps
# the real notes in for the builds and puts the placeholder back on exit.
if [[ $RELEASE = 1 ]]; then placeholder=$(cat WhatsNew.md); fi
trap cleanup_release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$RELEASE" = 1 ]; then
    "$tools_dir/release_notes.sh" "$tag" "$dir" "$mac_version" "$previous_tag"
    cp "$dir/WhatsNew.md" WhatsNew.md
    cat WhatsNew.md
fi

# Writes the export options for a TestFlight upload to $1: the checked-in file plus the team
# and the destination, so no team ID lives in the repository.
export_options() {
    cp src-tauri/gen/apple/ExportOptions-testflight.plist "$1"
    /usr/libexec/PlistBuddy -c "Add :teamID string $DEVELOPMENT_TEAM" "$1"
    /usr/libexec/PlistBuddy -c "Set :destination $EXPORT_DESTINATION" "$1"
}

# Builds MergeRight.app, stamps it with this build's number, and checks that it carries this
# build's notes, because without them What's New silently shows nothing. Leaves it unsigned
# and prints its path.
mac_app() {
    cargo tauri build --bundles app --no-sign --config "{\"version\":\"$mac_version\"}" >&2
    local app="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/MergeRight.app"
    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $XC_BUILD" "$app/Contents/Info.plist"
    if [ "$RELEASE" = 1 ] && ! rg -q "^# build-$XC_BUILD( |\$)" "$app/Contents/Resources/WhatsNew.md"; then
        echo "MergeRight.app does not carry the notes for build-$XC_BUILD" >&2
        exit 1
    fi
    echo "$app"
}

assets=()

if [[ $platform = zip || $platform = desktop ]]; then
    app=$(mac_app)
    identity=${MAC_SIGN_IDENTITY:--}
    if [ "$identity" = - ]; then
        echo "WARNING: signed ad hoc; see docs/signing.md" >&2
        codesign --force --deep --sign - "$app"
    else
        codesign --force --deep --options runtime --timestamp --sign "$identity" "$app"
    fi
    codesign --verify --deep --strict "$app"
    ditto -c -k --keepParent "$app" "$dir/MergeRight-$XC_BUILD.zip"
    if [[ $platform = desktop ]]; then
        codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
        executable=$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$app/Contents/Info.plist")
        lipo -verify_arch arm64 "$app/Contents/MacOS/$executable"
        if [ -n "${ASC_KEY_PATH:-}" ]; then
            notary=(--key "$ASC_KEY_PATH" --key-id "${ASC_KEY_ID:?}" --issuer "${ASC_ISSUER_ID:?}")
        else
            notary=(--keychain-profile "${NOTARY_PROFILE:-mergeright-notary}")
        fi
        xcrun notarytool submit "$dir/MergeRight-$XC_BUILD.zip" "${notary[@]}" --wait
        xcrun stapler staple "$app"
        xcrun stapler validate "$app"
        spctl --assess --type execute "$app"
        ditto -c -k --keepParent "$app" "$dir/MergeRight-$mac_version-arm64.zip"
        assets+=("$dir/MergeRight-$mac_version-arm64.zip")
    else
        assets+=("$dir/MergeRight-$XC_BUILD.zip")
    fi
fi

if [ "$platform" = desktop ]; then
    cp "${assets[0]}" "$desktop_dir/"
    build_desktop_installers "$mac_version" "$desktop_dir"
    if [[ $with_android = true ]]; then build_android_apk "$mac_version" "$desktop_dir"; fi
    echo "All desktop packages and the Android APK: $desktop_dir"
fi

if [[ $with_testflight = true ]]; then
    echo "TestFlight archives and export options: $dir"
fi

if [[ $with_testflight = true && $platform != ios ]]; then
    app=$(mac_app)
    # The App Store build is sandboxed, so it is signed with the sandbox entitlements. The
    # signature here is ad hoc and only carries those entitlements into the archive. Export
    # re-signs the app with the team's distribution certificate and wraps it in a signed
    # package, using the same cloud signing as the iPhone build.
    codesign --force --deep --sign - --entitlements src-tauri/macos-appstore.entitlements "$app"
    # Xcode archives the Mac app from an Xcode target. This one is built by Tauri, so assemble
    # the archive by hand: the app, and the Info.plist that describes it.
    archive=$dir/mergeright-mac.xcarchive
    mkdir -p "$archive/Products/Applications"
    ditto "$app" "$archive/Products/Applications/MergeRight.app"
    plist=$archive/Info.plist
    info=$app/Contents/Info.plist
    pb=/usr/libexec/PlistBuddy
    "$pb" -c "Add :Name string MergeRight" "$plist" >/dev/null
    "$pb" -c "Add :SchemeName string mergeright" "$plist"
    "$pb" -c "Add :ArchiveVersion integer 2" "$plist"
    "$pb" -c "Add :ApplicationProperties dict" "$plist"
    "$pb" -c "Add :ApplicationProperties:ApplicationPath string Applications/MergeRight.app" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleIdentifier string $("$pb" -c 'Print :CFBundleIdentifier' "$info")" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleShortVersionString string $("$pb" -c 'Print :CFBundleShortVersionString' "$info")" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleVersion string $XC_BUILD" "$plist"
    "$pb" -c "Add :ApplicationProperties:Team string $DEVELOPMENT_TEAM" "$plist"
    options=$dir/ExportOptions-mac.plist
    export_options "$options"
    # The archive contains its own copy of the app. Its export can run while iOS builds.
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$options" \
        -exportPath "$dir/export-mac" "${asc_auth[@]}" -allowProvisioningUpdates &
    mac_export_pid=$!
fi

ios_status=0
if [[ $with_testflight = true && $platform != macos ]]; then
    archive=$dir/mergeright.xcarchive
    options=$dir/ExportOptions-ios.plist
    export_options "$options"
    if xcodebuild -project src-tauri/gen/apple/mergeright.xcodeproj -scheme mergeright_iOS \
        -destination 'generic/platform=iOS' -configuration Release -archivePath "$archive" \
        MERGERIGHT_GITHUB_CLIENT_ID="${MERGERIGHT_GITHUB_CLIENT_ID:-}" \
        DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CURRENT_PROJECT_VERSION="$XC_BUILD" MARKETING_VERSION="$mac_version" "${asc_auth[@]}" \
        -allowProvisioningUpdates archive &&
        xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$options" \
            -exportPath "$dir/export-ios" "${asc_auth[@]}" -allowProvisioningUpdates; then
        echo "iOS build $XC_BUILD: $EXPORT_DESTINATION done"
    else
        ios_status=$?
        echo "iOS archive or $EXPORT_DESTINATION failed (exit $ios_status)." >&2
    fi
fi

mac_status=0
if [[ -n $mac_export_pid ]]; then
    if wait "$mac_export_pid"; then
        echo "Mac build $XC_BUILD: $EXPORT_DESTINATION done"
    else
        mac_status=$?
        echo "Mac $EXPORT_DESTINATION failed (exit $mac_status)." >&2
    fi
    mac_export_pid=
fi
if (( mac_status != 0 || ios_status != 0 )); then
    echo "Completed archives and export options are available in $dir." >&2
    if (( mac_status != 0 )); then exit "$mac_status"; fi
    exit "$ios_status"
fi

# Publish the GitHub release after every requested build and export succeeds. Only the mac-v
# release is marked latest, so the repository's Latest link opens the Mac download.
if [ "$RELEASE" = 1 ]; then
    latest=(--latest=false)
    if [[ $platform = desktop ]]; then latest=(--latest); fi
    gh release create "$tag" --repo "$GITHUB_REPOSITORY" --target "$(git rev-parse HEAD)" \
        --title "$title" --notes-file "$dir/notes.md" "${latest[@]}" ${assets[@]+"${assets[@]}"}
    if [[ $platform = desktop ]]; then
        "$tools_dir/publish-cask.sh" "$mac_version"
    fi
    if [ "$platform" = desktop ]; then
        publish_desktop_installers "$XC_BUILD" "$mac_version" "$desktop_dir" "$(git rev-parse HEAD)"
        if [[ $with_android = true ]]; then
            publish_android_apk "$XC_BUILD" "$mac_version" "$desktop_dir" "$(git rev-parse HEAD)"
        fi
    fi
fi
