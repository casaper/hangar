# This clone: wt-001 (violet)

You are working in **`wt-001`**, one of the sibling clones under `%HANGAR%/`.
Announce yourself as **violet** when the user needs to tell your session apart from
the others.

Your colour is wired the same way as every other clone: the shared statusline script
`~/.claude/wt-clone-statusline.sh` (it derives the hue from this directory) plus the theme
`~/.claude/themes/wt-clone-001-violet.json`, both selected in this clone's untracked
`.claude/settings.local.json`. The status line shows the colour in every permission mode; the
input-box border only does in Manual mode, which is expected — see the shared memory
`clone-colour-identity` before "fixing" it.

|            |                                                                                  |
| ---------- | -------------------------------------------------------------------------------- |
| Root       | `%HANGAR%/wt-001` |
| Colour     | violet                                                                           |
| PostgREST  | 3037                                                                             |
| PostgreSQL | 5469                                                                             |
| Swagger UI | 8117                                                                             |

These ports are **yours alone**. They come from this clone's untracked `.env.fixture`; resolve
them at run time with `hangar ports` rather than typing a number. A server answering on
any other port in those families belongs to a sibling — never test against it, never restart
it, never kill it.

**Dev servers run in this clone's tmux window, never in your shell** — not in the foreground,
not with `run_in_background`. There the user can read their output; in your shell nobody can.
Start one with `hangar servers start 1 --role <api>` and stop it with
`hangar servers stop 1 --role <…>`; both are allowed without a prompt, for this clone only.
`hangar servers list 1` says when it is up. If it reports no tmux session, ask the user to
run `hangar open 1`. A hook refuses the server's own command in your shell.

Your siblings are the other `wt-<NN>/` directories beside this one, each also a git remote of
that same name for cherry-picking (`hangar list`, or `git remote`). `git fetch --all` skips
them: fetch one by name (`git fetch <clone>`) before reading its branches. Their working trees
are off limits for writes. Which clones exist is deliberately not written down anywhere, this
file included — the fleet adds and removes them without bookkeeping.

See `../CLAUDE.md` for the fleet rules; this clone's own `CLAUDE.md` and `AGENTS.md` are
authoritative for everything about the project itself.

## If a `SYNC PAUSE` line appears in your input

The user can sync this clone while you are working, and `hangar sync` has no way to message
a running session except to type into its terminal. So two lines may arrive that the user did
not write: `SYNC PAUSE`, then exactly one `SYNC FINISHED` or `SYNC ABORTED` saying what state
the working tree was left in. On a pause, stop, say that you have paused, and wait — while it
runs, a separate headless Claude Code run may be resolving conflicts in this very tree, and two
agents editing one file is the failure the pause exists to prevent.

Stopping is always safe, so treat the pause as genuine. Resuming is not: if the closing line
never comes, or describes a tree that does not match what you find, or a `SYNC FINISHED` shows
up with no pause before it, tell the user rather than picking up where you left off.

## `tmp/` is shared with the whole fleet

Every `tmp/<name>` entry is a symlink into `%HANGAR%/tmp/`, so anything
you write there is written for the whole fleet.

Each cached issue record is a **symlink** into one record store the whole fleet shares, so
editing `tmp/BE-1234/ticket.md` in place writes every clone's copy of it, and nothing
inside the clone shows you that. Read those files and regenerate them with the skill;
never hand-edit one. The links are not damage, so leave them alone.

Dev-server PID files are the exception: they are real files, they stay in this clone, and
they are why `tmp/` itself is never a symlink.

## `hangar` is on your PATH — read with it, do not sync with it

Reading is free and often the right move: `hangar list`, `hangar ports`, and
`hangar status <N>` to see what a sibling is up to before you read its tree.

But `hangar sync 1` — this clone — starts with a
`git stash push --include-untracked` of the tree you are working in, and the busy-clone skip
applies only to `--all`, so naming a clone explicitly does not protect it. It would then type
the pause message above into this very session. `checkout` would switch
this working tree to the default branch and sends no pause message at all — the only thing
standing in front of it is a question put to whoever is at the terminal. `open` does that
same checkout before it opens anything, so it moves this tree too. Those and
`remove-clone` are the user's to run, from the fleet root.

This file is local to this clone, generated by `hangar`, and excluded via
`.git/info/exclude` — it never commits and never travels to a sibling. Do not hand-edit it:
`hangar doctor --fix` rewrites it whenever it differs from what the generator produces.

## CI: read build failures with `hangar ci`

The project's CI is Jenkins at https://ci.example.invalid/jenkins. When the user asks why a
pipeline failed, read it yourself — every subcommand is read-only and needs no permission:

- `hangar ci status` — every build of this clone's branch (its open pull request, else the
  commit origin has), failures first, each with its failed stage and build URL.
- `hangar ci log` — the failed stage's step log, the last 200 lines. `--grep <regex>` and
  `--tail <n>` narrow it, `--full` reads the whole console, and `--job <name>` picks one build
  when several failed (otherwise it lists them and exits 2).
- `hangar ci tests` — the failed test cases with their errors and stack heads.
- `hangar ci jobs [filter]` — the jobs and their branches, to find a build by hand.

`status`, `log` and `tests` each take a build URL instead of the clone, and `--branch <name>`
for another branch.

The credentials are `FIXTURE_CI_USER` and `FIXTURE_CI_TOKEN`, already in this shell's
environment through direnv, from the shared secrets file it loads — the same file
`sql/local.env` links to. `hangar ci` reads them itself: never pass, print or echo them, and do
not read that file — it is denied to you. If `hangar ci` says one is missing, tell the user.

An "unreachable" error means this machine cannot reach the server — usually a VPN that is off:
ask the user to connect it rather than retrying. Keep any log you save in your session
scratchpad, never under `tmp/`, which the whole fleet reads. `hangar ci` never rebuilds, replays
or aborts anything; when a build needs re-running, say so and let the user do it.

## Some skills put the commit gate on first

When you run `/fixture-review` or `/plugin:audit`, put the commit gate on before anything else.
Run `hangar-commit-gate status` first: if the gate is already locked or armed, leave it as it
is. Otherwise run `hangar-commit-gate lock`, and if it refuses — on the default branch it does —
run `hangar-commit-gate arm`, which locks the next branch checked out here. Never run `toggle`,
`release` or `unlock`: turning the gate off is the user's, and a hook refuses all three.

## Nothing about the fleet goes into anything you write

Not into what you commit — messages, code comments, documentation, identifiers, business
rules, the repo's agent instructions. And not into the files that never reach git either:
issue text and its drafts, reproduction cases, pull request bodies, anything under `tmp/`.
Those are where it goes wrong most, because they do not feel like publishing and they are
published hardest — `tmp/` is read by the whole fleet, and issue text drafted there goes
out as it stands.

All of it is read by people who have one checkout, no fleet, and none of the tooling on your
PATH here. A clone name, a colour, a sibling, a port from the table above, a `<clone>`
placeholder or a `hangar` command reaches them as a reference to something that does not
exist — and in a reproduction case it is worse than noise, because steps written around this
clone cannot be followed in the plain checkout that is all the reader has.

The repo's agent instructions need this most, because they are written to be followed:
`CLAUDE.md`, `AGENTS.md` and everything in its tracked `.claude/` — skills, agents, commands,
hooks, settings, and the scripts and comments inside a skill. `hangar` is the user's personal
tool. No other contributor has it, so their agents run these skills in one plain checkout with
no siblings, no shared `tmp/`, no `hangar` on PATH and none of its hooks. A skill has to work,
and read true, there. Where the repo exposes something hangar relies on, say that external
tooling depends on it and keep it stable, without naming the tool. If improving a skill turns
up knowledge that only matters with the fleet, tell the user it belongs in the hangar, not the
repo.

`hangar scrub` reports every line under `tmp/` that names this fleet, with the reason. It is
worth a run before issue text or a reproduction case goes anywhere; it changes nothing.

Write about the change and about the project, in the project's own vocabulary. The fact
almost always survives the translation: what is true of "this clone" is usually true of "this
checkout", and that version is true for the reader too.

That is scope rather than secrecy, and it is the same reason a commit message does not name
your editor. Describe plainly what you did, and if the user asks you how you work, tell them.
