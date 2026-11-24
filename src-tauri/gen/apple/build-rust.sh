#!/bin/sh
set -eu

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
cd "$SRCROOT/../.."
cargo_target_dir="${CARGO_TARGET_DIR:-target}"

set --
case "$CONFIGURATION" in
    release|Release) profile=release; set -- --release ;;
    *) profile=debug ;;
esac

for arch in $ARCHS; do
    case "$PLATFORM_NAME/$arch" in
        iphoneos/arm64) target=aarch64-apple-ios ;;
        iphonesimulator/arm64) target=aarch64-apple-ios-sim ;;
        iphonesimulator/x86_64) target=x86_64-apple-ios ;;
        *) echo "Unsupported iOS target: $PLATFORM_NAME/$arch" >&2; exit 1 ;;
    esac

    # MR_DEV_UI=1 (simulator debug only) builds without custom-protocol, so the app loads
    # build.devUrl (serve ui/ with `python3 -m http.server 1430 -d ui`) and a ui/ edit needs
    # only a relaunch. Device and release builds always embed ui/.
    features="--features custom-protocol"
    if [ "${MR_DEV_UI:-}" = 1 ] && [ "$PLATFORM_NAME" = iphonesimulator ] && [ "$profile" = debug ]; then
        features=""
        # tauri.conf.json has no devUrl, so only this mode loads ui/ from the local server.
        export TAURI_CONFIG='{"build":{"devUrl":"http://127.0.0.1:1430"}}'
    fi
    # shellcheck disable=SC2086
    cargo rustc --locked --lib --crate-type staticlib $features --target "$target" --target-dir "$cargo_target_dir" "$@"
    mkdir -p "$BUILT_PRODUCTS_DIR/$arch"
    cp "$cargo_target_dir/$target/$profile/libmergeright_lib.a" "$BUILT_PRODUCTS_DIR/$arch/libapp.a"
done
