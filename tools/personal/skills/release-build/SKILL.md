---
name: release-build
description: Build our personal Nuvio TV package (webOS .ipk or Tizen .wgt) on the newest upstream release, with every feature branch in tools/personal/features.txt merged on top. Use when the user says there is a new upstream release, asks to build or rebuild "with our changes", asks for an .ipk/.wgt, or says "mybuild". Handles merge conflicts, test failures and the final report.
argument-hint: "[webos|tizen|both] [--base <tag|main>] [--push]"
---

# Build a personal package on an upstream release

The heavy lifting is `git mybuild` (the script `tools/personal/my-build.sh` on
the `personal-tools` branch). This skill wraps it with the checks before and
the fixes after. Read the root `CLAUDE.md` first if it is not in context.

Pass the user's arguments straight to `git mybuild` (default: webOS on the
latest release tag). Add `--push` only when the user asks for it.

The homeserver stack `nuvio-autobuild` (homelab repo) already builds each
new release and publishes it to the TV's update feed (CLAUDE.md, "Updates on
the TV"). Use this skill when that build stopped (its Telegram message names
the conflict or test), or for a build by hand. After you fix a feature branch
and push it, the homeserver retries on its next check.

## 1. Preflight (read-only, run together)

From the main checkout (`git rev-parse --git-common-dir` gives `.git`):

```sh
git fetch upstream --tags --prune && git fetch origin --prune
git tag -l --sort=-v:refname | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | head -n 3
git log -1 --format='%h %s' personal 2>/dev/null   # what the last build was on
git show personal-tools:tools/personal/features.txt
test -f "${NUVIO_ENV_FILE:-$HOME/.config/nuvio/nuvio.env.js}" && echo env-ok
```

Then, for each feature in `features.txt`:

- `git rev-list --left-right --count feat/X...origin/feat/X`: the build uses the
  local branch when it exists. Say so if local is ahead (unpushed work goes in)
  or behind (the fork has commits the build will miss).
- Find the worktree that has it checked out (`git worktree list`) and run
  `git -C <path> status --short`. Uncommitted work is NOT in the build. Tell
  the user; do not commit it for them unless they ask.

For `feat/dracula-theme`, check the theme session's branch for new theme
commits (upstream commits merged there do not count):

```sh
git log --oneline --no-merges upstream/main..claude/dracula-theme-nuvio-8094b6
git cherry feat/dracula-theme claude/dracula-theme-nuvio-8094b6 upstream/main | grep '^+'
```

If there are new ones, ask before cherry-picking them onto `feat/dracula-theme`.

If the env file is missing, stop. Ask the user to run the commands in
CLAUDE.md, section Keys. Never read, copy or print that file.

## 2. Build

Run it in the background (it takes several minutes) and keep the exit code:

```sh
set -o pipefail; git mybuild <args> 2>&1 | grep -v '^npm warn' | tail -40
```

Without `pipefail` the pipe hides a failure behind exit code 0. Always read
the output, not only the exit code.

## 3. If a merge conflicts

The script stops and lists the files. The worktree is `.git/personal-build`,
left mid-merge on branch `personal`.

1. `git -C .git/personal-build diff <file>` for each file. Find out what
   upstream changed (`git log -p <old-tag>..<new-tag> -- <file>`) and what the
   feature changed (`git show feat/X -- <file>`).
2. Resolve so both intents survive. Prefer upstream's new structure and put
   the feature's lines back into it. Typical cases:
   - `package.json` `test` script: take upstream's line, then re-add the
     feature's own `*.test.mjs` files. Check with `node -e 'require("./package.json")'`.
   - Code upstream refactored: re-apply the feature's change to the new code.
     Keep the feature's behaviour the same unless the user agrees otherwise.
3. Check no markers remain (`grep -n '<<<<<<<\|>>>>>>>'`), then:
   ```sh
   git -C .git/personal-build add <files>
   git -C .git/personal-build -c core.hooksPath=/dev/null commit --no-edit
   ```
   rerere records the fix.
4. Rerun the build. rerere replays the fix, so the merge now passes.
5. Tell the user each conflict and how you resolved it, in a line or two.

If the same feature conflicts again on a later release, offer to rebase it
onto the new tag (CLAUDE.md, "Keep up to date with upstream"). That rewrites
a pushed branch with `--force-with-lease`, so ask first.

## 4. If tests fail

The log is `.git/personal-build-tests.log`. Find the first failing test.

- Check if it fails on the bare release too: in a scratch worktree on the tag,
  run only that test file with the same env
  (`NODE_OPTIONS=--no-experimental-webstorage LC_ALL=en_US.UTF-8 TZ=UTC`).
  If it fails there, it is upstream's. Say so.
- If only our merge fails, it is ours. Fix it on the feature branch (not in
  `personal`), run the tests, commit only if the user agrees, then rebuild.
- Use `--skip-tests` only when the user agrees.

## 5. Report

Keep it short:

- Release and version built, and the features merged (`==> Done:` line).
- The full absolute path of the folder that holds the package, on its own
  line in a code block, for example
  `/Users/<you>/Projetos/pessoais/nuvio/test-builds`. Get it with
  `cd "$(git rev-parse --git-common-dir)/.." && pwd`, plus `/test-builds`.
  Then the file name and its size (`ls -lh`).
- Conflicts resolved and anything skipped or still open.
- What was not checked (for example: not installed or tried on a TV).

Then offer, without doing it:

- Install on the TV: `npm run install:webos` (needs an `ares` device), or
  `ares-install <ipk>`. Ask first: it replaces the app on the TV.
- Push `personal` to the fork (`git mybuild --push` next time, or
  `git -C .git/personal-build push -f origin personal`).
- Fast-forward local `main` to upstream without switching branches:
  `git fetch . upstream/main:main` (refuses anything but a fast-forward).

## Rules

- Never push to `upstream`. Never edit or commit to `main` or `claude/*`.
- Fix feature code on its `feat/*` branch; `personal` is recreated each run.
- Never commit `*.ipk`, `*.wgt` or `nuvio.env.js`.
- The master copy of this skill is `tools/personal/skills/release-build/SKILL.md`
  on `personal-tools`. `git mybuild` copies it to `.claude/skills/`. Edit the
  master copy, commit and push it, then run `git mybuild`.
