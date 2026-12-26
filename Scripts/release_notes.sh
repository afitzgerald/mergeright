#!/usr/bin/env bash
# Writes the release notes for <tag> into <dir>, for Scripts/release.sh. <version> is the
# version every build type ships (0.1.3). <previous-tag>, when given, is the release the notes
# start after, normally the previous version's mac-v tag.
#   notes.md     GitHub's generated notes for the tag, grouped by .github/release.yml.
#                This is the GitHub release's body. Counting from the previous version, not the
#                newest release, gives each release of one version (Mac, Windows and Ubuntu,
#                Android, TestFlight) the same full notes.
#   WhatsNew.md  those notes, then one section per older version, newest first and at most
#                nine, each under "# build-N version". Both apps bundle it as WhatsNew.md.
#                src-tauri/src/whats_new.rs parses it. An upgrade that skips a few versions
#                still sees them all.
# Needs GH_TOKEN and GITHUB_REPOSITORY, which every Actions job has.
set -euo pipefail
tag=$1 dir=$2 version=$3 previous_tag=${4:-}

# One-platform rebuilds start from a tag that contains placeholder notes.
# Use the actual release body and build number, even if main has moved on.
if [[ $previous_tag = --published ]]; then
    published=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$tag")
    if ! XC_BUILD=$(jq -er --arg tag "$tag" --arg title "MergeRight $version" '
        select(.tag_name == $tag and .draft == false) | .name
        | capture("^(?<title>.*) [(]build (?<n>[0-9]+)[)]$") | select(.title == $title) | .n
    ' <<<"$published"); then
        echo "Cannot identify the published build for $tag." >&2
        exit 1
    fi
    echo "$XC_BUILD" > "$dir/build-number"
    jq -r '.body // ""' <<<"$published" > "$dir/notes.md"
else
    since=()
    if [[ -n $previous_tag ]]; then since=(-f previous_tag_name="$previous_tag"); fi
    target=$(git rev-parse HEAD)
    gh api "repos/${GITHUB_REPOSITORY}/releases/generate-notes" -f target_commitish="$target" \
      -f tag_name="$tag" ${since[@]+"${since[@]}"} -q .body > "$dir/notes.md"
fi
# What's New drops a release with no items, and a version of internal changes only has none.
# A line of its own keeps the version in the list.
if ! grep -qE '^[*-] ' "$dir/notes.md"; then
    printf '\n### Other changes\n* Maintenance release with no changes you will notice\n' >> "$dir/notes.md"
fi

# One response includes the bodies. Prefer the Mac notes over the often empty
# installer notes for the same version. Never bundle a draft or a later version.
gh api "repos/$GITHUB_REPOSITORY/releases?per_page=40" |
  jq --arg tag "$tag" --arg version "$version" '
    def parts: split(".") | map(tonumber);
    [.[] | select(.draft != true and .tag_name != $tag)
      | ((.name // "") | capture("(?<v>[0-9]+[.][0-9]+[.][0-9]+) [(]build (?<n>[0-9]+)[)]$") // {}) as $m
      | {tag: .tag_name, v: $m.v, n: $m.n, body: (.body // "")}
      | select(if .v then ((.v | parts) < ($version | parts)) else (.tag | test("^build-[0-9]+$")) end)]
    | group_by(.v // .tag) | map((map(select(.tag | startswith("mac-v"))) + .)[0])
    | sort_by(if .v then (.v | parts) else [-1, (.tag | ltrimstr("build-") | tonumber)] end)
    | reverse | .[:9]' > "$dir/history.json"

{
  echo "# build-${XC_BUILD:-${tag#build-}} $version"
  cat "$dir/notes.md"
  jq -r '.[] | (if .v then "build-\(.n) \(.v)" else .tag end) as $heading
    | "\n# \($heading)\n\(.body)"' "$dir/history.json"
} > "$dir/WhatsNew.md"
