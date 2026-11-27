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

since=()
if [[ -n $previous_tag ]]; then since=(-f previous_tag_name="$previous_tag"); fi
gh api "repos/${GITHUB_REPOSITORY}/releases/generate-notes" \
  -f tag_name="$tag" ${since[@]+"${since[@]}"} -q .body > "$dir/notes.md"
# What's New drops a release with no items, and a version of internal changes only has none.
# A line of its own keeps the version in the list.
if ! grep -qE '^[*-] ' "$dir/notes.md"; then
    printf '\n### Other changes\n* Maintenance release with no changes you will notice\n' >> "$dir/notes.md"
fi
{
  echo "# build-${XC_BUILD:-${tag#build-}} $version"
  cat "$dir/notes.md"
  # Older versions only: this version is the section above, and its other releases carry the
  # same notes. A newer version, such as one this build is re-released after, is left out too.
  # Releases named without a version predate versioning and keep their tag as the heading.
  gh release list --repo "$GITHUB_REPOSITORY" --limit 40 --json tagName,name |
    jq -r --arg tag "$tag" --arg version "$version" '
      def parts: split(".") | map(tonumber);
      [.[] | select(.tagName != $tag)
        | ((.name | capture("(?<v>[0-9]+[.][0-9]+[.][0-9]+) [(]build (?<n>[0-9]+)[)]$")) // {}) as $m
        | {tag: .tagName, v: $m.v, n: $m.n}
        | select(.v == null or ((.v | parts) < ($version | parts)))]
      | reduce .[] as $r ([]; if $r.v != null and any(.[]; .v == $r.v) then . else . + [$r] end)
      | .[:9][] | [.tag, (if .v then "build-\(.n) \(.v)" else .tag end)] | @tsv' |
    while IFS=$'\t' read -r previous heading; do
        printf '\n# %s\n' "$heading"
        gh release view "$previous" --repo "$GITHUB_REPOSITORY" --json body -q .body
    done
} > "$dir/WhatsNew.md"
