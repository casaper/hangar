# The personal tools in `bin/` and the shared skills

Why `hangar-waypoint`, `hangar-commit-gate`, `hangar-rewrite`, `hangar-exec-guard` and
`hangar-server-guard` are scripts rather than `hangar` subcommands, what each refuses, and how
`personal-skills/` links. Moved out of `app/CLAUDE.md`, which a hangar session loads in full the
first time it reads a file under `app/`.

- **`bin/hangar-waypoint` and `bin/hangar-commit-gate`** — the two personal tools every clone gets
  on PATH, and the reason both are scripts rather than `hangar` subcommands is the one
  `hangar-exec-guard` already records: the gate is a `PreToolUse` hook that runs before EVERY Bash
  call, where loading `cli.ts` costs ~0.25s of type stripping against a bare node start, and the
  waypoint is typed often enough for the same argument to hold. They are CommonJS, because the
  hangar root's `package.json` declares no `"type"` — do not "modernise" them to `import`.
  `waypoint` is pre-approved WHOLE, `restore` included, and that rests on two properties together:
  a restore records an undo snapshot before it writes, AND it refuses any path resolving to the
  repo root. The gate is pre-approved only as `status`; `lock`, `release` and `unlock` prompt,
  because an agent that can release its own gate has no gate. The hook does nothing while the
  gate is neither locked nor armed; under a lock it refuses `release`, `unlock`, `toggle`,
  `hangar key gate` (which runs `toggle`), any command naming its own state file or the
  `.hangar` directory that holds it, and an agent's own `git branch -m`, which would leave the
  lock on a name nobody commits on -- because a permission rule matches only the START of a
  command string and `hangar-commit-gate status && … release` sails straight past one. The
  commit itself is found by a token walk over the line with quoted spans blanked out (`commits`,
  beside `renamesBranch`), not by a regex anchored at `&&`/`;`, which lets `true | git commit`,
  `(git commit)`, `env git commit`, `/usr/bin/git commit` and `git --git-dir x commit` through.
  `sh -c 'git commit'` stays out of reach, the price of not blocking a `grep` for one. `releasesGate` is the one
  test for every releasing spelling, and the script exports it with `toggleDecision` when it is
  required rather than run, so `test/personal-tools.test.ts` holds the hook's own patterns rather
  than a copy. `lock` itself is refused only while armed, below.
  **`commitGate.lockingSkills` names the repo's skills that put the gate on**, and the identity
  file turns it into a rule: `status` first, leave a gate that is on alone, else `lock`, else
  `arm`. It is a rule there because the repo's skill cannot carry it -- a plain checkout has no
  gate -- and it never says `toggle`, which a second run would turn into a release.
  **`follow-rename` moves a lock onto the branch it was renamed to, and onto nothing else.** The
  lock is keyed on the branch NAME, so `hangar pr rebranch`'s `git branch -m` would otherwise
  turn the gate off silently. It moves only when the locked branch no longer exists AND the newest
  reflog entry of the branch checked out is git's own `Branch: renamed refs/heads/<old> to
  refs/heads/<new>` (that text does not change under `GIT_REFLOG_ACTION`, measured). Anything
  looser would be a re-point, the escape `arm` and `lock` are denied for. `followsRename` is
  exported with the other pure halves and held in `test/catch-up.test.ts`.
  **`arm --ticket <KEY>` is a lock for a branch that does not exist yet**, and it exists for
  `hangar jira-plan`, which starts a planning agent on the default branch -- unlockable -- that
  cuts the ticket's branch minutes later. The PreToolUse hook PROMOTES an armed gate to the
  ordinary lock the first time HEAD is on a lockable branch naming the ticket, and promotes
  BEFORE its commit check, so the call that first finds the branch is already gated; a commit is
  always a later Bash call than the `checkout -b` that made it. While armed it denies the same
  escapes a lock does, and also `arm` and `lock` in any spelling -- re-pointing the gate at a
  ticket no branch names, or at another branch, turns it off without releasing anything -- and
  allows commits, since there is no ticket branch yet. The ticket must be a WHOLE token of the
  branch name, so a gate armed for `ABC-12` does not promote on `ABC-123_…`. **A session that
  starts while armed is told its ticket** in a `SessionStart` banner, because `jira-plan`'s first
  prompt is the only other place the ticket reaches the agent, and a resumed or restarted session
  in the same clone does not see that prompt again. `lock` with no `--ticket` reads the key with
  `jira.ts`'s `KEY_IN_TEXT_RE`, mirrored because the script cannot import it and held equal by
  `test/ticket-binding.test.ts`, so the gate and the CLI agree on which branches name a ticket: a
  prefix with a digit in it (`A1B-12`) is one, and a key glued to letters (`fooABC-1`,
  `ABC-12x`) is not. The gate writes no ticket binding: it only locks a branch that already names
  its ticket, so a binding it wrote would only ever repeat the name. Three ways were
  weighed and are not used: a `post-checkout` hook (no lag, but it lives in each clone's
  `.git/hooks` beside the repo's own and fires on every checkout), a `lock` line in the repo's
  planning skill (hangar tooling in the team's tracked repo, and a step an agent can skip), and a
  `PostToolUse` registration (a change to every clone's generated settings to close a one-call
  window the skill never uses).
  **`arm` with no ticket locks the next lockable branch, whatever it names**, and that is what
  `toggle` arms on the default branch -- `C-b C-g` in a clone's tmux window -- because a key press
  names no ticket. The lock it becomes takes its ticket from the branch name, if there is one.
  The cost is accepted: checking out a colleague's branch to read it locks THAT branch, and one
  more press releases it. **`toggle`'s table has an answer for every state**: on the default
  branch it disarms an armed gate, arms one that is off, and REFUSES while a lock on another
  branch is in force, because arming over it would drop the lock quietly. On a release branch or
  a detached HEAD it refuses with `unlockable`'s reason. On a lockable branch it releases a lock
  that is here, and otherwise locks here, which MOVES a lock from another branch or replaces an
  arm and says which. It promotes first, so an armed gate already on its branch is released by
  one press rather than locked twice. `hangar jira-plan` arming for a ticket over a ticketless
  arm re-points it, as `arm` over any arm does.
  **A lock lets exactly one commit through: the branch's initial plan commit**, for repos that
  commit a plan (`.claude/plans/<name>.md`, or the repo's own `plansDirectory`) first, tick an item
  in each later commit, and `git rm` it last. A lock usually precedes that first commit, and
  without the exception the plan could only enter history once the gate opened, behind the work
  it frames. **What makes it safe is the staged set, not the message**: exactly one file, newly
  added and not in HEAD, directly under the plans directory, and nothing else. The subject is
  checked only for the lock's ticket, because its exact wording is one repo's convention and the
  gate names none. The check runs BEFORE the commit, so the line is read strictly: each `&&` part
  is a bare `git add -f <plan>` or a `git commit` with only `-m`, `-F` (never `-F -`) and `-q`,
  and nothing outside single quotes may expand -- no `$`, backtick, glob, `~` or other operator,
  since a `-m "$(…)"` runs before git does and could stage anything. **It fails CLOSED**, unlike
  the rest of the script: every fact (`git diff --cached --no-renames -z`, `cat-file -e HEAD:`,
  the `-F` file) is read inside its `try`, so an odd state leaves the ordinary deny standing.
  `initialPlanCommit` and `planItems` are exported and held in `test/personal-tools.test.ts`,
  the throwing fact included; `status` lists each tracked plan's open and partly done items. An
  armed gate needs nothing new, because it already allows commits. Every later plan commit waits
  for the gate to open, and `granular-commits` stages the plan's ticks line by line then.
  **Edit it as a scratch copy and `mv` it in**: the gate runs before
  every Bash call in every clone, and the probe that tests it copies it into a temp hangar root,
  because `statePath` is resolved from the script's own location.
- **`bin/hangar-rewrite`** — amend, fixup, autosquash, rebase and reset, for history that has
  never been published. A blanket "never rewrite" rule is a proxy for the thing that actually
  matters, which is never rewriting what other people already have; this enforces the real rule
  instead of the proxy, by refusing any commit reachable from a remote-tracking ref. Every verb
  records a waypoint first, so all of it is undoable. **It is deliberately absent from
  `personalToolAllows`** — rewriting history should be asked for, never reached for, and absence
  is what makes every call prompt. **A verb that replays commits must never exit with the
  operation stopped**: a repo rule that denies `git rebase` denies `--abort` and `--continue` with
  it, so the verb aborts itself and says so. Arguments naming `origin`, `push` or `remote` are
  refused, which is why `rebase` takes a bare branch name. **Test it in a scratchpad fixture,
  never a clone, and publish by fetching**: `hangar-exec-guard` refuses `git push` even to a bare
  scratch remote, so the fixture fetches the branch into its upstream (`git fetch ../w feat:feat`)
  instead. Edit a scratch copy and `mv` it into `bin/`, because the file is live fleet-wide the
  moment it is saved.
- **`bin/hangar-server-guard` keeps a clone's dev servers in its tmux window.** An agent that
  started `ng serve` with Bash, foreground or `run_in_background`, left its output where only that
  agent could read it. The guard denies such a line and names `hangar servers start <n> --role`
  for the clone the session's `cwd` is in (and `hangar open <n>` for the user when there is no
  session); the clone's settings allow exactly those two verbs for its own index. **It reads no
  config, and still names no repo's scripts**: `clone-config.ts` writes `--prefix` and one
  `--role <id> <start.command> <start.alsoMatches>...` group per role into the hook line, so a
  config change is a stale line that `doctor` reports and `--fix` rewrites. Matching is by words
  outside quotes -- a commit message saying `pnpm start` is not a server -- with env assignments,
  wrappers (`npx`, `pnpm exec`, `nohup`, ...) and `--dir`/`-C`-style flags stripped, `sh -c`
  bodies read, `<pm> run X` the same as `<pm> X`, and `*` matching within one word, so
  `storybook:test` and `build-storybook` pass. It fails open on anything it cannot read.
  `test/server-guard.test.ts` runs the script itself, both directions.
- **`bin/hangar-exec-guard` also refuses publishing**, and the remit widened with `hangar-rewrite`
  rather than before it: a rewritten branch has diverged from its remote, which is the one moment
  a force-push looks like the obvious next step. The capability and the refusal were one decision.
  It covers `push`, `send-pack`, `http-push` (through a `-c alias.*=` too, and past every git
  global that takes a value, `--namespace` and `--config-env` included), `gh pr create|new|merge`,
  `gh release create`, a `gh api` call that writes to a `pulls` or `releases` endpoint, and
  hangar's own `push` and `pr create|update` unless the invocation carries `-n` -- and the
  palette's acting hangar keys, `key pr` without `-n`, `key bg` and `key palette --entry`, which
  reach the same forge write and a second headless agent. Only those forms, because a refusal of
  every `hangar key` would also catch a `grep` or a commit body naming one. Token-based so
  `git log --grep=push` and a file called `push.ts` survive. A managed repo may forbid pushing in
  its own rules; this is not per-project, and holds in a fresh clone and in a repo that has no
  such rule.
- **`personal-skills/` is tracked, and is the one thing this repo writes OUTSIDE its own root.**
  `hangar skills sync` links `~/.claude/skills/<name>` at it, which shadows a same-named project
  skill entirely and silently. **It is also the one artifact that cannot carry the hangar id** —
  the directory name is what makes a skill shadow, so `<id>-<name>` would shadow nothing. The
  collision with a second hangar is therefore made INSPECTABLE rather than named away: `sync`
  reads the existing link's target and refuses when it belongs elsewhere. `--adopt` replaces a
  real directory only when its content already matches byte for byte, so the failure mode is a
  refusal and never a discarded edit.
  **A new skill there also needs a row in `personal-skills/manifest.yaml`** — `name`, a
  `divergence` (`standalone` when no tracked skill carries its name) and a `reason` — then
  `hangar skills sync -n`, `sync` and `list` to link it.
  **A new version of an original already on the default branch is staged with `supersedes:`.**
  `adoptedFrom` alone covers an original that is absent; when it is present and the branch
  CHANGES it, setting `basedOn` to the new blob is red until the merge and keeping the old one is
  red after. `supersedes` names the blob the default branch has now, so the row is `pending`
  while that is still what it has, `ok` once it has `basedOn`, and red otherwise. Anything wider
  -- every difference reading `pending` while `adoptedFrom` is set -- was rejected: an amended
  branch would merge a blob nobody had read, and a leftover `adoptedFrom` would mask every later
  move.
  **A copy meant to last only until the project's own merges sets `retireOnMerge: true`.**
  Without it, a skill that lands exactly as adopted turns its row from `pending` to `ok` and
  goes on shadowing the project skill with nothing to say so. With it, the row reads `retire`
  and `doctor` fails it from the day the original is on the default branch, naming the three
  things to remove: the directory here, the manifest row and the link in `~/.claude/skills`.
  The link is named because `sync` never prunes one whose row is gone.
- **`.envrc.hangar`** — `hangar_use_node`, `hangar_use_pnpm`, `hangar_use_gnu`. **Functions only,
  no side effects**: direnv's `source_env` does a `pushd` into this file's own directory, so a
  relative path written here would resolve against the hangar root instead of the caller, and
  every caller invokes the functions itself. `.envrc` is the only consumer. `hangar_use_gnu`
  resolves the Homebrew prefix in three steps — `HOMEBREW_PREFIX`, then `/opt/homebrew`, then
  `brew --prefix` — and `environment.ts`'s `resolveBrewPrefix` does the same three in the same
  order, deliberately. The probe is last and conditional in both: an Intel Mac without
  `brew shellenv` in its profile has the variable unset, and stopping at the default aborts the
  whole `.envrc` on a machine that has Homebrew.
- **Which file `hangar_use_node` reads is `.envrc`'s choice**: the generated
  `.hangar/node-version` when it is non-empty, else the tracked `.nvmrc`, with a `watch_file` on
  the generated one even while it is absent so its first write reloads every root shell. The
  generated file follows the managed repo's default branch (`src/node-version.ts`). A hard link
  from `.nvmrc` into a clone was tried first and did not survive: a checkout replaces the file,
  and the link silently became a copy with a different inode. Rewriting the tracked `.nvmrc`
  instead would be a merge conflict on every pull, with a value that is per hangar. The tracked
  pair stays the CLI's floor, and a repo pin below it is reported, never followed.

## `hangar-waypoint` without text, and its palette rows

`save` with no text, and `suggest`, build the default from the branch's facts in one pure function
(`defaultMessage`): the ticket, the branch, the short commit, how many files changed and a short
time, `ABC-123 · feature/grid-tags · a1b2c3d · 3 changed · 10 Dec 13:21`, with a part left out
when it has nothing to say. The ticket is the binding hangar keeps in the branch's git config
(any `branch.<b>.<tracker>Ticket`, read by a regex so the script names no tracker), else a key
spelled in the branch name; `none` means none. The script exports `defaultMessage`, `stamp` and
`ticketKey` behind `require.main === module`, which is how `test/waypoint-default.test.ts` reads it.
`scratch` prints a throwaway snapshot of the tree on no ref, so a caller outside the script can
diff a waypoint against the tree as `diff` does.

The clone palette offers `hangar-waypoint-save`, `-list`, `-suggest`, `-show` and `-diff`. `save`
asks for its text with the suggestion pre-filled (`askWithSuggestion`, `applyKeys` in
`src/palette-args.ts`): Enter takes it, any other key clears all of it and is taken as text, Esc
cancels. `show` and `diff` are `hangar key waypoint <mode>`: pick a waypoint, then the keys
extension opens a multi-file diff (`vscode.changes`) with a `git:` URI for each side, which the
built-in git extension answers for any commit, so a waypoint on no branch needs no ref. `show` is
the waypoint against the commit it was taken on, `diff` against the `scratch` snapshot. **That
viewer path is unverified in a live window**: the request reaches the extension and the URIs are
the ones the git extension builds, but nothing here has opened one. Without the extension the
script's own text output is shown instead. `restore`, the one verb that writes the tree, is not
in the palette.
