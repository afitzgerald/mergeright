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
  echo "# $tag"
  cat "$dir/notes.md"
  # Not this tag: a re-run after its release exists would list it twice.
  for t in $(gh release list --repo "$GITHUB_REPOSITORY" --limit 10 --json tagName \
               -q ".[] | select(.tagName != \"$tag\") | .tagName" | head -n 9); do
    printf '\n# %s\n' "$t"
    gh release view "$t" --repo "$GITHUB_REPOSITORY" --json body -q .body
  done
} > "$dir/WhatsNew.md"
