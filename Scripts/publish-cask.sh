#!/usr/bin/env bash
# Publish an existing notarized release to the Casks directory on main.
set -euo pipefail
version=${1:?usage: Scripts/publish-cask.sh X.Y.Z}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
repo=${GITHUB_REPOSITORY:-$(gh repo view "$(git remote get-url origin)" --json nameWithOwner -q .nameWithOwner)}
[[ "$repo" =~ ^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]] || exit 2
# The repository is public, so Homebrew downloads the asset's plain release URL.
asset=$(gh api "repos/$repo/releases/tags/mac-v$version" \
    --jq ".assets[] | select(.name == \"MergeRight-$version-arm64.zip\") | [.browser_download_url,.digest] | @tsv")
read -r url digest <<< "$asset"
if ! [[ "$url" = "https://github.com/$repo/releases/download/mac-v$version/MergeRight-$version-arm64.zip" &&
        "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing notarized ZIP or SHA-256 for mac-v$version." >&2
    exit 1
fi

file=Casks/mergeright.rb
cask=$(cat <<CASK
cask "mergeright" do
  version "$version"
  sha256 "${digest#sha256:}"

  url "$url"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/$repo"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
CASK
)

# Use the observed blob SHA for a compare-and-swap update. A retry of an older
# release cannot roll the tap back, even if a second publisher races this one.
git fetch -q origin main
args=()
if sha=$(git rev-parse --verify "FETCH_HEAD:$file" 2>/dev/null); then
    current=$(git cat-file blob "$sha")
    if [[ "$current" = "$cask" ]]; then exit 0; fi
    previous=$(sed -nE 's/^  version "([0-9.]+)"$/\1/p' <<< "$current")
    if ! ruby -rrubygems -e 'exit(Gem::Version.new(ARGV[0]) > Gem::Version.new(ARGV[1]))' "$version" "$previous"; then
        echo "Refusing to replace cask version $previous with $version." >&2
        exit 1
    fi
    args=(-f "sha=$sha")
fi
printf '%s\n' "$cask" | base64 | tr -d '\n' | gh api --method PUT "repos/$repo/contents/$file" \
    -f branch=main -f "message=Update MergeRight cask to $version" -F content=@- \
    ${args[@]+"${args[@]}"} --silent
