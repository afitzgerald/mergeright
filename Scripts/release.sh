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
#        SKIP_INSTALLERS=1, SKIP_ANDROID=1 or SKIP_TESTFLIGHT=1 leaves that part out. With RELEASE=0 the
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
if [[ $output_root != /* ]]; then output_root=$PWD/$output_root; fi
cd "${2:-$tools_dir/..}"
repo_dir=$PWD
export PATH="$PATH:/usr/libexec"

platform=${1:-both}
reuse_dir=${3:-}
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
if [[ $platform = desktop && $RELEASE != 1 ]]; then EXPORT_DESTINATION="export"; fi
EXPORT_DESTINATION=${EXPORT_DESTINATION:-upload}

has_origin=false
if git remote get-url origin >/dev/null 2>&1; then has_origin=true; fi
if [[ $RELEASE = 1 && $has_origin = false ]]; then
    echo "A release needs the origin remote on GitHub. Set RELEASE=0 to build only." >&2
    exit 1
fi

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

# Only a local build with no remote can run offline.
if [[ $has_origin = true ]]; then
    "$tools_dir/dependency_age.sh"
else
    echo "No origin remote: skipping the dependency age check." >&2
fi

# One number for both builds and the tag, so the tag names the CFBundleVersion the apps
# report, which is what What's New keys on. Minutes since an arbitrary epoch: monotonic,
# needs no stored state, and stays well inside the field.
export XC_BUILD=${XC_BUILD:-$(( ($(date +%s) - 1750000000) / 60 ))}
if [[ $RELEASE = 1 ]]; then
    GITHUB_REPOSITORY=${GITHUB_REPOSITORY:-$(gh repo view "$(git remote get-url origin)" --json nameWithOwner -q .nameWithOwner)}
    export GITHUB_REPOSITORY
fi
# shellcheck source=Scripts/desktop-installers.sh
source "$tools_dir/desktop-installers.sh"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$repo_dir/src-tauri/target}"
if [[ $CARGO_TARGET_DIR != /* ]]; then export CARGO_TARGET_DIR="$repo_dir/$CARGO_TARGET_DIR"; fi
with_installers=false
if [[ $platform = desktop && ${SKIP_INSTALLERS:-0} != 1 ]]; then with_installers=true; fi
if [[ -z $reuse_dir && ( $with_installers = true || $installers = windows || $installers = both ) ]]; then
    check_windows_signing
fi
with_android=false
if [[ $platform = android || ( $platform = desktop && ${SKIP_ANDROID:-0} != 1 ) ]]; then
    with_android=true
    # shellcheck source=Scripts/android.sh
    source "$tools_dir/android.sh"
    # Before the Mac build, so a missing keystore fails in seconds, not after notarization.
    if [[ -z $reuse_dir ]]; then android_env; fi
fi

# A saved package is eligible only for the existing, live Mac release.
if [[ -n $reuse_dir ]]; then
    if [[ $RELEASE != 1 || $follows_mac != true || $installers = both ]]; then exit 2; fi
    version=$(homebrew_release_version)
    commit=$(mac_release_commit "$version")
    build=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/mac-v$version" |
        python3 "$tools_dir/release-assets.py" verify "$reuse_dir" "$version" "$commit" "$platform")
    echo "Verified $platform $version (build $build) from $reuse_dir"
    if [[ $platform = android ]]; then
        publish_android_apk "$build" "$version" "$reuse_dir" "$commit"
    else
        publish_desktop_installers "$build" "$version" "$reuse_dir" "$commit" "$installers"
    fi
    exit 0
fi

installer_sources=
source_dir=
notes_placeholder=
resume_from=
cleanup_release() {
    cancel_jobs
    if [[ -n $resume_from ]]; then
        echo "The Mac release is live. To finish without rebuilding, run these in order from the repository root." >&2
        if [[ $resume_from = cask ]]; then printf '  Scripts/publish-cask.sh %q\n' "$mac_version" >&2; fi
        if [[ $with_installers = true && $resume_from != android ]]; then
            printf '  ./desktop publish-windows %q\n  ./desktop publish-ubuntu %q\n' "$desktop_dir" "$desktop_dir" >&2
        fi
        if [[ $with_android = true ]]; then printf '  ./desktop publish-android %q\n' "$desktop_dir" >&2; fi
    fi
    if [[ -n $installer_sources ]]; then rm -rf "$installer_sources"; fi
    if [[ -n $source_dir && $source_dir != "$repo_dir" ]]; then rm -rf "$source_dir"; fi
    if [[ -n $notes_placeholder ]]; then
        cp "$notes_placeholder" "$repo_dir/WhatsNew.md"
        rm -f "$notes_placeholder"
    fi
}
trap cleanup_release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [[ $follows_mac = true ]]; then
    if [[ $has_origin = true ]]; then
        version=$(homebrew_release_version)
        commit=$(mac_release_commit "$version")
        source_dir=$(mktemp -d)
        git archive "$commit" | tar -x -C "$source_dir"
    else
        # No GitHub repository yet: build the working tree at its configured version.
        version=$(jq -r .version src-tauri/tauri.conf.json)
        commit=
        source_dir=$repo_dir
    fi
    mkdir -p "$output_root"
    dir=$(mktemp -d "$output_root/MergeRight-$version.XXXXXX")
    cd "$source_dir"
    init_release_logs "$dir"
    if [[ $RELEASE = 1 ]]; then
        "$tools_dir/release_notes.sh" "mac-v$version" "$dir" "$version" --published
        XC_BUILD=$(<"$dir/build-number")
        cp "$dir/WhatsNew.md" "WhatsNew.md"
    fi
    run_job ui build_release_ui "$version"
    if [ "$platform" = android ]; then
        run_job android build_android_apk "$version" "$dir"
        echo "Android $version APK: $dir"
        if [ "$RELEASE" = 1 ]; then
            publish_android_apk "$XC_BUILD" "$version" "$dir" "$commit"
        fi
        exit 0
    fi
    start_installers "$version" "$dir" "$installers"
    wait_for_jobs
    echo "$platform $version installers: $dir"
    if [ "$RELEASE" = 1 ]; then
        publish_desktop_installers "$XC_BUILD" "$version" "$dir" "$commit" "$installers"
    fi
    exit 0
fi

# Every build type ships one version. Only desktop, which publishes every platform, takes the
# next one: the newest mac-v tag's, one patch up, or tauri.conf.json's version when that is newer
# (how a minor or major release is cut). An Apple-only release (both, ios, macos, zip)
# ships the newest mac-v version again under a new build number, so it never uses a version
# the other platforms skip. MAC_VERSION overrides both. Remote tags also cover releases whose
# cask update still needs a retry. The notes start after the newest tag below that version.
remote_tags=
if [[ $has_origin = true ]]; then remote_tags=$(git ls-remote --tags --refs origin 'refs/tags/mac-v*'); fi
read -r mac_version previous_tag < <(printf '%s\n' "$remote_tags" |
    MAC_VERSION=${MAC_VERSION:-} PLATFORM=$platform python3 -c '
import json, os, re, sys
configured = tuple(map(int, json.load(open("src-tauri/tauri.conf.json"))["version"].split(".")))
tagged = []
for line in sys.stdin:
    match = re.fullmatch(r"[0-9a-f]+\s+refs/tags/mac-v(\d+)\.(\d+)\.(\d+)", line.strip())
    if match:
        tagged.append(tuple(map(int, match.groups())))
if os.environ["MAC_VERSION"]:
    version = tuple(map(int, os.environ["MAC_VERSION"].split(".")))
elif os.environ["PLATFORM"] != "desktop" and tagged:
    version = max(tagged)
elif not tagged or configured > max(tagged):
    # A minor or major bump, or a first release: the version in tauri.conf.json ships as written.
    version = configured
else:
    major, minor, patch = max(tagged)
    version = (major, minor, patch + 1)
older = [v for v in tagged if v < version]
previous = "mac-v%d.%d.%d" % max(older) if older else ""
print("%d.%d.%d" % version, previous)')
if [[ $platform = desktop && $RELEASE = 1 ]] &&
    cut -f2 <<<"$remote_tags" | grep -Fx "refs/tags/mac-v$mac_version" >/dev/null; then
    echo "mac-v$mac_version already exists. Use a single-platform command to complete that release." >&2
    exit 1
fi
# Xcode needs a new archive path on every run, including on self-hosted runners.
dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/mergeright-release.XXXXXX")
tag="build-$XC_BUILD"
title="MergeRight $mac_version (build $XC_BUILD)"
echo "Building $title"
if [[ $platform = desktop ]]; then
    tag="mac-v$mac_version"
    mkdir -p "$output_root"
    desktop_dir=$(mktemp -d "$output_root/MergeRight-$mac_version.XXXXXX")
    init_release_logs "$desktop_dir"
else
    init_release_logs "$dir"
fi
if [ "$RELEASE" = 1 ]; then
    "$tools_dir/release_notes.sh" "$tag" "$dir" "$mac_version" "$previous_tag"
    cp WhatsNew.md "$dir/placeholder.md"
    notes_placeholder=$dir/placeholder.md
    cp "$dir/WhatsNew.md" WhatsNew.md
    cat WhatsNew.md
fi

# Writes the export options for a TestFlight upload to $1: the checked-in file plus the team
# and the destination, so no team ID lives in the repository.
export_options() {
    cp src-tauri/gen/apple/ExportOptions-testflight.plist "$1"
    PlistBuddy -c "Add :teamID string $DEVELOPMENT_TEAM" "$1"
    PlistBuddy -c "Set :destination $EXPORT_DESTINATION" "$1"
}

# Build once. Developer ID and TestFlight sign separate copies of this app.
built=$CARGO_TARGET_DIR/release/bundle/macos/MergeRight.app
mac_app() {
    tauri_build --bundles app --no-sign \
        --config "{\"version\":\"$mac_version\",\"build\":{\"beforeBuildCommand\":null}}" -- --locked
    local info="$built/Contents/Info.plist"
    PlistBuddy -c "Set :CFBundleVersion $XC_BUILD" "$info"
    if [[ $(PlistBuddy -c 'Print :CFBundleShortVersionString' "$info") != "$mac_version" ]]; then
        echo "MergeRight.app is not version $mac_version" >&2
        exit 1
    fi
    if [ "$RELEASE" = 1 ] && ! rg -q "^# build-$XC_BUILD( |\$)" "$built/Contents/Resources/WhatsNew.md"; then
        echo "MergeRight.app does not carry the notes for build-$XC_BUILD" >&2
        exit 1
    fi
}

package_mac() {
    local app=$dir/zip/MergeRight.app
    mkdir -p "$dir/zip"
    ditto "$built" "$app"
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
        executable=$(PlistBuddy -c "Print :CFBundleExecutable" "$app/Contents/Info.plist")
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
        ditto -c -k --keepParent "$app" "$desktop_dir/MergeRight-$mac_version-arm64.zip"
    fi
}

archive_mac() {
    local archive=$dir/mergeright-mac.xcarchive app plist info pb
    app=$archive/Products/Applications/MergeRight.app
    mkdir -p "$archive/Products/Applications"
    ditto "$built" "$app"
    # Export re-signs this sandboxed copy with the team's distribution certificate.
    codesign --force --deep --sign - --entitlements src-tauri/macos-appstore.entitlements "$app"
    plist=$archive/Info.plist
    info=$app/Contents/Info.plist
    pb=PlistBuddy
    "$pb" -c "Add :Name string MergeRight" "$plist" >/dev/null
    "$pb" -c "Add :SchemeName string mergeright" "$plist"
    "$pb" -c "Add :ArchiveVersion integer 2" "$plist"
    "$pb" -c "Add :ApplicationProperties dict" "$plist"
    "$pb" -c "Add :ApplicationProperties:ApplicationPath string Applications/MergeRight.app" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleIdentifier string $("$pb" -c 'Print :CFBundleIdentifier' "$info")" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleShortVersionString string $("$pb" -c 'Print :CFBundleShortVersionString' "$info")" "$plist"
    "$pb" -c "Add :ApplicationProperties:CFBundleVersion string $XC_BUILD" "$plist"
    "$pb" -c "Add :ApplicationProperties:Team string $DEVELOPMENT_TEAM" "$plist"
    export_options "$dir/ExportOptions-mac.plist"
}

archive_ios() {
    local archive=$dir/mergeright.xcarchive
    export_options "$dir/ExportOptions-ios.plist"
    # The project calls this configuration "release". Xcode silently defaults
    # to debug if the case does not match.
    run_with_slot build-slot xcodebuild -project src-tauri/gen/apple/mergeright.xcodeproj -scheme mergeright_iOS \
        -destination 'generic/platform=iOS' -configuration release -archivePath "$archive" \
        MERGERIGHT_GITHUB_CLIENT_ID="${MERGERIGHT_GITHUB_CLIENT_ID:-}" \
        CARGO_TARGET_DIR="$CARGO_TARGET_DIR" XC_BUILD="$XC_BUILD" \
        DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CURRENT_PROJECT_VERSION="$XC_BUILD" MARKETING_VERSION="$mac_version" "${asc_auth[@]}" \
        -allowProvisioningUpdates archive
    local info=$archive/Info.plist
    if [[ $(PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' "$info") != "$mac_version" ||
          $(PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$info") != "$XC_BUILD" ]]; then
        echo "Expected iPhone archive $mac_version ($XC_BUILD). Check $info." >&2
        exit 1
    fi
}

export_archive() {
    local kind=$1 archive=$2
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$dir/ExportOptions-$kind.plist" \
        -exportPath "$dir/export-$kind" ${asc_auth[@]+"${asc_auth[@]}"} -allowProvisioningUpdates
    echo "$kind build $XC_BUILD: $EXPORT_DESTINATION done ($dir/export-$kind)"
}

run_job ui build_release_ui "$mac_version"
if [[ $with_installers = true ]]; then
    # Two host Cargo invocations can run together. Respect an explicit job budget.
    if [[ ${RELEASE_SERIAL:-0} != 1 && -z ${CARGO_BUILD_JOBS:-} ]]; then
        CARGO_BUILD_JOBS=$(python3 -c 'import os; print(max(1, (os.cpu_count() or 1) // 2))')
        export CARGO_BUILD_JOBS
    fi
    start_installers "$mac_version" "$desktop_dir"
fi
assets=()
if [[ $platform != ios ]]; then run_job mac mac_app; fi
if [[ $platform = desktop ]]; then
    start_job notarize package_mac
    assets=("$desktop_dir/MergeRight-$mac_version-arm64.zip")
    if [[ $with_android = true ]]; then run_job android build_android_apk "$mac_version" "$desktop_dir"; fi
elif [[ $platform = zip ]]; then
    run_job zip package_mac
    assets=("$dir/MergeRight-$XC_BUILD.zip")
fi
if [[ $with_testflight = true ]]; then
    echo "TestFlight archives and export options: $dir"
    if [[ $platform != ios ]]; then run_job archive-mac archive_mac; fi
    if [[ $platform != macos ]]; then run_job archive-ios archive_ios; fi
fi
# No upload until every selected package and archive has passed its checks.
wait_for_jobs
if [[ $platform = desktop ]]; then
    if [[ $RELEASE = 1 ]]; then
        python3 "$tools_dir/release-assets.py" record "$desktop_dir" "$mac_version" \
            "$(git rev-parse HEAD)" "$XC_BUILD" "$with_installers" "$with_android"
    fi
    echo "Desktop packages: $desktop_dir"
fi
if [[ $with_testflight = true ]]; then
    if [[ $platform != ios ]]; then start_job export-mac export_archive mac "$dir/mergeright-mac.xcarchive"; fi
    if [[ $platform != macos ]]; then start_job export-ios export_archive ios "$dir/mergeright.xcarchive"; fi
    wait_for_exports
fi

if [ "$RELEASE" = 1 ]; then
    latest=(--latest=false)
    if [[ $platform = desktop ]]; then latest=(--latest); fi
    gh release create "$tag" --repo "$GITHUB_REPOSITORY" --target "$(git rev-parse HEAD)" \
        --title "$title" --notes-file "$dir/notes.md" "${latest[@]}" ${assets[@]+"${assets[@]}"}
    if [[ $platform = desktop ]]; then
        resume_from=cask
        "$tools_dir/publish-cask.sh" "$mac_version"
        resume_from=installers
        if [[ $with_installers = true ]]; then
            publish_desktop_installers "$XC_BUILD" "$mac_version" "$desktop_dir" "$(git rev-parse HEAD)"
        fi
        resume_from=android
        if [[ $with_android = true ]]; then
            publish_android_apk "$XC_BUILD" "$mac_version" "$desktop_dir" "$(git rev-parse HEAD)"
        fi
        resume_from=
    fi
fi
