#!/usr/bin/env bash
# Writes the release notes for <tag> (build-<N>) into <dir>, for Scripts/release.sh:
#   notes.md     GitHub's generated notes for the tag, grouped by .github/release.yml.
#                This is the GitHub release's body.
#   WhatsNew.md  those notes plus the last nine releases', each under "# build-N", newest
#                first. Both apps bundle it as WhatsNew.md. src-tauri/src/whats_new.rs parses
#                it. Each release covers only the merges since the last one, so an upgrade
#                that skips a few would otherwise show just the latest.
# Needs GH_TOKEN and GITHUB_REPOSITORY, which every Actions job has.
set -euo pipefail
tag=$1 dir=$2

gh api "repos/${GITHUB_REPOSITORY}/releases/generate-notes" \
  -f tag_name="$tag" -q .body > "$dir/notes.md"
{
  echo "# build-${XC_BUILD:-${tag#build-}}"
  cat "$dir/notes.md"
  # Not this tag: a re-run after its release exists would list it twice.
  gh release list --repo "$GITHUB_REPOSITORY" --limit 10 --json tagName,name |
    jq -r --arg tag "$tag" '[.[] | select(.tagName != $tag) |
      [.tagName, (if (.tagName | test("^(mac|desktop)-v")) then
        (.name | capture("\\(build (?<n>[0-9]+)\\)$") | "build-" + .n)
        else .tagName end)]] | .[:9][] | @tsv' |
    while IFS=$'\t' read -r previous heading; do
        printf '\n# %s\n' "$heading"
        gh release view "$previous" --repo "$GITHUB_REPOSITORY" --json body -q .body
    done
} > "$dir/WhatsNew.md"
