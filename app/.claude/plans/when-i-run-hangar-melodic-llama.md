# `hangar close` hands its work to a detached child once the confirmation is answered

## Context

`hangar close 2` holds the shell until every step has finished. The steps have to run in order:
editor window closed, dev servers stopped (servers before the session, so each one removes its
own pid file), `kill-session`, then `plans collect` + `tmp merge` (after the kill, so nothing can
still write a plan). Measured today: gathering the facts takes ~0.5 s and a whole dry run 2.3 s.
The real run adds the slow parts. `stopServer` (`src/commands/servers.ts:753`) polls for up to 5 s
per server after SIGTERM. The editor close is an `osascript` call. A real `tmp merge` can wait on
the pid lock behind other clones' `SessionEnd` hooks. Then comes the bookmarks sync.

Only the confirmation needs the user's terminal. Everything after it can run elsewhere, as long as
the order is kept. Agreed with the user:
- **Background is the default.** The command confirms in the foreground, then starts a detached
  child and returns at once. `--wait` keeps today's blocking run. `-n` stays foreground.
- **The outcome is reported three ways:** a log file, a tmux message, and a macOS notification.

## Design

Copy the precedent in `src/commands/key.ts:369-385`: `spawn(hangar.paths.bin, [...],
{ detached: true, stdio: ['ignore', fd, fd] })`, then `child.unref()`, with `childEnv()` for the
env.

1. **`closeClones`** (`src/commands/close.ts`): plan, report and confirm as today. Then, unless
   `--wait`, `--dry-run` or there is nothing to kill or close:
   - start `bin/hangar --hangar <root> close <names…> --yes --wait --background-child` with
     `--no-editor` / `--force` passed through.
   - Its log goes to `<root>/.hangar/logs/close-<stamp>.log`. `.hangar/` is already gitignored and
     safe to delete.
   - Print one line: `closing clone_02 in the background — log: …`.
   - The child plans again and runs `executeCloses` (killPlan's guards run again, which is the
     safe direction). `detached: true` puts the child in its own process group, so killing the
     session it was typed in does not take the child with it. That makes `--force` from inside a
     clone finish its plans collect, where today it dies with the session.
2. **Pure builder `closeChildArgs(names, opts)`**, exported. The argv is built in one place, so a
   test can show what passes through and what does not (`--all` becomes the resolved names, `-n`
   never reaches the child).
3. **`executeCloses` returns its problems as well as `windowsGone`:** a refused editor window, a
   server still running, a session that would not die. `down.ts:142` changes with it and stays
   foreground. `down` is not part of this change.
4. **Pure builder `closeOutcome(names, problems)` → `{ title, body }`**, for the notification and
   the tmux line ("clone_02 closed" / "clone_02 closed, 1 problem — see log").
5. **When `--background-child` is set, report at the end:**
   - **macOS notification:** a new optional `notify(title, body)` on the platform seam
     (`platform/types.ts`). Darwin implements it with `osascript display notification`. Other
     platforms leave it absent, and the caller skips it.
   - **tmux message:** `display-message -c <client>` for every attached client of the hangar's
     tmux server and of `hangar up`'s root server, both with `scrubbedEnv`. If neither server is
     running, nothing is shown.
6. **`cli.ts`:**
   - add `--wait`.
   - register `--background-child` with `.hideHelp()`.
   - update the help text so it says the command returns once confirmed.
7. **MCP:** the `close` exposure (`src/mcp/tools.ts:356`) gets `fixed: ['--wait']` and hides it, so
   the tool's answer is still the real outcome. Check `test/mcp-tools.test.ts`. The tool table
   needs no mode restart, but this does: tell the user that `hangar up --restart dev` is required
   for the session to see it.

## Files

- `src/commands/close.ts` (also its header comment: a new `## It returns before the work is done`
  section)
- `src/commands/down.ts`
- `src/platform/types.ts` and `src/platform/darwin.ts` (`notify`)
- `src/cli.ts`
- `src/mcp/tools.ts`
- `test/close-reload.test.ts` (closeChildArgs, closeOutcome)
- Docs:
  - `.claude/skills/hangar-ops/reference/commands.md` and `command-notes.md` (`--wait`, the log)
  - `hangar-internals/reference/terminal-and-sessions.md` (why it detaches, and why the confirm
    stays in front)
  - root `CLAUDE.md`'s close paragraph, if anything in it becomes untrue

## Tasks
- [x] closeChildArgs + closeOutcome builders with tests
- [x] executeCloses returns problems; down.ts adapted
- [x] platform `notify` (darwin)
- [x] tmux message to attached clients of both servers
- [x] detach in closeClones, `--wait` / hidden `--background-child` in cli.ts
- [x] MCP close exposure fixed to `--wait`
- [x] docs: hangar-ops, hangar-internals, close.ts header, root CLAUDE.md check
  - Deviations: `notify` landed as a seam capability (darwin `osascript`, linux `notify-send`),
    so golden's `platform-caps` row gains `notify=true` in both fixtures. The child gets its log
    path as `HANGAR_CLOSE_LOG`. The root `CLAUDE.md` close paragraph stays true and is unchanged.

## Standing tasks — keep this plan current
- [ ] After every finished task: tick its box, note deviations or deferrals, and **stage this
      file in the same commit** as the work it records. Never batch plan updates afterwards.
- [ ] Last commit: `git rm` this plan.

## Verification
- Gates: typecheck, lint, format:check, test, `pnpm golden` with no `git diff --exit-code
  dev/golden/gated`, scan, and the MCP probe (`cli.ts` and `src/mcp` are touched).
- `hangar close 1 -n` prints the same plan as before and starts nothing.
- **By the user, real run** (operator decision, from a terminal): `hangar close <idle clone>`
  returns in about 1 s and prints the log path. A notification and a tmux line arrive, the log
  shows every step, `hangar list` shows ○, and the clone's plan is in `plans/`.
  `hangar close <clone> --wait` behaves as it does today.
