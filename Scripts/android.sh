#!/usr/bin/env bash
# Sourced by Scripts/release.sh. Builds and publishes the Android APK.

# Finds the JDK, SDK and NDK: Android Studio's own JDK and the newest installed NDK.
android_toolchain() {
    local studio_jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    if [[ -z ${JAVA_HOME:-} && -d $studio_jdk ]]; then
        export JAVA_HOME=$studio_jdk
    fi
    export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
    if [[ -z ${NDK_HOME:-} ]]; then
        NDK_HOME=$(find "$ANDROID_HOME/ndk" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -V | tail -1 || true)
        export NDK_HOME
    fi
    if [[ ! -d $ANDROID_HOME || -z $NDK_HOME ]]; then
        echo "Install the Android SDK and NDK, or set ANDROID_HOME and NDK_HOME." >&2
        return 1
    fi
}

# The toolchain, and the release keystore and its password. A publishing run must sign.
# A local build without a keystore is left unsigned, with a warning.
android_env() {
    android_toolchain || return 1
    local default_keystore="$HOME/.private_keys/mergeright-android.p12"
    if [[ -z ${ANDROID_KEYSTORE_PATH:-} && -f $default_keystore ]]; then
        ANDROID_KEYSTORE_PATH=$default_keystore
    fi
    if [[ -z ${ANDROID_KEYSTORE_PATH:-} ]]; then
        if [[ $RELEASE = 1 ]]; then
            echo "Set ANDROID_KEYSTORE_PATH to the release keystore; see docs/releasing.md." >&2
            return 1
        fi
        echo "WARNING: ANDROID_KEYSTORE_PATH is unset, so the APK is unsigned." >&2
        return 0
    fi
    if [[ ! -f $ANDROID_KEYSTORE_PATH ]]; then
        echo "The Android keystore is missing: $ANDROID_KEYSTORE_PATH" >&2
        return 1
    fi
    if [[ -z ${ANDROID_KEYSTORE_PASSWORD:-} ]]; then
        ANDROID_KEYSTORE_PASSWORD=$(security find-generic-password -s mergeright-android-keystore -w) || {
            echo "Set ANDROID_KEYSTORE_PASSWORD, or store it in the login keychain under mergeright-android-keystore." >&2
            return 1
        }
    fi
    export ANDROID_KEYSTORE_PATH ANDROID_KEYSTORE_PASSWORD
}

# Builds the 64-bit ARM release APK at version $1 into directory $2.
build_android_apk() (
    set -euo pipefail
    version=$1 out=$2
    outputs=src-tauri/gen/android/app/build/outputs/apk
    # Gradle pads an APK it rewrites in place, so start from an empty output folder.
    rm -rf "$outputs"
    config=$(mktemp -d)
    trap 'rm -f "$config/version.json"; rmdir "$config"' EXIT
    printf '{"version":"%s"}\n' "$version" > "$config/version.json"
    # tauri's build script writes the Kotlin glue (TauriActivity and friends) into this project,
    # and a fresh checkout such as ./desktop publish's has none. The script reads where to write
    # from WRY_ANDROID_KOTLIN_FILES_OUT_DIR but does not declare it (rerun-if-env-changed), so
    # kache treats a run recorded in another checkout as a match: it replays that run, or seeds
    # its unit into this target, and the glue never lands here. When the glue is missing, clean
    # tauri and run build scripts uncached for this one build. Compiles still use kache.
    if ! compgen -G "src-tauri/gen/android/app/src/main/java/*/*/*/generated/TauriActivity.kt" >/dev/null; then
        cargo clean --manifest-path src-tauri/Cargo.toml --release --target aarch64-linux-android -p tauri
        export KACHE_BUILD_SCRIPT_CACHE=0
    fi
    cargo tauri android build --apk --target aarch64 --config "$config/version.json"
    mkdir -p "$out"
    name="MergeRight-${version}-android-arm64"
    if [[ -n ${ANDROID_KEYSTORE_PATH:-} ]]; then
        apk="$outputs/universal/release/app-universal-release.apk"
        apksigner=$(find "$ANDROID_HOME/build-tools" -name apksigner -type f | sort -V | tail -1)
        "$apksigner" verify --print-certs "$apk"
        cp "$apk" "$out/$name.apk"
    else
        cp "$outputs/universal/release/app-universal-release-unsigned.apk" "$out/$name-unsigned.apk"
    fi
)

# Creates the android-vX.Y.Z release, or replaces its APK when the release already exists, so a
# failed upload or a rebuild can be published again.
publish_android_apk() {
    local build=$1 version=$2 dir=$3 commit=$4
    local apk="$dir/MergeRight-${version}-android-arm64.apk"
    if gh release view "android-v$version" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
        gh release upload "android-v$version" --repo "$GITHUB_REPOSITORY" --clobber "$apk"
    else
        gh release create "android-v$version" --repo "$GITHUB_REPOSITORY" --target "$commit" \
            --title "Android $version (build $build)" --generate-notes "$apk"
    fi
}
