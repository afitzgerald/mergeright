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
            --build-arg "VERSION=$version" --output "type=local,dest=$out" .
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
    "${command[@]}" --target "$target" --bundles "$bundle" --config "$config/version.json" -- --locked
    path="$target_dir/$target/release/bundle/$bundle/MergeRight_${version}_${arch}"
    if [[ $bundle = deb ]]; then
        cp "$path.deb" "$out/MergeRight-${version}-ubuntu-$arch.deb"
    else
        cp "$path-setup.exe" "$out/MergeRight-${version}-windows-$arch-setup.exe"
    fi
)

build_desktop_installers() {
    local version=$1 out=$2 target
    for target in x86_64-pc-windows-msvc aarch64-pc-windows-msvc x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu; do
        build_desktop_installer "$target" "$version" "$out"
    done
}

publish_desktop_installers() {
    local build=$1 version=$2 dir=$3 commit=$4
    gh release create "desktop-v$version" --repo "$GITHUB_REPOSITORY" --target "$commit" \
        --title "Windows and Ubuntu $version (build $build)" --generate-notes \
        "$dir/MergeRight-${version}-"ubuntu-{amd64,arm64}.deb "$dir/MergeRight-${version}-"windows-{x64,arm64}-setup.exe
}
