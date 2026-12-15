# One window per clone, and finding a clone's past sessions

`app/src/commands/open.ts`, `app/src/tmux.ts`, `resume.ts`, `app/src/claude-sessions.ts` and
`sessions.ts`. The emulator capability table -- who can open a window and who can raise one -- is
under **Which emulator opens the window** below, before the tmux layer it hands off to.

- **`hangar open` gives a clone ONE window and reuses the one it already has.** The emulator tab
  it opens is a client attached to that clone's session on this hangar's own tmux socket
  (`tmux -L hangar-<id>`), and the session holds one tmux window per `terminal.tabs[]` role. So
  "is this clone already open" is a question with an exact answer -- does the session exist --
  rather than an inference from what some window's shell happens to be standing in, and a clone
  that is already open is raised instead of opened a second time. That is not tidiness: a second
  window in a clone that already has a live Claude session is the fleet's worst failure, and the
  session name is what makes creating one by accident impossible. A clone whose VS Code workspace
  is already open gets that window focused too, for a reason that has nothing to do with
  terminals -- the workspace file exists twice per clone and VS Code counts the two copies as two
  different workspaces, so it is handed back the exact path it already has.

- **A session outlives the tab attached to it, and that is the point.** Closing the window leaves
  the clone's session running with whatever was in it, so `hangar open 1` reattaches rather than
  starting over -- verified by detaching with a marker on screen and finding it again afterwards.
  `tmux -L hangar-<id> attach -t '=<clone>:'` does the same by hand, and is also the answer on an
  emulator that cannot bring a window forward.

- **Window order is the order of `terminal.tabs[]`**, because each one is created in turn and tmux
  numbers them as they arrive.

- **`hangar resume` is the only picker that sees all of a clone's sessions.** Claude Code's
  own `--resume` list is scoped to the directory it was started in, so a session started in
  `clone_01/angular/` is invisible from `clone_01/` — this one reads every transcript directory
  the clone owns and runs `claude --resume` with the right `cd` baked in, in the window you typed
  it in. Each row is the session's own generated title (its opening request when it never got
  one), and the pane under the list shows what it was asked first and last. The headless
  `claude -p` runs `sync` leaves behind are filtered out by their `sdk-cli` entrypoint. A
  session whose directory has a live `claude` in it is marked and **asks before resuming**:
  nothing can tell which transcript a running session owns, and resuming the one already open
  puts two Claude Code sessions in one clone.

- **`open --resume-last` is that resume with nobody choosing, so it decides more carefully.** The
  Claude Code window it CREATES starts as `claude --resume <id>`; a window that already exists is
  left alone and named, for `firstPrompt`'s reason -- it may hold a live session, and `open` types
  into nothing. Four rules follow from there being no human to read the pick:
  - **The session is the one whose last ENTRY is newest**, read from the transcript's own
    `timestamp`, rather than the newest FILE. Being touched is not being talked in.
  - **Only that one is considered.** The session before it is not "the last session", and
    resuming it unannounced would be a surprise.
  - **The window starts in the session's own directory, not the tab's**, because `--resume <id>`
    finds nothing from anywhere else. So a clone whose last session was in `angular/` gets its
    Claude Code window there.
  - **Everything that cannot resume gets a fresh `claude` and a warning, never a question.** That
    covers no transcript, a directory that is gone, and a newest session with a live `claude` in
    its directory -- the case `hangar resume` asks about. `open --all` must not stall once per
    clone, and a fresh session is no worse than what `open` does without the flag. The command is
    typed into a shell (`runIn`), so a resume that fails at once leaves that shell and the rest
    of the session standing.

## Taking a clone down, and putting one back on current config

`app/src/commands/close.ts` and `reload.ts`. Both end processes somebody is working in, so both
are a pure planner over read facts plus a switch over its output -- `-n` renders exactly the list
the real run performs, and every branch, the two refusals included, is asserted in
`test/close.test.ts` and `test/reload.test.ts` without a tmux server or a live session.

**There is one tmux server per HANGAR, not one per clone**, which is the first thing to get right
about `close`. A clone is a SESSION on the one socket, so closing it is `kill-session`; a
`kill-server` would end every other clone in the fleet. The server going away afterwards is
tmux's own doing -- `exit-empty` is on by default, so it exits when its last session closes, which
is also what makes the next `hangar open` read a freshly generated conf with nothing arranging it.

**`close` merges `tmp/` itself, and only after the kill.** A killed Claude Code process does not
run its `SessionEnd` hook, so `tmp merge` would never run for that session and what it cached
would stay in its own clone until the next merge. The ordering keeps the session being closed from
still writing into what is merged. **`reload` deliberately does not**, and that is the same rule
rather than an inconsistency -- the session is not over there, it comes back under the same id and
runs the hook when it genuinely ends.

**`close` stops the clone's dev servers, and stops them BEFORE the session.** It used to name them
as dying with it, which is true only of a server started in one of the session's own panes --
`hangar servers start` types the line into a pane's shell, so that case held and hid the others. A
server that was detached, re-parented by a watcher or started outside tmux outlives the
`kill-session` and goes on holding the clone's port, which is the `untracked` state `servers list`
exists to name: from then on anything pointed at that port is testing a checkout nobody has open.
It runs `killPlan` and nothing of its own, so the four guards that make `servers kill` safe apply
unchanged -- a `stray` is refused unless named by pid, so closing a clone never stops the editor's
own language server, and every refusal is printed rather than passed over. The ordering is the
other half: a tracked server removes its own pid file as it exits, and killing the pane out from
under it takes that chance away, leaving the `stale` record `servers prune` then has to clear up.
It also makes `close` do something for a clone with no session at all, which is the case that
proves the point -- a clone whose tab was shut days ago has nothing to kill and can still be
serving.

**`close` returns once the confirmation is answered, and a detached child does the work.** Only
the question needs the terminal; the work after it is ordered and slow, with an `osascript` per
editor window, up to five seconds per dev server for its SIGTERM to land, and a `tmp merge` that
can queue behind other clones' `SessionEnd` hooks. So the parent starts `hangar close <names>
--yes --wait --background-child` with `detached: true` and its output in `.hangar/logs/` (the
same spawn `key.ts` uses for a background palette row), and the child reports its outcome three
ways: the log, a desktop notification through the platform seam's `notify`, and a
`display-message` on every client of both hangar tmux servers. The child PLANS AGAIN rather than
being handed the parent's plan, so every guard runs a second time against the state seconds
later, which is the safe direction. Being in its own process group is also what lets
`close --force` from inside the clone finish its collect: the `kill-session` that ends the
terminal it was typed in does not end the child. `--wait` is the foreground run, and the MCP
`close` tool fixes it, because a tool's answer is its output; `down` calls `executeCloses`
directly and stays in the foreground, since it kills the root window last anyway.

**One refusal in `close`, and everything else is a warning inside one confirmation.** The refusal
is closing the clone whose own session the command is running inside, which kills the terminal
mid-command; `--force` is the way past it. A dev server dying with the session is named rather
than treated as a guard -- it is recoverable by restarting it, which is the asymmetry with
`remove-clone`, where the same fact blocks because the directory is about to be deleted.

### `reload` is the path `kill-server` was the only answer for

`colours sync` writes the bar's options onto a live server, and cannot reach a SERVER option --
two of the four settings Claude Code needs inside tmux are server options, and the only repair for
those was the `kill-server` `doctor --fix` refuses. `source-file` re-executes the conf's commands,
`set -s` included, on the running server with nothing interrupted. Two of those settings are
negotiated with the terminal when a client attaches (`extended-keys`, `focus-events`), so they
reach an already-attached client only when its tab is reopened; `reload` prints that rather than
implying otherwise.

**The shells are respawned pane by pane, and the test is `#{pane_current_command}` against an
ALLOW-list.** A process cannot have its environment changed from outside, so "reload the shell
env" is a new shell: `respawn-pane -k` re-runs direnv, picks up the new PATH and installs the
current prompt. That is destructive to whatever is in the pane, so a shell name means idle and is
respawned, and anything else is skipped BY NAME. An allow-list and not a deny-list, because the
question is "is it safe to kill this", and a deny-list would have to name every dev server, test
runner and pager anyone might run -- the first one it forgot would die silently.

**Claude Code's pane is recognised by its `@hangar_role`, never by what is running in it.** A
session that has been exited leaves a shell there, and the pane is still Claude Code's -- so the
allow-list above would respawn a bare shell and drop the resume. It is a case of its own: the
clone's most recent live transcript gives a session id and the pane is respawned as
`claude --resume <id>`, which skips the picker. That is also why the id is printed before anything
is killed: `claudeTranscripts` marks liveness by matching a running process's working directory
and over-counts on purpose, so with two sessions in one clone the answer is "most likely" rather
than certain, and `--no-claude` is the way to decline it.

**A stale workspace file is reported and never written.** The per-clone artifacts have one writer,
`add-clone` and `doctor --fix`, and a second one is how two builders drift; `reload` is the right
place to NOTICE and the wrong place to fix, so it names `doctor --fix` and moves on.

### `jira-plan` starts a fresh `claude` with a first prompt, and `--close-claude` is its half of `reload`

**Hangar can submit a prompt to a live session** -- `sync`'s `SYNC PAUSE` is `send-keys -l` and a
separate `Enter` -- so typing `/plan-ticket KEY` into a running Claude Code was possible. It is not
what `jira-plan` does, because a planning run wants a clean context and Claude Code names a
session's plan file from its FIRST prompt. So the clone's Claude Code window is emptied and
`claude '<prompt>'` is typed into the shell left there (`tracker.planPrompt`, `{key}` filled in);
a clone that is not open gets that command as its window's own, through `open`'s `firstPrompt`.

**`--close-claude` respawns the pane with NO command**, unlike `reload`'s restart, which respawns
it under `sh -lc` and so closes the pane when Claude Code exits. With no command the pane gets a
login shell, which keeps the property every `open` window has: `/exit` leaves a shell. A pane
killed by `respawn-pane -k` never runs its `SessionEnd` hook, and here nothing comes back to run it
later, so `tmp merge` runs afterwards -- `close`'s reason, not `reload`'s.

**The order is close, then land, then type, and it reverses the obvious one** because
`landOnBranch` refuses a clone with a live Claude Code. Every refusal that can be read without
acting -- a dirty or untracked tree, a half-applied rebase, an unpushed commit -- is in the free-clone
verdict, before anything is ended. After the respawn it polls `claudeSessionsIn` until the process
is gone, and aborts if it never goes. `landOnBranch` is then called directly and any throw or
`'failed'` stops the command: `open`'s `land()` catches everything and opens anyway, which is
right for a developer who asked for a window and wrong for an agent about to cut a branch.

**A session this command cannot end makes the clone busy, not a question.** It matches the pane's
`#{pane_tty}` against each Claude Code process's tty; a session elsewhere -- the VS Code
extension's, which has no tty, or one typed into the shell window -- would survive the respawn,
and `landOnBranch` would then `confirm()` (declined with no tty, so under MCP always) or need
`--include-busy`, which this command never passes.

**Free is a pure judgement over facts** (`judgeClone`, `pickFreeClone`), so `-n` prints every
clone's reason and the suite pins the rules. Untouched means 3 x 24 hours with Saturday 00:00 to
Sunday 24:00 cut out and no office hours, measured from the newest transcript write or HEAD
reflog entry -- excluding entries this CLI wrote, which `git.ts` labels `GIT_REFLOG_ACTION=hangar`
so a `sync --all` does not make the whole fleet look worked on. The HEAD commit's time is not a
signal: a rebase rewrites it.

### Closing an editor window: what the two halves cost

`platform.closeAppWindow(app, titleContains)` is macOS-only and needs Accessibility permission
for the terminal `hangar` runs from -- **the one capability whose presence is not the same as its
working**, which is why it returns an outcome union with `denied` in it rather than a boolean. A
permission a person can grant in ten seconds must not be printed as "could not close the window".

- It presses the window's own close button (`AXCloseButton` by subrole, `button 1` as the
  fallback) and never sends a keystroke. Both routes exist -- VS Code binds
  `workbench.action.closeWindow` to Cmd+Shift+W with no when-clause, read out of the shipped
  bundle -- and a keystroke has to go to whatever is focused, so it means raising the window first
  and getting it wrong if focus moves in between.
- The window is found by TITLE, because that is the only handle another application's windows
  offer from outside, and the generated `*.code-workspace` puts the clone's name at the front of
  `window.title`. A clone whose workspace file predates that gets `no-window`, which is a named
  outcome precisely so that case reads as itself.
- **Accessibility is denied on this fleet's machine**, measured:
  `System Events got an error: osascript is not allowed assistive access. (-1728)`. So the AX path
  is written from the interfaces and unexercised, the same standing the Konsole and GNOME Terminal
  window-openers have. Note the number: -1728 also means "can't get that object", which is what
  `applicationExists` relies on for "no such app", so `isAccessibilityDenial` matches on the TEXT
  and adding -1728 to its numeric test would report a missing window as a permission problem.
- **There is no `reloadWindow` beside it, and that is measured.**
  `workbench.action.reloadWindow` is registered `keybinding:{weight:250,when:isDevelopment,
  primary:Cmd+R}`, so a release build has no default keybinding at all and the only route left is
  the command palette -- a fuzzy text search that would run whichever command it ranked first, in
  the developer's editor. VS Code applies a workspace settings change live anyway.

## Finding what is running: the two detectors, and what each one assumes

`app/src/procs.ts`. Everything above rests on it — the busy-clone skip, the `SYNC PAUSE`
delivery, `remove-clone`'s two guards — and both of its detectors carry an assumption worth
knowing before trusting a green answer.

**Claude Code sessions come from `ps -axo pid=,tty=,etime=,args=`, matched on
`basename(argv[0]) === 'claude'`.** `args` is last on purpose: it is the only column that can hold
spaces, so as the final field it needs no quoting rule, and unlike `comm` it is never truncated.

> **`comm`-vs-`args` under procps is UNVERIFIED, and the consequence is silent.** Nothing in this
> fleet runs Linux. On macOS `ps` prints `claude` and the matcher is verified — three sessions,
> right ttys, right working directories. If a Claude Code process on Linux presents as `node`
> instead, every Linux hangar finds **zero** sessions, which turns off `sync --all`'s busy-clone
> skip and the whole `SYNC PAUSE` protocol — on the very platform tmux exists to carry them. It
> does not error: zero sessions is also what an idle machine looks like.
>
> That is what `claudeSessionDiagnostic()` and `doctor`'s `claude sessions` row are for. The row
> prints how many rows `ps` returned and how many matched, and when none matched it names the
> command names that mention `claude` anyway. A first `hangar doctor` on Linux answers the
> question in one line. **The matcher is never widened on a guess** — a false positive makes
> `sync` skip a clone that is not busy and `remove-clone` refuse a deletion nobody can explain.

**The no-tty marker is spelled differently by the two `ps` implementations**: BSD prints `??`,
procps prints `?`. The check was `=== '??'` alone, so on Linux every ttyless process came back
with a tty literally *named* `?` — not "no tty". `status` would print `on ?` and `sync` would
open `/dev/?` to deliver a pause. Both spellings (and `-`) now count as absent.

**Dev servers come from two sources, and the second one exists because the first is one repo's
convention.** `*.pid` files under `tmp/` and `tmp/_<clone>/` are written by *this app repo's*
`dev/run-with-pid.mjs`; a repo that starts its servers any other way writes none. That made
`status` say "none running" forever and — the real damage — made `remove-clone`'s refusal to
delete a clone that is still serving stop protecting anything, with nothing to notice. So
`runningServersIn` also asks `lsof` which of the clone's ports have a listener. A clone's ports
are a pure function of its index, so there is nothing to configure.

Both halves, not one: a listener answers *is this clone serving*, a pid file answers *what is it
called and how do I stop it*. A pid file wins when both name the same process. Within one clone's
own ports the pid file is also the only half that survives a server on a port this hangar never
assigned -- across the fleet, `hangar servers list` reaches those by working directory instead.

**Both of `remove-clone`'s guards depend on `lsof`, and only one of them says so.** The server
guard reports `portsChecked: false` and blocks. The SESSION guard cannot: `claudeSessionsIn` needs
`cwdsOf` to attribute a pid to a clone, so without `lsof` it simply returns an empty list and
passes quietly. The deletion is still blocked — by the server guard, which fires on the same
missing tool — so nothing gets through; but do not read a passing session guard on a machine
without `lsof` as evidence that no session is running.

**`hangar servers list` asks the same two questions UNFILTERED, and the extra answers are the
point.** `runningServersIn` asks "is this clone's own port taken", which is one filtered question
and the right one for a single-clone caller. `allListeners` asks for every listening socket on the
machine, `cwdsOf` attributes each one to a clone, and the two facts are crossed to give seven
states rather than a list. Three of them are reachable no other way:

- **`untracked`** -- listening on an assigned port with no pid file naming it. This is what "the
  tracking lost a server" looks like from outside the clone, and a pid-file-only view calls it
  nothing at all.
- **`stray`** -- listening from inside a clone on a port no clone was assigned. Frequently the
  developer's own editor: a language server or a test runner parented by the editor's helper
  process is a normal thing to find in a checkout. So the PARENT is printed, and a stray is never
  swept up by a bulk kill -- it dies only when it is named.
- **`crossed`** -- listening on a SIBLING's assigned port. The one worth the whole feature. Every
  clone's fallback is the same base port, so a clone whose environment never loaded serves on
  clone 1's, and from then on anything pointed at clone 1 is testing the wrong checkout. A scan
  that only asked about ports cannot see it, because the port is right and it is the clone that is
  wrong.

The remaining four -- `serving`, `silent`, `recycled`, `stale` -- are the pid file's own states.
**`recycled` requires a KNOWN working directory outside the clone, never an absent one**:
`cwdsOf` returns nothing for a pid it could not read, and reading that as "somewhere else" turns
one unlucky `lsof` into "this server cannot be stopped", which is the guard failing in the
direction that costs the developer the thing they asked for.

**`pidFilesIn` reports a dead pid rather than dropping it, and the liveness filter lives in
`runningServersIn`.** Those are two callers with opposite needs: a file naming a dead process is
a `stale` record worth printing, and it is emphatically not a running server -- `remove-clone`
turns a non-empty server list into a refusal to delete, so a file left by a hard-killed wrapper
would have blocked that deletion for good.

**The classification is a pure function and is tested against synthetic input**, because
`crossed`, `recycled` and `stale` each need something deliberately broken -- a clone with no
environment, a reissued pid number, a wrapper killed with a signal it cannot handle. They are the
states that matter most and the ones no capture can ever reach. `test/servers.test.ts`.

**The report is ONE table for the whole fleet**, not a heading per clone with a table under each.
Naming a single clone is the exception; the whole fleet is the normal call, and seven stacked
fragments is the wrong shape for the case that matters.

**The clone is a BADGE: the hue as a background with `ink` in front of it**, centred in its column,
which is the same pairing the status bar uses for the current window and for the same reason -- a
solid block of colour is far easier to find at a glance down a column than coloured text is.
`paintOn` in `palette.ts` is the painter. It takes `ink` rather than reverse video (SGR 7), which
is the literal reading of "the hue behind, the background colour in front" and the wrong one: it
hands the contrast decision to whatever the terminal's background happens to be, so a pale hue on
a light theme comes out unreadable, while `ink` is the pure black or white that `contrast.test.ts`
already holds every hue to a floor against.

**Columns are data, in `SERVER_COLUMNS`**: a heading, an alignment, how to read the value, and
optionally how to paint it. Content and colour are two steps and the ORDER is load-bearing -- `of`
returns plain text, the cell is padded to its column width, and only then is `paint` applied. That
is what makes the badge a block the full width of its column instead of a smear of colour around
one digit, and it is why widths here are measured with `.length`: nothing being measured carries
an escape sequence yet. `paintRows` changes no cell's visible width, which is what keeps the table
aligned, and a test pins exactly that.

**The role is an optional column**, behind `--roles`. It is the hangar's own word for a port and a
tracked server's name is whatever its pid file is called, so the two rarely match and both are
worth having -- but a column that repeats what `NAME` mostly implies is not worth its width by
default.

**The last column is clipped to the window**, and it has to be the last one: a clipped column
anywhere else leaves a hole in the middle of every row. A budget below one empties the cell rather
than calling `truncate(cell, 0)`, which is `cell.slice(0, -1)` -- the whole string but its last
character, so the narrowest window would otherwise produce the WIDEST output the function can.
Measured. The guarantee is conditional on the other columns, which have a width no clipping can go
under; below it the command is empty and the table is as narrow as its columns get, because
promising more would mean dropping columns, which is a different report rather than a narrower one.

**An emptied cell is left UNPAINTED, and that is part of the same guarantee.** `pc.dim('')` is
two escape sequences around nothing, so a line ending in one no longer ends in whitespace and
`table()`'s `trimEnd` leaves the gap in front of it standing -- two columns past the window, at
exactly the width where the clipping has already given up and every column but the last is all
there is. It reached a terminal with every gate green because picocolors is a NO-OP where there
is no tty: the suite paints nothing, so the header's empty cell measured the same either way, and
the release run in a real terminal was the first thing to see it. The test now stubs the paint
rather than borrowing picocolors', which is what makes the pin independent of where it runs.

**Width comes from `process.stdout.columns`, and is undefined rather than a fallback where there
is none.** `tui.ts` falls back to 80 because a picker has to draw somewhere; this has the opposite
obligation, since piped output has no right edge to stay inside and clipping it to an imagined 80
would quietly cut the command lines out of a redirect.

**`hangar servers start` puts the port in front of the command, and that is the whole reason it
is safer than typing the same line by hand.** A port role's port comes from an environment
variable, and every clone's fallback when that variable is missing is the same base -- so a clone
whose direnv did not load serves on clone 1's port, which is the `crossed` state above, reached by
accident rather than by choice. A shell assignment prefix wins over an exported value, so
`<envKey>=<this clone's port> <command>` is right whether or not direnv ran. The line is typed
into the window with `send-keys`, into the developer's own shell, which is what makes `pnpm run …`
resolve the way it does by hand.

**It requires a session rather than creating one.** `hangar open` builds a clone's session with
every role the config declares; a session created here would hold one server window and none of
them, and `open` would then find a session already there and simply attach. The clone would
quietly lose its own tabs, from a command about dev servers.

**`ports.roles[].start` is the config key, and hangar never learns what a dev server is.** It runs
the line in the directory the config names. In this hangar that line goes through the repo's own
pid-file wrapper, which is what makes the server stoppable by name afterwards -- but that is the
repo's business. **The key reaches no generated artifact**, unlike `healthCheck`, which becomes a
`permissions.allow` curl rule and so appears in the golden capture. So `gated/` does not move for
it, and what proves it is live is the suite reading each fixture's own start command back out
through `startPlan`.

**`hangar servers kill` refuses four times, and every refusal is about the same hazard**: a pid is
a small integer the kernel reissues, so a signal aimed at a record that has gone stale reaches
whatever holds that number now.

- The working directory must be **known** and inside the hangar. Unknown refuses -- the opposite
  direction to the classifier's rule above, and deliberately: there, absence must not condemn a
  server to `recycled`; here, absence must not license a signal.
- A `recycled` record is never signalled, which is that hazard caught by name.
- A Claude Code session is never a server, checked against the process table already in hand.
- A `stray` is stopped only when its pid is named. The commonest stray belongs to the developer's
  editor, and "stop my dev servers" does not mean "stop my editor".

**The port is re-checked after the signal rather than assumed**, which is what makes `--force` a
considered escalation instead of a reflex. A dev server usually has children -- a bundler, a
watcher -- and whether they release the socket when their parent is asked to stop is a property of
the repo, not something this command can know. So it looks, and says which it found.

**Nothing is ever signalled by process GROUP.** Measured here: a server started from a clone's
tmux pane shares its process group with the pane's shell, so a group signal takes the pane down
with it. The pid, and only the pid.

**`servers prune` re-reads a pid file before unlinking it** and removes it only while it still
names the same dead process. A server restarted between the scan and the unlink has rewritten that
file with its own pid, and deleting it would leave a running server with no record -- which is the
state the command exists to clear up, manufactured by the command itself.

**`ServerScan.portsChecked` is why this is a record and not an array.** "Nothing is running" and
"nobody could ask" are the same empty list, and `remove-clone` turns the first into a deletion —
so a missing `lsof` is reported as its own guard rather than passing quietly. `lsof` is a
required tool for a second reason too: `cwdsOf` maps a pid to its working directory with it,
which is how *any* session is attributed to a clone at all.

## The platform seam

`app/src/platform/` — the fifth seam, and the last to arrive for an honest reason: this fleet
runs on macOS, so every platform difference in this CLI was invisible until the tool was
published for someone else to run. Three were already there, written as if `darwin` were the only
case.

Same shape as the other four — a capability record plus a driver, `darwin`/`linux`/`unsupported`
registered in `platform/index.ts` — with one difference: **it is not overridable by config.**
`editor.kinds` and `terminal.kind` name a preference; this names a fact, and a key letting
someone declare `darwin` on a Linux box would only produce paths under a `~/Library` that is not
there.

| capability             | darwin | linux | what its absence costs                                              |
| ---------------------- | ------ | ----- | ------------------------------------------------------------------- |
| `openExternally`       | `open` | `xdg-open` | nothing hands a path to the desktop                            |
| `openApplicationByName`| yes    | **no**    | a JetBrains install with no launcher on PATH has no fallback    |
| `vscodeWindowState`    | yes    | yes       | `open` cannot tell a clone's workspace is already open          |
| `controlAppWindows`    | yes*   | **no**    | `close` leaves the editor window open and names the gesture     |
| `notify`               | yes    | `notify-send` | a background `close` reports in its log and on tmux only |

`*` and the asterisk is the point: on macOS it also needs Accessibility granted by hand, so this
is the one capability that can be true and still answer `denied`.

`vscodeWindowState` is the one that matters and the one that moved. It lived in `user-paths.ts`,
whose stated test is *would two hangars disagree about this path* — which it passes, and which is
not the question. It is `~/Library/Application Support/<dir>/User/globalStorage/storage.json` on
macOS and `~/.config/<dir>/User/globalStorage/storage.json` on Linux, so only the config
directory differs and the seam carries exactly that (`machineConfigDir`). Written for macOS it
does **not** fail on Linux: it returns a plausible path, `readFileSync` throws, the catch reports
"no opinion", and `hangar open` opens a second window on a workspace that was already open — how
two Claude Code sessions end up in one clone. It now returns `undefined` rather than a guess, so
a caller gets a nullable it must handle.

`openApplicationByName` is JetBrains' Toolbox case: Toolbox may install no shell launcher, and
then `open -a "WebStorm" <dir>` is the only handle left. Linux has no equivalent, and
`doctor`'s platform row says so rather than letting the fallback vanish.

**A session Hangar cannot reach is reported, never assumed.** The pause goes into the tmux pane
on the session's tty, so a `claude` started by hand in a bare emulator tab -- or inside the
developer's OWN tmux, on the default socket -- has no pane on this socket and gets nothing.
`procs` finds it by its tty all the same, so it appears in the list and would otherwise read as a
bug rather than as a session in a place this protocol does not reach; `sync` names which kind of
miss it is. It still degrades correctly: every unreachable session is reported and `integrate`
asks before touching the clone. There is no fallback worth having -- VTE exposes no API for
writing into a running terminal and `TIOCSTI` has been off by default since Linux 6.2, so "type
at the tty directly" is not a route on the platform that would need it most.

**Two other Linux fixes with no seam of their own.** The `/opt/homebrew/bin/jq` fallback in the
status line was Homebrew on Apple Silicon and nowhere else; when it misses, every `jq` query
returns empty and the badge renders **blank rather than erroring**, which reads as a Claude Code
problem. It is now a six-path search list, duplicated by hand in `.claude/modes/statusline.sh` —
that file is hand-maintained and nothing derives it from `app/src/**`, so fixing only the
generated one leaves the mode badge broken. And `environment.ts`'s install hints take their verb
from the seam (`Tool.pkg` carries the package name, which is almost never platform-specific);
`installHint` is a function rather than a field because `TOOLS` is a module constant, and a hint
baked in at import is the trap `hangar.ts` records.

## Which emulator opens the window, and what each one can do

`app/src/terminal/**`. `hangar open` gives a clone **one tab of the developer's emulator**, and
that tab is a client attached to **that clone's tmux session** — one tmux window inside it per
`terminal.tabs[]` role, named for the role alone. `--window` puts it in a window of its own and
`terminal.placement` sets the default. So the emulator is asked for two things and nothing else:
**open one tab or window running one command**, and **bring one it opened to the front**.
Everything that happens inside — creating the roles, naming them, ordering them, moving between
them, typing a `SYNC PAUSE` into a live session — is `src/tmux.ts`, which is the same program on
macOS and on Linux.

Which emulator hosts that tab comes from the environment (`ITERM_SESSION_ID`, `TERM_PROGRAM`,
`KONSOLE_VERSION`, `VTE_VERSION`, …), then from what is running, and `terminal.kind` overrides
both. **There is no system setting to consult** — macOS has no default-terminal preference at all,
and the `.command` handler answers Terminal.app for a developer who lives in iTerm2 — so the
terminal `hangar` was typed into is the only honest reading of "the terminal I use". Drivers
declare **capabilities** rather than pretending to be equivalent:

| driver         | new tab                                                     | new window | raise a window it opened |
| -------------- | ----------------------------------------------------------- | ---------- | ------------------------ |
| iTerm2         | yes                                                         | yes        | yes                      |
| Terminal.app   | needs Accessibility                                         | yes        | yes                      |
| Konsole        | yes                                                         | yes        | with `qdbus`             |
| GNOME Terminal | yes                                                         | yes        | **no**                   |
| none           | no — the session is still built and the attach line printed |            |                          |

**Raising is the only capability a caller degrades around**, and its absence costs one line: the
clone's window is open and not in front, and `open` prints the `attach` line that finishes the
job. Opening is the floor — a driver that cannot open a window is `none`, which is a mode rather
than a failure.

Six things about that table are decisions rather than gaps. iTerm2 is handed its command at
creation and never typed into afterwards, for the three measured reasons under **Exercised**
below; nothing is typed at a raw tty, for the reason under the platform seam above; and:

- **Terminal.app is the one place a tab costs something.** Its `window`'s `tab` element is
  declared `access="r"` in the AppleScript dictionary, so there is no `make new tab` and a tab can
  only be created by sending Cmd-T through System Events, which needs Accessibility permission for
  whichever terminal `hangar` runs from. `do script` with no `in` clause creates a WINDOW and needs
  none of it. So a tab is attempted, the tab count is checked to have actually grown — System
  Events reports success for a key it delivered nowhere — and a refusal falls back to a window
  naming what to allow. The developer asked for their clone, not for a piece of window furniture.
- **An iTerm2 tab opens beside the terminal it was asked from**, not in iTerm2's
  `current window`. That is whichever window iTerm2 last considered key, and a clone's tab landed
  in a stray second window holding one idle shell while the command had been run from the window
  holding the hangar session and every other clone. `invokingTty` (`tmux.ts`) finds the origin:
  the client tty of the pane `$TMUX_PANE` names, asked of whichever server `$TMUX` names, which
  covers a mode session's tty-less tool calls too; outside tmux, the tty `ps` reports for the
  process. `iterm2OpenScript` looks that tty up as `raiseByTty` does and creates the tab with
  `tell <that window>`, falling back to `current window` when no window holds it.
- **iTerm2's tab colour is sent by the tab itself, at creation.** The tab runs tmux as its own
  process, so no shell ever stands outside tmux there, and the shell hook's tmux arm only sets
  tmux's options — every clone tab stayed uncoloured in iTerm2's tab bar while its tmux bar was
  right. `iterm2TabColourCommand` wraps the attach line as `/bin/sh -c 'printf "%b" "$1"; shift;
  exec "$@"' sh '<OSC 6 ×3>' <attach argv>`: a fixed script with no quote inside it, the attach
  tokens left as top-level argv, and tmux still the session's process on the same tty. A tmux
  `client-attached` hook writing the colour to `#{client_tty}` would also repaint on re-attach and
  was rejected for exactly the no-raw-tty reason above. The cost is that a tab already open keeps
  what it had until it is reopened. Gated on `terminal.colour.chrome`, like the hook.
- **`hangar up` resets the tab it attaches to** (`tabResetFor`, the hook's own `bg;*;default`),
  before tmux owns the tty. The attach takes over the shell `up` was typed into, and an iTerm2 tab
  keeps the last OSC 6 it was sent — so the hangar tab came up wearing a clone's hue, left by that
  shell. Why the hook's own reset had not cleared it was not established.

## The tmux layer

`app/src/tmux.ts`. Every window `hangar open` creates is a tmux window, so everything that could
ever have differed between emulators happens here instead -- identically on both platforms,
because it is the same program on both.

**The server is Hangar's, on a private socket.** `tmux -L hangar-<id>`, started with a config
this CLI generates, and that is what makes the layer safe to be opinionated in: no session of the
developer's own lives on that server, so status-line format, window naming and -- the reason it
has to be private -- SERVER options are Hangar's to set. `extended-keys`, which is what makes
Shift+Enter a newline in Claude Code, is a server option. Two hangars are two sockets, which is
the same rule the rest of the fleet follows: what a hangar writes where another could reach it
carries the id, and nothing INSIDE a per-hangar server needs one.

| Hangar          | tmux           | why                                                     |
| --------------- | -------------- | ------------------------------------------------------- |
| a clone         | a **session**  | a session is what a developer attaches to               |
| a `tabs[]` role | a **window**   | tmux's window list is the tab bar                       |
| which hangar    | the **socket** | `-L hangar-<id>`; nothing inside it has to carry the id |

**The session NAME is the identity, which is why there is nothing to stamp and read back.** A
window can be split, renamed or `cd`'d clean out of the clone and still be that clone's window,
because the session it sits in says so. `open` asks `has-session`: absent, it creates the session
with a window per role and hands it to an emulator tab; present, it raises. `@hangar_clone` needs
exactly one write at session scope: measured on tmux 3.7c, a session-scope user option is visible
from a pane-context format too, so a split pane stays attributed without a second write.

**A session with no `@hangar_clone` is not proof that a human made it**, and reading it that way
cost this fleet its entire status bar. `attachCommand` is `new-session -A`, so an emulator tab that
comes back up with the server gone CREATES the session itself -- and the terminal restoring its
windows after a restart does that for every tab at once. What it builds is the shape `tmux.ts`'s
header describes: one bare unnamed window, no roles, and nothing painted. Observed here, six
sessions deep, with the two clones nobody reopened left holding a single `zsh` window each.

Nothing then says so. The footer job is `#(clone-tmux-status.sh footer #{q:@hangar_clone} …)` and
every failure in that script is a deliberate silent `exit 0`, so an empty tag renders an empty
footer; `set-titles-string` reads `@hangar_clone_label` and drops the clone out of the window
title; the click binding and the hangar keys hand `hangar browse`, `hangar edit` and
every `hangar key` action an empty argument. Three symptoms, one missing `set`, and no error anywhere.

The repair had the same hole in it. `paintSession` ran only from `createSession`, and `restyle`
identified a session by the very tag that was missing -- so `hangar colours sync`, the one command
that could have fixed it, skipped exactly the sessions that needed it and reported zero restyled.
Both halves are closed, and the shape of the fix is the point:

- **`restyle` falls back to the session NAME.** It is `tmuxSessionName(clone)`, written by this
  hangar's own generated attach command, so the match is exact rather than a guess -- and
  `paintSession` writes the tag on the way past, so the session is an ordinary one from then on.
  A tag that names a clone which is GONE still gets no fallback: that is `staleSessions`' business,
  and adopting it by name would take back a session the fleet deliberately let go of.
- **`open` paints the session it REUSES**, not only the one it creates. Three `set` calls and
  idempotent, so the path can simply do it rather than first asking whether it is needed.
- **`doctor` has a row for it**, because the old one actively concealed it: an untagged session
  fell into the dim green `N clone session(s), M other` count, which reads as somebody's hand-made
  session. It is now a problem naming `hangar colours sync` as the repair.

**Six things tmux enforces silently, each measured before the code was written.** They are the
reason the argv is a pure builder with a test rather than a call site that got it right once:

- **`-f` and `-L` are PRE-COMMAND globals.** The SYNOPSIS is `tmux [-f file] [-L socket-name]
  [command ...]`, while `new-session`'s own `-f` is "a comma-separated list of client flags" --
  so the config flag written after the subcommand typechecks, runs, and loads nothing.
- **A missing `-f` file is ignored in silence.** `tmux -f /nonexistent new-session -d -s x` exits
  0, prints nothing, and creates the session unconfigured. So `hangar open` checks the conf exists
  itself; nothing downstream could notice.
- **`-f` rides only on `new-session`**, because the reads cannot start a server: `has-session` and
  `list-sessions` on a dead socket exit 1 and leave no socket file behind. That is also what makes
  `hangar open -n` genuinely side-effect free.
- **A session target is `=name:` and both characters matter.** Targets fall through exact name,
  then name PREFIX, then glob. With sessions `clone_01` and `clone_1` on one socket,
  `set -t 'clone_0:' @q v` SUCCEEDED on a prefix match while `set -t '=clone_0:'` answered
  `no such session`. The trailing colon is needed because `set-option` and `new-window` take a
  target-pane, where the session part is only recognised before a `:` -- `set -t '=clone_01'`
  fails with `no such session: =clone_01` while `'=clone_01:'` works.
- **`.` and `:` in a session name are ACCEPTED.** `new-session -s 'a.b'` and `-s 'c:d'` both
  succeed and produce a session that can never be addressed afterwards, so the sanitiser is a
  rewrite rather than a refusal.
- **`new-session -A -s <name>` matches exactly** -- `-s` takes a name, not a target, and `-A -s yy`
  beside a session `y` created `yy`. So one string is right for a first open and for reattaching
  after the tab was closed. What it does on the branch that cannot normally be reached is worth
  knowing: kill the server between building the session and attaching to it, and `-A` creates a
  bare session with one unnamed window, no roles and no hue. `open` waits for the client rather
  than trusting the attach to have found what it built.

**The emulator returns before the client attaches, and that gap is a duplicate waiting to
happen.** An emulator reports success as soon as it has CREATED a tab, so a second `hangar open`
moments later sees no client, cannot tell that from a genuinely detached session, and opens
another tab onto the same clone -- the one direction from which a session name cannot rule out a
duplicate. `open` waits up to three seconds for the client and treats its absence as a failure,
which also stops it repeating an emulator's claim to have run a line it dropped. A client appears
in under 100ms when it works, so the wait is only ever paid when something is wrong.

**`send-keys` and not `new-window -- <command>`.** A window whose command IS its process exits the
moment that process does, so a `claude` window would vanish on `/exit` instead of leaving the
shell the developer expects. Confirmed: the command runs and a live shell holds its output.

### The colour lives in the shell hook, and every `set -w` names `$TMUX_PANE`

The hue is painted by `generate/terminal-sh.ts`'s hook rather than from here, and the reason is
the one that governs every emulator: anything on the opening side paints only what `hangar open`
created, and the hook paints whatever `$PWD` is in -- so a window made with `C-b c` inside a
clone's session is coloured too, and so is a shell in a clone that is not in tmux at all.

The one piece `open` paints itself is the footer, `pane-border-format`, with the hue baked in
(`tmux.ts`'s `paintWindow`, on every window it creates). Two reasons, and the second decides it:
the bar has to be right the instant the client attaches, which is before any shell has printed a
prompt and so before the hook has run once, and the format carries ONE clone's hue -- the hook
could only reach every window with `-g`, which would have whichever clone was entered last
recolour every other session on the socket. It is written per WINDOW rather than per session
because it is a window option: at session scope it reaches only the current window.

The hue is the footer's **background** and not its text, because a solid band of colour is what
a developer actually finds across four near-identical windows -- and because putting the hue
behind text is only safe when something also chooses the text, which is the next section.
`status-left` stays empty (see the measurements below).

The hook sets five window options -- `@hangar_colour`, `window-status-current-style` (the hue as
a BACKGROUND with the ink in front), `window-status-style` (the hue as text, in its lifted
`barText` form), and both pane border styles at full strength. All five were confirmed settable
per window on tmux 3.7c, confirmed not to leak into a sibling window, and confirmed to clear with
`set -uw`. `-u` rather than writing a literal default, so two hangars sharing one server restore
each other's values instead of flattening them; never `-g`, which would have the last clone
entered recolour every window of both.

**`-t "$TMUX_PANE"` on every call, and it is load-bearing.** `set -w` with no target is the
session's ACTIVE window, not the window the calling shell is in. Without it, two windows in one
session got this: entering a clone's directory from window 1 put its hue on **window 0** and left
window 1 with none. It still happens inside one clone's session -- a `cd` into a sibling clone's
directory is a second hue in one session, and a window made with `C-b c` is a second window to get
wrong. A pane id is a legal target for a window option and resolves to that pane's own window, so
the fix costs no extra exec -- tmux sets `TMUX_PANE` in every pane, and it keeps working from a
split, which is the same property that makes a split pane keep its clone. This was found by opening
two windows in one session and reading the options back, which is the only way it shows up: with a
single window the wrong target and the right one are the same window.

`window-status-current-style` is set alongside `window-status-style` because they are different
options -- the first styles a window that is not current. With only the second, the clone you are
actually looking at is the one window with no colour.

**A tmux server inherits the environment of whatever starts it.** `hangar open` run as an MCP
tool started clone 5's server with the mode session's `NO_COLOR=1` (set by `mcp/server.ts`),
`CLAUDECODE=1`, `HANGAR_MODE` and `CLAUDE_CODE_*`, and every window made later inherited
them: Claude Code drew no colour at all, with every generated colour file correct. `tmux.ts`
spawns tmux through `scrubbedEnv` and `createSession` unsets the same names from a standing
server (`isSessionLeak` is the list, `CLAUDE_PROJECT_DIR` included). A running Claude Code process keeps what it started with,
so a healed server still needs `hangar reload`. Diagnose with
`tmux -L hangar-<id> show-environment -g`.

**One `CLAUDE_CODE_` name is meant to be there: `CLAUDE_CODE_TMUX_TRUECOLOR=1`.** With `$TMUX`
set, Claude Code drops its colour level from 24-bit to 256 unless that variable is set. The rule
is `if (TMUX && level > 2) level = 2`, read out of the 2.1.318 binary, and it is not documented.
Every hue in a clone's theme was rounded to the nearest xterm-256 colour, so magenta `#ff00cc`
drew as index 163 on Claude Code's input border. Right beside it, the tmux footer and the shell
`❯` drew the exact hue. That reads as "the wrong hue" on a clone whose generated files are all
correct.

- **Where the variable is set:** `CLAUDE_CODE_ENVIRONMENT` in `generate/tmux-conf.ts`, rendered
  into both servers' confs by `claudeCodeSettingLines`. The conf reaches window 1 because tmux
  reads `-f` before `new-session` spawns it (measured with `printenv` in that window).
  `tmuxServer` also writes the variable onto a standing server, and `doctor` reads it back.
- **The leak scrub exempts that name exactly**, never the prefix.
- **It is safe on any outer terminal:** tmux rounds 24-bit down itself for a client without the
  `RGB` feature.
- **Re-measure on a Claude Code upgrade, since the name can change silently.** Run
  `tmux -L hangar-<id> capture-pane -p -e -t clone_NN:1` on a freshly started session. `38;2;…`
  means the variable still works; `38;5;…` means it has stopped working.

## The status bar had no background, and so had tmux's own green

**The bug, because it is the reason half of the above reads the way it does.** `clone-tmux.conf`
set the status line's FORMAT and deliberately no colour -- "every colour in it is the clone's" --
so nothing ever set `status-style` and tmux used its built-in default. Read off the live server:

```
$ tmux -L hangar-<id> show -g status-style
status-style bg=green,fg=black
```

That is a saturated default rather than a neutral one, so every clone hue was being drawn as text
on green. Measured with WCAG 2.1 across the palette: **1.00:1 to 2.64:1** -- the whole set fails
even the 3.0 that large text wants, and the `green` clone is exactly 1.00, the same colour twice.
Four clones looked like four different problems and were four points on one scale.

Three things fell out of fixing it, and each one is a decision rather than a detail:

- **The bar names its own background AND its own foreground**, from `STATUS_BAR_BG` /
  `_FG` / `_DIM` in `palette.ts`. Not `fg=default`, so the bar is self-contained on a light
  terminal theme too. They live with the hues rather than in the conf that renders them because
  `barText` is derived by measuring AGAINST that background -- two files holding different ideas
  of it would be wrong with nothing to report it. Both window styles keep a neutral base there as
  well, since `set -uw` restores what is in the conf: without one, a window leaving a clone falls
  back to tmux's green rather than to the bar.
- **The ink is pure black or pure white, chosen by APCA, and that is what makes the floor
  MEASURABLE.** Both inks' Lc depend on the ground's luminance alone, so the worst case is where
  the two curves cross: swept densely, the better of them is never under **Lc 54.55** on any sRGB
  colour, and `INK_FLOOR_LC` is 54. Every hue anyone ever appends is therefore readable with
  nobody checking. It holds for PURE black and white only -- a near-black tuned to the bar looks
  tidier, still passes on today's palette, and silently voids the floor for the next hue, which is
  why `test/contrast.test.ts` pins the pair and not just the outcome.
- **APCA and not WCAG 2.1 for the ink, measured on this palette.** WCAG's ratio favours black on
  saturated mid-tones, and picks it for magenta, violet, red, blue, olive and ochre -- six hues
  where white is the one a person reads. APCA gives exactly those six white. WCAG stays the
  measure for coloured text on the bar's neutral grey (`barText`, `CI_COLOURS`), where it is not
  choosing between two inks.
- **`barText` is a floor, not a wash.** Seventeen hues clear 4.5:1 at full strength and come back
  byte-identical; only forest (22% toward white), raspberry and plum (18%) move. Reusing `shimmer`
  would have been one line, lightened all twenty, and still promised nothing about a hue added
  later.

**No library, and the reason is the guarantee rather than a dislike of dependencies.** culori,
colorjs.io, wcag-contrast and apca-w3 were all weighed and none of them ships its own TypeScript
types, in a package whose only `@types/*` is Node's -- so APCA is hand-rolled too, its constants
being the whole algorithm.

**`pnpm golden` could not have caught any of this**, which is the cleanest example in this repo of
where the capture net ends. `gated/*` pins the bytes of the rendered conf and the hue table, so it
would have recorded the unreadable pair for ever: it says what the colours ARE and nothing about
whether one reads on the other. `test/contrast.test.ts` asserts the arithmetic instead, over the
whole palette, so an unreadable hue appended in future fails `pnpm test` rather than arriving as a
screenshot.

## What the clone bar says, and the five things tmux would not let it say

`generate/tmux-conf.ts`'s `barOptions` and `paneBorderFormat`, `generate/tmux-status-sh.ts`,
`pr-cache.ts` and `commands/browse.ts`. Two lines, and which fact goes on which is decided by how
much width it needs:

```
 1 claude  2 shell                                       ABC-1376  ✎#862 ✗ ≈ 12:24
2 ▌ angular/src/app │ ↓0 ↑2 + ~ │ ◇  │ ● fixes/msd/ABC-1376_formly_column_selector → master
```

The top line is `status-right`, and the two facts on it are the two SHORT ones -- because they are
also the two clickable ones, and clicking is a status-line feature the border does not have. The
bottom line is the pane border, in the clone's own hue, and it carries everything that needs room:
the clone by its bare index, where in it this pane is standing, its git state, how far behind its
base the branch is, and the branch -- last and never shortened, so a long name runs off the right
edge rather than losing characters. Everything below was
measured on tmux 3.7c, and five of the measurements are the reason the design is shaped the way it
is rather than the obvious way.

**The clone is named on the footer, and `status-left` is empty.** A badge up top as well would be
the third place one window says which clone it is -- after the footer and `set-titles-string` --
and the two facts with no other home, the issue key and the pull request, are the ones that were
being squeezed for it. The hue did not move with the name: it is the footer's whole background
now, which is a bigger block of colour to find across four near-identical windows than a badge
was. `status-left` is written as an explicit empty string rather than left unset, because tmux's
own default is `[#S] ` and that would put the raw session name back.

**A window's name is the ROLE alone.** The clone is named by the footer and by
`set-titles-string`, for a window in the dock with no bar to read. A third naming in the window
name puts it in every tab, once per `terminal.tabs[]` role. Nothing looks a window up by name:
identity is the session, and every `-t` targets a captured `#{window_id}`.

**The title names the clone SHORT -- `01 - claude`, not `clone_01 - claude`.** It is the one place
a clone is named in a width somebody else decides: the emulator draws the title in the room a tab
has and truncates it from the right, so the directory prefix, which is the same on every tab in
the fleet, is spent on nothing while the two facts that differ are the ones cut off. The format
reads `@hangar_clone_label`, a second session option `paintSession` writes beside `@hangar_clone`
from `cloneShortName` -- a separate value rather than a shorter one, because `@hangar_clone` is
the DIRECTORY name to its three other readers: the `clone-tmux-status.sh` jobs build paths out of
it, the click binding hands it to `hangar browse`, and `staleSessions` matches it against the
clones that exist.

Both title options are entries in `barOptions` rather than lines of their own in the conf, which
is what lets `hangar colours sync` put a title change onto a server that is already running. The
bare index is still what every command that ADDRESSES a clone prints, because the bare index is
what `findClone` takes; this is a label, and the padded form is the directory name with its
prefix taken off.

### The five refusals, each measured

- **A status line cannot carry an OSC 8 hyperlink.** There is no `link=` style attribute, and a
  literal sequence in `status-left` is drawn as visible text with the `ESC` stripped --
  `L[]8;;https://example.com/T-1\T-1]8;;\` -- with `capture-pane -H` finding no hyperlink at all.
  tmux supports OSC 8 in PANE content only (the `hyperlinks` terminal feature, `mouse_hyperlink`,
  `capture-pane -H`) -- which is how `hangar list`'s ticket and pull request ARE links, and why
  `TMUX_SETTINGS` carries that feature. So a clickable region running a command is the mechanism here, not a
  fallback for one.
- **`#[range=user|X]` works in `status-format` and is silently ignored in `pane-border-format`.**
  Ranges are a status-line feature; the border accepts the style, renders nothing for it and
  fires no `Status` key. That is what splits the bar in two: the short clickable facts belong up
  top, and the footer belongs on the border, which can only ever be text.
- **A header at the top and a footer at the bottom is unreachable.** `status-position` is one
  option for the whole status block, so `status 2` gives a second line with both at the top.
  `pane-border-status bottom` is the only bottom line tmux has, and it renders with a single pane.
  Its cost is one row of the pane, and one line per pane once a window is split -- so the format
  is wrapped in `#{?pane_active,…,}` and the other panes keep a plain border. **No comma may
  appear inside either arm**: `#{?…}` splits on the first one, so a two-part style like
  `bg=x,fg=y` cuts the format in half and the rest is drawn as text.
- **A `range=user|X` argument is at most 15 bytes**, documented and not reported: a longer one
  simply never fires. `hangar-ticket` is 13. The prefix is not decoration -- it is what the click
  binding tests, so our regions can be told from tmux's own `window`, `session` and `pane` ones.
- **`run-shell` puts its output in the developer's face.** From tmux's own documentation: "If
  `-C` is not given, any output to stdout is displayed in view mode (in the pane specified by `-t`
  or the current pane) after the command finishes". So a key bound to a command that REPORTS what
  it did drops whatever the pane was showing -- Claude Code, a dev server -- into a scratch view,
  once per press. `if-shell -b` is the way round it: it takes the same shell command, branches on
  its exit status, and a `display-message` on each branch puts the answer on the status line
  instead. That is why the editor key below is an `if-shell` and redirects both streams.
- **The border re-expands at `status-interval`, exactly as often as the status line does.** This
  is the one that decides whether the footer can carry a git state at all, and it had to be
  measured rather than assumed: a branch changes once an hour and would hide a format that only
  redraws on a resize, while a `~` changes on every save and would not. On a scratch socket with
  one attached client, a counting `#()` job in `pane-border-format` and another in `status-right`
  ran 6 and 6 times at five seconds, 13 and 12 at fifteen, 19 and 19 at twenty-five. So no
  `refresh-client` plumbing is needed anywhere -- which is worth recording, because the obvious
  fallback (a `precmd` hook calling `tmux refresh-client`) would have reached every shell pane and
  missed the one that matters, the pane running Claude Code, which prints no prompt.

### The click preserves the key it takes, and needs the emulator to send one

A bare rebinding of `MouseDown1Status` would take clicking-a-tab away from every window in the
fleet in order to add a link, so there is one binding and it falls through:

```
bind-key -T root MouseDown1Status if-shell -F '#{m:hangar-*,#{mouse_status_range}}' \
  'if-shell -b "<hangar>/bin/hangar browse <range> #{@hangar_clone} >/dev/null 2>&1" \
     "display-message \"opened …\"" "display-message \"hangar browse … failed …\""' \
  'select-window -t ='
```

`<range>` is `#{s/hangar-//:mouse_status_range}`; `statusClickBinding` has the exact text.

**`select-window` and not tmux's own default, which cannot do this job.** 3.7c binds
`switch-client -t =`, and the name is the trap: from tmux's manual, *"As a special case, `-t` may
refer to a pane (a target that contains ':', '.' or '%'), to change session, window and pane"*.
`=` contains none of the three, so the default changes the SESSION and selects no window at all.
On a socket that holds one session per clone -- every hangar -- clicking a tab is then a switch to
the session you are already in: nothing moves, nothing errors, and the bar looks correct. The
default is only ever useful for clicking into a session you are NOT in, and neither of this CLI's
two bars shows one.

That went unnoticed because nothing here can find it. The conf renders, tmux loads it without
complaint, `pnpm golden` pins the bytes and `pnpm test` asserts the shape -- and every one of them
is equally happy with a binding that does nothing. It took a person with a mouse.
`test/tmux-conf.test.ts` pins the command by name and asserts `switch-client` appears nowhere,
which is the closest a suite with no tmux server in it can get.

**The binding is half of it: the emulator has to deliver the click.** iTerm2 splits mouse
reporting across two settings -- `Mouse Reporting` and `Mouse Reporting allow clicks and drags` --
so a profile reports the WHEEL and withholds the BUTTONS, and then the tabs, the issue key and the
pull request are all dead while the binding is right, the conf is current and every gate is green.
The wheel still scrolling is what makes it read as a tmux fault: mouse events are plainly
arriving, so the key looks like the only thing left to suspect.

**The other socket is the control that settles it in one step.** `claude-tmux.conf` binds a bare
`select-window -t =` -- no `if-shell`, no `range=user` regions, no fall-through -- so a click that
is dead on both sockets has eliminated every hangar-side suspect at once, and the two share
nothing but the emulator.

`iterm2.ts` reads that pair out of the DEFAULT profile, which is the profile `openScript` creates
every tab and every window with, and `doctor`'s `emulator` row appends `clicks not reported` with
the setting to change. Three things about that row are decisions:

- **It reports and never repairs**, because the setting lives in another application's
  preferences and iTerm2 keeps its own copy in memory while it runs.
- **It is not counted as a problem**, for the reason the tally keeps every capability row out:
  clicks off is a trade somebody made -- with them on, a plain drag inside a pane selects in tmux
  rather than in the emulator and ⌥-drag becomes the native copy -- so counting it would leave a
  correctly configured machine permanently non-zero.
- **A missing clicks key reads as reported, never as withheld.** iTerm2's shipped
  `DefaultBookmark.plist` carries `Mouse Reporting` and not that key, so its compiled-in default
  is unmeasured here, and an advisory row that guesses is a false alarm on a machine that is fine.
  `iterm2MouseState` is pure and takes the parsed profiles plus the default guid, which is the
  only way any of those branches is reachable: the probe reads whatever preferences the machine
  running it has.

**The root socket gets the same key, from its own one-entry list.** `claude-tmux-conf.ts` bound no
keys at all and so had only that default to fall back on; `KEY_BINDINGS` there is rendered into the
conf and issued by `applyBar` onto a server that is already running, for the reason `keyBindings`
and `restyle` are paired on the clone socket -- `-f` is read once, so a key that lives only in a
conf works for whoever last restarted and for nobody else.

**A click has to survive the environment the server was born with, and that is not the same for
every server.** One `hangar open` starts inherits direnv's PATH. One the EMULATOR created --
`attachCommand` is `new-session -A`, so a restored tab with the server gone makes the server
itself -- inherits launchd's `/usr/bin:/bin:/usr/sbin:/sbin`, which has no `node` in it. An
absolute `bin/hangar` still reaches the script; the script then cannot find Node and answers with
its own bootstrap error. Everything that runs that way is dead without `node`: `hangar browse`
on a click, every hangar key in `KEY_TABLE`, and `clone-tmux-status.sh`'s detached
`hangar pr refresh`. The refresh fails in total
silence; the bindings say only that the command failed. Measured here: every pull-request record was 8236 seconds old against a 90-second TTL with five sessions
drawing their bars, and every attached clone refreshed within three seconds of `node`'s directory
being put on the server's global PATH.

`TmuxServer.ensureNodeOnPath` is that write, and **it is deliberately not in `clone-tmux.conf`**:
a conf is read once, by the servers `hangar open` starts, which are exactly the servers whose PATH
is already fine. The broken case is the server that never read the conf, so the repair has to be
something written onto a server already up -- beside `barOptions` and `keyBindings`, from
`restyle` and from `open`'s reuse path. It also keeps one machine's Node path out of a generated
artifact and out of the golden capture. **It is repair-on-touch rather than a guarantee**, which
is why `doctor` has a row for it: a server the emulator made is wrong until something reaches it,
and the next time the terminal restores its tabs onto a dead server it is wrong again. Both job kinds honour it, measured on 3.7c: a `run-shell`
and a `#()` status job each see what `set-environment -g` holds.

**The click reports on the status line and never into a pane.** `run-shell` puts a command's
stdout in view mode, in the pane the developer is looking at, so every successful click threw
`hangar browse`'s two lines of output over Claude Code or a running dev server -- and a failure
arrived the same way, which is how the missing Node was eventually seen. The binding is an
`if-shell -b` with both streams redirected and a `display-message` on each branch, exactly like
`C-b C-e` beside it, whose header had recorded this before this binding was written.
`tmux-conf.test.ts` pins all of it, the absence of a single quote included: `quoteTmuxValue` wraps
a value in single quotes and cannot escape one, so a single quote in that branch would end the
conf line early and tmux would load the result without complaining.

`#{m:…}` is a glob match and `#{s/hangar-//:…}` strips the prefix, so **the range name IS the
argument** and there is no table mapping one to the other. `if-shell` expands formats in its
command before running it -- verified, `#{@hangar_clone}` arriving as `clone_01` -- and `-b` keeps
tmux from blocking on a browser. `bin/hangar` by absolute path, because the command inherits the
SERVER's environment, which is whatever shell started it and need not have direnv's PATH; the same
reason `iterm2.ts` names tmux absolutely.

**The click is the one part of this that calls the CLI**, and it can afford to: a click is a
person, once. Measured on this machine, `bin/hangar --version` costs 0.24-0.28s against 0.02-0.04s
for shell plus git -- so everything the bar REFRESHES is a generated script, and in exchange the
URLs come from `issueUrl` and `prSearchUrl` rather than being spelled a second time in shell.

### The hangar keys are one table, `KEY_TABLE`, and `C-b C-k` shows it

Every hangar key is a row of `KEY_TABLE` in `src/keys.ts`: the key after the prefix, what it does,
the `hangar` words it runs and how it runs them. `keyBinding` in `generate/tmux-conf.ts` turns a
row into a `bind-key -T prefix`, and `hangar key help` -- `C-b C-k` -- prints the same rows, so the
help cannot name a key the conf does not bind. One `report` row, as rendered:

```
bind-key -T prefix C-f if-shell -b '<hangar>/bin/hangar --hangar <hangar> browse tmp "#{@hangar_clone}" >/dev/null 2>&1' \
  'display-message "opened the ticket folder for #{@hangar_clone}"' \
  'display-message "no ticket folder for #{@hangar_clone} -- run hangar browse tmp in a shell to see why"'
```

**Which keys are free was measured, not assumed.** On tmux 3.7c and 3.8 the prefix table binds
`C-b`, `C-o`, `C-z` and the four `C-arrow`s and no other Ctrl key, and this conf does not move the
prefix -- so a `C-<letter>` takes nothing away, the same rule the click above is built on. Four Ctrl
letters are never used even so: `C-h`, `C-i`, `C-j` and `C-m` are the Backspace, Tab, line-feed and
Enter bytes on the wire, and tmux cannot tell the key from the byte. `C-?` is the Backspace byte
too, which is why help is `C-k` and tmux's own `C-b ?` stays tmux's. `a` and `P` are the two
plain letters in the table, and both are unbound -- tmux's `p` is previous-window, and a capital is
a different key. `list-keys -T prefix` is how that was checked and is how the next
one should be; `tmux-conf.test.ts` holds the table to it.

**A key that leaves the table is UNBOUND on a running server, from `RETIRED_KEYS`.** `restyle`
writes bindings onto a live server, and nothing else ever removes one: a key dropped from the
table alone would keep running its old command on every server until `kill-server`, which ends
every live agent. So `restyle` issues `unbind-key` for each retired key before binding the table.
The conf does not carry them -- a server starting from it never had the key. Unbinding a key that is
not bound is a no-op on 3.8. `v` is on that list: the table gives each action one key.

**Every binding passes `--hangar <root>`, because a key runs in the PANE's directory.** The CLI
finds its hangar by walking up from the working directory. Measured on 3.8: a popup over a pane
standing in a scratch directory answered "no hangar.config.yaml here or in any parent directory".
A pane `cd`'d into another hangar would be worse, because the walk would find that one. The flag
outranks the walk, so a key acts on the hangar whose conf bound it, from any pane. The click binding
goes through the same helper, `boundHangar`.

**Two ways to run, and each is the only one that works for its job:**

- **`report` is `if-shell -b`, not `run-shell`.** From tmux's own documentation for `run-shell`:
  "If -C is not given, any output to stdout is displayed in view mode (in the pane specified by -t
  or the current pane)". `hangar edit` reports what it opened, so `run-shell` would throw whatever
  the developer is looking at -- Claude Code, a dev server -- into a scratch view on every press.
  `if-shell` branches on the EXIT STATUS instead, both streams are redirected for the same reason,
  and the answer is one `display-message` line on the status bar either way. **A `hangar key`
  action puts its own line on the bar** (`display-message -t` on the clone's session, and the same
  line on stdout), because an answer like "fetch failed -- <what git said>" is not one of two fixed
  lines. Its success branch is empty, which 3.8 accepts, and its failure branch is reached only when
  the command could not run at all.
- **`popup` is `run-shell -C 'display-popup …'`, because a popup expands no formats.** Measured on
  3.8: `display-popup`'s command, its `-e` values and the same line bound directly to a key all
  arrive with `#{@hangar_clone}` unexpanded. `run-shell -C` expands the line and then runs it as a
  tmux command, so the popup is handed the clone's name. **`-E`, closing the popup whenever the
  command exits, and the action itself keeps a failure on screen** (`holdOnFailure` in
  `commands/key.ts`: the error, then any key). `-EE` -- close only on success -- was the first
  design, and it relied on tmux to dismiss a failed popup on Escape or C-c; in a clone's session
  on 3.8 neither key did (seen, not yet explained), and a palette whose process was killed left an
  empty box that only `display-popup -C -c <tty>` from another terminal closed. The action's own
  wait reads the raw tty, so any key works, and a killed process now takes its popup with it. A
  popup is for anything that waits on a person -- the help table waits for a key.

The clone comes from `@hangar_clone`, the session option, so a key needs no argument and cannot be
pressed for the wrong clone -- and a session made by hand on this socket, which has no such
option, expands to an empty argument, exits non-zero and gets the failure message. That is the
whole degradation; there is no second `if-shell` testing for the option first.

**`hangar key` is hidden**, like `dev`: it is the far end of a key, nothing about it is promised to
an operator, and it is not an MCP tool (`NOT_EXPOSED`), since it reports onto the bar of whoever is
attached and its popups wait on a terminal.

#### The pickers: `C-b C-e`, `C-b C-t`, `C-b C-p`

Each is a `popup` key running fzf over a list of rows, built by a pure function in
`commands/key.ts` so every list can be checked without a clone. **The first row is the whole
thing**, because Enter with nothing typed picks it: `(workspace)` for `C-b C-e`, which is exactly
`hangar edit` below, and `tmp/<KEY>/` for `C-b C-t`. Esc leaves the popup with exit 0, so it
closes without a message.

- **`C-b C-e` offers the changed files first**: while `status --porcelain=v1 -z
  --untracked-files=all` names anything still on disk, the rows are `(workspace)` and those
  paths, with no directory rows -- the press is about the work in flight. Untracked files count:
  a new file is part of the change before it is staged. A rename's old path and a deleted path
  are dropped, since neither opens. `changedFiles` reads git's output untrimmed, because the
  first entry's leading space is half its status: through the trimming `gitOut`, ` M app/x.ts`
  came back as `pp/x.ts`.
- **With nothing changed, or from the palette's `pick-any-file` (`key edit --all`), the rows
  are git's**, `ls-files -co --exclude-standard`, plus each parent directory
  once with a trailing `/` -- the slash is how a row says it is a directory. `pick-any-file` is
  `vscode: 'none'`, so VS Code never lists it: fzf needs the popup's tty, and VS Code has its own
  Cmd+P. A clone carries
  `node_modules` and a multi-GB `tmp/`; git's list leaves both out, and runs to some 17,000 rows
  here, which fzf takes without pausing.
- **`C-b C-p` lists `<clone>/.claude/plans/`, newest first, then `tmp/<KEY>/plan_<KEY>.md`.**
  That directory holds only unfinished plans, because a plan is `git rm`'d by the last commit of
  its work, so its newest file is the plan in work however long ago it was written. A transcript
  scan is not used: one that looks back 30 minutes would miss a quiet session's plan. One row
  opens directly and no rows is a line on the bar.
- **Everything a picker chose opens in VS Code, never in Finder** -- `C-b C-f` is the Finder key.
  A file opens as a tab and a directory is revealed in VS Code's Explorer, through the mailbox
  below, and a clone whose window is not open gets one started -- VS Code not running at all is
  the ordinary case, not an error to fall back from. **A directory is never handed to the
  editor's launcher**: a folder given to
  `code -r` REPLACES that window's workspace. Without the extension installed, a file still opens
  through `EditorDriver.openFile` (`code -r -g`, which raises the clone's window first and needs
  nothing installed), and a directory opens the workspace only and names `hangar doctor --fix`.
  An editor with no `openFile` is named, never substituted.
- **fzf is found without trusting PATH** (`src/fuzzy.ts`): a popup inherits the tmux server's
  environment, which for a server the emulator started has no Homebrew in it. PATH first, then
  `$HOMEBREW_PREFIX`, `/opt/homebrew`, `/usr/local` and `/usr/bin`.

#### The same keys in VS Code, and the mailbox

On macOS a `KEY_TABLE` row with a `vscode` command is bound in the hangar keys extension as
`ctrl+b` plus the tmux row's second key, scoped `isMac` (`editors.md` has how it is built and
installed). **It was decided with the cost measured**: VS Code 1.145's own bundle binds `ctrl+b`
as a second key for `cursorLeft` and `ctrl+k` as `deleteAllRight`, both under `textInputFocus`, and
a chord prefix takes each away in the editor. `cmd+b` was the alternative and costs more -- it is
Toggle Primary Side Bar, everywhere.

**An action is the same command at both ends.** Every chord runs
`bin/hangar --hangar <root> key <action> <clone>`. What is native in VS Code is only the asking
and the opening: a QuickPick instead of fzf, fed by `key ticket|plan --list` and
`key run --list` / `--list-files <name>` / `--entry <name> --file …`, and a picked path opened or
revealed in THAT window.

**The tmux side reaches the window through a mailbox, never through `code -r` or a `vscode://`
URI**, both of which go to whichever window was active last -- possibly another clone's. The
extension writes `<clone>/tmp/.hangar-ide/window.json` with its pid when it activates (at startup,
since requests arrive before anything is pressed in it). A tmux picker writes `request.json`
beside it -- under another name and renamed, so the watcher never reads half of one -- **whether
or not a window is open**, and then raises or starts the clone's window as `hangar edit` does. A
window already open answers at once; one starting answers the moment the extension activates,
because activation reads the pending request before it starts watching. The presence file only
chooses the bar's message. **A request carries `at`, and one older than two minutes is dropped**:
one written while VS Code never came up must not reveal a stale path the next time the window
opens. The mailbox is a dotfile under the clone's own `tmp/`, which `tmp merge` never shares.

**`ctrl+k ctrl+k` and `ctrl+b ctrl+s` paste, and never press Enter** (`hangar key paste`). The
reference is `@<absolute path>#<first>-<last>` -- the shape the official extension writes --
because the session may not stand in the clone root. A selection ending at column 0 does not
include that line. The Explorer case reads its selection through `copyFilePath` and puts the
clipboard back, because a keybinding hands a command no arguments. The text goes in as a
BRACKETED paste (`paste-buffer -p`, measured: the pane receives `ESC[200~…ESC[201~` and no
newline): a permission dialog Claude Code may be showing answers to single keys, and a `1` inside
a line reference would pick an option, while a paste is not a key. It goes only into a pane whose
foreground process is `claude`, so a bare shell never receives a line to run. `--command` wraps it
in `keys.selectionCommand`, which has no default because it names a skill.

#### The runner: `C-b C-n`

`runner` in the config is a list of rows, and every name and line in it is the managed repo's, so
the CLI knows how to run a line and never which lines a repo has. `runnerAction` in `src/runner.ts`
decides what one press does from the windows that are open, as a value, so the whole table is a
test with no tmux server. Three rules decide it:

- **A server row (`role:`) toggles through `servers start`, never beside it.** A start is
  `startPlan` and `addWindow`, exactly what `hangar servers start --role` runs, so the port prefix,
  the pid file and `servers list` keep agreeing about what is running. A stop is `C-c` in the role
  window, a wait of up to 15 seconds for the pane to be back at a shell, and then the window
  closed, so the next press starts in a fresh window rather than typing into a shell whose
  history is the old server's. `startPlan` refuses only while the role's window is BUSY, and
  every start (`startRoleServer`, `servers start`) closes an idle one first; `dev-browser`
  pressed again while the first start compiles waits for it instead of starting a second. A
  server that does not stop in time keeps its window and the bar says so.
- **A busy role window means running, whether or not anything listens yet.** A dev server
  compiling for a minute has not bound its port, and a port-only check would start a second one
  into the same pid file. A port held with NO window is running too, but somewhere a key cannot
  stop cleanly -- a server started by hand -- so that press is refused and names
  `hangar servers kill`.
- **A command row never stops anything.** Pressed while its window is busy it is ignored, with a
  line on the bar, rather than killing the run the developer is waiting on. `window: reuse` types
  the line again into the finished window; `new` opens another and leaves finished ones to be
  read. A window is found by `@hangar_role` = `run:<name>`, never by its name or number, the same
  rule as every role window. `closeOnSuccess` is `&& exit` on the typed line: the shell leaves
  only when the line succeeded, and tmux closes a window whose last pane is gone, so a failure
  stays on screen.

**The start and the stop are `servers.ts`'s, not the runner's** (`rolePanes`, `startRoleServer`,
`stopRoleServer`), shared with `hangar servers stop` and the palette's `run: server` entries.
Those two are idempotent where the key is a toggle: `serverVerbAction` decides one role's start
or stop as a value, and neither verb ever does the other -- a palette row or an agent that says
"start" must not stop a server somebody is using. `servers start` closes an idle role window and
starts, rather than refusing until someone closes a stopped server's leftover shell.

`pick` lists files with git (`ls-files -co --exclude-standard` and a `:(glob)` pathspec under
the row's `dir`), so `node_modules` never appears. The first row is `(all)`, and picking it, or
nothing but it, runs the script with no file arguments. Each picked path is shell-quoted into
the row's `arg`.

#### `C-b C-e`'s `(workspace)` row opens the clone's editors, and that is why `hangar edit` exists

**`hangar edit` is a command rather than a flag on `open` BECAUSE of this key.** A key press has
to cost only what it says: `hangar open --editor` would create tmux windows on every press — and
fetch and move a branch whenever `-c` rode along — and pressing it twice by accident in a clone with a live agent is exactly
the shape of failure this module is otherwise built to prevent. `edit` opens the editors and
touches no git state, no session and no window, so it is safe to hold down. It is `open.ts`'s own
`editorsToOpen` and `openEditors` -- one implementation of how an editor is launched, isolated
per driver, so a second one cannot drift.

An editor whose driver declares `inTerminalTab` (terminal `vim`) is the one kind it names and
skips: that editor IS a tmux window, and `edit` creates none.

The clone comes from `@hangar_clone`, the session option, so the key needs no argument and cannot
be pressed for the wrong clone -- and a session made by hand on this socket, which has no such
option, expands to an empty argument, exits non-zero and gets the failure message. That is the
whole degradation; there is no second `if-shell` testing for the option first.

#### `C-b C-f` opens the ticket's folder

`hangar browse tmp "#{@hangar_clone}"`, which hands `<clone>/tmp/<KEY>` to the platform opener --
Finder. `C-f` because `f` is tmux's `find-window`.
**`browse` exits 1 when there is nothing to open**, for all three of its targets, because every
caller of it here branches on the exit status: exiting 0 after a warning would have this key and
the bar's click report "opened" for a press that opened nothing. The folder is refused rather than
falling back to `tmp/` itself when the ticket has none yet -- the press asked for one ticket.

#### `C-b P` is the palette, and Cmd+P reaches it only through the emulator

`hangar key palette` puts every key but itself, every `PALETTE_ONLY` command (`src/keys.ts`) and
every `keys.palette` entry from the config in one fzf list, a searchable SLUG first (`fetch`,
`open-plan`, `status`, `push`) so a narrow popup cuts the prose and not the word a person types. A
key's chord is the tail of its description, `(C-b C-g)`, and a row never leads with the `hangar`
line it runs: a chord as the first column read as noise and matched nothing a person would type.
**The order is the hangar's, `keys.paletteOrder`**: a list of slugs that come first, in that order,
with every other row after them as it comes, so a row added later appears at the end and a slug no
row has is ignored. It is config rather than code because the rows it interleaves include the
hangar's own `keys.palette` entries, whose names are one repo's business. The slug of a key is
`HangarKey.slug`, of a built-in command its `name`, of an entry its `name`.
**Three palette behaviours with a reason each.** `open-plan` leads with, and marks in the picker,
the plan the clone's newest session works on: `activePlanOf` reads the last `planFilePath` out of
the final 4 MB of that transcript (a clone holds several unfinished plans, and the newest FILE is
not always the session's). `open-active-plan` (`key active-plan`) opens that same plan
directly, with no picker, and says so on the bar when the session has named none. A
`keys.palette` entry with `releaseGate: true` (session entries only) runs
`hangar-commit-gate unlock` first when `status` says the gate is ACTIVE on this branch, which
the `granular-commits` skill needs in order to commit at all; the press is the user's, and the
gate's own guard still refuses an agent running `key palette --entry`. `finder-any-dir` is
`key finder-dir`: one list of the clone's directories (git's) and the hangar `tmp/` ones
(`@tmp/` rows), shown in the file manager; VS Code gets it as a QuickPick over `--list`/`--choose`.
VS Code lacks only `pick-any-file` and `help-keys`, which its own Cmd+P and command palette are.
**`agent-response-term` and `agent-response-ide` recall a reply that scrolled away.** A skill's
report is in the transcript for good, and is lost from the screen the moment the session carries
on; `agent-responses.ts` reads the 25 newest transcripts of the clone and keeps each main-chain
assistant text of at least `MIN_RESPONSE_CHARS` (300: below that is narration between tool calls;
sidechain entries are a subagent's own conversation, whose report reaches the main chain as the
text that is kept). `term` is fzf with a preview pane over scratch files (a `cat` per cursor move,
where `bin/hangar` per move would cost a node start each) and then `less -R` over the markdown;
`ide` writes it under `tmp/.hangar-ide/responses/` (a dot-directory `tmp merge` never touches,
pruned after a week) and opens it like any picked file. VS Code gets both as a QuickPick over
`key response <mode> --list` and `--choose <id>`; `term` there prints to the `Hangar` channel.
**`compare-default` is GitLens's own Search & Compare view, driven rather than imitated.** It
fetches `origin/<default branch>` (so the base is current, not as of the last sync), then posts a
`compare` request to the window's mailbox; the extension runs `gitlens.compareWith` with
`{repoPath, ref1: '', ref2: 'origin/<default>'}`. Read out of GitLens 19.6's bundle: with both
references given the command asks nothing and opens the view, and an empty `ref1` means the working
tree. **Unverified in a live window**, as is the command's behaviour on a GitLens other than 19.6;
a window without GitLens says so instead of failing silently.
**A session palette entry with `openReply: true` opens its reply in VS Code.** The paste returns at
once, so `runPaletteEntry` starts a detached `key reply-watch <clone> <pasted-at>`, which reads the
clone's newest transcripts for long main-chain replies newer than the paste (`agentResponsesOf`) and
opens one like `agent-response-ide` does (`openResponseInIde`). A skill that runs a subagent writes
short narration first and its report last, so the watcher waits until no transcript has been written
for 15 s (`REPLY_QUIET_MS`) and takes the latest long reply (`pickWatchedReply`); a reply still being
produced after a longer silence would be missed. It gives up after 30 minutes and never types into
the session. Its log is `tmp/.hangar-bg/<stamp>-<entry>-reply.log`. The repo's skill is untouched.
**`dev-browser-default` and `dev-browser-chrome` are `key dev-browser <default|chrome>`**: the
first port role with both a `start` and a `url` is the clone's dev server. A listener already on
its port is left alone; otherwise the runner's own `startServer` starts it (port fixed in front of
the command) and the command polls the port for up to two minutes before opening the URL, so a
browser never lands on a connection refused. `default` is `open <url>`, `chrome` is `open -a
"Google Chrome" <url>`. A clone with no tmux session is refused, as `servers start` does.
**`target-pr-master` and `target-pr-to` write `pr target --set`'s local value** (`key target
default|pick`): the first stores the default branch, the second is fzf over the branches origin has,
the default branch first so Enter takes it, the branch itself left out. VS Code gets the same list as
a QuickPick over `--list` and `--choose`. Nothing is written to the forge.
**The clone palette's `checkout` is `key checkout`**: the same branch list as `target-pr-to` (local
and origin's, the default first, the current one left out), then `landOnBranch` as `open --branch`
runs it -- fetched, refused over modified files, fast-forwarded or rebased. The pick counts as the
person's say-so, so it passes `includeBusy`: the clone's own session is the one asking. The root
palette's `checkout` is the other command, the default branch in several clones.
**`update-pr-ready` is `update-pr` run first, then three steps that each stand alone**: `key pr
--ready` pushes, creates or rewrites exactly as `update-pr` does, then marks the pull request ready
(`pr update --keep-title --keep-body --ready`), then runs `add-pr-reviewers` (`key reviewers`) and
`shift-ticket-review` (`key ticket-review`), which are palette commands of their own. Each step is
allowed to fail without stopping the next, and the run fails at the end naming those that did: a
reviewer Bitbucket refuses must not keep the ticket from moving. The reviewers are
`forge.readyReviewers` (Bitbucket UUIDs, merged into the ones the pull request has; the token
cannot list workspace members, so they come from the participants of existing pull requests). The
ticket move is Jira REST (`jira-transition.ts`, basic auth from the Atlassian pair): the transition
is found by the status it ends in, `tracker.reviewStatus`. A dry run of a branch with no pull
request stops after the create's own dry run, because the later steps have nothing to find yet.
`forge.readyReviewers` is one of the keys `configDrift` leaves out of the example comparison.
**Both first get the description written by the clone's own session** (`descriptionPlan` in
`key.ts`). `pr create`/`pr update` already regenerate a missing or stale description, but with a
headless run they refuse while a live session is in the clone -- and from the palette one nearly
always is. That session is also the better author, having the conversation that made the branch.
So a missing or stale description with `forge.prDescriptionPrompt` set and Claude Code in the
clone's tmux window is pasted to it, and a detached `key pr --wait-description` polls the clone's
own `tmp/` every 5 s for a description newer than the tip, then runs the update and reports from
a `finally`. Anything else proceeds to the two commands' own path. **Unverified live**: only the
decision is tested, not the paste-and-wait run.

The answer to "can it be Cmd+P" is no, for tmux, and yes, one layer out:

- **Command never reaches a pty.** iTerm2, Terminal.app and every macOS emulator keep it for their
  own menus, and `extended-keys` encodes Shift, Ctrl and Meta only. No tmux binding can name it.
- **iTerm2 can turn it into bytes**: a key mapping Cmd+P → *Send Hex Codes* `0x02 0x50` is
  `C-b P` on the wire. Cmd+P and not Cmd+Shift+P: it is easier to reach, and what it displaces
  is iTerm2's Print, which nobody wants from a terminal -- while Cmd+Shift+P stays VS Code's. Hangar does not write it -- iTerm2 rewrites its prefs on quit over a
  `defaults write`, and a mapping is the person's, not the hangar's -- and it fires in every
  iTerm2 tab, where outside tmux it is readline's back-char and a `P`. Terminal.app maps no
  Command chord to bytes at all, so there `C-b P` is the way.
- **VS Code needs nothing**: the extension contributes every `hangar.*` command under the
  `Hangar` category, every palette command and entry included, so its own Cmd+Shift+P is this
  palette there (`editors.md`).

**Every command row runs as `bin/hangar --hangar <root> <argv> [clone]`, with the popup's tty
inherited and the clone as its directory**, never through a map to the `key*` functions: a map
would be a second table beside `KEY_TABLE`, and a key missing from it would show in the palette
and do nothing. A failed row waits for a key before the palette exits, since the popup closes
when it does; a `key` row holds its own failure, so it is held once. **The child's env has no `TMUX_PANE`**: a popup may carry the pane it
was opened over, and `reload` skips the pane it thinks it runs in -- which would be the Claude Code
`hangar-reload` was chosen to restart.

**`PALETTE_ONLY` is reports, one picker and three rows that act on purpose**, and
`keys-palette.test.ts` holds the line: each report matches an MCP exposure that does not act
(`browse` and `tmp merge` named as harmless, and `pick-any-file` exempt as a `key` picker with
no VS Code command -- it changes nothing until a choice opens a file), and `acts` is true for exactly `update-pr`, `push` and `hangar-reload`. `update-pr` is
`hangar key pr`: one open-pull-request lookup, then `pr update` or `pr create` with `-y`, so every
refusal is theirs -- including a stale description in a busy clone, which is every clone a palette
is opened in, so it wants the description written first. Anything else that moves a working tree,
a server or a session stays typed, where the line is read before Enter.

**A `keys.palette` entry is config because its prompt names a skill.** `session` pastes it into
the clone's running Claude Code and presses Enter after a 150 ms pause -- an Enter that arrives
while the paste is still being taken is lost -- and it does so even with a permission dialog on
screen, which then reads the text: the user chose submit over the extra key, knowing that.
`background` starts `hangar key bg` detached, stdin ignored, logging to the clone's
`tmp/.hangar-bg/` (a dotfile, so `tmp merge` never shares it), and that run says on the bar when
it ends. It runs beside the live session on purpose. Its `claude` comes from `claudeBinary()`,
never bare PATH: a key runs under the tmux SERVER's environment, and until this, `sync` and `pr`
had only ever started a headless run from a shell.

**`{ref}` and `{file}` are the only way an entry says what it needs from VS Code.** From tmux the
palette asks: a `{kind: 'selection'}` request into the clone's `tmp/.hangar-ide/` mailbox, and the
extension answers `answer-<id>.json` with its own `refFor` string and the Explorer's paths. A
string and not a line record, because start and end lines cannot tell a cursor from one whole
selected line -- `promptFor` only asks whether the ref has a `#`. No window, or no answer in two
seconds, is one refusal: there is no selection either way. The Explorer half is `copyFilePath`
with a marker on the clipboard first, since a copy with nothing to copy leaves the old clipboard
to be read back as paths.

All the bindings are one list, `keyBindings` in `generate/tmux-conf.ts`, for the reason `barOptions`
is one table: `TmuxServer.restyle` ISSUES them onto a server that is already running while the
conf renders them for the ones that start later, and a binding in only one of the two is a key
that works on half the fleet.

### The clone comes from the session tag, and that is a correctness property

Each field is a `#(…)` job calling `clone-tmux-status.sh <field> #{q:@hangar_clone}`, the tag
expanded into the command TEXT rather than read from a pane's working directory. `barOptions`'
header has both reasons; the one that is a bug rather than a preference is that **a tmux job is
keyed on the EXPANDED command**, so without the clone name in the text every bar in the fleet
would show whichever clone's job ran first.

**Every expansion in a job goes through `q:`, and that one is security rather than taste.** tmux
pastes `#{…}` into the text it hands `sh -c` without escaping anything, so a bare
`"#{pane_current_path}"` runs a `$(…)` in a directory's NAME on every redraw, for every client --
measured on 3.8 with a probe directory, beside `#{q:pane_current_path}` arriving as one inert
argument. `statusJob` takes format VARIABLE names and writes the `#{q:…}` itself, so a new field
cannot reintroduce the bare form by accident.

`#{…}` does expand inside `#()`, with either quoting -- but the format value is single-quoted on
the way into the conf and tmux processes no escapes inside single quotes, so the job uses DOUBLE
quotes around the tag. One `'` in there would end the option's value and leave the rest of the
line as garbage tmux does not complain about.

**The footer's job takes the pane path too, and that is not the rule above being broken.** Which
CLONE this is comes from the session, because a pane can wander and the session cannot. Where in
the clone this PANE is standing is a different question, and `#{pane_current_path}` is the only
thing that can answer it -- so it is passed as a second argument, and a pane that has wandered
outside the clone gets a footer saying where it actually is rather than one quietly naming the
wrong tree.

It is also the ONLY other `#{…}` in that command, and the budget is the reason. A job is keyed on
its expanded command, so every expansion in the text multiplies the jobs: the clone name buys one
per session, which is the point, and the path buys one per pane per directory, which is what the
footer is for. `#{pane_width}` was considered for padding the hue band to the full width and
rejected on exactly this -- it would fork a shell per column while a pane is being dragged. The
band comes from `pane-border-style` instead, which the shell hook sets to `bg=$hue,fg=$hue` so the
whole line is solid hue with the `─` glyphs invisible inside it.

### What the footer says, and why the git state is glyphs

One `git --no-optional-locks status --porcelain=v1 -b` answers four things at once -- the branch,
the ahead and behind counts, and every file state -- so the footer costs one process rather than
four. Measured in a real clone of this fleet's repo: 0.14s, against 0.045s for the `symbolic-ref`
the ticket and pull-request fields still use.

**`--no-optional-locks` is load-bearing rather than tidy.** A plain `git status` refreshes the
index and takes `index.lock` to write it back, and this runs every ten seconds in every attached
pane -- so without the flag the bar would contend for that lock with whatever the developer, or an
agent, is doing in the same clone. The flag exists for this exact caller and makes the walk
read-only.

**The state is glyphs and never colour, and that is a contrast property rather than a style.** The
footer is `colour.ink` on the clone's hue, and ink is pure black or pure white, so `palette.ts`'s
floor of APCA Lc 54 on any hue covers every character on the line. A coloured mark would
throw that away for one clone out of twenty -- a red `✗` on the red clone is invisible, and
nothing in a review catches it, because it looks right in nineteen of the twenty cases somebody
might check.

| glyph | means | from |
| ----- | ----- | ---- |
| `⚑` | a rebase or merge is half-applied | `rebase-merge`, `rebase-apply`, `MERGE_HEAD` |
| `‼` | conflicts | a `U` on either side, or `AA`/`DD` |
| `↓n` | the target has n commits the branch lacks, 0 when in sync | `rev-list --count HEAD..origin/<target>` |
| `↑n` | unpushed: n commits no origin ref has, always drawn | `rev-list --count HEAD --not --remotes=origin` |
| `⇣n` | behind its upstream, when it is | the `## ` line's `behind n` |
| `+` | staged | a non-space index column |
| `~` | changed and not staged | `M` or `D` in the work-tree column |
| `?` | untracked | `??` |
| `◇` | committing is allowed | no state file, an arm, or a lock naming another branch |
| `◆B` | the commit gate blocks commits here | a lock naming the checked-out branch |
| `●` / `◐` | the pull request targets the default branch / is stacked | the stored PR target |

The footer is the clone's index, set off by a `▌` because it labels the line rather than being a
section of it, then ` │ `-separated sections: the pane's place in it, the git state, one section
per stacked hop, the gate, and the branch -- `1 ▌ ↓0 ↑2 + ~ │ ↓3 ↑1 │ ◇  │ ◐ feat → feat-a`.
The number is drawn unpadded, as far left as it can go: tmux itself starts a pane-border format
two columns in from the pane's edge (measured: column 3), and no option moves it.
The git state is space-separated in the table's order. The two counts are always drawn, which is
also what keeps a clean tree from reading as an empty gap; the rest is presence only and never
counted. `↑n` counts against every origin ref rather than the upstream, so a branch not yet
pushed counts everything it would push.

The gate is two columns in both states -- `◇` and a no-break space, or `◆B` -- so nothing after
it moves when it flips. It is read from
`.hangar/commit-gate/<clone>.json` (`HangarPaths.commitGateState`). The script greps the file
rather than parsing JSON, which holds only because `hangar-commit-gate` writes it one key per line
-- change `writeState`'s indent and the footer goes quiet. A lock counts only on the branch it
names, `activeLock`'s own rule: the gate leaves a lock in place when its branch is checked out
elsewhere, and `◆B` there would claim a block that is not happening. An armed gate reads `◇`:
`hangar-commit-gate` still lets commits through while armed, and locks the next branch naming
its ticket.

The branch section always names the target, `● feat → master` and on the default branch itself
`● master → master`, so it has one shape everywhere; the target is in italics. The clone number
is the one bold thing on the line: the rest is normal weight, a chosen trade against
`palette.ts`'s floor, which is above APCA's bold threshold and below its normal-weight one.

`⇣n` is checked to be digits before it is shown: it is parsed out of the same line as the branch
name, so a branch called `something_behind_x` would otherwise be read as a count.

### The base mark, and the one fetch the footer starts

The first count says how many commits of its TARGET the branch lacks -- the stored PR target
(`pr-target.ts`) when it is set and is not the default branch, and the default branch otherwise:
`↓12` when `origin/master` holds twelve it does not have, `↓0` when it has them all, `↓?` when the
ref is missing. A stacked branch gets one more section per hop: each target against ITS stored
target, or the default branch, as `↓a ↑b` -- the base's commits the target lacks and the other way
round -- on origin refs alone, so every clone agrees. Four hops at most, so a chain pointing back
into itself cannot loop. Targets are read straight from the clone's git config, like the ticket
binding, so they cost no cache file and no forge call. The default branch itself gets no `↓`: its
`⇣n` against its own upstream already says it.

The counts are a local `rev-list` and cost nothing; what goes stale is the remote-tracking ref.
So past `forge.baseFetchTtlSeconds` (120 by default) the footer spawns one detached
`git fetch origin <default>`, then each target in the chain, under the same `mkdir` lock,
stale-lock sweep and epoch stamp as the `pr` field's refresh (`.hangar/base-fetch/<clone>`,
`base-fetch.ts`), and draws the old count now. The stamp is written when the fetch STARTS, so a
fetch that fails offline is retried a TTL later rather than at every redraw. It runs in clones
people are working in, so it leaves everything but its refs alone:

- `--no-write-fetch-head`: a developer's own `FETCH_HEAD` and `git pull` are not touched.
- `--no-tags` and `--no-auto-maintenance`: no tag refs, and no `gc` behind anybody's back.
- Not while a rebase or merge is half-applied (`⚑`), the one state where a moving base confuses.
- SSH in batch mode with a connect timeout, unless `GIT_SSH_COMMAND` or `core.sshCommand` is set:
  a key that needs a prompt fails silently rather than waiting on a terminal the job lacks.

**Two fetches, not one**: a stacked branch's target vanishes from origin when its pull request
merges, and `git fetch origin master <gone>` fails as a whole -- leaving `origin/master` stale for
as long as the target stays stored. The race left is a fetch somebody, or `hangar sync`, starts in
the same clone at the same moment: git refuses one of them with "cannot lock ref", and `sync`
unwinds that by restoring its stash.

The branch also comes off that `## ` line rather than from `symbolic-ref`, which is what lets the
footer say `HEAD (no branch)` on a detached HEAD instead of going quiet. The path is shown from its
END when it is long, since the leaf directory says where you are and the segments in front of it
are the ones the clone name has already implied.

### The script is generated so the key pattern is not a second definition

`jira.ts` is the authority on what an issue key is, and the script is a second READER of the same
config: the prefixes come from `tracker.keyPrefixes`, so adding one reaches both. What shell
cannot reproduce is `KEY_IN_TEXT_RE`'s lookarounds -- `grep -E` has no lookahead -- so a
tokenising `tr` plus a `^`-anchored match stands in for them. Verified against this fleet's own
branch shapes: `fixes/ABC-1323_x` and `fixes/ui/ABC-1401_y` both answer, `feature/XABC-99_z` does
not (which is exactly what the lookbehind is for), and it differs from `jira.ts` only where a
digit run is followed immediately by a letter.

**With no configured prefixes the branch name gives no ticket field.** A ticket binding
(`tracker.branchConfigKey`) still does, and outranks the name whenever one is set: its value is
checked whole against the key shape rather than found in free text, so it needs no denylist, and
`none` blanks the field on purpose. `jira.ts`'s untargeted matcher
leans on a sixteen-entry denylist of key-shaped things that are not keys (`UTF-8`, `SHA-256`), and
its own comment says why: a confident link to a ticket that does not exist is worse than saying
nothing. Reimplementing that list in shell is precisely the "change one, change both" duplicate
the generated script exists to avoid, so the bar stays quiet instead.

Every failure in the script is `exit 0` with nothing printed -- no clone tag, no such directory,
a detached HEAD, no git. A status bar is redrawn every ten seconds in a place nothing can be
dismissed from, so an error message there is worse than a shorter bar. The cost is that a stale
script is SILENT, which is why `doctor` byte-compares it like the conf.

### The pull request is on disk, keyed on the branch AND on time

Two Bitbucket calls with a token and an eight-second timeout each, so the question cannot be
behind a ten-second refresh at all. `pr-cache.ts` holds the answer and
`generate/tmux-status-sh.ts` reads that file and nothing else.

The record is one line, space-separated, no JSON: the only reader that matters is generated
shell, reading it with one `read -r` and no `jq`. A JSON parser in a status bar is a dependency
whose failure mode is a bar that has quietly stopped saying anything. Neither a branch name nor a
URL may contain a space, so a space is a separator no value can forge.

```
<branch> <id> <url> <fetchedAt> <state> <draft> <ci> <review> <reviewers> <approvals>
```

**Keyed on the branch, which is still the correctness property.** A line whose branch is not the
branch checked out right now is simply not this branch's pull request and is ignored -- the
specific failure ruled out is a clone showing the number of the PR it was on last week, which is
exactly the shape of wrong that gets believed.

**But branch-keying alone stopped being enough when the record grew past the id.** *A pull
request's id never changes for a branch*, which is why this file once needed no TTL at all; the
four fields after it are the volatile ones, and CI turns over inside a minute. So `fetchedAt` went
from recorded-but-unenforced to load-bearing, measured against `forge.prCacheTtlSeconds`
(default 90, floor 10, no zero).

#### The refresh never blocks a redraw, and that is the whole design

The `pr` arm draws what is on disk, and only then, if the record is past its TTL, spawns a
detached `hangar pr refresh <clone>` whose answer lands at the next redraw. Three consequences
worth stating, because each one is a property somebody would otherwise have to rediscover:

- **A hangar nobody is looking at makes no requests.** A refresh starts only when a pane is drawn
  or when somebody runs `hangar list`, so this is demand-driven rather than a poll, and there is no
  daemon. The bar never waits for its refresh; `list`, below, is the one caller that does.
- **`mkdir` is the stampede guard**, because it is the atomic primitive every POSIX shell has.
  Six clones times three windows times every few seconds is a real stampede; measured, 24
  concurrent redraws against one stale record spawn exactly ONE refresher.
- **It is the one place the bar spends a Node startup, and the one place that can fail
  silently.** `bin/hangar` needs `node` on PATH, and a tmux server inherits the environment of
  whatever shell started it -- which is why `bin/hangar` carries its own no-node check. Here
  that check writes into `/dev/null`, so a server started outside direnv would take the lock,
  release it and never update the record, with the bar looking merely stale. Baking an absolute node path would be worse, not better: fnm
  moves it with the Node version, which is the whole reason `hangar_use_node` exists. **The
  diagnostic is to type `hangar pr refresh <clone>` yourself** -- the same command, with its
  output attached. Verified end to end here: a record planted with `fetchedAt=1` and a marker URL
  was rewritten with the real answer in about ten seconds, with nothing running but tmux.
- **The lock carries its own epoch, in a file inside the lock directory.** A refresher that is
  killed leaves the directory behind and would wedge that clone's field for good, so a lock older
  than five minutes is removed by the next redraw. Five minutes bounds a CRASH, not a cadence:
  the two calls take under a second and the API gives up at eight. A lock directory with no epoch
  in it -- a crash between the `mkdir` and the write -- reads as 0 and so as stale, which is the
  safe direction.
- **`hangar list` is the second thing that starts a refresh, and the only one that waits.** A
  human asked for the fleet's state, so a bounded wait is acceptable there and nowhere else: every
  clone past its TTL is refreshed concurrently, through `refreshPullRequest`, under THIS lock
  (`takePrRefreshLock` in `pr-cache.ts` takes the same directory, the same `at` file and the same
  five-minute rule), and inside one three-second deadline for the whole fleet. A held lock means a
  redraw is already asking and the cache is drawn as it is. The deadline is a signal threaded to
  both requests, and an abort writes nothing — an abort between the two would otherwise stamp a
  fresh `fetchedAt` on `ci: none`, the half-filled record the next section rules out. The
  deadline exists because each request may run eight seconds, so no network would otherwise cost
  sixteen, for a command clone sessions and the MCP tool call freely.
  `pnpm golden` captures `list --no-refresh`, so a capture never needs a token.

#### `id` of 0 is "asked, and there is none"

The negative cache, and it is not an optimisation. Without a way to record it, a branch that has
no pull request is indistinguishable from a branch nobody has looked up, so every redraw re-asks,
for ever, for every such clone. Its `url` is the branch's `prSearchUrl`, so the field stays
clickable and lands somewhere true -- and `pullRequestLink` special-cases it, because the one
thing that record must never render as is `#0`.

A cold cache and a negative one both draw the bare ` PR `, which is a label rather than a claim
for the same reason: the search URL is the branch's pull-request list and is true whether or not
one exists. Without it a cold cache would leave nothing on the bar to click.

#### One writer, because a half-filled record is worse than none

`refreshPullRequest` is the only thing that writes the record, and `sync`, `browse`, `list` and
`hangar pr refresh` all go through it. The failure it exists to prevent is a caller assembling its
own record from what it happened to have: `sync` looks up only OPEN pull requests and never asks
CI at all, so a record built there would be short of exactly the volatile fields while carrying a
fresh `fetchedAt` -- which reads as current to the bar and suppresses the refresh that would have
completed it.

That is also why `openPullRequests` takes `anyState` as an opt-in rather than simply widening.
The bar wants to say "declined", which needs the closed ones; `sync` picks `pullRequests[0]` as
the branch to rebase ONTO, and handing it a pull request merged last spring would rebase onto a
stale base and resolve conflicts against it.

#### The glyphs, and the one place colour is allowed

| axis | glyphs |
| --- | --- |
| pull request | `✎` draft · *(nothing)* open and ready · `✔` merged · `✖` declined · `⊘` superseded |
| build | `✓` pass · `✗` fail · `◌` running · *(nothing)* no build reported |
| review | `+a/n` approved (`a` of `n` reviewers) · `≈` changes requested · `◷` reviewers assigned, none decided · `·` nobody asked |

**`◷` and `·` are two glyphs because they are two answers.** Bitbucket's `participants` carries a
`REVIEWER` entry with a null `state` for everyone who has been asked and not answered, and
collapsing that into "nobody" would draw the one moment worth seeing on the bar — a pull request
just handed to its reviewers — exactly like one nobody has been asked to look at. The count is
`max(reviewers[], REVIEWER participants)`, because `reviewers` is the list somebody assigned and
`participants` the one with the verdicts. The two numbers are appended fields of the cache record,
and a line without them reads as 0 of 0 and draws a bare `+`.

A merged, declined or superseded pull request draws its glyph and its number and nothing else: the build and
the reviews are settled, and a green tick beside a merged PR is a fact nobody is deciding anything
on.

**The build glyph is the one coloured thing on either line, and the footer may never do this.**
The two lines sit on different backgrounds and that is the whole of it: the top bar is the
fleet's one neutral (`STATUS_BAR_BG`), so `palette.ts` can prove a floor against it, while the
footer is a clone's hue with ink on it, where a red mark on the red clone is invisible in exactly
the one case out of twenty nobody checks. That is why the footer's git state is glyphs and never
colour, and why this is not an inconsistency.

Two measurements hold that up:

- **tmux expands `#[...]` that comes OUT of a `#()` job.** Measured rather than assumed, by
  capturing an attached client from an outer tmux: the job's `#[fg=#26a641]` reaches the terminal
  as `ESC[38;2;38;166;65m`, and `#[default]` restores the enclosing `status-right-style` rather
  than the terminal default. Without this the whole scheme would have to be drawn from the conf.
- **Colour is REINFORCEMENT and never the carrier.** The pass and fail colours measure 1.18:1
  against *each other* -- a contrast ratio is a luminance metric and these differ almost only in
  hue, which is the red/green pair deuteranopia erases. So the three states are three different
  SHAPES and the bar reads correctly in monochrome. No arithmetic over two hex values fixes that,
  which is why the answer is a glyph. `test/contrast.test.ts` records the number and
  `test/clone-bar.test.ts` holds the shapes distinct.

Nor are the colours chosen by hand: they go through `barTextFor`, the same lift every clone hue
already clears. The red asked for, `#f03e3e`, measures 4.43:1 on the bar and is lifted to
`#f04343`; pure red is worse at 4.26:1. Both are exactly the sort of obviously-fine red nobody
would have thought to measure.

#### Why not the `bkt` CLI

There is a Bitbucket CLI, and it was measured against this repo before being set aside -- so that
the question is answered rather than reopened. Everything the bar needs is in the Cloud REST API
`bitbucket.ts` already calls with the token already configured: one list call returns the id, the
state, `draft` and every participant's review, and one more returns the build status.

Against that, `bkt status pr` is Data Center only, and `bkt pipeline` is Bitbucket Pipelines only
-- while a Jenkins-backed repo posts into the generic commit-status API, so those commands answer
nothing there. Every `bkt` path including `bkt api` fails until a one-time
`bkt context create --set-active`, which is machine-local state hangar cannot generate. And its
auth is OAuth in the OS keychain with an hourly expiry, which is the wrong shape for an unattended
refresher next to a long-lived token.

Its one genuine advantage is real and is the reason this paragraph exists rather than a deletion:
**it speaks Bitbucket Data Center**, which `forge.kind: 'bitbucketCloud' | 'none'` does not. If a
DC hangar ever needs this, a `bkt`-backed fetch behind the same record is the way in -- the record
and the bar are forge-agnostic, and only the fetch is not.

### Reaching a server that is already running

`-f` is read ONCE, when the server starts, so all of the above reached nothing that was already
open -- four sessions and eleven windows kept the green bar, and `doctor` could only name
`kill-server`, which it refuses to run because that ends every live agent in the fleet.

It does not have to. Every option the bar needs is a global **session** or **window** option
rather than a server option, so `colours sync` writes them onto the live server, then re-paints
each session through the same `paintSession` builder `open` uses -- its tag, its label, and a
cleared session-scope `status-left` -- then each of its windows. That is the actual line between
these and the four settings in `TMUX_SETTINGS`: two of those are server options, which only a
`source-file` reaches -- `hangar reload`, see above.

**One table feeds both, and it has to.** `barOptions` is rendered into the conf and written onto
the live server by `TmuxServer.restyle`; a list of globals written out in `restyle` beside the
formats written out in the conf would be two half-copies of the same thing, and the symptom is a
bar that is right on a fresh server and a version behind on the one somebody is working in.
`test/tmux-conf.test.ts` asserts every entry reaches the conf, and that no entry is one of
`TMUX_SETTINGS`' server options -- a server option in that table is a setting that reaches the
file and nothing else, with nothing to say which happened.

The **key bindings are the exception to the table**, because a binding is a command and there is
nothing for `set` to carry it. They have a list of their own, `keyBindings` (the root socket's
is `KEY_BINDINGS` in `claude-tmux-conf.ts`), and `restyle` issues each one for exactly the same
reason it writes the options: a live server would otherwise keep the bar and lose the link, and
keep the bar and lose `C-b C-e`.

A window's own `@hangar_colour` tag wins over its session's clone, looked up by hex because
`colours change` means a clone's hue need not be the one its index implies. That is the case the
hook exists for -- a `C-b c` window `cd`d into another clone has already recorded which -- and
repainting a whole session one colour would discard it until the next `cd`. It is skipped on `-n`
and `--check`, being the one thing in that command that touches state outside the artifacts.

`doctor` gets **no** row for any of it. The conf byte-compare already goes red on a stale file, and
`TMUX_SETTINGS` is documented as what the terminal outside has to grant a pane -- growing it with
a style would make `doctor` claim something it was not written to say. Its one entry that is not
Claude Code's is the same kind of thing: `terminal-features` `xterm*:hyperlinks`, without which
tmux drops the OSC 8 links `hangar list` prints for the ticket and the pull request. Like
`extkeys`, it is negotiated when a client attaches, so a `reload` reaches it only once the tab is
reopened.

### Exercised, unlike two of the four window-openers

Konsole and GNOME Terminal ship on documentation alone and their headers say so. tmux does not,
because it is the same program on macOS. Against tmux 3.7c here: a session created per clone with
a window per role, the roles read back in `tabs[]` order, `has-session` answering correctly for a
clone with a session and one without, a second `open` of the same clone raising the existing
session and creating nothing, a detached clone reattached with its shell's scrollback intact, four
sessions carrying four distinct session-scope hues with no global leak, and a real `SYNC PAUSE`
line landed in the pane on a named tty and -- confirmed with `capture-pane` -- in **no** other of
four. A tty nothing owns returns false, so `sync` reports a miss rather than claiming a pause.

The status bar was exercised on the live fleet with four Claude sessions running throughout and
none disturbed: `colours sync` reported `restyled 4 live tmux session(s)`, and all four sessions
and all eleven windows read back with `bg=<hue>,fg=<ink>`. The HOOK's tmux arm was exercised on a
throwaway socket instead -- `tmux -L hangar-probe -f clone-tmux.conf` -- which is also the check
that the conf loads at all: a `cd` into a clone wrote `@hangar_colour=#ffcc00` and the matching
`bg=#ffcc00,fg=#000000,bold`, and that hue's non-current style came back byte-identical to its
main, which is what a floor rather than a wash looks like. The five-field hue table's split was
checked in `sh`, `bash` and `zsh`, because appending to that table is the trap below.

**The trap, since it would have passed every gate.** `clone-colours.sh` prints its fields
positionally and `clone-terminal.sh` split them ending `name=${rest#* }` -- everything after the
second space. Appending `ink` and `barText` therefore landed them INSIDE `$name`, which the hook
exports as `HANGAR_CLONE_COLOUR`: measured, `cyan #000000 #00ccff`. Nothing typechecks a generated
shell string, so the only thing that would have noticed is a developer's own prompt printing a hex
after the colour name. The split is one uniform pair of steps per field with only the last
taken by `#* `, so a sixth field cannot corrupt the fifth -- and fields are appended, never
reordered, so `$1..$3` stay where anything already reading them expects.

iTerm2 is exercised on this machine; its three driver-specific behaviours are recorded in
`iterm2.ts`.

## `bookmarks sync` — the browser's file belongs to the browser

`commands/bookmarks.ts` is the command; `bookmarks/chromium.ts` is the pure builder for Brave and
Chrome, whose `Bookmarks` file has one format, and `bookmarks/firefox.ts` the planner and SQL for
Firefox's `places.sqlite`. A port role that carries `bookmark: { folder, label }` in the config
gets one folder on each browser's Bookmarks bar and one `clone <index> - <label>` link per clone;
nothing in the code knows what an Angular dev server is, and two roles naming one folder is
refused because the folder is matched by clone index and each would delete the other's links on
every run. A browser with no profile is skipped with a note; only "none of the three" is an error.
The three are read and planned concurrently and printed in table order, so the output does not
depend on which read finished first.

Decisions, each of which is a way this would otherwise report success and be wrong:

- **It refuses to write while a browser with changes runs, and then writes to none.** Brave and
  Chrome keep their bookmarks in memory and rewrite the file from there, and Firefox holds
  `places.sqlite` open, so an edit behind their back is lost or corrupts. The running check covers
  every browser that has something to write before the first is written, so a refusal never leaves
  one current and another stale. `-n` is exempt, because it writes nothing. `browserIsRunning`
  counts only the main process: macOS helpers are `<name> Helper …`, Chromium's carry `--type=`,
  Firefox's children are `-contentproc` and `plugin-container`, and a crash handler is another
  binary.
- **The Chromium `checksum` is recomputed, and the algorithm is checked against a real file.**
  Chromium MD5s id, title (UTF-16LE), type and — for a link — the URL, depth first over
  `bookmark_bar`, `other`, `synced`, and discards a file it cannot reproduce. `bookmarksChecksum`
  reproduced a live profile's own value exactly before anything was written;
  `test/bookmarks.test.ts` pins the properties, and a fresh profile is the probe if the format ever
  moves.
- **A hand-made link is adopted by clone index, not matched by name** — in both engines.
  `clone_01 - storybook` and `clone 1 - storybook` are one clone, so the entry is renamed and
  re-pointed in place and keeps its identity; everything else in the folder, a sub-folder and a
  hand-made one-off included, is removed, because "the folder is exactly the fleet" is the
  property worth having. URLs are normalised through `new URL`, so `http://localhost:4201` and the
  `…/` the browsers store are one URL and a second run changes nothing.
- **Firefox is SQL, and measured rather than assumed.** Against a real profile (schema 86) there
  are no triggers, so the application owns `moz_places.foreign_count` and the bookmark positions
  and `applyFirefox` maintains both by hand, in one `BEGIN IMMEDIATE` transaction. `url_hash` is a
  function Firefox registers on its own connection (the scheme's hash in the top 16 bits, Mozilla's
  `HashString` of the whole URL below), which a plain SQLite cannot compute; a wrong value makes
  Firefox miss the place it just bookmarked, and `firefoxUrlHash` reproduces every row of that
  profile. The profile is the `[Install…] Default=` entry of `profiles.ini`, not the `Default=1`
  one, which on a machine that has met more than one Firefox names a profile nobody opens. A dry
  run reads a COPY of the database, so it never opens the file a running Firefox holds.
  `node:sqlite` is loaded on demand with its experimental notice filtered, so no other command
  prints it and `hangar mcp` keeps a silent stderr.

The profile directories come from `platform().machineConfigDir` (and `~/.mozilla/firefox` on
Linux) — no new capability, so the golden manifest carries nothing for it — and a Chromium write
is a sibling file renamed over the original, three-space indent kept so the diff against the
browser's own `Bookmarks.bak` stays what changed.
