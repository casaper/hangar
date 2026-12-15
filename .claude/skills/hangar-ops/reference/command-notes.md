# Notes that change what you type

The traps per command; the command tables and the tool map are in `commands.md`.

**These are written in the shell spelling**, because that is the form you hand to the user and the
form the flags are named in. Everything here is equally true of the tool that runs it —
`commands.md`'s map says which — with one substitution throughout: where a note says `-n`, the
tool is the separate `<thing>_preview`.

- **`pr create` and `pr update` are the only commands that PUBLISH to the forge**, which makes
  their mistakes the only ones the whole team can see — and with `push` they are the only three
  that publish at all. (`pr rebranch` writes to the forge too, but only to decline; see below.) Five things follow:
  - **The clone comes from where the command runs.** In a clone's own shell the argument may be
    left out; naming a DIFFERENT clone is refused, and from the hangar root the argument is
    required. There is no `--all` — one pull request at a time, on purpose.
  - **`pr create` opens a DRAFT.** `--ready` opens it ready for review, which notifies its
    reviewers and cannot be taken back. It is also idempotent: a branch that already has one open
    is reported, exit 0, and nothing is created — so re-running it is safe.
  - **`pr update` rewrites only pull requests the token owner authored**, and refuses when it
    cannot tell whose it is. With neither `--draft` nor `--ready` it leaves the draft state alone.
  - **Both push first** when origin lacks the branch or its latest commits, exactly as
    `hangar push` does: after the confirmation, `git push -u origin <branch>`, never forced. The
    summary's `first:` line says so before anything is asked, and the previews fetch the branch
    to know. A branch that has DIVERGED from origin is refused by `pr create` and only warned
    about by `pr update`, which rewrites text and so has no reason to refuse; neither pushes it.
  - **No agent may run any of the three through Bash.** `bin/hangar-exec-guard` refuses `push`,
    `pr create` and `pr update` unless the invocation carries `-n`, because `-y` skips the
    confirmation. The `push`, `pr_create` and `pr_update` tools are not Bash calls and stay
    behind their `ask` rules.
- **`hangar pr target [clone]` shows where the branch's pull request goes**, stored in the
  clone's git config (`branch.<branch>.hangarPrTarget`). Every `pr refresh` — so the bar — plus
  `sync`, `pr create` and `pr update` record the open pull request's destination there, and move
  it on when the target's own pull request has merged and its branch is gone from origin, as
  Bitbucket retargets. `sync` and `pr create` use it when the branch has no open pull request.
  `--set <branch>` stores one by hand for a stacked branch that has no pull request yet (origin
  must have that branch); `--clear` forgets it. Local only. `status` shows it as `pr target`;
  `list` appends `→ <target>` when it is not the default branch; the footer counts the branch
  against it, adds a section per hop up to the default branch (`↓0 ↑2 | ↓3 ↑1`), and shows
  `◐ branch → target`.
- **`hangar push [clone]` is the push on its own.** It pushes only a fast-forward: a branch origin
  lacks, or one ahead of origin. Behind is reported and nothing is pushed (`sync` brings it up to
  date); diverged is refused, never forced. It refuses the default branch and a detached HEAD, and
  picks its clone as `pr create` does. The palette's `push` entry is `push -y`.
- **The title and body come from the description the repo's own agent writes**, found in that
  clone's own `tmp/`, and a description written BEFORE the branch's last commit counts as out of
  date.
  In the terminal that is repaired for you — `forge.prDescriptionPrompt` runs as a headless Claude
  Code session in the clone, one to three minutes with progress streaming. **Through the tool it is
  not**: `pr_create` and `pr_update` fix `--no-describe`, so they refuse and name the command to
  type. That is deliberate — a tool call cannot show a stream and would die at its own timeout
  mid-run. `--file <path>` and `--title <text>` bypass the search entirely. On `pr update`,
  `--title` WITHOUT `--file` renames the pull request and leaves its description as it is.
- **Both commands ASK before they act, on the terminal, and there is no terminal behind a tool.**
  So a tool call needs `yes: true` or it reports that nothing was created and exits 0 — which is
  why the preview matters here more than anywhere else: it is where the title is printed, and
  reading that back to the user before you pass `yes: true` is how a human sees what will be
  published. In the terminal `-y` is the same thing. Writing a description asks separately, before
  the run starts.
- **The editor commands live under `ide`, aliased `editor`, so the top level carries one entry for
  the editors rather than one per editor.** `colours` is aliased `colors`.
- **VS Code bookmarks are kept in step across the clones by a three-way merge**, so a bookmark
  created, relabelled or deleted in one clone is created, relabelled or deleted in every other.
  The setting the Bookmarks extension needs is generated into every `*.code-workspace`, so nobody
  turns it on by hand. Every run READS every clone, but a clone's file is only WRITTEN where its
  window cannot be open: `open`, `edit`, `reload` and `up` merge and write no clone; `close` and
  `down` write the clones whose VS Code window they just closed; `ide vscode sync` and
  `doctor --fix` write every clone. After those last two, tell the user to **reload each rewritten
  clone's VS Code window before changing a bookmark or editing there** — the extension writes its
  in-memory set back on any edit that moves a bookmarked line, and a window left on the old set
  has its next change withheld as "stale".
- **`hangar exec` is the user's, and you cannot run it at all** — `SKILL.md` says why. The two
  notes below are for writing the line you hand them, `-n` first.
- **Everything after `--` is the snippet; everything before it selects clones.** So
  `hangar exec 1 3 -- git status -sb` runs in two clones and `hangar exec --all -- git fetch` in
  all of them. Your shell splits argv before hangar sees it and hangar rejoins it with single
  spaces, so **quote the whole snippet as one argument whenever spacing or an operator matters**:
  `hangar exec --all -- 'grep "two words" .'`. Without the quotes the doubled space is lost.
- **The snippet runs in the user's own `$SHELL` with `-i`, in each clone's ROOT**, so their shell
  functions and aliases are available and each clone's own direnv environment — its ports, its
  pinned Node — is loaded first. `--no-direnv` turns that off. An interactive shell costs several
  seconds to start, which is why clones run in parallel by default and each clone's output is
  printed as one block when it finishes; `--serial` streams live instead, and `-j` bounds the
  fan-out. **A snippet that prompts for input will not work** — stdin is closed, in parallel and
  serial alike.
  Expect a couple of lines of noise per clone from the user's own rc files.
- **`sync`'s target is whatever the branch's open pull request points at**, which is often *not*
  the default branch. `--strategy merge|rebase` forces the integration strategy.
- **`--onto <ref>` skips the pull-request lookup entirely.** Reach for it only when the user names
  a target; the lookup is usually the right answer and is printed on every run.
- **A `sync` that hits conflicts can be steered while it works, and only from a terminal.** While
  the headless resolver is running, a line typed at the keyboard plus Enter reaches it — "keep
  master's version of that spec" — and comes back as a cyan `→ sent:` line, which is the
  confirmation it was delivered. It is picked up at the resolver's NEXT turn rather than the one in
  flight, so a line typed mid-tool-call lands a few seconds later. There is no flag: the channel
  exists when stdin is a tty and does not when it is not, which means **no agent can use it —
  through the Bash tool or the `sync` tool alike.** A tool call has no terminal either, so there is
  no channel and the run is the fire-and-forget one. This is the user's to type, in the window the
  sync is running in.
- **A `--continue` during that sync owns the terminal.** If git needs an answer — a GPG passphrase
  for a signed commit, a prompt from one of the repo's own hooks — the question appears on screen
  and waits for it. There is no timeout, so a sync sitting silent after the resolver has finished
  is worth LOOKING at rather than killing: something is asking.
- **`catch-up` is the own-clone form of a rebase, and it is a clone session's command.** The
  session in that clone runs it through the `catch-up-default` skill. It never pauses the session
  that ran it, never asks a question (an exit code says what happened), and leaves every conflict
  to that session, which resolves it with the repo's own tooling and runs `--continue`. From the
  root, the answer to "catch clone N up" is `sync N`.
- **`sync` never types SYNC PAUSE into the session running it**, so a session naming its own
  clone is not paused by itself. The stash is still the tree it is working in.
- **`pr rebranch` is the one way to rewrite a published branch on a forge that restricts
  force-pushes**: decline, delete on origin, rename. It publishes nothing — the new name reaches
  origin only when the user pushes it. Its delete runs with `--no-verify`, because a repo's
  `pre-push` hook may refuse every push from inside a session. Nothing else here skips that hook.
- **`open` leaves each clone on the branch it has unless told otherwise.** `-c` fetches and puts
  it on the default branch, up to date; `--branch <name>` on that one. `--include-busy` only
  governs that checkout, so it is refused without one of the two. Either flag degrades rather than
  refuses: a clone whose tree it will not touch — uncommitted work, a half-applied rebase, or a
  live session it was not cleared to move (asked about for one clone, skipped in a sweep) — is
  opened on the branch it has, with a warning, because the developer asked for their window.
- **`open --resume-last` resumes the clone's last Claude Code session, but only in a window it
  creates.** On a clone that is already open it changes nothing and names `hangar resume <n>`.
  Where it cannot resume (no session, its directory gone, or a `claude` possibly still running
  it) it starts a fresh session and warns. It refuses alongside `--no-claude`.
- **`open -n` is worth running before the real thing.** It prints the branch each clone is on or
  would land on (or why it would be left alone), the tmux session and windows it would create or
  the window it would bring forward, and the attach line verbatim — and changes nothing.
  `--no-claude` still narrows what the real run does; `-n` is how you see it first.
- **`open` opens no editor unless `-e` is passed**, and `hangar edit <clone>` is that half on its
  own — the editors, and nothing else: no fetch, no branch, no session, no window. The clone's own
  tmux windows bind `C-b C-e` to it, so a developer sitting in a clone can open it in VS Code
  without naming an index. `close --no-editor` and `reload --no-editor` are the other direction
  and are unchanged: `close` shuts a window that is open, and `reload --no-editor` is about
  rewriting the editors' per-clone files rather than about launching anything.
- **`jira-plan <KEY>` picks the clone itself, and `-n` is how to see which one and why.** It
  prints one verdict per clone. A clone on the default branch, on a branch whose pull request is
  merged, or untouched for 3 weekdays is free; any uncommitted or untracked file, a commit no
  remote has, a half-applied rebase, a gate armed for another ticket, or a Claude Code session
  outside the clone's Claude Code window (a VS Code extension session, one in the shell window)
  rules a clone out. A clone whose Claude Code window is idle is taken before one where a session
  would end, and ending one asks first; `-y` skips that question. It needs `tracker.planPrompt`.
- **`reload --close-claude` ends Claude Code rather than restarting it**, and leaves a fresh
  shell in its window. It runs `tmp merge` afterwards, as `close` does,
  because the ended session never runs its `SessionEnd` hook.
- **`remove-clone --force` is the one genuinely unrecoverable flag in this CLI** — its own help says
  uncommitted work is NOT recoverable. Never pass it without the user asking for it in those terms.
- **`add-clone --no-install` leaves the clone unusable** until someone runs `hangar install
  <clone>`. It prints the exact steps it skipped, from `repo.install[]`, each with its `why`.
- **`hangar install` is the user's command, and `-n` first is not optional courtesy.** What it
  runs comes from `repo.install[]`, and each of this repo's steps is `pnpm install --frozen-lockfile` —
  which rewrites `node_modules` in place, so a clone with a dev server running loses packages
  mid-request. `hangar install <clone> -n` prints every step without spawning anything, and
  prints the refusal when the checkout's lockfile belongs to another manager (a branch older
  than the repo's switch): integrate the default branch first. A red *mixed install* row in
  `doctor` means pnpm was run over npm's tree — remove that `node_modules`, then install.
  An `optional` step names a directory only some branches carry: where it is missing the row is
  green and the step is skipped; where it is present and uninstalled the row is red like any
  other, so a clone goes red the day it pulls the package, until someone installs.
- **`hangar allow` is how a clone direnv has blocked gets un-blocked**, and a repo usually has
  more than one `.envrc` — this one has three, all TRACKED, so any `git pull` or `hangar sync`
  blocks the lot at once. The command runs `direnv allow` in each directory that has one,
  discovered from `git ls-files` with `repo.envrcDirs` union'd in as the fallback. It changes no
  file and no git state, which is why it is not a `[user]` row. **A failure warns and the run
  carries on** — unlike `install`, where a failed step means stopping — so `--all` never leaves
  the fleet half done; the exit is non-zero at the end, naming every directory that failed.
- **From inside a clone the command may not be reachable, and the shell function is the answer.**
  direnv considers only the NEAREST `.envrc`, and when that one is blocked it reverts the
  environment outright rather than falling back to a parent — so the clone's own
  `PATH_add "<hangar>/bin"` has not run and `hangar` is not on PATH in exactly the shell that
  needs this. `hangar_<id>_allow` is generated into `clone-terminal.sh`, which the developer's
  `~/.zshrc` sources, and it names `bin/hangar` by absolute path. Tell the user that name rather
  than a path; it takes the same arguments the command does, and it reaches a NEW shell only.
- **A red `worktrees` row is a review that did not clean up.** A repo's review skill may check
  a branch out as a temporary `git worktree`; a crashed run leaves the registration, and git then
  refuses that branch elsewhere in the clone. The row names `git -C <clone> worktree prune`, which
  is the user's to run; `--fix` never does. A green row naming a worktree is one in use: leave it.
- **`doctor` prints two machine-level rows before the clones, and both are diagnostics rather
  than passes.** `platform` names the OS and what it can do for Hangar, with a note per capability
  it lacks; `claude sessions` says how many live sessions the detector found and how many
  processes it looked at. **Zero sessions on a machine where Claude Code is running is a real
  finding, not a quiet nothing** — it means `sync --all` will not skip busy clones and no
  `SYNC PAUSE` can be delivered. When that happens the row names the command names that mention
  `claude` anyway; report those, they are the whole diagnosis.
- **Every window Hangar opens is a tmux window, on Hangar's own socket.** `hangar open <n>` opens
  one emulator tab per clone attached to that clone's session, with one tmux window inside it per
  `terminal.tabs[]` role; `--window` puts it in a window of its own. A clone that is already open
  is brought forward and nothing is written to its session, and a clone whose tab was closed
  reattaches to the session it still has — with whatever was running in it. **`--all` is one tab
  per clone, so on a four-clone fleet it opens four**, each with its own session and its own hue;
  name the clones you want if that is not what you meant.
  `tmux -L hangar-<id> ls` lists the fleet's sessions from any shell and
  `tmux -L hangar-<id> attach -t '=<clone>:'` gets you back into one by hand, which is also the
  answer when the emulator cannot bring a window forward (GNOME Terminal). That socket is
  private, so none of this touches the tmux the user runs for their own work — and a bare
  `tmux ls` will not see it. `terminal.kind` names which emulator hosts the window and overrides
  the detection; `terminal.kind: none` opens no window at all and prints the attach line instead,
  which is a mode rather than a failure. `doctor`'s `emulator` and `tmux` rows are where to check
  what it picked and what the server is doing.
- **The clone bar is two lines, and two of its fields are clickable.** Across the top: the tabs,
  then the issue key and the pull request. Along the bottom, on a band of the clone's own hue: the
  clone, where in it the pane is standing, its git state and its branch. A click on the key or on
  `PR#1234` opens it in the browser; a click on a tab still switches to that window, and a click
  on a pane border still marks the pane. What a click runs is `hangar browse ticket|pr <clone>`,
  which is also worth typing directly. **The hangar's prefix keys act on the clone the window
  belongs to, and `C-b C-k` lists them**: `C-b C-e` opens a fuzzy picker over the clone's changed files — staged, unstaged and
  untracked — or, when nothing has changed, over all of its files and directories (the
  palette's `pick-any-file` is the all-files list on demand); a file opens in its VS Code window, a directory is revealed in that window's Explorer — the
  window is started if it is not open — and the first row, `(workspace)`, is
  `hangar edit`; `C-b C-t` is the same picker over the ticket's `tmp/<KEY>/`, its first row the
  folder; `C-b C-p` opens the clone's plan, or picks between several; `C-b C-n` runs one of the
  config's `runner` rows — a script in a window of its own, files picked first where the row says
  so, or a dev server toggled through `servers start` and stopped with `C-c`; `C-b C-f`
  opens its ticket's `tmp/<KEY>` folder in Finder (`hangar browse tmp`) — refused, with a message
  on the bar, on the default branch or before the ticket has been fetched; `C-b a` fetches origin
  and `C-b C-a` origin plus every sibling clone, naming each one (`git fetch --all` skips them),
  each saying on the bar how it went; `C-b C-g` toggles the commit gate
  (`hangar-commit-gate toggle`): arm or disarm on the default branch — armed, it locks the next
  branch checked out — and lock or release on any other. `C-b P` is the **palette**: every key
  above, a few reports with no key (`status`, `ports`, `servers list`, `browse pr|ticket`,
  `pr refresh`, `tmp merge`, `doctor`), the all-files picker `pick-any-file`, three that act WITHOUT asking — `update-pr` (`pr update`
  when the branch has an open pull request, `pr create` when not, both `-y`, and so both
  pushing first), `push` (`push -y`) and
  `hangar-reload` (`reload -y` on this clone) — and the config's `keys.palette` entries, in one
  fuzzy list. `update-pr` and `update-pr-ready` first make sure the branch has a description newer
  than its tip: a missing or stale one, with `forge.prDescriptionPrompt` set and Claude Code in
  the clone's tmux window, is asked of that session, and the press returns at once while a
  detached `key pr --wait-description` waits (up to 30 minutes, log in `tmp/.hangar-bg/`) and
  then updates, saying on the bar how it went. An entry is either a Claude Code prompt or one
  of two kinds with none: `server` (`role`, `action: start|stop`) is `servers start|stop
  --role` for this clone, never a toggle, and `runner` (`row`) runs one `runner` row with `(all)`
  picked. A prompt entry: `session` is pasted into the clone's running
  Claude Code and submitted with Enter, so choose it while that session sits at its prompt;
  `background` runs as a headless `claude -p` in the clone that ends by itself, says so on the
  bar, and logs to `tmp/.hangar-bg/`. `{ref}` in a prompt takes VS Code's selected lines and
  refuses without them; `{file}` takes the selected files, the Explorer's first. From tmux the
  palette asks the clone's VS Code window, so a window must be open there. **Cmd+P cannot reach tmux** —
  macOS terminals keep Command — so in iTerm2 add a key mapping Cmd+P → *Send Hex Codes*
  `0x02 0x50`, which is `C-b P` on the wire. It fires in every iTerm2 tab, outside tmux too —
  hangar opens its tabs with the default profile, so a profile of its own would never apply.
  Cmd+P rather than Cmd+Shift+P because it is one key closer and iTerm2's Print, which it
  takes over, is never wanted in a terminal. Terminal.app cannot map it. **In VS Code, Cmd+Shift+P then `Hangar:` lists the same commands
  and entries** — reports print into the `Hangar` output channel, and a `{file}` entry is also
  on the Explorer's right-click. A changed `keys.palette` reaches VS Code at the next
  `doctor --fix`, which reinstalls the extension.
  **The same chords work in the clone's VS Code window on macOS** — `ctrl+b ctrl+g`, `ctrl+b a`,
  `ctrl+b ctrl+a`, `ctrl+b ctrl+t`, `ctrl+b ctrl+p`, `ctrl+b ctrl+n`, with VS Code's own pickers —
  through the hangar keys extension, which `ide vscode sync` and `doctor --fix` install and
  `doctor` reports when it is missing or stale. Two are VS Code's alone: `ctrl+k ctrl+k` pastes
  `@<absolute path>#<lines>` of the editor selection, or `@<path>` of each file selected in the
  Explorer, into the clone's tmux Claude Code; `ctrl+b ctrl+s` pastes `keys.selectionCommand` with
  that reference filled in. **Neither presses Enter.** Both cost the editor a key on macOS:
  `ctrl+b` is no longer cursor-left and `ctrl+k` no longer deletes to the end of the line. They run the hidden
  `hangar key …`, which a person can also type. **A click only arrives if the terminal emulator reports
  button presses, and that is not the same setting as the wheel** — iTerm2 has one for each, so a
  bar where scrolling works and nothing is clickable is the emulator rather than tmux. `doctor`'s
  `emulator` row appends `clicks not reported` and names the setting to change; it never changes
  it, and it is not counted as a problem, because with clicks reported a plain drag inside a pane
  selects in tmux rather than in the emulator — a trade the developer may have made on purpose.
  **The other half is the tmux server's own PATH**, which is launchd's when the terminal created
  the server rather than `hangar open` — and then the click, the three keys and the bar's own
  pull-request refresh all find no `node` and do nothing. `doctor` has a row for that one too, and
  `hangar colours sync` is the repair; it writes onto the running server with nothing restarted.

  The git state is one ` | ` section of glyphs, in a fixed order: `⚑` a half-applied rebase or
  merge, `‼` conflicts, `↓n` behind the target, `↑n` unpushed, `⇣n` behind the upstream, then
  `+` staged, `~` changed and not staged, `?` untracked — `↓0 ↑2 + ~ ?`. The two counts are always
  drawn; the last three only say whether there is any. They are glyphs rather than colours on
  purpose: the footer sits on the clone's hue, and a red mark on the red clone would be invisible.

  **The commit gate shows there too**, right before the branch: `◆B` means `git commit` is
  blocked on this branch; `◇` means committing is allowed -- the gate is off, armed for a ticket
  whose branch is not cut yet, or locked on a branch that is not checked out.
  `hangar-commit-gate status` is the long form.

  **The pull request says what it is doing, not just its number.** `✎#862 ✗ ≈` is draft, build
  failing, changes requested. Three axes, one glyph each:

  | | |
  | --- | --- |
  | pull request | `✎` draft · *(nothing)* open and ready · `✔` merged · `✖` declined |
  | build | `✓` pass · `✗` fail · `◌` running · *(nothing)* no build reported |
  | review | `+` approved · `≈` changes requested · `·` nobody has reviewed yet |

  A merged or declined one shows its glyph and number alone — the build and the reviews are
  settled. The build glyph is the one coloured thing on the bar, and it is green or red *as well
  as* a different shape, so the line reads correctly in monochrome or with colour-blindness.
  `≈` beats `+`: one outstanding change request blocks the merge however many approvals sit
  beside it, so the bar shows the blocking half of a mixed answer.

  **It keeps itself current, and nothing ever waits for the network to draw a bar.** The bar
  prints what it last knew and, when that is older than `forge.prCacheTtlSeconds` (90 by default),
  spawns a `hangar pr refresh` in the background whose answer appears a few seconds later. So a
  brand-new branch shows a bare `PR` for one refresh and then the real number, with nobody having
  asked. A hangar nobody is looking at makes no requests at all. `hangar pr refresh <clone>` is
  the same thing by hand, and prints what it found — worth running when the bar says something
  surprising and you want to see the answer come back. **That is also the diagnostic when the
  field never changes at all:** the background refresh writes its errors to `/dev/null`, so a
  tmux server started in a shell direnv never touched (no `node` on PATH) leaves the bar looking
  merely stale. Typed by hand, the same command says what is wrong.

  Three things to know when a field is blank rather than wrong:
  **the ticket key comes from the branch's ticket binding, then the branch name** (a name's key
  counts in either case, `feature/abc-12_x` too, but only under a `tracker.keyPrefixes` entry; a
  branch with neither shows nothing, one bound to `none` shows nothing on purpose, and there is no fallback to
  commit subjects here — `hangar status` does that);
  **a bare `PR`** means either nobody has asked yet or the branch genuinely has none — either way
  it links to that branch's pull requests, so it is worth clicking;
  and **the bar refreshes every few seconds**, so a branch you have just switched — or a file you
  have just saved — takes a moment to show up on either line.
  A blank field is never an error message — everything behind the bar exits quietly, because a
  status line is no place to report one.
- **Claude Code's own status line in a clone shows the context, the model and the session id.**
  `● 233k/1M · 23% · Opus 5 (1M context) · df714160` — the `●` is the clone's hue, and the last
  field is the first eight characters of the session id, which is what `claude --resume` takes.
  The clone's name and branch are not repeated there: the tmux footer has them. Three things it
  cannot show, and each is Claude Code's rather than a gap here — **the task list** (not in the
  status-line payload, and the on-disk format is documented as internal and version-fragile),
  **the active plan's name or file** (not in the payload; the label in the input box is Claude
  Code's own), and the raw **`NNNNNN tokens` badge**, which is a built-in footer row with no
  setting to hide or reformat. The humanised figure is beside that badge, not instead of it, and
  it counts the same tokens with the window size and percentage added.
  **A theme or status-line change needs Claude Code restarted in that clone.**
- **`hangar close <clone>` is the other end of `open`, and it kills a live Claude Code session.**
  The editor window is closed, the clone's tmux session goes with every window in it, and the
  plans that session cannot collect for itself are collected — a killed Claude Code process skips
  its `SessionEnd` hook, so this command does that work instead.
  **There is one tmux server per hangar, not one per clone**, so it kills the clone's SESSION;
  `kill-server` would end every other clone in the fleet. The server exits on its own once its
  last session closes, which is what makes the next `hangar open` read a fresh conf.
  **It also stops the clone's dev servers**, rather than assuming they die with the session — one
  that was detached or re-parented outlives it and goes on holding the clone's port. They are
  stopped first, so a tracked server can remove its own pid file, and through the same guards
  `hangar servers kill` uses: a stray is left running and named, so the editor's own language
  server is never caught up in it. A clone with no session but a live dev server is therefore
  something to close, not "nothing to close" — and because that is a signal, it asks before
  sending one.
  It **refuses** to close the clone whose own session you typed the command in — that kills the
  terminal mid-command — and `--force` is the way past. Everything else worth knowing (a live
  session, a dev server that dies with it) is named in one confirmation, which `-y` skips.
  **It returns once that confirmation is answered**, and a detached `hangar close --wait` does
  the work: its log is `.hangar/logs/close-*.log`, and it ends with a desktop notification and a
  message on every client attached to either hangar tmux server, naming anything that did not go
  to plan. `--wait` runs it in the foreground, and the `close` MCP tool always does, so its answer
  is the real outcome. `down` runs the same work in the foreground too.
- **`hangar down` ends the hangar session, and is the user's to type.** The hangar's tmux server
  is killed — every Claude window and the shell, so the session you are reading this in ends with
  it — whether it is typed inside that session or in any other terminal. The clones keep running;
  `-k` closes every one first, exactly as `close --all` does. The kill is the LAST thing it does,
  so typed in the shell window it finishes everything else first. One confirmation names every
  live session and dev server; `-n` shows the plan. It refuses from inside any Claude Code session,
  and with `-k` from inside a clone's own tmux session.
- **`hangar reload <clone>` puts an open clone back on current config without closing it**, and
  it is the answer for the settings `colours sync` cannot reach: `source-file` re-executes the
  whole conf on the live server, SERVER options included. `extended-keys` and `focus-events` are
  negotiated when a client attaches, so those two still want the tab reopened.
  Each **idle shell** is restarted so it re-runs direnv and picks up the current PATH and prompt.
  A pane running anything else — a dev server, a test run — is left alone and **named**.
  **Claude Code is restarted into the same conversation** with `--resume <session-id>`, because
  its process is what holds the settings and `CLAUDE.md` read once at start-up. With two sessions
  in one clone the id is a best guess, so it is printed before anything is killed and
  `--no-claude` declines the whole step; `--no-shells` declines the other half.
  A workspace file that differs from its builder is **reported, never written** — that belongs to
  `hangar doctor --fix`.
- **Closing an editor window needs macOS and Accessibility, and the grant is not just your
  terminal.** hangar's commands run inside its own tmux server, which is reparented to launchd —
  so the chain is detached from the terminal, and macOS attributes the request to the tmux binary
  instead. Allow **both**, in System Settings → Privacy & Security → Accessibility: the terminal
  you run `hangar` from, and tmux's REAL path — `readlink -f "$(command -v tmux)"`, because the
  one on PATH is a symlink and TCC records the target, which makes the symlink the one path that
  will not work. In the `+` file picker, Cmd-Shift-G takes a path; `/opt` is hidden and cannot be
  browsed to. Then **restart the tmux server**: one that has already been refused keeps that
  answer until it does. Homebrew's target carries the version, so `brew upgrade tmux` moves it and
  the grant has to be made again.
  Without all of that — or on Linux — the window stays open, `hangar close` prints these steps and
  does everything else. Reloading a window is not possible at all: VS Code's `Reload Window` has
  no default keybinding outside a development build, and VS Code applies a settings change live
  anyway.
- **A clone's shells inside hangar's tmux get a short prompt, and only there.** One `❯` in the
  clone's hue — red instead when the last command failed — with no user, host, path, git state or
  time, because the footer two lines down is already saying all five. It is gated on the tmux
  SOCKET rather than on the directory, so a plain terminal in the same clone, and the hangar-root
  modes tabs, both keep your own prompt. `HANGAR_KEEP_PROMPT=1` in your rc turns it off
  everywhere. Your `PROMPT` and `RPROMPT` are saved on the way into a clone and put back on the
  way out — which works for a theme that sets those two, and is defeated by one that paints from
  `precmd_functions`. **A running shell never picks this up**: it comes from `clone-terminal.sh`
  at shell start, so it arrives in the next tab `hangar open` makes.
- **`hangar colours sync` is what puts a bar change onto a server that is already running.** The
  generated conf is read once, when the server starts, so it reaches only sessions opened after
  it was written; `colours sync` writes the same settings straight onto the live server and
  repaints each session, with nothing restarted. `doctor` reports both generated files —
  `clone-tmux.conf` and `clone-tmux-status.sh` — against their builders, and never offers
  `kill-server` as the fix.
- **`status`'s `servers` row finds a server two ways** — a `*.pid` file, or something
  listening on one of the clone's ports. A port-found server is shown as
  `<role> (pid N, listening on P)`. `no pid file — ports not checked (no lsof)` is **not** "nothing
  is running": it means `lsof` is missing, so nobody could ask. Install it.
- **`remove-clone` refuses when `lsof` is missing and the clone has no pid file.** A guard that
  could not run is not a guard that passed — without `lsof` nothing can tell whether the clone is
  still serving. Check its ports by hand, or install `lsof`; `--force` overrides, and on a
  `--delete` that is unrecoverable.
- **`remove-clone --delete` refuses while the clone's `tmp/` holds real entries the shared store
  would take.** `tmp/` is ignored, so the git guards cannot see them, and until `tmp merge` moves
  them they are the only copies. Run `hangar tmp merge` first; the refusal names up to five.
- **A clone's `*.code-workspace` is compared by content, and `--fix` rewrites it.** Everything in
  it is generated — the folder label, the clone path, and the per-clone settings that put the clone
  name and its branch in the VS Code title bar and its hue on the activity bar. So it is hand-edit-
  at-your-peril like `CLAUDE.local.md`, and a hangar whose generated settings change reaches every
  existing clone through `hangar doctor --all --fix` rather than only new ones.
- **`doctor` never runs an install step; it only checks the declaration.** A green install row
  means the directory exists and the manager's marker is there. A **dim** row (rather than green)
  means the manager leaves nothing inside the clone to look at — maven, go, cargo, pip, poetry,
  gradle, deno, bundler — so there is genuinely no answer, which it says rather than guessing.
- **`hangar setup --force` is the one command that destroys live untracked state.** The config is
  gitignored, so git cannot restore it — back it up before running `--force` anywhere that already
  has a config. `-n` is safe: it validates the render in memory and writes nothing.
- **`setup -y` needs `--origin <url>` in a fresh checkout.** The origin URL is the one field with
  no derivable default. With neither the flag nor a terminal to ask on, setup refuses and names the
  flag rather than exiting quietly.
- **`--id <name>` overrides deriving the id from the directory basename**, which is what `-y`
  does. Only needed when the directory is not named what the hangar should be called.
- **`setup --preset <name>` supplies the two answers no checkout can:** the port roles and the
  per-clone environment variables. `generic`, `node-web`, `sql-postgrest`. A preset writes plain
  config and is never read again; `profile:` in the result is a label no code consults.
- **`--hangar <path>` means "the directory to set up"** for `setup`, since there is no config yet
  to resolve. Every other command resolves it as the hangar to act on.
- **`doctor` with no clone argument already checks every clone**, so `-a` is only needed to be
  explicit.
- **`hangar list` is the fleet's one-screen answer to "who is on what"**: branch, issue key, pull
  request, build and review per clone. The pull-request columns come from the cache the tmux bar
  draws, and a record past `forge.prCacheTtlSeconds` is refreshed first, all clones at once, for
  at most three seconds — whatever has not answered is shown marked `(stale)`, with one line after
  the table saying why. `--no-refresh` asks nothing. REVIEW is `no reviewers`, `pending a/n`
  (reviewers assigned, nobody has decided), `approved a/n` or `changes a/n`, with `changes`
  winning over any approval; a merged, declined or superseded pull request shows no build or review.
  The CLONE cell is `● <n>` when the clone has a session on the hangar's tmux server and
  `○ <n>` when it has none, so an open clone shows without `hangar open`; a legend line under
  the table says so.
  The columns run CLONE, ISSUE, PR, BRANCH, BUILD, REVIEW, LAST COMMIT, the last as
  `sha MM-DD initials subject`. On a terminal the issue key and the pull request number are OSC 8
  links to the ticket and the pull request (Cmd-click in iTerm2); piped, and through the MCP tool,
  they are plain text. Inside a clone tab they need the tmux server to carry `terminal-features`
  `xterm*:hyperlinks`, which `doctor` reports when it does not.
- **`resume -n` is `--limit`.** Everywhere else `-n` is `--dry-run`.
- **`-q, --quiet` on `tmp merge` exists for the `SessionEnd` hook.** It prints only when something
  WARNED, so silence is the normal outcome, not a failure.
- **More `.from-<clone>` copies are expected once a repo's agents stamp their files.** A
  frontmatter block naming the branch, the commit and the date (`branch:`, `head:`,
  `generated:`) makes two clones' "same" generated guide or description differ by bytes, so it no
  longer collapses as identical and is kept beside the winner as designed. Review the pair and
  delete the loser; it is not a `tmp merge` bug.
- **Only one real `tmp merge` runs at a time, hangar-wide.** A second one waits for the first
  (up to 90s, then warns and merges nothing), so a `reload` that ends every session at once
  queues their hooks rather than racing them. `-n` never waits. A jdupes "read-only" error names
  a path that vanished mid-run, not a permission problem: run `tmp merge` again.

## `scrub` reads the drafts, not the code

`hangar scrub` reports lines under `tmp/` that name this fleet — a clone directory, a path inside
the hangar, a port the fleet derived, the CLI itself, or fleet vocabulary like `this clone` and
`<clone>`. It changes nothing, ever: what a sentence was trying to say is a judgement, and the
usual fix is to say it about the checkout rather than to delete it.

**Run it before issue text or a reproduction case goes anywhere.** That is the moment it pays,
because `tmp/` is where both are drafted and both are pasted out verbatim — into a tracker, into a
pull request, to a colleague who has one checkout and no fleet. Reproduction STEPS are the worst
case and the reason the check exists: steps built around one clone's dev-server port cannot be
followed by anybody else at all.

- **`tmp/` only**, the shared store plus every clone's own, deduplicated by real path — a clone's
  `tmp/` entries are symlinks into one store, so a draft would otherwise be reported once per
  clone. A clone's own unmerged directory is still its own finding.
- **Documents only.** Prose and the files a reproduction case is made of; dot-directories under
  `tmp/` are machine scratch and are skipped whole.
- **`--recent` bounds it to a day** and is what the `SessionEnd` hook in every clone passes. By
  hand, the interesting answer is usually the whole store, which is what a bare `hangar scrub`
  reports; `--recent <hours>` narrows it.
- A base port is never reported — that is the project's own default and is correct anywhere. Only
  a port this fleet derived from it is.

The rule it backs is in every clone's `CLAUDE.local.md`, so a clone session already has it; this
is what catches the slip, and `hangar doctor` has a row for the hook.

## `config validate` also checks the committed example

The live `hangar.config.yaml` is gitignored; `hangar.config.example.yaml` is the only committed
record of it, and the file a colleague copies to join the fleet. So `config validate` compares
the two — as parsed configs with every default applied, not as text — and reports each line that
has drifted, by dotted path with both values.

It only compares when the two files declare the **same `id`**. A different id means the example
is the shipped template for some other repo, where drift is expected and a permanent warning
would be noise; you get one dim line saying it was skipped.

Drift is never fatal and never blocks anything. What it costs is recoverability: a stale example
is a config nobody can rebuild. If you see it, the fix is a hand edit to the example — nothing
generates it.

## The hangar's own Node follows the repo

`.hangar/node-version` holds the Node pin of the managed repo's default branch, and the hangar
root's `.envrc` loads it in place of `.nvmrc`. `sync`, `checkout`, `catch-up` and
`tmp merge` refresh it after their fetch and print one line only when it moved; `doctor` reports
drift and `--fix` writes it. A move reaches root shells by itself (direnv watches the file). The
tmux server needs `hangar colours sync`, and the hangar session needs `hangar down` then
`hangar up`, which are the user's.

## `ci` reads CI, and only reads it

`hangar ci status | log | tests | jobs` is what a clone's agent runs when the user asks why a
pipeline failed, and each clone's `CLAUDE.local.md` says so — but only in a hangar with a `ci`
block; without one every subcommand refuses and names the key. Every request is a GET, so a clone
session runs it without a prompt (its generated settings allow `Bash(hangar ci:*)`), and the four
MCP tools are reports.

- **The builds come from the forge, not from a guessed job path.** `status` asks for the build
  statuses on the branch's open pull request, or on the commit origin has for it when there is
  none — the exact builds of the commit under review. A branch with no pushed commit and no pull
  request has nothing to report.
- **`log` and `tests` read one build.** With no `--job`, that is the one failed build; several
  failed is a list and **exit 2**, never a pick. `--job` matches a job's name, key or path, as a
  substring and in any state, so a passing build can be read too.
- **`log` narrows to the failed step.** By default it prints the last 200 lines of the step that
  failed in each failed stage, through Jenkins' Stage View API. A build without that API, or with
  no stage marked failed, falls back to the whole console's tail. `--full` asks for the console,
  `--grep` keeps matching lines with three of context, and `--tail 0` keeps everything.
- **"Unreachable" means the VPN, usually.** The server answering only on a VPN gives a connect
  error or timeout when it is off. Say so; retrying does not help.
- **A build URL under any other host is refused before a request is built**, so the CI
  credentials are never sent off `ci.baseUrl` — not even when a forge status links elsewhere.
