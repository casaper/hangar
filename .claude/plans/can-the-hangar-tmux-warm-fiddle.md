# Plan items

- [x] [Base-sync mark on the footer](#base-sync-mark-on-the-footer) - the bar says whether the branch has everything its base has
- [x] [Background base fetch](#background-base-fetch) - keeps origin/<base> fresh every ~2 min without blocking the bar
- [x] [Config, tests and docs](#config-tests-and-docs) - TTL key, real-git tests, the skills' reference files

# Context

The clone footer (pane border, drawn by the generated `clone-tmux-status.sh footer`) shows `⇡N⇣N`
against the branch's own upstream, but nothing about whether the branch is behind `master` — the
question that decides whether a catch-up/rebase is due. The user wants that on the footer,
refreshed about every 2 minutes, and for a stacked branch both hops: branch vs its PR target, and
the target vs master.

# Base-sync mark on the footer

In `app/src/generate/tmux-status-sh.ts`, `footer)` arm, replacing the current `→ $target` tail:

- Base = the stored PR target (`branch.<b>.hangarPrTarget`, already read) when set and not the
  default branch, else `DEFAULT_BRANCH`. Nothing on the default branch itself or a detached HEAD.
- Per hop, `git rev-list --count HEAD..origin/<base>` (read-only, local refs; cheap):
  `0` → `=<base>`, `N` → `↓N <base>`. New `GLYPHS.inSync '='` / `GLYPHS.baseBehind '↓'` — ink,
  single-width, per the header's "glyphs, never colour" rule.
- Stacked: a second hop `origin/<target>..origin/<default>` appended.
  Rendering:
  - plain: `· feature/x ↓12 master` / `· feature/x =master`
  - stacked: `· feature/y ↓3 feat-a =master` (y is 3 behind feat-a; feat-a has all of master)
- A missing `origin/<base>` ref (never fetched, or target deleted) → that hop is omitted, never
  guessed. Branch is cut to `BRANCH_MAX` before this, as today.

# Background base fetch

Same shape as the `pr)` arm's refresh (TTL stamp + `mkdir` lock + stale-lock sweep + detached,
all descriptors closed), but plain git, no Node:

- State under `.hangar/base-fetch/` (new `hangar.paths.baseFetch` in `src/hangar.ts`): `<clone>`
  holds the epoch of the last start, `.lock-<clone>/at` the lock.
- When `now - last >= BASE_FETCH_TTL`, and the clone is not mid-rebase/merge (the `git_dir`
  check the footer already does), spawn detached:
  `GIT_TERMINAL_PROMPT=0 git -C <dir> fetch --quiet --no-tags --no-write-fetch-head
  --no-auto-maintenance origin <default> [<target>]` — updates only `refs/remotes/origin/…`,
  never FETCH_HEAD (a user's `git pull` is untouched), never the working tree. SSH runs with
  `BatchMode=yes` only if `GIT_SSH_COMMAND` is unset, so a missing key fails silently instead of
  hanging. Stale lock after 300 s, like `PR_LOCK_STALE_SECONDS`.
- On the default branch the fetch also runs, which makes the existing `⇣N` vs upstream fresh too.
- The stamp is written at spawn, so a failing fetch (offline) retries at the next TTL, not every
  10 s. The fresh count appears at the next redraw (≤10 s later).
- Header comment in the generated script and the TS file: why fetch here is safe
  (`--no-write-fetch-head`, remote-tracking refs only, lock serialises panes), and the one
  residual race — a concurrent hand-typed fetch in that clone can hit `origin/master.lock` once.

# Config, tests and docs

- `config/schema.ts`: `forge.baseFetchTtlSeconds: z.int().min(30).optional()`, default 120 in a
  `baseFetchTtlSeconds(hangar)` helper beside `prCacheTtlSeconds` in `pr-cache.ts` (or a small
  `base-fetch.ts`); `hangar config schema --check` + write; `hangar.config.example.yaml` comment.
- `test/clone-bar.test.ts` (real git, like the commit-gate test at line 188): a bare "origin" with
  master; clone on a feature branch → `=master`; push a commit to origin master + update the
  remote ref → `↓1 master`; stacked target → two hops; default branch → no mark; a stamp younger
  than the TTL → no fetch spawned (stub `git` not needed: assert stamp/lock untouched).
- `pnpm golden` if the generated script is snapshotted.
- Docs: `.claude/skills/hangar-ops/reference/colours-and-terminal.md` (footer glyph legend),
  `.claude/skills/hangar-internals/reference/terminal-and-sessions.md` (why the bar fetches),
  root `CLAUDE.md` only if it lists footer glyphs (check).

# Verification

1. All gates from `app/CLAUDE.md` (`pnpm test`, `golden`, `scan`, typecheck, lint, format:check)
   plus `hangar config schema --check`.
2. `hangar colours sync` regenerates `clone-tmux-status.sh`; run it by hand:
   `./clone-tmux-status.sh footer clone_0N "$PWD/clone_0N"` for a clone on a feature branch and
   one on master — mark shows, `.hangar/base-fetch/clone_0N` stamp appears, `git -C clone_0N
   reflog show origin/master` shows the fetch, no FETCH_HEAD mtime change.
3. Live bar in the hangar tmux: the footer picks it up within 10 s (no tmux restart — the format
   is unchanged, only the script).
4. Commit on `main` per item with the plan staged (`git add -f`), final commit `git rm`s the plan.
