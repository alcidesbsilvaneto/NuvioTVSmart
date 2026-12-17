#!/bin/sh
# Builds a personal package: an upstream release plus the feature branches in
# tools/personal/features.txt. Run it from anywhere in the repo with:
#
#   git mybuild [webos|tizen|both] [--base <tag|main|ref>] [--skip-tests] [--push]
#
# It never touches your own checkouts. It works in a private worktree at
# .git/personal-build, recreates the `personal` branch there, merges the
# features, tests, builds, adds your runtime config, and packages into
# test-builds/ of the main checkout.
set -eu

usage() {
  cat <<'EOF'
Usage: git mybuild [webos|tizen|both] [options]
  webos|tizen|both   platform to package (default: webos)
  --base <ref>       upstream base: a release tag such as 1.5.4, or "main"
                     (default: the latest upstream release tag)
  --skip-tests       skip npm test
  --push             push the rebuilt `personal` branch to your fork (origin)
  -h, --help         show this help
Env:
  NUVIO_ENV_FILE     runtime config with the API keys
                     (default: ~/.config/nuvio/nuvio.env.js)
  NUVIO_UPDATE_FEED_URL
                     where the app checks for updates (default: the URL in
                     tools/personal/update-feed.url; set it empty to keep
                     upstream's GitHub releases)
EOF
}

PLATFORM=webos
BASE=""
SKIP_TESTS=0
PUSH=0
while [ $# -gt 0 ]; do
  case "$1" in
    webos | tizen | both) PLATFORM=$1 ;;
    --base)
      [ $# -ge 2 ] || { echo "--base needs a value" >&2; exit 2; }
      BASE=$2
      shift
      ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --push) PUSH=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

COMMON=$(cd "$(git rev-parse --git-common-dir)" && pwd)
REPO=$(dirname "$COMMON")
BUILD="$COMMON/personal-build"
ENV_FILE=${NUVIO_ENV_FILE:-$HOME/.config/nuvio/nuvio.env.js}
OUT_DIR="$REPO/test-builds"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ -f "$ENV_FILE" ] || die "Missing runtime config: $ENV_FILE
Put the nuvio.env.js with the API keys there (see CLAUDE.md, section Keys)."

say "Fetching upstream and your fork"
git fetch -q upstream --tags --prune
git fetch -q origin --prune

tools_ref=personal-tools
git rev-parse -q --verify "refs/heads/$tools_ref" >/dev/null || tools_ref=origin/personal-tools

if [ -z "$BASE" ]; then
  BASE=$(git tag -l --sort=-v:refname | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)
  [ -n "$BASE" ] || die "No release tag found. Pass --base."
elif [ "$BASE" = main ]; then
  BASE=upstream/main
fi
git rev-parse -q --verify "$BASE^{commit}" >/dev/null || die "Unknown base: $BASE"

FEATURES=$(git show "$tools_ref:tools/personal/features.txt" | sed -e 's/#.*//' -e 's/[[:space:]]//g' | grep -v '^$' || true)

# Refresh the root CLAUDE.md from the versioned copy. It stays untracked.
git show "$tools_ref:tools/personal/CLAUDE.md" > "$REPO/CLAUDE.md"
grep -qx 'CLAUDE.md' "$COMMON/info/exclude" 2>/dev/null || echo 'CLAUDE.md' >> "$COMMON/info/exclude"

# Install the Claude skills from the versioned copy into .claude/skills/.
# They stay untracked too.
if git cat-file -e "$tools_ref:tools/personal/skills" 2>/dev/null; then
  mkdir -p "$REPO/.claude/skills"
  git archive "$tools_ref" tools/personal/skills | tar -x -C "$REPO/.claude/skills" --strip-components=3
  grep -qx '.claude/skills/' "$COMMON/info/exclude" 2>/dev/null || echo '.claude/skills/' >> "$COMMON/info/exclude"
fi

say "Preparing build worktree on $BASE"
if [ ! -d "$BUILD" ]; then
  git worktree prune
  git worktree add -q --detach "$BUILD" "$BASE"
fi
git -C "$BUILD" merge --abort 2>/dev/null || true
git -C "$BUILD" reset -q --hard
git -C "$BUILD" clean -fdxq -e node_modules
git -C "$BUILD" checkout -q -B personal "$BASE"

for feature in $FEATURES; do
  ref=$feature
  git rev-parse -q --verify "refs/heads/$feature" >/dev/null || ref="origin/$feature"
  git rev-parse -q --verify "$ref^{commit}" >/dev/null || die "Feature branch not found: $feature"
  ahead=$(git rev-list --count "$BASE..$ref")
  say "Merging $feature ($ref, $ahead commits not in $BASE)"
  if ! git -C "$BUILD" -c core.hooksPath=/dev/null merge -q --no-ff --no-edit -m "personal: merge $feature" "$ref"; then
    if [ -z "$(git -C "$BUILD" diff --name-only --diff-filter=U)" ]; then
      echo "    conflicts resolved from git rerere"
      git -C "$BUILD" -c core.hooksPath=/dev/null commit -q --no-edit
    else
      die "Merge conflict while merging $feature into $BASE.
Files:
$(git -C "$BUILD" diff --name-only --diff-filter=U | sed 's/^/  /')
Fix it in $BUILD (edit, git add, git commit), then rerun: git rerere
remembers the fix. Or rebase $feature onto $BASE (see CLAUDE.md)."
    fi
  fi
done

cd "$BUILD"
VERSION=$(node -p 'require("./package.json").version')

LOCK_HASH=$(shasum package-lock.json | cut -d' ' -f1)
if [ ! -d node_modules ] || [ "$(cat node_modules/.personal-lock-hash 2>/dev/null || true)" != "$LOCK_HASH" ]; then
  say "Installing dependencies"
  npm ci --no-audit --no-fund
  echo "$LOCK_HASH" > node_modules/.personal-lock-hash
fi

# Node 25+ ships a broken global localStorage; the tests bring their own.
if node --no-experimental-webstorage -e 0 2>/dev/null; then
  NODE_OPTIONS="${NODE_OPTIONS:-} --no-experimental-webstorage"
  export NODE_OPTIONS
fi

# Our features' own tests are named *.personal.test.mjs, so they need no line in
# package.json (that line conflicts on almost every release). They always run,
# even with --skip-tests: they are quick and cover only our code.
PERSONAL_TESTS=$(find js scripts -name '*.personal.test.mjs' 2>/dev/null | sort)
if [ -n "$PERSONAL_TESTS" ]; then
  say "Running our features' tests"
  # shellcheck disable=SC2086 # one path per word
  LC_ALL=en_US.UTF-8 TZ=UTC node --test $PERSONAL_TESTS > "$COMMON/personal-build-own-tests.log" 2>&1 ||
    die "Our features' tests failed. Log: $COMMON/personal-build-own-tests.log"
  echo "    $(echo "$PERSONAL_TESTS" | wc -l | tr -d ' ') files passed"
fi

if [ "$SKIP_TESTS" -eq 0 ]; then
  say "Running tests"
  LC_ALL=en_US.UTF-8 TZ=UTC npm test > "$COMMON/personal-build-tests.log" 2>&1 ||
    die "Tests failed. Log: $COMMON/personal-build-tests.log
Rerun with --skip-tests to package anyway."
  echo "    tests passed"
fi

say "Building"
npm run build
cp "$ENV_FILE" dist/nuvio.env.js

# Point the app's updater at our own feed (feat/personal-updates reads it).
# Appended to the copy, so the keys file itself never changes.
if [ "${NUVIO_UPDATE_FEED_URL+set}" = set ]; then
  FEED_URL=$NUVIO_UPDATE_FEED_URL
else
  FEED_URL=$(git show "$tools_ref:tools/personal/update-feed.url" 2>/dev/null |
    sed -e 's/#.*//' -e 's/[[:space:]]//g' | grep -v '^$' | head -n 1 || true)
fi
if [ -n "$FEED_URL" ]; then
  FEED_JSON=$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$FEED_URL")
  cat >> dist/nuvio.env.js <<EOF

;(function personalUpdateFeed() {
  var root = typeof globalThis !== "undefined" ? globalThis : window;
  root.__NUVIO_ENV__ = root.__NUVIO_ENV__ || {};
  root.__NUVIO_ENV__.NUVIO_UPDATE_FEED_URL = $FEED_JSON;
}());
EOF
  echo "    update feed: $FEED_URL"
fi

mkdir -p "$OUT_DIR"
package() {
  platform=$1
  marker="$COMMON/personal-build.marker"
  : > "$marker"
  say "Packaging $platform"
  if [ "$platform" = webos ]; then
    node scripts/package-webos.mjs
    ext=ipk
    label=webOS
  else
    node scripts/package-tizen.mjs
    ext=wgt
    label=Tizen
  fi
  produced=$(find "$BUILD" -maxdepth 2 -name "*.$ext" -newer "$marker" -not -path "*/node_modules/*" | head -n 1)
  [ -n "$produced" ] || die "No .$ext was produced."
  target="$OUT_DIR/NuvioTV-$label-$VERSION-personal.$ext"
  mv "$produced" "$target"
  echo "    $target"
}
case "$PLATFORM" in
  both) package webos; package tizen ;;
  *) package "$PLATFORM" ;;
esac

if [ "$PUSH" -eq 1 ]; then
  say "Pushing personal to your fork"
  git -C "$BUILD" push -q -f origin personal
fi

say "Done: $VERSION on $BASE with: $(echo $FEATURES)"
