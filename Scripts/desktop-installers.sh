#!/usr/bin/env bash
# Shared by the local release command and the manual Actions workflow.
desktop_dockerfile="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ubuntu.Dockerfile"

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
        docker buildx build --platform "linux/$arch" -f "$desktop_dockerfile" \
            --build-arg "VERSION=$version" --build-arg "XC_BUILD=${XC_BUILD:-}" \
            --build-arg "MERGERIGHT_GITHUB_CLIENT_ID=${MERGERIGHT_GITHUB_CLIENT_ID:-}" \
            --output "type=local,dest=$out" .
        return
    fi

    command=(cargo tauri build)
    if [[ $(uname -s) = Darwin ]]; then
        PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$PATH"
        command+=(--runner cargo-xwin)
    fi
    target_dir=${CARGO_TARGET_DIR:-$PWD/src-tauri/target}
    config=$(mktemp -d)
    trap 'rm -f "$config/version.json"; rmdir "$config"' EXIT
    printf '{"version":"%s"}\n' "$version" > "$config/version.json"
    command+=(--target "$target" --bundles "$bundle" --config "$config/version.json")
    if [[ $bundle = nsis ]]; then
        signing_config=${MERGERIGHT_WINDOWS_SIGN_CONFIG:-}
        if [[ -z $signing_config && $(uname -s) = Darwin ]]; then
            signing_dir="$HOME/.local/share/mergeright/windows-test-signing"
            if [[ -s $signing_dir/tauri.json && -s $signing_dir/cert.pem ]]; then
                signing_config="$signing_dir/tauri.json"
                openssl x509 -in "$signing_dir/cert.pem" -outform DER \
                    -out "$out/MergeRight.cer"
            fi
        fi
        if [[ -z $signing_config ]]; then
            echo "Windows signing setup is missing. See docs/releasing.md." >&2
            exit 1
        fi
        command+=(--config "$signing_config")
    fi
    "${command[@]}" -- --locked
    path="$target_dir/$target/release/bundle/$bundle/MergeRight_${version}_${arch}"
    if [[ $bundle = deb ]]; then
        cp "$path.deb" "$out/MergeRight-${version}-ubuntu-$arch.deb"
    else
        cp "$path-setup.exe" "$out/MergeRight-${version}-windows-$arch-setup.exe"
    fi
)

# $3 picks the installers: windows, ubuntu, or both (the default).
build_desktop_installers() {
    local version=$1 out=$2 kind=${3:-both} target targets=()
    if [[ $kind != ubuntu ]]; then targets+=(x86_64-pc-windows-msvc aarch64-pc-windows-msvc); fi
    if [[ $kind != windows ]]; then targets+=(x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu); fi
    for target in "${targets[@]}"; do
        build_desktop_installer "$target" "$version" "$out"
    done
}

# Windows and Ubuntu share the desktop-vX.Y.Z release. The first kind published creates it,
# and the other uploads into it, so either can be published, or republished, on its own.
publish_desktop_installers() {
    local build=$1 version=$2 dir=$3 commit=$4 kind=${5:-both} assets=()
    if [[ $kind != ubuntu ]]; then
        # The text after `#` is the name the release page shows for the certificate.
        assets+=("$dir/MergeRight-${version}-"windows-{x64,arm64}-setup.exe
            "$dir/MergeRight.cer#MergeRight.cer: Windows test certificate, not needed to install")
    fi
    if [[ $kind != windows ]]; then assets+=("$dir/MergeRight-${version}-"ubuntu-{amd64,arm64}.deb); fi
    if gh release view "desktop-v$version" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
        gh release upload "desktop-v$version" --repo "$GITHUB_REPOSITORY" --clobber "${assets[@]}"
    else
        gh release create "desktop-v$version" --repo "$GITHUB_REPOSITORY" --target "$commit" \
            --title "Windows and Ubuntu $version (build $build)" --generate-notes --latest=false "${assets[@]}"
    fi
}
