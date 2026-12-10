# The hangar mode — the `claude` shim, `hangar up` and `hangar down`

One way to start Claude Code at the hangar root with the hangar's own instructions and permission
rules. **A bare `claude` at the hangar root is the hangar mode**, through `.local/bin/claude`;
anywhere else — `app/` and every clone included — the shim hands over the real binary untouched.
**`hangar up` is the hangar's one tmux session**, on a socket of its own: Claude Code in the mode in
window 1, a plain shell at the root in window 2, landing on the shell. When the session already
exists, `up` only attaches to it. Inside it there is no limit on Claude Code: `C-b C` opens another
Claude window in the mode, and each one runs that same shim, by absolute path, from the root.

**The shell is a window, not a mode.** A mode is a composed launch profile; a shell has none of
its parts. The section below on the shell window has the one thing about it that would have
bitten.

`src/commands/up.ts` is the command, `src/generate/claude-tmux-conf.ts` the session's conf and
keys, and `.claude/modes/` holds the three files the shim names — `hangar.md`,
`hangar.settings.json` and the `mcp.json` — and `statusline.sh` beside them. `src/commands/down.ts`
is the other end, and has a section of its own below.

## What it is for

The hangar's `CLAUDE.md` serves two audiences — clone sessions and hangar-root sessions — and the
hangar-root one has a document of its own. What documents cannot do is tell a *session* which
audience it belongs to: the ancestor walk does not know why the session was started.

**The single most useful line in the mode file is "you are not in a clone."** The root
`CLAUDE.md` is addressed to clone sessions and says *"A session belongs to exactly one clone"* and
*"never write, edit, stage, commit, checkout, stash or reset anything outside your own clone"*. A
hangar-root session belongs to none of them and acting across all of them is part of its job.
Nothing else in the fleet tells it so, and it is the same class of failure the clone colours exist
to prevent — a session that does not know which context it is in.

The mode both runs the fleet and changes the CLI. `app/CLAUDE.md` loads lazily, the first time the
session reads a file under `app/`, so the mode file tells it to read that file before changing
the CLI. **Several sessions share the one working tree**, which is why the mode file forbids
`git add -A`, `stash`, `reset`, `checkout -- <file>` and `clean`: each reaches another session's
uncommitted work.

## Why it is a composed launch profile and not one switch

There is no mode feature. The mode is `--settings <file>` plus `--append-system-prompt-file
<file>` plus `--mcp-config <file>` plus `-n hangar`, and a working directory of the hangar root.

**The shim puts those four AHEAD of anything the caller passed, and that ordering is the whole of
what resuming into the mode is.** `claude --resume <id>` typed at the root reaches the real binary
as `--settings … --append-system-prompt-file … --mcp-config … -n hangar --resume <id>`; reversed,
the session resumes with the badge of a mode whose rules and tools it does not have. It is the one
property here whose failure looks exactly like success, so `test/claude-shim.test.ts` runs the
shim against a fake `claude` and pins the order. `hangar up -r` gets it for free: window 1's
command is the shim plus `--resume <id>`.

**The four are written in exactly one place, and that is why a window runs the shim.** A bare
`claude` is a mode launch of its own, so a TypeScript copy of the argv for the windows would be two
definitions of the mode free to drift. `claudeWindowCommand` names the shim by ABSOLUTE path — a
tmux server inherits whatever PATH started it, and a bare name could reach the real binary, a
session in no mode under the mode's badge.

`-n` is not decoration: it puts the mode in the prompt box, the terminal title and the `/resume`
picker. A caller's own `-n`/`--name` wins.

**The mode loads the root `CLAUDE.md`, and that cannot be helped.** Two flags suppress it and
neither is usable:

- **`--bare`** skips CLAUDE.md discovery *and* makes auth strictly `ANTHROPIC_API_KEY` or
  `apiKeyHelper`, with OAuth and the keychain never read. This machine logs in with a subscription,
  so a `--bare` session cannot start.
- **`--safe-mode`** also disables CLAUDE.md, and disables skills, plugins, hooks and MCP with it —
  including the skills the mode exists to use.

`--disable-slash-commands` is likewise all-or-nothing on skills. So the mode file **corrects** the
fleet map rather than replacing it. The cwd cannot leave the hangar either: `hangar` finds its
config by walking up from the working directory, and `--hangar <path>` is honoured only by
`config show|validate`.

**One consequence worth knowing: `--append-system-prompt-file` turns the system-prompt snapshot
off**, so the remit is re-applied on every launch instead of being frozen into the conversation.
That is what makes resuming into the mode possible at all. The same `claude --resume` typed in any
other directory resumes with no mode, which is the trap — it looks identical and has none of the
rules.

**Why the root and not `app/`.** Claude Code reads project settings, skills and the transcript
directory from the session's start directory, and `plansDirectory` must resolve inside it
(`reference/doctor.md` has the measurement). A mode in two directories would have two plan
directories, two skill sets and two transcript keys for one hangar; one start directory has one of
each, and `app/CLAUDE.md` loading on first read is the only cost.

## Why a bare `claude` is a PATH shim, and why it needs its own directory

**There is no such thing as a direnv alias.** direnv exports the **environment diff** that
evaluating a `.envrc` produces, and a shell function is not an environment variable — so a
function defined in `.envrc.hangar` never reaches the interactive shell. The tell is that the
file's own long-standing helpers behave the same way: inside this hangar,
`direnv exec . zsh -c 'type hangar_use_node'` answers **not found**. They work only because
`.envrc` *calls* them while direnv is still evaluating the file, which is the one thing a
user-facing command cannot do.

`PATH` *is* an environment variable, so `PATH_add` genuinely reaches the shell — which makes a
file on PATH the only mechanism that works without editing someone's `~/.zshrc`. It also gets
`bin/hangar`'s per-hangar scoping for free: the `claude` on PATH belongs to the hangar you are
standing in.

**But it must not be in `bin/`, and that is measured rather than cautious.** Every clone's own
`.envrc.private` carries `PATH_add <hangar>/bin` — it has to, that is how `hangar` is reached from
inside a clone — and repeats nothing else. So `bin/claude` would be on PATH in every clone shell
too, where `terminal.tabs[]`'s schema default `command: 'claude'` is the line that starts each
clone's own Claude Code session. `.local/bin` gets a second `PATH_add` in the hangar's `.envrc`
alone, which no clone repeats, so in a clone the shim is not on the path at all.

**The shim still tests where it was typed, and that is not redundant.** A tmux SERVER inherits
the environment of whatever started it, and `hangar open` is normally typed at the hangar root —
so, measured, a clone window's `command: 'claude'` resolved to the shim from a `$PWD` inside the
clone. Nothing in the clone put the directory on PATH; an ancestor process did, which is exactly
what the directory split cannot see. So the shim gives the mode only for EXACT equality with the
root, and hands the real binary over untouched everywhere else — `app/` and `app/src` included.

**`pwd -P`, never `$PWD`.** `$PWD` is a shell variable and is inherited, so a non-interactive
shell that never `cd`'d carries whatever its parent had — measured, that made the shim answer for a
directory the caller was not standing in. `pwd` asks the OS, and `-P` resolves symlinks on both
sides so a hangar reached through a link still compares equal. **Finding the real binary is the
one comparison it cannot make that way**, because PATH entries are not resolved: the shim skips its
own FILE with `-ef`, not its directory as a string, or a symlinked or trailing-slash PATH entry for
`.local/bin` would make it exec itself in a loop (`test/claude-shim.test.ts` holds both spellings).

**Three more cases get the bare binary, and each unsets `HANGAR_MODE` on the way:**

- **`$CLAUDECODE` is set** — a session's own `claude -p` gets no mode; see the section on the
  guard below.
- **The first word is a subcommand or `--version`/`--help`** (`mcp`, `update`, `plugin`, …, read
  off `claude --help`'s Commands section). Decided on the first word ALONE, so a prompt that
  starts with a subcommand's name — `claude update the README` — reaches `claude update`. That is
  accepted rather than missed: anything smarter is a parser of claude's command line, which is
  claude's to change. The test pins the misroute so nobody "fixes" it into one.
- **Not the root.** The unset matters in all three: a mode session exports `HANGAR_MODE`, its Bash
  children inherit it, and a bare `claude` started from one would otherwise wear its badge.

**The recursion is cut by skipping the shim's own directory** when it resolves the real binary.
`resolveClaudeBinary` skips the same directory when `hangar up` checks that Claude Code is
installed at all — a window whose shim exits 127 is closed by tmux and never appears, so the check
is up front, and finding the shim would answer "installed" on a machine where it is not.

**Editing `.envrc` revokes direnv's trust**, so `direnv allow` is a one-time step after pulling a
change to it — and until it is run the hangar shell has no `hangar` either, because `PATH_add bin`
is in the same file.

## One session, any number of Claude windows, and a socket of its own

`tmux -L hangar-<id>-claude`, not a session on the clone socket. Every session on that one is
expected to name a clone: `staleSessions` walks it for sessions whose `@hangar_clone` matches no
live clone, and the hangar session — carrying the conf's global `@hangar_id` and no
`@hangar_clone` — is exactly the shape `src/tmux.ts` calls *foreign*. `doctor` would report it
stale for ever, which is the check nobody reads. It also keeps `tmux -L hangar-<id> ls` meaning
precisely "the clones". The names are distinct by exact equality, which is all the comparison in
`currentSession` does.

**The session is the singleton; the Claude windows in it are not.** `hangar up` with no session
writes `.hangar/claude-tmux.conf`, starts the server under it and creates window 1 (Claude, tagged
`@hangar_mode hangar`) and window 2 (the shell, tagged `@hangar_shell yes`), then selects the
shell. With a session running it creates nothing: it re-applies the bar and the keys and attaches.
A window whose command exits is closed by tmux, and the session ends only when its last window
does — so an `/exit`ed Claude window is simply gone, and `C-b C` is how another one comes.
`renumber-windows off` keeps every window where it was when another closes, so a tab never moves
under the developer for a reason they cannot see.

`.hangar/claude-tmux.conf` is rewritten each time `hangar up` starts the server, immediately
before. That is why it gets no `doctor` row and no `.gitignore` line, unlike `clone-tmux.conf`:
`colours sync` writes that one and nothing else would notice it going stale, whereas this one is
written exactly when it is read. Its bar options and keys are tables with two consumers — rendered
into the conf, and issued onto a server already running — the same split `clone-tmux.conf` and
`TmuxServer.restyle` live on, and possible because every bar option is a global *session* option
rather than a server option.

**`-r` resumes window 1 of a fresh session, and nothing else.** It takes `open --resume-last`'s
`resumeChoice` over `claudeTranscriptsIn(root)`: the newest session at the root, unless it may be
live — a bare `claude` at the root in another terminal is a live session of the same mode, and
resuming it would put two sessions on one conversation, the fleet's worst failure. A session that
is already running is attached to rather than resumed into, and says so. `claudeTranscriptsIn` is
EXACT: `transcriptDirsForClone`'s prefix match at the hangar root would sweep in every clone's
transcripts, because every clone's slug starts with the root's.

**The shell window is selected on a fresh session** because it is where a person types first. And
attaching uses `-d`, because two clients on one session mirror each other's window selection —
switching tabs in one moves the other, which reads as the bar changing by itself.

### `C-b C` is one tmux command list, and every quoting rule in it was measured

`new-window -c <root> -e HANGAR_MODE=hangar -n claude <shim> ; set -w @hangar_mode hangar`
(`newClaudeWindow`). The `set -w` lands on the new window because `new-window` without `-d` makes
it current — measured on 3.8, the tag arrives. Three facts about the quoting, each measured on tmux
3.8 with a root named `it's #1 root`:

- **`-c` is format-expanded and the window's command is not.** A `#` doubled in both reached the
  shell as `##`; doubled in `-c` only, the window opened in the right directory and ran.
- **The command goes to `sh -c`, so the shim path is shell-quoted INSIDE the tmux word.** Unquoted,
  a root with a space split there and the window closed at once.
- **The conf renders the list in braces** (`bind-key -T prefix C { … }`, tmux 3.2's syntax).
  Single quotes around it close at the shell-quoted path's own `'`, and `source-file` then refuses
  the line. The runtime pass issues the list as one argv element, which tmux parses the same way;
  the generated conf and the runtime pass, loaded into a probe server, give identical bindings.

It replaces tmux's default `C-b C` (`customize-mode`) on this socket only, deliberately.

### `C-b P` and `C-b C-e` are the session's own keys

The clone keys act on the clone their session belongs to, and this session belongs to none, so it
gets two of its own (`src/commands/root-keys.ts`): `key root-palette`, a palette of fleet-wide
reports that need no clone plus the commands that take their arguments at a prompt, and `key root-edit`,
a VS Code picker over the hangar repo, changed files first. The picker opens the root folder, which raises the window
already on it, then `code -r -g <file>` into that window; it offers files only, because revealing
a folder needs the keys extension's mailbox, which lives in a clone's `tmp/`. Both bindings take
the clone popups' `run-shell -C 'display-popup …'` shape, so `boundHangar`'s doubled `#` is
expanded back as it is there.

**A palette row acts only through an args prompt, because its line is read first.** `open`, `close`,
`jira-plan`, `sync`, `catch-up`, `checkout` and `exec` carry `takes: { hint, required, asks }`;
`resume` carries it with nothing to confirm. `doctor` is the one acting row that takes nothing: it
runs `hangar doctor --fix` for every clone, because that is the line used every time. Choosing one opens fzf's own input box
(`askLine`, so Esc cancels like it does in a picker; a plain `read` cannot), and `splitArgs` turns
the typed line into argv: words, quotes grouping one, and everything after a bare `--` kept as ONE
raw token so `exec`'s snippet arrives as typed. The palette prints `hangar close 3 5` and runs it
WITHOUT `-y`. `asks` says who stands in front of it: a command that asks itself (`open`, `close`,
`jira-plan`, `checkout`, naming the live sessions it would end) is left to, and one that never asks
(`sync`, `catch-up`, `exec`, whose own tool paths have no terminal) gets the palette's `Run it?`.
`required` false would let an empty line run the command as it is; today every row needs one.

## The shell window, and why running the command from inside it is normal

Window 2 is an interactive shell at the hangar root, created with no command at all so tmux starts
`default-shell` as a login shell — the developer's own, rather than one this CLI picked. It exists
because the hand-run half of fleet work (`hangar list`, `git log`, `pnpm golden`) otherwise has
nowhere to live but a tool call inside a Claude session.

**`HANGAR_MODE` there has to be blanked, not omitted.** Measured on tmux 3.7c by reading
`printenv HANGAR_MODE` out of the pane: a window created with no `-e` answered with the session's
value — the same inheritance that makes each Claude window pass `-e` individually, read the other
way round. Omitting the flag would therefore put the mode's badge on a `claude -p` carrying none of
its rules. So the window is created with `-e HANGAR_MODE=`, and an empty value reaches
`statusline.sh`'s `${HANGAR_MODE:-}` exactly as an unset one does: the honest red `NO MODE`.

It is tagged `@hangar_shell` rather than by its name, because a name is something a developer can
change from inside tmux without meaning anything by it; `down` reads the tags.

**The attach is SKIPPED from inside the session, and skipping is not refusing.** The shell window
has `bin` on its PATH — direnv put it there — so `hangar up` reaches this command from inside the
session it would attach to, and that is the normal case rather than a mistake. Re-applying the bar
and the keys works from there and is wanted. Only `attach` breaks — it unsets `TMUX` so tmux cannot
see the nesting, and `-d` then detaches this terminal from inside its own pane. So one call is
skipped and a `note` says why.

**Do not turn that into a refusal.** `$CLAUDECODE` is independent of `$TMUX` and still fires for a
Bash tool call from a Claude window, so the `$TMUX` branch only ever admits a human at a shell
prompt, where there is nothing to guard.

## The header, and the width budget that shapes it

tmux reserves `status-left-length` and `status-right-length` first and gives the window list
whatever remains. So `status-left` is empty with a length of 0: the whole width goes to the tabs.
`status` is `on` and not `2`, which is what keeps it one line — tmux truncates a status line
rather than wrapping it, so "never two lines" is a property of that one setting.

**The current tab wears the mode's hue only when it is a Claude window**, from ONE global
`window-status-current-format` that branches on `@hangar_mode`, rather than a format per window —
so a window `C-b C` opens needs only its tag. No comma may sit inside either arm of the `#{?…}`,
which splits on them, so each style attribute is a `#[…]` of its own. The hue is baked into the
format rather than read from a user option inside the `#[…]` style spec: a format with the value
already in it is what `clone-terminal.sh` does and is known to work.

`MODE_COLOUR` in `src/palette.ts` is the hue — amber `#b35400` — with ink from the same `inkFor` the
clone hues use: white, at Lc 79. **It is a hand-maintained duplicate of `statusline.sh`'s own
triple**, named here rather than left to be discovered. That file cannot source it: it is one of
the hand-maintained mode files, derived from nothing under `app/src/**`, deliberately, because it
must render a badge when everything else is broken. Change one, change both.

## The guard, and only half of it is a permission list

**`$CLAUDECODE` is tested in both places, and no editable file can turn either off.** `hangar up`
refuses; the shim hands the real binary over untouched, so a `claude` started from inside a
session gets no mode at all — a session cannot start another session under rules of its choosing.
That variable is set in every tool subprocess — measured alongside `CLAUDE_CODE_ENTRYPOINT` and
`CLAUDE_CODE_SESSION_ID`, and unlike `$CLAUDE_PROJECT_DIR`, which is injected per hook. There is no
legitimate call of `up` from inside a session anyway: attaching a tmux client needs a terminal.

The MCP tool surface simply has no `up` or `down` in it — an absence rather than a rule, because a
tool that does not exist cannot be reached by one. It would also be a tool that could never work:
the `$CLAUDECODE` refusal fires on every tool call there will ever be. `test/mcp-tools.test.ts`
holds that both are in `NOT_EXPOSED` and that `hangar.settings.json` allows neither.

The shim's guard is not a fence around the real binary — a session can still run
`claude --settings …` by hand, as it always could. It closes the route a directory-picked mode
OPENED, which is the one a reasonable command would take by accident.

A second refusal is about intent rather than privilege: `hangar up` stops when the working
directory is inside a clone, because `hangar` itself is on a clone's PATH by design. A dry run
runs ahead of both, because it creates nothing and attaches nothing, so neither has anything to
protect.

**There is deliberately no third**, and the shell window is where somebody will be tempted to add
one — see the section on it. Being inside this hangar's own tmux is not a privilege question:
`$CLAUDECODE` catches the case that is, whether or not `$TMUX` is set.

## `hangar down`, and why the hangar server goes last

`down` takes the hangar session down: the socket's `kill-server`, every Claude window and the shell
together, typed inside that session or in any other terminal. **The clones stay up unless `-k`
(`--kill-clones`) is given**: the hangar session is a window onto the fleet, not the fleet, and
ending it says nothing about the clones' work.

- **With `-k`, the clone half IS `close`**: `planCloses` / `executeCloses` in `close.ts`, split out
  of `closeClones` so the dev servers are stopped before their pane goes, the editor windows close,
  and the `tmp merge` a killed session's `SessionEnd` hook never runs still happens. A second
  opinion about any of that here would drift from the first.
- **One confirmation for everything.** `close --all` asks on its own; two questions for one
  decision would let a decline on the second leave half a hangar. So every plan is made and
  printed first, one `confirm` covers the clones' warnings and every live Claude window with its
  uptime, and the clones then execute with no further question.
- **The hangar server is killed LAST**, because the shell window — where this is naturally typed —
  is a window on it, and `kill-server` ends the process running the command. `kill-server` rather
  than `kill-session` because the socket holds that one session and nothing else, so the two are
  the same act.
- **Two refusals.** `$CLAUDECODE`, as for `up` — a session ending every session, its own included,
  is not a tool call. And, with `-k` only, a terminal inside a CLONE's tmux session: the clone pass
  would kill it before the hangar session was reached. Without `-k` that clone is not touched, so
  there is nothing to refuse. A dry run runs ahead of both.

The terminal `up` was typed in survives: its tmux client exits with the server and drops back to
the shell it was started from. The clone tabs `open` created are iTerm2 tabs whose COMMAND is the
attach, so they end with it unless the profile is set to keep a finished session open — expected
rather than measured, so check it before promising it.

## The tool server, and the one thing a Bash rule cannot say

`hangar mcp` serves one MCP tool per command over stdio, and the mode gets it. It exists for a
single reason, which this file had already written down as unsolved:

> `hangar doctor` and `hangar doctor --fix` differ by one flag, so there is no way to pre-approve
> one without the other.

**MCP permission rules have no argument matching at all** — Claude Code skips any `mcp__` rule
that contains parentheses, silently, when the settings file loads — so the granularity is exactly
the tool name. Two names, two rules, nothing to widen.

**Nearly every command is a tool, and the exceptions are `NOT_EXPOSED` in `src/mcp/tools.ts`.**
`up` and `down` could only ever fail, for the `$CLAUDECODE` reason above. `exec` is never exposed
and never run by an agent at all. `mcp` is the server itself. `dev golden` writes a partial capture
that would read as the gate without being it, and aimed at `dev/golden/gated` would half-overwrite
the baseline. `jira hook` reads its payload from stdin. The `key` actions are the far end of tmux
keys. `plans collect` is a hidden no-op, kept only so a clone's retired `SessionEnd` hook exits
cleanly. Everything else is exposed, `setup` included. The only flag no tool offers is `--quiet`,
which exists for the `SessionEnd` hooks and the bar's own detached spawn. A `.hideHelp()` option is
dropped by the same rule that keeps it out of `--help`, unless an exposure names it in `shows` —
`add-clone --remote` is the only one that does.

**So a dry run is a separate TOOL, not a parameter.** `sync_preview` fixes `--dry-run` and removes
it from its own schema; `sync` hides it. A `dry-run` boolean would have put both under one rule,
and pre-approving the preview would have pre-approved the sync — the same bug as `doctor:*`, moved
rather than fixed. `serveMcp` refuses to start if an acting tool's generated schema offers
`dry-run`, because only the live registry knows which commands have the flag — and likewise if the
table names a command the registry does not have. Those two are wrong rather than missing, which
is why they refuse while an unexposed command is only a warning.

**The same split would leak through a VALUE, so `argvFor` refuses any value starting with `-`.**
commander reads a dash-leading word as an option wherever it stands, so `doctor({clone: "--fix"})`
would be `doctor --fix` under `doctor`'s pre-approved rule, `pr_target({clone: "--set=main"})`
would write through the report tool, and `"--"` would cancel a preview's fixed `--dry-run`.
No clone name, ref or title the tools take needs a leading dash, so the refusal costs nothing a
caller meant.

**`colours sync` is the one command with two read-only tools**, and that is not redundancy:
`--check` is a gate that exits non-zero when an artifact is stale, `-n` is the report that says
which one and what would change. `app/CLAUDE.md` names the dry run as the only staleness check
there is for the two gitignored shell helpers, so collapsing the pair would have taken away the
thing that check is for.

**`pr_refresh` reports for permission purposes even though it writes**, and the two readings do
not conflict. The clone bar spawns exactly this, detached, every time a record passes
`forge.prCacheTtlSeconds`; a prompt in front of what already happens unattended twenty times a
minute is theatre, and what it writes the next redraw would rewrite anyway. That includes the
branch's stored PR target in the clone's own git config, which is hangar's own key and moves only
to what the forge already says.

Measured, not assumed, with `--settings` and `--mcp-config` both loaded and a `-p` session: a
report tool ran with no prompt and `permission_denials` empty, and an acting tool in `ask` came
back denied and named in `permission_denials`. That is the separation, working.

### Two reasons a tool call is a subprocess

`hangar mcp` spawns `bin/hangar` rather than importing the command and calling it, and each reason
is load-bearing rather than cautious:

- **About twenty `console.log` and `process.stdout.write` calls bypass `ui.ts`'s `emit`.** On a
  stdio server stdout *is* the protocol, so one of those lands in the middle of a JSON-RPC frame
  and the client reports a broken server with no clue why.
- **`captureOutput()` is a module-level global**, with no isolation between concurrent calls.

A `process.exit` in a command (`setup` has one) would take an in-process server with it besides.

The cost is one Node start per call, 0.24-0.28s, against a tool call's own latency — and it buys
behaviour byte-identical with what a person types, which is what lets `reference/commands.md`
document both spellings from one table. Colour escapes are stripped on the way out and `NO_COLOR`
is set for the child: `paint()` writes 24-bit escapes unconditionally, because a clone's hue is
its identity rather than styling, and a model reading a tool result has no use for them.

**The child is spawned `detached`, which is what makes "a tool has no terminal" true.** The
server itself runs under the terminal Claude Code draws in -- `ps` shows each `hangar mcp` on a
`ttys` -- and a child inherits that as its controlling terminal, so `confirm()`'s
`exec </dev/tty` succeeds there (measured under `script(1)`: attached `HAS-TTY`, detached
`NO-TTY`). An acting tool reaching a question would sit reading the user's keystrokes behind a
prompt written into a pipe. `detached` is `setsid()`: a new session, no terminal, and
every `confirm()` takes its declining branch as the rest of this file assumes.

### The enumeration is a test, and the coverage is only a warning

The two directions fail differently, so they are held differently.

**A tool with no permission rule is not a tool that fails safe.** Sessions here start in `auto`,
where an MCP tool matching no rule is decided by a classifier rather than by the user — so a
mutating tool added to `app/src/mcp/tools.ts` and forgotten in `hangar.settings.json` simply runs.
`test/mcp-tools.test.ts` asserts every exposure appears in exactly one of the three lists and that
a reporting one is in `allow`. **An acting exposure sits in `ask` unless it says
`preapproved: true`**, which moves it to `allow`; the test expects exactly that, so the field and
the settings file change in one edit. It reads the tracked `hangar.settings.json` by a path
relative to itself, which is portable because that file is byte-identical on every machine — the
same property that made `hangar-statusline` a PATH name.

**What stays in `ask` is what ends a live session, deletes, reinstalls, rewrites the hangar's own
setup or reaches the forge**: `close`, `reload`, `remove_clone`, `install`, `servers_kill`,
`setup`, `push`, `pr_create`, `pr_update` and `pr_rebranch`. Every other acting tool is
`preapproved: true` by the user's choice — the rest is reversible, and a prompt on it is noise.
The Bash spellings of the same risky commands carry `ask` pairs too (`close`, `reload`, `install`,
`remove-clone`, `servers kill`, `setup`, `pr rebranch`); `push`, `pr create` and `pr update` are
refused through Bash by the guard below instead.

**A command with no tool is merely missing**, and is visible the moment somebody looks for it. So
that direction is a line on stderr when the server starts, listing what `unexposedCommands` found.
It is deliberately not a refusal: refusing to serve would take every hangar session's whole tool
surface away over one omission.

`cli.ts` cannot be imported to check either from a test, because its last statement is
`program.parseAsync()`. The registry is handed IN instead, from the one place that already has it,
which is also how every tool schema is generated — descriptions, arguments and `.choices()` read
off the commander entry rather than written a second time.

### What `allow` and `skills_sync` bless when they run unasked

Both are `preapproved: true`, and both are worth knowing about before moving one back to `ask`:

- **`allow` approves whatever is in an `.envrc` right now**, and `.envrc` is tracked: a clone
  session can author the file its own developer's next `cd` will execute, and `hangar allow --all`
  would bless that across the fleet. `install`, which asks, runs only the commands
  `repo.install[]` DECLARES — a fixed list in a config file. What a rule cannot do is constrain
  the `.envrc`'s CONTENT, so an `ask` rule would buy a human at the moment of approval and nothing
  more.
- **`skills_sync` is the only tool that leaves the hangar.** It writes `~/.claude/skills/<name>`,
  which is machine-global: a personal skill shadows a same-named project skill ENTIRELY and
  silently, in every repo on the machine. It cannot be namespaced, because the directory name is
  what makes it shadow at all, so `sync` reads an existing link's TARGET and refuses when it
  belongs to another hangar, and `--adopt` replaces a real directory only when the content already
  matches byte for byte. Those refusals, not a rule, bound what can actually go wrong.

### Why `--mcp-config` and not a `.mcp.json`

`--mcp-config` takes an absolute path built from `hangar.root`, which reaches the mode for the same
reason `--settings` already does, and keeps the file out of a discovered path so it is loaded once
by the sessions that ask for it.

**Verified to be honoured and not merely to parse** — this file records two flags that were only
ever proven to parse, and the lesson was taken: a `-p` session launched with both `--settings` and
`--mcp-config` called `mcp__hangar__list` and answered with the right number of clones.

**`--strict-mcp-config` is deliberately not passed.** It confines the session to this one file,
which would silently drop whatever MCP servers the developer configured for themselves — a removal
nobody asked for, and the kind that is noticed weeks later.

### What it does not buy

**The Bash path stays open**, by decision. `hangar doctor --fix` typed at a shell prompt is
governed only by whatever Bash rule matches its prefix, which cannot tell it from the report. The
tools are a better default door, not a wall, and the prefix-widening problem is routed around
rather than removed. Closing it (`deny: Bash(hangar:*)`) is available and is a separate decision.

## Whether the mode is on shows in the status line

`-n hangar` puts the mode in the prompt box, the terminal title and the `/resume` picker, and that
is not enough: a hangar-root window and a plain `claude` look identical, which is the same failure
the clone colours exist to prevent, one directory up. So `.claude/modes/statusline.sh` paints a
badge — amber `HANGAR`, or red `NO MODE` — then the hangar and where in it the session stands, then
the model.

**It reads the mode from three independent channels, and that is the design rather than
belt-and-braces.** Three things about how `--settings` composes cannot be established from outside
an interactive session: whether it carries non-permission keys such as `statusLine` at all,
whether it outranks the project's own `.claude/settings.json`, and whether the status-line
subprocess inherits the launcher's environment. Rather than probe them — the last section of this
file is what probing that class of question produced — all three are wired at once:

| Channel | Set by | Covers |
| --- | --- | --- |
| `$1` | the mode's own `statusLine` argv, via `--settings` | authoritative whenever it arrives |
| `$HANGAR_MODE` | exported by the shim, and `new-window -e` per Claude window | the argv-less entry in the root `.claude/settings.json` winning instead |
| neither | — | a red `NO MODE` badge |

Any one channel working shows the right badge; all three failing shows a **red warning rather than
a confident wrong answer**. That makes the confirming observation a cheap one: a freshly launched
`hangar up` window reading `HANGAR` validates the entire chain, whichever channel carried it.

Three implementation rules, each the opposite of the obvious version:

- **`$HANGAR_MODE` is set by the shim and by `hangar up`'s Claude windows and nowhere else, and the
  shim unsets it whenever it starts no mode.** Exported from `.envrc` or `.envrc.hangar` it would
  reach every shell in the hangar, and a `claude` in no mode would then wear a badge whose rules it
  does not have — at which point `NO MODE` stops meaning anything. Per WINDOW rather than per
  session for a second measured reason: on tmux 3.7c a window created without its own `-e` inherits
  the session's value, so the shell window would badge a `claude -p` typed there `HANGAR`.
- **The badge sets an explicit background** (`48;2;r;g;b`, white bold on top), never `\033[7m`.
  Reverse video inverts against each window's own theme, so the badge would come out a different
  colour per terminal — the exact ambiguity it is there to remove. The WORD survives a terminal
  that drops the colour entirely.
- **The hangar root is resolved from `$0`, not baked in.** The nearest precedent is the wrong
  model to copy: `~/.claude/<id>-clone-statusline.sh` may hardcode the hangar root because
  `hangar colours sync` GENERATES it, and it derives a *clone* from the payload's directory. This
  one is hand-maintained and derives a *mode*. It does keep that script's never-fail contract —
  no sourcing of anything that may be missing, and jq optional, because the badge is the half that
  must render unconditionally.

**The body is plain POSIX even though the shebang is bash, and that is not fastidiousness — three
bashisms were tried and each one broke a real shell.** `set -o pipefail` makes dash abort the whole
script with *Illegal option*, so nothing renders. `${BASH_SOURCE[0]}` is a *Bad substitution* in
dash, and in zsh it is simply unset — which is worse than an error, because `set -u` there prints
one line of noise and the badge still appears, with the location silently wrong. `$'\033'` comes
out as a literal `$[`. None of the three was needed: no pipeline here depends on `pipefail`, `$0`
is the script's path under every invocation except a `source` (not a status-line path), and ESC is
one `printf`. Verified byte-identical output under bash, zsh, sh and dash. **A file whose header
promises it never fails has to hold when something other than bash runs it**, and the shebang only
covers the direct-exec path — not `sh <path>`, which is how a command string can reach it.

The `statusLine` command is never a relative path. The generated root `.claude/settings.json`
names the script **absolutely**; the tracked mode settings name `hangar-statusline hangar` on PATH,
for the reason under "The one machine-specific line" below.

**One case this gets wrong, bounded and written down rather than engineered around:** a nested
interactive claude started from inside a mode session by the real binary's ABSOLUTE path skips the
shim, inherits `HANGAR_MODE=hangar` and badges itself `HANGAR` while carrying none of the mode's
rules. A bare `claude` is not that case — it goes through the shim, which unsets the variable.
The CLI's own nested launches are unaffected — `resolve-conflicts.ts` is headless, and
`teach-rg.ts` runs inside a clone, where the clone's own statusline applies.

**A session started before the mode files changed shows `NO MODE`** — its `--settings` and
`HANGAR_MODE` name a mode file that is gone — until it is restarted. That is the badge doing its
job, not a fault.

## `hangar exec` is the one hard denial, and a permission rule could not deliver it

Every other refusal is a guardrail: Bash is open, so a rule says what the mode is FOR rather than
what is reachable. `hangar exec` is the exception, and the reason is generality rather than blast
radius. `remove-clone --delete` destroys more and is merely `ask` (its `--force` is offered by no
tool, but stays reachable at a shell). What `exec` does that nothing else does is take an
**arbitrary shell snippet** and run it in **every clone named, in one call** — so it is at once a
spelling for every command refused elsewhere and a way into working trees other agents are live in,
which is the one rule the fleet's own `CLAUDE.md` is built around.

**A permission rule cannot hold that line, and this is the measured part.** `Bash(hangar exec:*)`
matches the START of the command string. `cd /elsewhere && hangar exec --all -- …` does not match
it and runs. So the rules stay — a refusal from a rule reads better than one from a hook, and the
two fail differently — but the half that actually holds is `bin/hangar-exec-guard`, a `PreToolUse`
matcher on `Bash` that parses the whole command line.

Four things about that script are deliberate:

- **It is not part of the CLI.** It runs before every Bash tool call in every clone and in the
  mode. `bin/hangar` costs ~0.25s to load (type stripping over the whole CLI); the guard is a few
  hundred bytes of plain JS and measures ~32ms. It is also why it imports nothing from `app/`: a
  guard that fails to load is a guard that is not guarding.
- **It matches tokens, not substrings.** Both mistakes are real and one of them is fatal to the
  whole idea: blocking `docker exec` or `cat src/commands/exec.ts` gets the guard switched off
  within a day, after which it protects nothing. So it finds tokens naming this CLI — bare
  `hangar`, anything ending `/hangar`, or a direct `cli.ts` — steps over the global
  `--hangar <path>` and its value, and asks whether the next non-flag token is `exec`.
- **It fails CLOSED on an unreadable command and OPEN on an unparseable payload.** Not a
  contradiction: a payload it cannot parse means Claude Code changed shape, where blocking every
  Bash call in the fleet is far worse than the thing being guarded. A missing command inside a
  well-formed payload is the shape of somebody hiding something.
- **The mode names it bare and the clones name it absolutely.** The mode settings are tracked and
  may not carry one machine's home directory, and a session running in the mode is proof direnv
  loaded — the same argument `hangar-statusline` already rests on. A clone's `settings.local.json`
  is untracked and its session may have been started by something other than `hangar open`, so
  there its PATH proves nothing and the absolute path is the only reliable form.

  **The bare form was verified rather than argued**, because it is the load-bearing half: in a
  live mode session `command -v hangar-exec-guard` answers `<hangar>/bin/hangar-exec-guard`,
  from the same inherited environment Claude Code spawns a hook with. That is worth checking
  again if the launch path ever changes, since **a hook that cannot be found does not deny** —
  Claude Code reports a hook error and the call proceeds. The `Bash(hangar exec)` deny entries
  are what stands underneath that, which is the second reason they are not redundant.

**It also refuses `hangar push`, `pr create` and `pr update` through Bash, unless the invocation
carries `-n`.** `push` is a branch push under hangar's name, and the two `pr` commands push before
they write, so the three are one rule. They were the one publishing path left open once `git push`
and `gh pr create` were covered: both default to the clone they run in, and `-y` skips their
`/dev/tty` confirmation, so nothing stood between a clone agent and the forge. The `-n` test is per
shell segment, or `… -y && ls -n` would borrow the flag, and it reads the segment with quoted spans
blanked out, or `--title "fix -n flag"` would lend the real run a dry run it does not have. Only
that leniency is quote-aware: finding the command stays the cruder whitespace split, which
over-matches -- a quoted `grep` pattern naming a push is refused -- and that is the direction to
err in. The `push`/`pr_create`/`pr_update` tools are unaffected — a tool call is not a Bash call —
and stay behind their `ask` rules.

`doctor` carries a row for it in every clone, unconditionally — unlike the tracker hook, no config
makes this one unwanted — and `--fix` writes it. **The mode is denied it too**, while it may freely
CHANGE `exec`, since it is code under `app/src/**`. There is no way to test it from inside a
session, and that is correct rather than awkward — what the command does is reproduce the user's
own interactive shell, which no agent session has.

## The rules are a guardrail, not a sandbox — say so

**A path rule is spelled `Edit(...)`, and a `Write(...)` path rule is silently inert.** An early
mode settings file paired every `Edit(./app/**)` deny with a `Write(./app/**)`, on the assumption
that the two tools needed separate entries. Claude Code prints a warning at startup and ignores the
Write rules: *"Write(./app/**) is not matched by file permission checks — only Edit(path) rules
are. Use Edit(./app/**) instead (Edit rules cover all file-editing tools)."* One `Edit(path)`
covers Write, Edit and every other file-editing tool. The warning only appears when a settings file
is actually read, which is the cheapest confirmation available that a mode's rules loaded at all.

What the rules do **not** buy, and what must not be claimed for them:

- `Bash` is available, so a rule on a `hangar` spelling is not a rule on what is reachable. The
  guarantee covers what *loads* and what the permission layer *refuses*, not what a shell can do.
- Instructions and permission **rules** are fixed at launch; the permission **mode** is not —
  Shift+Tab still cycles it, and `disableBypassPermissionsMode` binds only through managed
  settings, which this machine does not use.

**`mcp__hangar__doctor` is in `allow` and `doctor_fix` beside it** — the report and the writer are
two names with two rules, which is the whole point of the tool server. The Bash `allow` list holds
only reports whose prefix cannot widen into something that acts; `Bash(hangar doctor)` is not in
it.

## The mode files are hand-maintained, not generated

They sit beside `bin/hangar`, `.envrc.hangar` and the `.nvmrc` pair as hangar-root files this
package owns by hand. So they add **no** row to `app/CLAUDE.md`'s derivation table and need no
`--check` gate: nothing derives them from `app/src/**`, and the "compare generated content, never
presence" rule in `reference/doctor.md` does not apply.

**`mcp.json` is hand-maintained for the same reason and one more of its own.** It carries no
per-hangar value at all — `{"mcpServers":{"hangar":{"command":"hangar","args":["mcp"]}}}` is
byte-identical everywhere — so there is nothing to generate. `hangar.settings.json`'s tool rules ARE
derived from `app/src/mcp/tools.ts`, and they are held to it by `test/mcp-tools.test.ts` rather
than by a writer, for exactly the reason the next section gives: a command that regenerated that
file would let a session rewrite its own permission list.

## Why the mode settings are the one generated-file candidate that stays tracked

Publication forced the question for every tracked file naming one machine's home directory, and
this one answered differently from the rest. `.claude/settings.json` became generated and
gitignored; `.claude/modes/hangar.settings.json` did not.

The reason is the permission list, not tidiness. Its `allow`/`ask`/`deny` entries **are** what
stands between the mode and the acts it must ask about, and `doctor_fix` runs unasked. So a
`doctor --fix` that generated that file would let a session rewrite its own permission list
through a tool it may run. `setup` is named in both spellings — `Bash(hangar setup)`,
`Bash(hangar setup:*)` and `mcp__hangar__setup` all `ask` — which is the reason `setup` is exposed
as a tool at all rather than left out: a command that reaches the config is better named than
merely unlisted.

So `doctor` **reports and offers no repair**, the same shape as the `settings targets` check for
an unresolvable theme.

### The one machine-specific line, and how it stopped being one

An absolute `statusLine.command` path into this hangar would put the owner's home directory into
a tracked file, and a fresh clone of a published hangar would carry it. Claude Code fails silently
on it, exactly as it does on an unresolvable theme: the badge simply never appears, and a session
with no badge is a session whose permission rules nobody can see at a glance. The fix would be a
hand edit — a permanent modification in `git status` that conflicts on every pull, in the one file
nobody should resolve a conflict in carelessly.

It is **`hangar-statusline hangar`**, resolved on PATH, and the file is byte-identical on every
machine. `bin/hangar-statusline` resolves the hangar root from its own location and execs
`.claude/modes/statusline.sh` — the rule `bin/hangar` already follows.

**Why a name on PATH is sound here and still refused for the clone hooks.** That was the third
rejected alternative below, on the grounds that it depends on direnv having loaded. It does — but
here that dependency is *entailed rather than assumed*: `bin/hangar-statusline` is on PATH for
exactly the same reason `bin/hangar` is, namely direnv's `PATH_add bin`. A session running in the
mode was started by a `hangar` or a `claude` found that way, so the mode existing at all is proof
direnv loaded. A clone's `SessionStart` hook has no such guarantee — it runs with an unpredictable
PATH — which is why `bin/hangar --hangar <root>` stays absolute there. The two cases only looked
alike.

`doctor` checks that the command is the expected string and that `bin/hangar-statusline` is
present and executable in this hangar, which is what a partial checkout or a lost permission bit
looks like. It still offers no `--fix`, for the reason above.

**One probe that supports it, stopping short of proof.** A Bash tool subprocess of a mode session
under `hangar up` has `bin/` on its PATH — `command -v hangar-statusline` answers, the script runs,
and the badge renders — and it also carries `HANGAR_MODE`, which only the shim and `hangar up` set.
So the launching shell's environment does reach children of the Claude Code process, which is the
assumption the PATH lookup rests on. It reaches them through the tmux server, which inherits the
environment of the shell that started it, so `PATH_add bin` is in force there for the same reason
it is at the prompt. What it does not prove is that the STATUS LINE subprocess is spawned the same
way; Claude Code could sanitise the environment for that one path specifically. Treat it as strong
evidence, not a verification — the verification is launching the mode and looking at the badge.

**Two probes that could NOT settle it, recorded so nobody repeats them:**

- **The status line does not run under `claude -p`.** A settings file whose `statusLine.command`
  wrote its argv and environment to a file produced nothing in print mode, so the whole question is
  unreachable from a script. Verify it the way a human can: run `claude` at the hangar root and
  look at the badge.
- **`$CLAUDE_PROJECT_DIR` is not exported to tool subprocesses.** It is unset there while
  `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION_ID` and friends are all set — so it
  is injected per-hook, not a general environment variable, and was never a candidate for a
  settings file. This is a verified negative, unlike the four below.

Three alternatives were weighed, and two of them still trade a security property or a certainty for
one line saved. A generated statusline path breaks the rule above. A relative command depends on
which cwd Claude Code runs a status line in. **The third — the PATH-resolved
`bin/hangar-statusline` — was rejected on reasoning that turned out to be wrong, and is what
ships**; the section above has why direnv is entailed here rather than assumed.

## Four probes that produced confident wrong answers — do not repeat them

Nothing here is reachable from `pnpm test` -- a seed suite over the pure core cannot launch a
Claude Code session -- so this is the regression record for the next person who assumes one flag
would have done it.

- **Asking a `-p` session to list its own skills is noise.** Two byte-identical invocations gave
  opposite answers — one reported `NONE`, one listed both hangar skills. So `skillOverrides`
  (`{"skillOverrides":{"<skill>":"on|name-only|user-invocable-only|off"}}`), which is the
  documented per-skill gate and would be the mechanism if a session ever needs a skill hidden, is
  **unverified**. Check it interactively with `/skills`, or not at all.
- **`--debug` does not name skills**, so it is not a substitute probe. Verified negative.
- **`--setting-sources ''` and `--plugin-dir <dir>` were only ever proven to PARSE.** Both were
  tested with `--version`, which short-circuits before either takes effect. Neither is evidence
  about loading. `claude plugin validate` passing on a bare `.claude` directory is likewise the
  "skills, agents and commands in a directory" path, not proof that `--plugin-dir` accepts one
  without a `.claude-plugin/plugin.json`.
- **The Bash prefix-versus-exact permission test was invalid, twice.** First run: the session
  silently used `permissionMode: auto` (this machine's `~/.claude/settings.json` sets
  `defaultMode: "auto"`), so the allow list never decided anything. Second run, with
  `--permission-mode manual --permission-prompts none`: an **empty** allow list still ran
  `echo alpha` with `permission_denials: []`, so `echo` is approved upstream of the allow list and
  the test measured nothing. **Any retry must first confirm the harness DENIES the chosen command
  under an empty allow list**, and must pick one Claude Code does not treat as safe.

One consequence of that last item is a design fact rather than a probe failure: **sessions here
start in `auto`, not manual.** A mode that wants an acting command to stop and ask has to say so
with an `ask` rule, which is why the risky commands and tools carry one.

### The file picker connects Claude Code to the window it starts

A clone's `C-b C-e` picker (`openPicked`) used to hand the path to a window and stop. When the
window was NOT open, two things follow now:

- **No restored tabs.** The extension reads the pending request at activation (`answerRequest(…,
  true)`), and a request found there means the picker started this window, so it runs
  `workbench.action.closeAllEditors` before opening the one file. A window that was already open
  keeps its tabs.
- **`/ide`, typed for the person** (`commands/ide-connect.ts`, `hangar key ide-connect`, started
  detached because a cold VS Code takes tens of seconds). Claude Code connects an external-terminal
  session to an IDE only at startup or on `/ide`, and the docs name no argument for it. It waits
  for a lock file under `~/.claude/ide/` whose `workspaceFolders` hold the clone and whose pid
  lives, then pastes `/ide`, Enter, and Enter again to choose the window.
  **Nothing is typed unless the pane is at an empty prompt** (`claudeAtPrompt`): the second Enter
  would also answer a permission dialog, whose default is yes. A busy session is told so on the bar
  and left alone. An `[⧉ …]` marker beside the prompt (an IDE already connected) counts as empty,
  and a numbered list in the reply above does not look like a dialog because only a `❯`-cursor
  line counts; both were found by running the check against live panes.
  The Enter that chooses the window is unverified against a real menu: the docs say "select VS
  Code" and no more.
