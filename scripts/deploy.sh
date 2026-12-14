#!/usr/bin/env bash
# Deploy to the hosting by git: the `production` branch of the hosting repo is the
# FTP root (www/ = Blueboard, hyperscript/ = this app → hyperscript.andreallin.com).
# Only hyperscript/ is replaced; scripts in hyperscript/data/ are never tracked.
set -euo pipefail
cd "$(dirname "$0")/.."

REMOTE="git@www.andreallin.com:andreallin.com"
BRANCH="production"
DIR="hyperscript"

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "Error: uncommitted changes. Commit first, so the deploy matches a commit."
  exit 1
fi

npm test
npm run build
find dist -name '.DS_Store' -delete

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "==> Fetching $BRANCH"
git clone -q --depth 1 -b "$BRANCH" "$REMOTE" "$TMP"

echo "==> Replacing $DIR/"
rm -rf "${TMP:?}/$DIR"
mkdir "$TMP/$DIR"
cp -R dist/. "$TMP/$DIR/"

# Keep server-side data and the password file out of git
for line in "/$DIR/data/*" "!/$DIR/data/.htaccess" "/.htpasswd-*"; do
  grep -qxF -- "$line" "$TMP/.gitignore" 2>/dev/null || echo "$line" >> "$TMP/.gitignore"
done

cd "$TMP"
git add -A
if git diff --cached --quiet; then
  echo "No changes to deploy."
  exit 0
fi
git commit -q -m "Deploy hyperscript $(git -C "$OLDPWD" rev-parse --short HEAD)"
git push -q origin "$BRANCH"
echo "==> Deployed to https://$DIR.andreallin.com"
