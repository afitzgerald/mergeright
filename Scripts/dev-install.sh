#!/usr/bin/env bash
# Builds a development build of the working tree and installs and opens it on a phone.
#
#   Scripts/dev-install.sh ios [udid]          an iPhone paired with this Mac
#   Scripts/dev-install.sh android [serial]    an Android phone with USB debugging, or an emulator
#
# Without a device argument it uses the only one connected, and lists them when there are
# several. The iPhone build signs with Scripts/apple-team.sh's team. It replaces a TestFlight
# install and keeps its sign-in, which lives in the Keychain.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
[[ -d web/node_modules ]] || npm --prefix web ci

case ${1:-} in
ios)
    team=$(Scripts/apple-team.sh)
    devices=$(xcrun devicectl list devices --quiet --json-output - | jq -r '.result.devices[]
        | select(.hardwareProperties.reality == "physical" and .connectionProperties.tunnelState != "unavailable")
        | "\(.hardwareProperties.udid) \(.deviceProperties.name)"')
    device=${2:-}
    if [[ -z $device ]]; then
        if [[ $(grep -c . <<<"$devices") != 1 ]]; then
            echo "Pass one iPhone's UDID. Reachable:" >&2
            echo "${devices:-  none; unlock the iPhone and check it is paired in Xcode}" >&2
            exit 1
        fi
        device=${devices%% *}
    fi
    log=.build/ios-device-build.log
    xcodebuild -project src-tauri/gen/apple/mergeright.xcodeproj -scheme mergeright_iOS \
        -destination "id=$device" -derivedDataPath src-tauri/gen/apple/build \
        -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" build > "$log" 2>&1 ||
        { grep -E "error:" "$log" | tail -5 >&2; echo "Full log: $log" >&2; exit 1; }
    app=src-tauri/gen/apple/build/Build/Products/debug-iphoneos/MergeRight.app
    # The iPhone answers "Busy" while it finishes a previous install or is waking up.
    for attempt in 1 2 3; do
        if xcrun devicectl device install app --device "$device" "$app" > .build/ios-install.log 2>&1; then
            break
        fi
        [[ $attempt = 3 ]] && { tail -5 .build/ios-install.log >&2; exit 1; }
        sleep 10
    done
    xcrun devicectl device process launch --terminate-existing --device "$device" com.fitzgeraldweb.mergeright
    ;;
android)
    export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
    adb=$ANDROID_HOME/platform-tools/adb
    if [[ -n ${2:-} ]]; then
        export ANDROID_SERIAL=$2
    elif [[ -z ${ANDROID_SERIAL:-} ]]; then
        devices=$("$adb" devices | awk 'NR > 1 && $2 == "device" {print $1}')
        if [[ $(grep -c . <<<"$devices") != 1 ]]; then
            echo "Pass one device serial. Connected:" >&2
            echo "${devices:-  none; see docs/releasing.md for USB debugging}" >&2
            exit 1
        fi
        export ANDROID_SERIAL=$devices
    fi
    # shellcheck source=Scripts/android.sh
    source Scripts/android.sh
    android_toolchain
    outputs=src-tauri/gen/android/app/build/outputs/apk
    # Gradle pads an APK it rewrites in place, so start from an empty output folder.
    rm -rf "$outputs"
    # Debug info makes the APK about four times larger and too big for a small emulator.
    CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_DEV_STRIP=debuginfo \
        cargo tauri android build --debug --apk --target aarch64 > .build/android-build.log 2>&1 ||
        { tail -30 .build/android-build.log >&2; exit 1; }
    if ! "$adb" install -r "$outputs/universal/debug/app-universal-debug.apk" > .build/android-install.log 2>&1; then
        if grep -q INSTALL_FAILED_UPDATE_INCOMPATIBLE .build/android-install.log; then
            echo "The phone has a MergeRight signed with another key, such as a release APK. Android" >&2
            echo "will not replace it. Uninstalling it, which also removes its sign-in, lets this install:" >&2
            echo "  $adb uninstall com.fitzgeraldweb.mergeright" >&2
        else
            cat .build/android-install.log >&2
        fi
        exit 1
    fi
    "$adb" shell am force-stop com.fitzgeraldweb.mergeright
    "$adb" shell monkey -p com.fitzgeraldweb.mergeright -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    ;;
*)
    echo "usage: $0 ios [udid] | android [serial]" >&2
    exit 2
    ;;
esac
