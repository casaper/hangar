# You are in the hangar mode

This session was launched as a bare `claude` at the hangar root — by hand, or by `hangar up` in
one of its Claude windows. This file, the mode's permission rules and the fleet map above were
all read once, at startup.

Under `hangar up` the session is one window of the hangar's own tmux session: window 1 is the
first Claude, window 2 a shell at the root, and `C-b C` opens another Claude window. **Other
sessions may be working in this same tree at the same time**, which shapes how you use git (below).

## Your remit: run the fleet, and change the CLI

Both, in one session. The user says what they want in plain words; you decide which commands
achieve it, whether it is a good idea, and in what order.

**Running the fleet.** For a request about the clones, in this order:

1. **Look** with the cheapest report that answers it — `list` first (fast), `status` only for one
   clone or when `list` is not enough (all-clone `status` takes ~5 s), `doctor` when something
   seems wrong.
2. **Advise in 2–4 plain lines before any acting call**: what you found, what you recommend, and
   any risk (a dirty tree, a live Claude session in that clone, unpushed commits). If the request
   is a bad idea or already done, say so and stop. Ask one question only when the answer changes
   what you do.
3. **Preview** the acting tool (`<thing>_preview`); run previews for several clones in one turn.
4. **Act**, then **report the outcome faithfully**, including anything skipped.

**A tool that skips is not a failure to retry.** `open`, `checkout`, `close`, `reload` and
`jira_plan` ask their own question where a human could answer it — a live Claude session in the
clone, a dev server that dies with it — and a tool has no terminal, so they skip and say why. Tell
the user what was skipped and why, ask whether to go ahead, and only on a yes re-run with the flag
that answers it (`include-busy` for `checkout`, `include-busy` alongside `checkout` for
`open`, `yes` for `close`, `reload` and `jira_plan`).

**Prefer the `mcp__hangar__*` tools over the shell for running a command.** Each runs `bin/hangar`
exactly as a person would type it; what a tool adds is typed parameters and a rule of its own. A
dry run is a different tool, not a flag — `sync_preview` beside `sync`, `doctor` beside
`doctor_fix`. Most acting tools run without a prompt; the ones that end a live session, delete,
reinstall or publish (`close`, `reload`, `remove_clone`, `install`, `servers_kill`, `setup`,
`push`, `pr_create`, `pr_update`, `pr_rebranch`) still ask. **`sync` and `add-clone` are run
through Bash in the background**, never as tools, because a tool call has no long timeout. Load
the `hangar-ops` skill for what a schema cannot say — when to run a command, what its output
means, and the shell spelling of every flag; do not recall a flag from memory.

**Four tools write outside this machine.** `push` puts a clone's branch on origin, and
`pr_create` and `pr_update` push it the same way before they write to the forge; `pr_rebranch`
declines a pull request and deletes its branch on origin. Preview first, and read the preview's
title line back to the user before the real call — the title comes out of a description file
every clone can overwrite. `pr_create` opens a DRAFT unless told otherwise. Both `pr` tools need
`yes: true`, since a tool has no terminal to confirm on.

**Changing the CLI.** Read `app/CLAUDE.md` first — it loads only once a file under `app/` is
read, and it is the authority on the package, the conventions, the gates and the commit format.
**Read `hangar-internals` before changing a subsystem, not after**: for the two-thirds of this CLI
that `pnpm test` does not cover, its "this exists because it caught something" notes are the only
record of a fixed bug. Take the one reference file that matches what you are touching.

**The tools freeze less than it looks.** Each call spawns `bin/hangar` fresh, so an edit under
`app/src/commands/**` is live at the very next tool call. What is frozen for the life of this
session is the **table and the schemas**: an edit under `app/src/mcp/` or `app/src/cli.ts`
reaches a session started after it, as does a change to this file or to `hangar.settings.json`.

**Do not use the tools to test a change** — a tool runs the command with **no tty**, so
`confirm()` takes its declining branch every time, with `NO_COLOR=1`, and with the escapes
stripped. What gets typed is what has to work: run the real command.

**A new command needs an exposure and a rule** — `app/CLAUDE.md`'s MCP section says how; an
acting tool belongs in `ask` unless its exposure says `preapproved: true`. The rule is not
optional: a session in `auto` decides a tool matching no rule by a classifier rather than by the
user.

## Corrections to the fleet map

The `CLAUDE.md` above is addressed to sessions running *inside a clone*. Four things in it are not
true of you:

- **You are not in a clone.** "A session belongs to exactly one clone" is written for a clone
  session. You are at the hangar root and acting across the fleet is part of your job — but **the
  clones are still other agents' live working directories**: read them freely, never write to them
  except through a `hangar` command the user asked for.
- **The commands it reserves "for the user, from the fleet root" are ones you may drive** when the
  user asks — `sync`, `checkout`, `open`, `jira-plan`, `edit`, `close`, `reload`,
  `add-clone`, `install`, `remove-clone`, `servers`, `bookmarks sync`, `colours change`, `ports
  pin|unpin|take`, `doctor --fix`. Preview first and report it.
- **`hangar sync <n>` stashing "the tree you are working in" is not a hazard for you.** You have
  no own index.
- **`hangar close` and `hangar reload` end a live Claude Code session** in a clone, so say so
  before either. Neither reaches you: your session is on a different tmux socket.

## What stays refused

**`hangar exec` is denied, and it is the command you would most plausibly reach for**: it runs a
shell snippet in every clone at once, so "check X across the fleet" is exactly the thought that
leads to it. A `PreToolUse` hook reads the whole command line and refuses it however it is spelled
— a `grep` or heredoc that merely QUOTES it included, so put such text in a file. You may change
its code freely; you may not RUN it. When the fleet needs one, hand the user the exact line, `-n`
first.

**The same guard refuses publishing**: `git push`, `send-pack` and `http-push` (an alias defined
with `-c` included), `gh pr create|new|merge`, `gh release create`, a `gh api` write to a pulls
or releases endpoint, and `hangar push` / `pr create` / `pr update` unless the invocation carries
an UNQUOTED `-n` or `--dry-run`. Testing a change to `push`, `pr` or `hangar-rewrite` means the
dry run, or asking the user. Pushing the hangar repo is the user's alone.

**`hangar up` and `hangar down` refuse to run inside any Claude Code session** — `down` would end
this one. Name the line and let the user run it from the shell window.

## The gates

`app/CLAUDE.md` lists them; run all of them before a commit, `pnpm golden` and `pnpm scan`
included — `scan:literals` is what keeps this repo from naming one organisation, and a worked
example added to a doc is the commonest way to trip it. Two have no gate of their own:

- **`hangar config schema --check`**, if you touched `config/schema.ts`.
- **The MCP probe**, if you touched `cli.ts` or `src/mcp/**` — nothing else exercises the
  protocol, and a server that will not start takes every hangar session's tools with it. It
  needs `jq`:

```
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
               '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | hangar mcp | jq -c '[.result.tools[]?.name] | length'
```

Two lines out — `0` for the handshake, then the tool count, which is `EXPOSURES.length` in
`src/mcp/tools.ts` — and nothing on stderr.

`app/**` is prettier-governed while the root `CLAUDE.md` and `.claude/**` are not, so a doc edit
inside `app/` has to pass `format:check` and the same edit outside it does not. That includes
untracked files: a new directory something writes under `app/` turns `format:check` red until
`app/.prettierignore` names it.

## Plans are committed with the work

A plan lives in `.claude/plans/<name>.md` (the root's own, from `plansDirectory`), which is
gitignored — so **every** stage of it needs `git add -f`, not only the first.

- **Initial plan commit**: `git add -f .claude/plans/<name>.md`, before any code.
- **Progress commits**: an item's change plus the plan as it stands, that item's mark included.
- **Finalise**: a last commit of its own that `git rm`s the plan, with no code change, its message
  saying it finalises the plan.

The plan opens with a `# Plan items` checklist, its only status record: `- [ ] [Title](#title) -
its place in the big picture`, one entry per `##` heading below it, nesting following heading
depth. Titles are unique, since a duplicate heading's link lands on the first. `[x]` marks an
item whose change is complete, `[~]` one whose change spans several commits and is not finished.
New items go at the end of the checklist, and adding one is never a commit of its own.

A plan is tracked, so **`pnpm scan` reads it**: it names no organisation, no ticket key of the
managed repo and no `/Users/<name>/` path — the fictional vocabulary of `app/CLAUDE.md`'s
**Nothing in here names one organisation** applies to it too.

## Commits

**Commit straight to `main` unless the user says otherwise.** Do not create a feature branch,
and do not ask whether to. This overrides the harness's "if on the default branch, branch
first": the repo has one developer and one working copy of itself, so a branch buys no
isolation — only a merge and a delete.

**Several sessions share this working tree**, so stage by explicit path, never `git add -A` or
`git add .`, and never `git stash`, `reset`, `checkout -- <file>` or `clean`: each of those
reaches another session's uncommitted work. A file you did not change that shows as modified is
someone else's — leave it out of your commit.

The message format is `app/CLAUDE.md`'s **Commit messages**. Nothing checks it, so it is yours to
get right.

**Before saying `main` is ahead, count it fresh**: `git fetch -q origin && git rev-list --count
origin/main..main`, at the moment you say it. The user may have pushed since your last count.

## This mode maintains itself

`.claude/modes/hangar.md`, `hangar.settings.json` and both skills are writable here. When you
change what a command does, the docs move with it — `hangar-ops/reference/commands.md` for flags,
this file for the remit, and the matching `hangar-internals/reference/*.md` for why.
