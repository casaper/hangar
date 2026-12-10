# One hangar mode at the root, a singleton tmux session, committed plans

# Plan items

- [x] [Move this plan to the root and commit it](#move-this-plan-to-the-root-and-commit-it)
- [x] [One mode, root only](#one-mode-root-only)
- [x] [Remove the plan archive](#remove-the-plan-archive)
- [x] [hangar up and hangar down](#hangar-up-and-hangar-down)
- [x] [Hangar palette and VS Code picker](#hangar-palette-and-vs-code-picker)
- [ ] [Docs sweep](#docs-sweep)
- [ ] Finalise: `git rm .claude/plans/<this plan>`, alone in its own commit

## Context

The hangar has two hangar-root modes. Operator mode runs at the root, drives the fleet, and
cannot edit `app/**`. Developer mode runs in `app/` and changes the CLI. The user never used
operator mode and wants one mode that can do both. Decisions from the Q&A:

- **One mode, started at the hangar root only.** The shim gives the mode at exactly the root.
  Everywhere else, `app/` included, it hands over the real `claude` untouched. It also hands
  over untouched inside a Claude session (`$CLAUDECODE`) and for a subcommand.
- **Memory:** root sessions use the hangar repo's own memory, keyed to the git root. The
  generated root settings drop `autoMemoryDirectory`, so the clones keep the fleet memory to
  themselves.
- **Plans work the way the clones do now.** `plansDirectory` is `.claude/plans`, which is
  `<root>/.claude/plans`. The directory is gitignored, and each plan is force-added (`git add
  -f`) before any code. Every commit carries the plan with its item ticked. The last commit is a
  separate one that `git rm`s the plan. The format is the clones' `# Plan items` checklist.
- **Clean up only the hangar's own plans**, meaning `app/.claude/plans`. The clones' plans in
  `<root>/plans` stay on disk untouched.
- **The plan archive goes:** `plans collect`/`stamp`, the clone `SessionEnd` hook, and the
  `close`/`down` collect step.
- **MCP stays, with a smaller ask set.** `ask` keeps close, reload, remove-clone, install, push,
  `pr create`/`update`/`rebranch`, `servers kill` and `setup`. Every other acting tool gets
  `preapproved: true` in `src/mcp/tools.ts`, which `test/mcp-tools.test.ts` checks. The `exec`
  guard and the publish guard stay.
- **`hangar up` is a singleton tmux session** on socket `hangar-<id>-claude`. If it is absent,
  `up` creates it with window 1 running Claude and window 2 a shell at the root, and lands on the
  shell. If it exists, `up` only attaches. Any number of Claude windows can run inside, and
  `C-b C` adds one. `--restart` goes; `-r` stays.
- **`hangar down` kills the hangar session**, from a shell inside it or outside it. It still
  refuses inside a Claude session. `-k, --kill-clones` replaces `--keep-clones` and closes every
  clone first, with one confirmation.
- **New:** a hangar palette on `C-b P` (Cmd+P through the iTerm2 hex mapping) with report rows
  only, and `C-b C-e`, a VS Code picker over the hangar repo that offers changed files first.
- `doctor` keeps reporting the mode settings' status line and never rewrites it, because it is a
  tracked file. Direnv is unchanged apart from comments.

Commit straight to `main`; pushing is the user's. Run every gate before each commit. Read
`hangar-internals/reference/{modes,doctor,terminal-and-sessions}.md` before the matching item.

## Move this plan to the root and commit it

- Add `/.claude/plans/` to the root `.gitignore`, then `git mv` this plan to
  `<root>/.claude/plans/` and `git add -f` it. This is the initial plan commit, before any code.

## One mode, root only

- `.claude/modes/hangar.md` is `dev.md` plus a short fleet section from `ops.md`:
  - the habit of looking, advising in 2-4 lines, previewing, acting and reporting;
  - "a tool that skips is not a failure";
  - the fleet-map corrections ("you are not in a clone");
  - the exec and publish warnings;
  - the clone-style plan procedure;
  - multi-session rules: other sessions edit the same tree, so stage by explicit path and never
    `git add -A`, stash, reset, checkout or clean.

  It also tells the session to read `app/CLAUDE.md` before changing the CLI, since that file
  now loads lazily.
- `.claude/modes/hangar.settings.json` merges dev's allows with ops's report allows, plus the
  Bash `ask` pairs for the ask set, with every alias spelled: `close`, `reload`, `remove-clone`,
  `install`, `servers kill`, `setup`, `down`. Deviation: `down` got no pair (it refuses under
  `$CLAUDECODE` anyway), and `pr rebranch` got one in a follow-up commit -- it declines a pull
  request and deletes its branch on origin, and the publish guard does not cover it. It keeps the exec denials, the guard hook, and
  `statusLine: hangar-statusline hangar`. Delete the four `ops`/`dev` files.
- `.local/bin/claude` gives the mode at the root only, named `hangar`; `app/` is plain. Edit a
  scratch copy, run `test/claude-shim.test.ts` (updated) against it, then `mv` it into place.
- `statusline.sh`, `bin/hangar-statusline`: one `HANGAR` badge, red `NO MODE` kept.
  `MODE_COLOURS` collapses in the `up` commit, so `tsc` stays green.
- `src/mcp/tools.ts`: set `preapproved: true` as above. Rewrite the up/down test in
  `mcp-tools.test.ts`: neither has a tool, and neither is allowed. Then run the MCP probe.
- `doctor.ts`'s mode statusline check reads the one file and stays report-only.
- `hangar-files.ts` root settings: `plansDirectory: '.claude/plans'`, no `autoMemoryDirectory`.
  The expected golden delta is both fixtures' `hangar-root/settings.json`: the memory line gone
  and the plans value changed.
- Move `app/.claude/skills/hangar-updates` to `.claude/skills/hangar-updates`. Delete
  `app/.claude/settings.json` and `app/.claude/plans/.gitkeep`, and update `app/.prettierignore`.

## Remove the plan archive

- Delete `commands/plans.ts` and `src/plans.ts`, plus `sessions.ts`'s `planFilesInUse` if
  nothing else uses it.
- Remove `plans collect`/`stamp` from `cli.ts`, the four MCP exposures and their rules, and
  `NOT_EXPOSED` entries.
- Keep a hidden `plans collect` that exits 0 silently, because sessions running right now hold the
  old `SessionEnd` hook.
- `clone-config.ts`: drop `plansHook`/`withPlansHook` from the clone settings builder. `doctor`
  flags the retired hook and `--fix` removes it. Remove the plansDirectory and stray-plan-dir
  rows only if they existed for the archive; keep them if they still protect the clones'
  committed plans.
- `close.ts`/`down.ts`: drop the `collect` action (`tmp merge` stays).
- `hangar.paths.plans`, `user-paths.ts`'s `userPlans`, and the "shared plans" row in the
  identity file.
- `git rm plans/.gitkeep`. Keep `/plans/` ignored so the clones' plans stay invisible.
- Tests: `plans-names.test.ts`, `hangar-paths.test.ts`, `shell-quote.test.ts`, golden (the
  hook leaves every clone's `settings.local.json` and `settings-default.json`; write the delta
  first).
- Afterwards the user runs `hangar doctor --fix` so the clones drop the hook.

## hangar up and hangar down

- `up.ts`: drop `Mode`, `SPECS`, `TAB_WINDOWS`, `asTab`, `restartTargets`, `restartChoice`,
  `--restart` and `--yes`. If the session exists, `up` attaches only. If not, it creates window 1
  with Claude (the shim, by absolute path, run at the root, `-e HANGAR_MODE=hangar`) and
  window 2 a shell (`-e HANGAR_MODE=`), selects the shell, then attaches. `-r` resumes the
  newest idle root transcript in window 1. The refusals inside a clone and inside a Claude
  session stay.
- `claude-tmux-conf.ts`: add a `C-b C` binding for a new Claude window running the shim. One
  window format replaces `modeWindowFormat`, and `MODE_COLOURS` becomes a single colour.
- `down.ts`/`cli.ts`: `-k, --kill-clones`. The default kills only the hangar session.
- Tests: `up-command.test.ts`, `down-command.test.ts`, `tmux-conf.test.ts`; golden if a
  captured artifact moves.

## Hangar palette and VS Code picker

- The hangar session binds `P` to a hangar-scoped palette with these report rows: `list`,
  `ports`, `servers list`, `doctor`, `ci`, `colours list`, `tmp merge`, `pr refresh`, and the
  any-file picker. It reuses `paletteRows`, and the popup passes `--hangar <root>`.
- Generalise `keyEdit`/`openPicked`/`changedFiles` from a clone to a directory, so `C-b C-e`
  opens the hangar repo, changed files first, in one VS Code window on the root. Add tests for
  the pure row builders.

- Done as `key root-palette` and `key root-edit` in `src/commands/root-keys.ts`. Deviations: no
  `ci` row, since `hangar ci` needs a clone; `status --all` added. The picker offers files only,
  with no directory rows, because revealing a folder needs the keys extension's mailbox, which
  lives in a clone's `tmp/`.

## Docs sweep

- Also grep this plan's own removals, which the terms below miss: `--restart`, `--select`,
  `--keep-clones`, `MODE_COLOURS`, `modeWindowFormat`, `restartChoice`, `TAB_WINDOWS`, "three
  windows", "three tabs", "window 3", "operator tab", "developer tab", "both hangar-root".
- Record in `modes.md` that `C-b C` replaces tmux's default `customize-mode` on the hangar
  socket, deliberately.

- Grep "operator mode", "developer mode", "ops mode", "dev mode", `HANGAR_MODE`, "plans
  collect", "plan archive" and "shared plans" across both `CLAUDE.md` files, `README.md`,
  `.envrc`, `.gitignore`, both skills, `personal-skills/new-plan`, `hangar-updates`, and
  `bin/hangar-statusline`. Rewrite each hit to describe only the present.
- Run `hangar colours sync -n` and `hangar config schema --check`.

## Verification

- Before each commit:
  `cd app && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`,
  `pnpm golden && git diff --exit-code dev/golden/gated` (after recording the expected delta),
  and `pnpm scan`.
- The MCP probe after changes to `src/mcp/**` or `cli.ts`.
- By hand, in a real terminal (the user): `hangar up` twice, where the second run only attaches;
  `C-b C` opens a Claude window; `claude` at the root shows the `HANGAR` badge and in `app/`
  shows none; `hangar down` from the shell tab and from outside; `hangar down -n -k`; Cmd+P;
  `C-b C-e`; `hangar doctor --fix` removes the clones' plan hook.
