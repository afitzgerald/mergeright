#!/usr/bin/env bash
# Shared by the local release command and the manual Actions workflow.
desktop_dockerfile="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ubuntu.Dockerfile"
# shellcheck source=Scripts/release-jobs.sh
source "$(dirname "$desktop_dockerfile")/release-jobs.sh"

# Native Actions runners can install the same prebuilt CLI as ubuntu.Dockerfile
# without compiling the toolchain on every runner or modifying a global install.
install_tauri_cli() {
    mkdir -p "$1"
    local prefix
    prefix=$(cd "$1" && pwd)
    npm install --prefix "$prefix" --no-audit --no-fund --no-save --ignore-scripts @tauri-apps/cli@2.12.1
    export TAURI_CLI="$prefix/node_modules/.bin/tauri"
    "$TAURI_CLI" --version
}

tauri_build() {
    local cli=(cargo tauri)
    if [[ -n ${TAURI_CLI:-} ]]; then cli=("$TAURI_CLI"); fi
    run_with_slot build-slot "${cli[@]}" build "$@"
}

# Release builds embed the same files on every platform, including inside Docker.
build_release_ui() {
    [[ -d web/node_modules ]] || npm --prefix web ci --no-audit --no-fund
    run_with_slot build-slot npm --prefix web run build
    test -s web/dist/index.html
}

homebrew_release_version() (
    set -euo pipefail
    git fetch -q --no-tags origin main
    git show FETCH_HEAD:Casks/mergeright.rb | ruby -e '
      version = STDIN.read[/^  version "([0-9]+\.[0-9]+\.[0-9]+)"$/, 1]
      abort "The published MergeRight cask has no release version" unless version
      puts version'
)

mac_release_commit() (
    set -euo pipefail
    git fetch -q --no-tags origin "refs/tags/mac-v$1"
    git rev-parse 'FETCH_HEAD^{commit}'
)

# Resolve signing paths before changing into the installer snapshot.
# An existing custom Tauri configuration takes precedence over the bundled helper.
check_windows_signing() {
    local dir=${MERGERIGHT_WINDOWS_SIGN_DIR:-$HOME/.local/share/mergeright/windows-test-signing}
    if [[ $dir != /* ]]; then dir=$PWD/$dir; fi
    windows_config=${MERGERIGHT_WINDOWS_SIGN_CONFIG:-}
    windows_cert=
    if [[ -z $windows_config && $(uname -s) = Darwin && -s $dir/cert.pem ]]; then
        windows_cert=$dir/cert.pem
        if [[ -s $dir/tauri.json ]]; then
            windows_config=$dir/tauri.json
        elif [[ -s $dir/key.pem ]] && command -v osslsigncode >/dev/null; then
            windows_config=$(jq -cn --arg cmd "$(dirname "$desktop_dockerfile")/sign-windows.sh" --arg dir "$dir" \
                '{bundle:{windows:{signCommand:{cmd:$cmd,args:[$dir,"%1"]}}}}')
        fi
    fi
    if [[ -z $windows_config || ( $windows_config != "{"* && ! -s $windows_config ) ]]; then
        echo "Windows signing setup is missing. See docs/releasing.md." >&2
        exit 1
    fi
    if [[ $windows_config != "{"* && $windows_config != /* ]]; then windows_config=$PWD/$windows_config; fi
    # A valid JSON file can still leave Windows signing disabled.
    local json=$windows_config
    if [[ $windows_config != "{"* ]]; then
        if [[ $windows_config != *.json ]]; then return; fi
        json=$(<"$windows_config")
    fi
    if ! jq -e '.bundle.windows | (.signCommand.cmd? // .signCommand // .certificateThumbprint)
        | strings | test("\\S")' <<<"$json" >/dev/null; then
        echo "The Windows configuration does not specify a signing command or certificate." >&2
        exit 1
    fi
}

build_desktop_installer() (
    set -euo pipefail
    target=$1 version=$2 out=$3
    case "$target" in
        aarch64-unknown-linux-gnu) arch=arm64; bundle=deb ;;
        x86_64-unknown-linux-gnu) arch=amd64; bundle=deb ;;
        aarch64-pc-windows-msvc) arch=arm64; bundle=nsis ;;
        x86_64-pc-windows-msvc) arch=x64; bundle=nsis ;;
        *) echo "Unsupported installer target: $target" >&2; exit 2 ;;
    esac
    mkdir -p "$out"
    if [[ $(uname -s) = Darwin && $bundle = deb ]]; then
        run_with_slot build-slot docker buildx build --platform "linux/$arch" -f "$desktop_dockerfile" \
            --build-arg "VERSION=$version" --build-arg "XC_BUILD=${XC_BUILD:-}" \
            --build-arg "MERGERIGHT_GITHUB_CLIENT_ID=${MERGERIGHT_GITHUB_CLIENT_ID:-}" \
            --output "type=local,dest=$out" .
        test -s "$out/MergeRight-${version}-ubuntu-$arch.deb"
        return
    fi

    args=(--config "{\"version\":\"$version\",\"build\":{\"beforeBuildCommand\":null}}")
    if [[ $(uname -s) = Darwin ]]; then
        if command -v brew >/dev/null; then
            PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$PATH"
        fi
        args+=(--runner cargo-xwin)
    fi
    target_dir=${CARGO_TARGET_DIR:-$PWD/src-tauri/target}
    args+=(--target "$target" --bundles "$bundle")
    if [[ $bundle = nsis ]]; then
        if [[ -z ${windows_config:-} ]]; then check_windows_signing; fi
        if [[ -n $windows_cert ]]; then
            openssl x509 -in "$windows_cert" -outform DER -out "$out/MergeRight.cer"
        fi
        args+=(--config "$windows_config")
    fi
    tauri_build "${args[@]}" -- --locked
    path="$target_dir/$target/release/bundle/$bundle/MergeRight_${version}_${arch}"
    if [[ $bundle = deb ]]; then
        cp "$path.deb" "$out/MergeRight-${version}-ubuntu-$arch.deb"
    else
        cp "$path-setup.exe" "$out/MergeRight-${version}-windows-$arch-setup.exe"
    fi
)

# The Windows CLI writes generated schemas and Cargo holds a target lock.
# Give it a private source tree and target. Docker reads a separate snapshot
# so it cannot pick up files generated by another build halfway through.
start_installers() {
    local version=$1 out=$2 kind=${3:-both} os
    installer_sources=$(mktemp -d)
    for os in ubuntu windows; do
        [[ $kind = both || $kind = "$os" ]] || continue
        mkdir "$installer_sources/$os"
        rsync -aR --exclude=/src-tauri/gen --exclude=/src-tauri/target \
            src-tauri web/dist docs/keyboard.md LICENSE THIRD_PARTY_NOTICES.md WhatsNew.md \
            "$installer_sources/$os/"
        start_job "$os" build_installer_pair "$os" "$version" "$out"
    done
}

build_installer_pair() {
    local os=$1 version=$2 out=$3 target targets
    cd "$installer_sources/$os"
    if [[ $os = windows ]]; then
        export CARGO_TARGET_DIR="$CARGO_TARGET_DIR/windows"
        targets=(x86_64-pc-windows-msvc aarch64-pc-windows-msvc)
    else
        targets=(x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu)
    fi
    for target in "${targets[@]}"; do
        build_desktop_installer "$target" "$version" "$out"
    done
}

# Windows and Ubuntu share the desktop-vX.Y.Z release. The first kind published creates it,
# and the other uploads into it, so either can be published, or republished, on its own.
publish_desktop_installers() {
    local build=$1 version=$2 dir=$3 commit=$4 kind=${5:-both} assets=()
    if [[ $kind != ubuntu ]]; then
        assets+=("$dir/MergeRight-${version}-"windows-{x64,arm64}-setup.exe)
        if [[ -f $dir/MergeRight.cer ]]; then
            assets+=("$dir/MergeRight.cer#MergeRight.cer: Windows test certificate, not needed to install")
        fi
    fi
    if [[ $kind != windows ]]; then assets+=("$dir/MergeRight-${version}-"ubuntu-{amd64,arm64}.deb); fi
    publish_release_assets "desktop-v$version" "Windows and Ubuntu $version (build $build)" "$commit" "${assets[@]}"
}

# Windows, Ubuntu and Android share the same retry and draft checks.
publish_release_assets() {
    python3 "$(dirname "$desktop_dockerfile")/release-assets.py" publish "$@"
}
