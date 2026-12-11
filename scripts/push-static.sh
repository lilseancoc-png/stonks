#!/usr/bin/env bash
# Commit and push the page files a scheduled scan rendered (index.html, app.js,
# styles.css) after its data is already flushed to the private store.
#
# If main moved while the scan ran (a pull request merged mid-run, as on
# 2026-12-10 at 17:01 ET during the OI scan), the push is refused. Then land on
# the new main, render the page files again with its code and this run's data,
# and try again, three tries in all. Never publish page files rendered by the
# old code onto the new main. If the new main changed dependencies, stop with a
# warning: the data is published and the next build renders the pages.
#
# Usage: scripts/push-static.sh "<commit message>"
set -euo pipefail
MSG="${1:?commit message}"
BRANCH="${GITHUB_REF_NAME:-main}"
FILES=(index.html app.js styles.css)
BASE=$(git rev-parse HEAD)
git add "${FILES[@]}"
if git diff --cached --quiet; then
  echo "No static changes to commit."
  exit 0
fi
git commit -q -m "$MSG"
for attempt in 1 2 3; do
  if git push origin "HEAD:$BRANCH"; then
    echo "Pushed on attempt $attempt."
    exit 0
  fi
  echo "Push refused on attempt $attempt: $BRANCH moved. Rendering the page files again on the new $BRANCH."
  sleep $((attempt * 5))
  git fetch origin "$BRANCH"
  if ! git diff --quiet "$BASE" "origin/$BRANCH" -- package.json package-lock.json; then
    echo "::warning::$BRANCH changed dependencies during this run; the data is published and the next build renders the page files."
    exit 0
  fi
  git reset -q --hard "origin/$BRANCH"
  node scripts/regen-static.mjs
  git add "${FILES[@]}"
  if git diff --cached --quiet; then
    echo "No static changes to commit on the new $BRANCH."
    exit 0
  fi
  git commit -q -m "$MSG"
done
echo "Push failed after 3 attempts." >&2
exit 1
