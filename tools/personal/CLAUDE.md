# Personal fork of Nuvio TV Smart: how we work

This checkout is a personal fork of `NuvioMedia/NuvioTVSmart`. We add our own
features on top of upstream releases and build our own packages (mainly webOS).
Read this before you change branches, commit, sync or build.

The master copy of this file is `tools/personal/CLAUDE.md` on the
`personal-tools` branch. The root `CLAUDE.md` is an untracked copy, listed in
`.git/info/exclude`. `git mybuild` refreshes it. To change these rules, edit
the copy on `personal-tools`, commit and push it, then run `git mybuild`
(or `git show personal-tools:tools/personal/CLAUDE.md > CLAUDE.md`).

Claude skills work the same way: the master copies live in
`tools/personal/skills/<name>/SKILL.md` on `personal-tools`, and `git mybuild`
copies them into `.claude/skills/` (also in `.git/info/exclude`).

## Remotes

| Remote     | Repo                                           | Use                                             |
| ---------- | ---------------------------------------------- | ----------------------------------------------- |
| `origin`   | `alcidesbsilvaneto/NuvioTVSmart` (public fork) | Push our branches here                          |
| `upstream` | `NuvioMedia/NuvioTVSmart`                      | Fetch only. Its push URL is disabled on purpose |

Never push to upstream. Changes go upstream only through a pull request from
the fork, and only when the user asks for one. Upstream's CONTRIBUTING.md turns
down new features and UI changes unless a maintainer approved them first.

## Branches

| Branch           | What it is                                                | Rules                                                                                  |
| ---------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `main`           | Mirror of `upstream/main`                                 | Never commit to it. Update with `git switch main && git merge --ff-only upstream/main` |
| `feat/<name>`    | One feature each, based on an upstream release tag        | All our work goes here. Commit often. Push to origin                                   |
| `personal-tools` | Build script, feature list, this file                     | Only tooling. No app code                                                              |
| `personal`       | Generated: release tag + every feature                    | Never edit or commit by hand. `git mybuild` recreates it each run                      |
| `claude/*`       | Branches of other Claude sessions in `.claude/worktrees/` | Do not rebase or rewrite them. Another session may be working there                    |

Current features (see `tools/personal/features.txt`):

- `feat/nerd-stats`: player nerd stats panel (network speed, % downloaded, speed test button).
- `feat/dracula-theme`: Dracula theme with bat wordmark. It was cherry-picked
  from `claude/dracula-theme-nuvio-8094b6`, which a theme session started from
  `main`. If more theme commits land on that `claude/` branch, cherry-pick them
  onto `feat/dracula-theme` too.

## Start a new feature

```sh
git fetch upstream --tags
BASE=$(git tag -l --sort=-v:refname | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)
git switch -c feat/<name> "$BASE"
# ...work, commit...
git push -u origin feat/<name>
```

Then add `feat/<name>` to `tools/personal/features.txt` on `personal-tools`,
commit and push. Base features on the release tag, not on `upstream/main`.
Otherwise every unreleased upstream commit gets pulled into the build.

Keep each feature in its own branch. Do not stack features unless one truly
needs the other. In that case base it on that branch and say so here.

## Build a package

In Claude Code, `/release-build [webos|tizen|both]` runs the whole flow:
preflight checks, `git mybuild`, conflict and test fixes, and a report.

```sh
git mybuild              # webOS .ipk on the latest upstream release tag
git mybuild tizen        # Tizen .wgt (unsigned development build)
git mybuild both
git mybuild --base 1.5.4 # a specific release
git mybuild --base main  # upstream main instead of a release
git mybuild --skip-tests # package even if tests fail
git mybuild --push       # also push the rebuilt `personal` branch to the fork
```

Output: `test-builds/NuvioTV-webOS-<version>-personal.ipk` (or the Tizen
`.wgt`). Each run overwrites it. `*.ipk` and `*.wgt` are gitignored, so never
commit packages.

What it does: it fetches upstream and origin, then recreates `personal` from
the base in a private worktree at `.git/personal-build`. It merges each feature
from `features.txt`, runs `npm ci` when the lockfile changed, runs our
features' own tests (`*.personal.test.mjs`, even with `--skip-tests`), runs
`npm test` (log in `.git/personal-build-tests.log`), builds, copies the runtime
config into `dist/nuvio.env.js`, adds the update feed URL to that copy (see
"Updates on the TV") and packages. It never touches your own checkouts.
Only committed work on a feature branch ends up in the build.

`git mybuild` is a repo-local git alias. It runs the script straight from the
`personal-tools` branch, so it works from any branch or worktree. On a new
machine, set it up again (after `git fetch origin personal-tools`):

```sh
git config alias.mybuild '!f() { t=$(mktemp); git show personal-tools:tools/personal/my-build.sh > "$t" 2>/dev/null || git show origin/personal-tools:tools/personal/my-build.sh > "$t"; sh "$t" "$@"; s=$?; rm -f "$t"; exit $s; }; f'
git config rerere.enabled true
git config rerere.autoupdate true
```

Tests for our own features go in files named `*.personal.test.mjs`. The
build finds them itself, so they need no line in `package.json`: that line
changes on almost every release and would conflict each time.

## Updates on the TV

Since 1.6.2 the app updates itself on webOS. Upstream's updater installs
NuvioMedia's release, which would replace our build and drop our features.
`feat/personal-updates` makes the updater read `NUVIO_UPDATE_FEED_URL` from the
runtime config, and `git mybuild` adds that URL to the packaged
`nuvio.env.js` (from `tools/personal/update-feed.url`, or the
`NUVIO_UPDATE_FEED_URL` environment variable; set it empty for upstream's
feed). The keys file itself never changes.

The feed lives on the homeserver, LAN only, so the package with our keys never
leaves home. The `nuvio-autobuild` stack in the homelab repo
(`homeserver-kit/stacks/nuvio-autobuild`) checks upstream every few hours.
On a new release it runs `my-build.sh`, publishes the `.ipk` and a
`latest.json` shaped like GitHub's latest-release JSON at
`http://192.168.0.9:8787/`, and sends a Telegram message. On a merge conflict
or a failing test it sends the log instead and publishes nothing, except when
every failing test also fails on the bare release: then it builds with
`--skip-tests` and says so.

The updater compares version numbers only. A rebuild on the same upstream
release (a feature change, say) is not offered to the TV: install that one by
hand. The first build with `feat/personal-updates` also goes on by hand.

Install on the TV: the webOS package keeps the official app ID
(`space.nuvio.webos`), so it installs over the official app and keeps its data.
Use the Developer Mode app with `ares-install`, or `npm run install:webos` with
an `ares` device set up.

## Keys

The build needs the runtime config with the API keys (Supabase, TMDB, Trakt…).
It lives outside the repo at `~/.config/nuvio/nuvio.env.js` (override with
`NUVIO_ENV_FILE`). Never commit it, print its keys, or paste them anywhere.
To refresh it from an official release, the user runs this themselves:

```sh
gh release download <tag> --repo NuvioMedia/NuvioTVSmart --pattern 'NuvioTV-Tizen-*.wgt' -D /tmp/nuvio-rel
unzip -o -j /tmp/nuvio-rel/NuvioTV-Tizen-*.wgt nuvio.env.js -d ~/.config/nuvio/
```

Claude must not copy or extract these keys itself. Ask the user to run it.

## Keep up to date with upstream

A new upstream release needs no branch work. `git mybuild` picks the newest
tag and merges the features on top. Merging a feature based on an older tag
into a newer one is normal.

When a merge conflicts:

1. The script stops and lists the files. Resolve them in `.git/personal-build`,
   then `git add` and `git commit`.
2. Rerun `git mybuild`. rerere replays the fix from now on.
3. If the same feature keeps conflicting, rebase it onto the new tag so the fix
   lives in the feature itself:
   ```sh
   git switch feat/<name>
   git rebase --onto <new-tag> <old-tag> feat/<name>
   npm test
   git push --force-with-lease origin feat/<name>
   ```
   Only rebase `feat/*` branches. Never rebase `claude/*` branches.

Keep `main` in step: `git switch main && git merge --ff-only upstream/main`.

## Tests

Run the tests before you commit to a feature branch:

```sh
NODE_OPTIONS=--no-experimental-webstorage LC_ALL=en_US.UTF-8 TZ=UTC npm test
npm run lint
```

- Node 25+: without `--no-experimental-webstorage`,
  `scripts/test-plugin-settings-sync.mjs` crashes on the built-in
  `localStorage`. This is not a code bug.
- Locale: the rating dialog test expects `7.5`, so run with `LC_ALL=en_US.UTF-8`.
- `npm run test:android-parity` stops at its first failure. On 1.5.4 these
  already fail upstream, so do not chase them unless a change touches them:
  `test-oct16-ui-parity`, `test-tizen-matroska-audio-metadata`,
  `test-tizen-bitmap-subtitle`, `test-sidebar-focus-parity`.
- The pre-commit hook runs `prettier --check .`. Run
  `npx prettier --write <files>` before you commit.
- Add new `*.test.mjs` files to the `test` script in `package.json`.

## Code conventions that matter here

- TV-first: every control must work with a remote (focus, Enter, Back).
  Old Tizen/webOS engines are targets, so avoid `rgb(var(--x) / a)` and flex
  `gap`, and let the build handle `min()`/`clamp()`.
- New player settings go in `js/data/local/playerSettingsStore.js` (defaults
  and normalization). Settings UI goes in `settingsScreenPlaybackMarkup-*.js`
  and `settingsScreenPlaybackActions-*.js`.
- UI strings use `t(key, {}, "English fallback")`. Add the key to
  `res/values/strings.xml`.
- Prefer new files (for example `css/components-NN.css`,
  `js/ui/screens/player/<feature>.js`) over large edits to upstream files.
  That keeps merges with new releases small.
- Commits: conventional style (`feat(player): …`) with a body that says why.
- Commit or push only when the user asks, or as part of a flow above that they
  asked for.
