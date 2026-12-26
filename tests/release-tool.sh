#!/usr/bin/env bash
# test_release.py symlinks these commands into an otherwise empty tool directory.
# The real shell scripts orchestrate a release against a local git origin.
set -euo pipefail
tool=${0##*/}
echo "$tool $*" >> "$STATE/events"

option() {
    local key=$1
    shift
    while [[ $1 != "$key" ]]; do shift; done
    echo "$2"
}

# Make a serialized run fail deterministically when the test requests overlap.
barrier() {
    touch "$STATE/$1"
    shift
    if [[ ${OVERLAP:-} = 1 ]]; then
        for marker in "$@"; do
            for ((i=0; i<200; i++)); do [[ -e $STATE/$marker ]] && break; sleep 0.05; done
            test -e "$STATE/$marker"
        done
    fi
}

case $tool in
    uname) if [[ $1 = -m ]]; then echo arm64; else echo Darwin; fi ;;
    npm)
        if [[ "$*" = *"run build" ]]; then
            mkdir -p web/dist
            echo "$XC_BUILD" > web/dist/index.html
            if [[ $RELEASE = 1 ]]; then
                cp WhatsNew.md "$STATE/notes"
            fi
        fi ;;
    cargo|tauri)
        if [[ $tool = tauri ]]; then set -- tauri "$@"; fi
        if [[ $1 = clean ]]; then exit; fi
        test "$(cat web/dist/index.html)" = "$XC_BUILD"
        config=$(option --config "$@")
        if [[ -f $config ]]; then config=$(cat "$config"); fi
        [[ $config = *'"beforeBuildCommand":null'* ]]
        if [[ $2 = android ]]; then
            dir=src-tauri/gen/android/app/build/outputs/apk/universal/release
            mkdir -p "$dir"
            echo apk > "$dir/app-universal-release.apk"
        elif [[ "$*" = *--target* ]]; then
            target=$(option --target "$@")
            barrier windows mac ubuntu
            [[ ${FAIL:-} != windows ]] || exit 19
            [[ $CARGO_TARGET_DIR = */windows ]]
            [[ $target = x86* ]] && arch=x64 || arch=arm64
            dir=$CARGO_TARGET_DIR/$target/release/bundle/nsis
            mkdir -p "$dir"
            echo installer > "$dir/MergeRight_${VERSION}_${arch}-setup.exe"
            for arg in "$@"; do
                if [[ $arg = *sign-windows.sh* ]]; then
                    helper=$(jq -r .bundle.windows.signCommand.cmd <<<"$arg")
                    identity=$(jq -r '.bundle.windows.signCommand.args[0]' <<<"$arg")
                    "$helper" "$identity" "$dir/MergeRight_${VERSION}_${arch}-setup.exe"
                fi
            done
        else
            barrier mac windows ubuntu
            dir=$CARGO_TARGET_DIR/release/bundle/macos/MergeRight.app/Contents
            mkdir -p "$dir/Resources"
            touch "$dir/Info.plist" "$dir/Resources/icon.icns"
            cp WhatsNew.md "$dir/Resources/"
        fi ;;
    colima)
        if [[ $1 = start ]]; then touch "$STATE/engine"; fi
        if [[ $1 = ssh && ${NO_ROSETTA:-} != 1 ]]; then echo enabled; fi ;;
    docker)
        case "$*" in
            info) [[ ${COLD_ENGINE:-} != 1 || -f $STATE/engine ]] ;;
            'ps -q') if [[ ${BUSY_ENGINE:-} = 1 ]]; then echo another-container; fi ;;
            'context show') echo "${DOCKER_CONTEXT:-default}" ;;
            'buildx inspect '*) if [[ ${FRESH:-} = 1 && $3 != --bootstrap ]]; then exit 1; fi ;;
            'buildx build '*)
                if [[ "$*" = *' --no-cache '* ]]; then
                    cat > "$STATE/rosetta-probe"
                    [[ ${FAIL:-} != rosetta-probe ]]
                    exit
                fi
                if [[ ${STALL:-} = 1 ]]; then
                    echo $$ > "$STATE/pid"
                    touch "$STATE/ubuntu"
                    exec sleep 60
                fi
                barrier ubuntu mac windows
                test "$(cat web/dist/index.html)" = "$XC_BUILD"
                out=$(option --output "$@")
                platform=$(option --platform "$@")
                echo deb > "${out#*dest=}/MergeRight-${VERSION}-ubuntu-${platform#linux/}.deb" ;;
        esac ;;
    openssl) echo cert > "$(option -out "$@")" ;;
    osslsigncode)
        if [[ $1 = sign ]]; then
            echo signed > "$(option -out "$@")"
        else
            [[ $1 = verify && ${FAIL:-} != signature ]]
        fi ;;
    PlistBuddy)
        case $2 in
            'Print :CFBundleShortVersionString') echo "$VERSION" ;;
            'Print :CFBundleIconFile') echo icon ;;
            'Print :CFBundleExecutable') echo MergeRight ;;
            'Print :ApplicationProperties:CFBundleShortVersionString') echo "$VERSION" ;;
            'Print :ApplicationProperties:CFBundleVersion') echo "$XC_BUILD${EXTRA_DIGIT:-}" ;;
            'Set :destination '*) echo "${2##* }" > "$3" ;;
        esac ;;
    ditto)
        if [[ $1 = -c ]]; then echo zip > "$5"; else cp -R "$1" "$2"; fi ;;
    xcrun)
        if [[ $1 = altool ]]; then echo '[{"bundleId":"example.app"}]'; fi
        if [[ $1 = stapler && $2 = staple && -d $3 ]]; then touch "$3/stapled"; fi ;;
    codesign)
        if [[ "$*" = *appstore.entitlements* ]]; then
            [[ "$*" = *'.xcarchive/Products/Applications/MergeRight.app' ]]
            test ! -e "${!#}/stapled"
        fi ;;
    xcodebuild)
        if [[ $1 = -project ]]; then
            test "$(option -configuration "$@")" = release
            [[ "$*" = *"CARGO_TARGET_DIR=$CARGO_TARGET_DIR XC_BUILD=$XC_BUILD "* ]]
        fi
        if [[ $1 = -exportArchive ]]; then
            options=$(option -exportOptionsPlist "$@")
            echo "export $(cat "$options")" >> "$STATE/events"
            if [[ $options = *mac.plist ]]; then
                barrier export-mac export-ios
                if [[ ${FAIL:-} = export ]]; then sleep 1; fi
                echo "mac export finished" >> "$STATE/events"
            else
                barrier export-ios export-mac
                [[ ${FAIL:-} != export ]] || exit 20
            fi
        fi ;;
    gh)
        case "$*" in
            "api "*"/commits/"*) echo '2020-01-01T00:00:00Z' ;;
            "api "*"/git/ref/tags/"*) printf 'commit\t%040d\n' 1 ;;
            "api --method PUT "*"/contents/Casks/"*)
                cat > "$STATE/cask"
                [[ ${FAIL:-} != cask ]] || exit 21 ;;
            "api "*"/releases/tags/mac-v"*"--jq "*)
                printf 'https://github.com/%s/releases/download/mac-v%s/MergeRight-%s-arm64.zip\tsha256:%064d\n' \
                    "$GITHUB_REPOSITORY" "$VERSION" "$VERSION" 1 ;;
            "api "*"/releases/tags/mac-v"*) cat "$STATE/mac.json" ;;
            "api "*"/releases/tags/"*)
                if [[ -n ${HTTP_ERROR:-} ]]; then echo "gh: error (HTTP $HTTP_ERROR)" >&2; exit 1; fi
                echo '2020-01-01T00:00:00Z' ;;
            "api "*"/releases/generate-notes "*) echo '* Current change' ;;
            "api "*"/releases?per_page="*) cat "$STATE/history.json" ;;
            "release view "*)
                if [[ ${FAIL:-} = lookup ]]; then echo "unreachable" >&2; exit 1; fi
                if [[ -f $STATE/installer.json ]]; then
                    cat "$STATE/installer.json"
                elif [[ ${EXISTING_RELEASE:-} = 1 ]]; then
                    jq -n --arg tag "$3" --arg sha "$(git rev-parse HEAD)" \
                        '{tagName:$tag,targetCommitish:$sha,isDraft:false,isPrerelease:false,assets:[]}'
                else
                    echo "release not found" >&2
                    exit 1
                fi ;;
            "release edit "*) [[ $* = *--draft=false* && $* = *--latest=false* ]] ;;
            "release create "*|"release upload "*)
                if [[ ${FAIL:-} = android-upload && $3 = android-v* ]]; then exit 23; fi
                for arg in "$@"; do
                    case $arg in /*|*.deb|*.apk|*.exe|*.cer*) test -s "${arg%%#*}" ;; esac
                done ;;
            *) exit 3 ;;
        esac ;;
    spctl|lipo|apksigner|SetFile|xattr|osascript) ;;
    *) echo "Unexpected tool $tool" >&2; exit 2 ;;
esac
