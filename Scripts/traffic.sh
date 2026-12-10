#!/usr/bin/env bash
# Prints who visited the repository in the last 14 days and how often each release asset was
# downloaded. GitHub keeps traffic for 14 days only, so run this every week or two if you want
# a record. Needs push access to the repository.
set -euo pipefail

repo=${GITHUB_REPOSITORY:-$(gh repo view "$(git remote get-url origin)" --json nameWithOwner -q .nameWithOwner)}
api() { gh api "repos/$repo/$1" --jq "$2"; }

echo "Views:  $(api traffic/views '"\(.count) from \(.uniques) visitors"')"
echo "Clones: $(api traffic/clones '"\(.count) from \(.uniques) cloners"')"
echo
echo "Referrers (views, visitors, source):"
api traffic/popular/referrers '.[] | "  \(.count)\t\(.uniques)\t\(.referrer)"'
echo
echo "Pages (views, visitors, path):"
api traffic/popular/paths '.[] | "  \(.count)\t\(.uniques)\t\(.path)"'
echo
echo "Downloads (count, release, asset):"
# shellcheck disable=SC2016 # $tag is a jq variable.
gh api --paginate "repos/$repo/releases" \
    --jq '.[] | .tag_name as $tag | .assets[] | "  \(.download_count)\t\($tag)\t\(.name)"'
