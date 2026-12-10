# The editors: what `ide sync` rewrites, and why VS Code outranks the rest

`app/src/commands/vscode.ts`, `app/src/editor/**` (six driver modules — `vscode`, `jetbrains`,
`zed`, `emacs`, `vim`, `launch-only` — behind `index.ts` and `kinds.ts`). The table of which
editor gets launched how, and what Hangar keeps in step for each, is the first section below.

**`hangar ide vscode sync` is a text transform, not a copy**, and it is the only editor for which
that is true — `$PROJECT_DIR$` and project-relative settings spare all the others. Two reasons. A
handful of VS Code settings take an **absolute** path into the checkout — in the repo this was
built in, eight of them: `stylelint.stylelintPath`, `stylelint.configFile`,
`stylelint.configBasedir`, `prettier.prettierPath`, `prettier.configPath`,
`jestrunner.projectPath`, `coverage-gutters.manualCoverageFilePaths`,
`storyExplorer.server.internal.npm.dir` — and VS Code resolves them against nothing, so those must
differ per clone while every other key should be identical. It discovers the checkout root the
source file's values point at, replaces it with a token, and renders that template with each
clone's own root. And both `.vscode/settings.json` and the `*.code-workspace` files are **JSONC** —
comments and trailing commas, neither of which survives `JSON.parse` — so nothing is ever
reserialised; key order and the hand-maintained tab indentation are preserved as text.

Three things follow that are worth knowing:

- **The key list is declared, not sniffed** — and it is **config**, not code: `editor.rootPathKeys`
  in `hangar.config.yaml` (`editor.rootPathKeys` in `config/schema.ts`, a `z.record` of setting
  key → path relative to the clone root, defaulting to `{}`). `hangar setup` fills it through
  `detectRootPathKeys` in `config/derive.ts`, which reads the absolute paths off the first clone's
  own `.vscode/settings.json`; an empty table is the normal answer for a repo whose settings are
  relative. A wrong list is not a missing feature: `templatize` finds no checkout root, rewrites
  nothing, and `hangar ide vscode sync` is a no-op that reports success. A clone-specific
  setting that is missing from it gets copied verbatim and leaves one clone's tool path aimed at
  another clone's `node_modules` — silent, exactly like a Storybook health check on a sibling's
  port. A rendered file that still contains another clone's directory name is therefore a **hard
  error** naming the file; the fix is to add the key to the config, not to force the write. Absolute
  paths _outside_ the fleet root are left alone — the `~/.vscode/extensions/…` YAML schema URL in
  the workspace file is genuinely shared.
- **`launch.json` and `tasks.json` are tracked by git**, unlike `settings.json`, `mcp.json` and the
  workspace files, so they are **compared and never written** — there is no flag to force it. They
  are versioned per branch, so the newest copy is not the right one, it is just whatever branch
  last touched it; writing it into a sibling would dirty that sibling's checked-out branch _and_
  import another branch's content into it. When they differ the command groups the clones by
  version and prints each one's branch, which is almost always the explanation. Git resolves that,
  not this command.
- **There is no source clone.** Each untracked artifact independently syncs from the most recently
  modified copy of _that_ file (they drift separately), which is printed; `--from <clone>`
  overrides it and `-n` shows the changed keys per clone without writing.

## Which kind launches how, and what each keeps in step

`editor.kinds` in `hangar.config.yaml` is a **list**, because a clone can be open in more than one
editor at once — their project files are different files. `hangar open -e` opens every one of
them and `hangar edit` is that half on its own — the editor is opt-in, because opening a clone is
frequent and its editor is often already up; `hangar ide <kind> sync` keeps one editor's shareable
project files in step.

| kind                                                                      | launch                                                 | Hangar syncs                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------- |
| `vscode` `cursor` `windsurf` `vscodium` `code-insiders` `positron` `trae` | the workspace copy it already has open                 | `.vscode/*` + the workspace pair, `bookmarks.json` three-way merged |
| `jetbrains` (`product:` idea, webstorm, pycharm, …)                       | the clone directory                                    | the shareable half of `.idea/`     |
| `zed`                                                                     | the clone directory                                    | `.zed/settings.json`, `tasks.json` |
| `emacs`                                                                   | `emacsclient -n`, else fresh `emacs`                   | `.dir-locals.el`                   |
| `vim`                                                                     | `mvim`/`gvim --remote-silent`, else **a clone window** | nothing                            |
| `xcode` `eclipse`                                                         | the clone directory                                    | nothing                            |

Three things in that table are decisions rather than gaps, beyond the `rootPathKeys` transform
above and the `*.code-workspace` gate below:

- **Only the VS Code family needs deduplicating.** It identifies a workspace by its config
  file's URI, so a clone's two byte-identical `*.code-workspace` twins are two different
  workspaces to it and it has to be handed the copy it already has open. Every other editor here
  keys on the project DIRECTORY and focuses its own window; `focusExisting: false` means "the
  editor handles it", not "expect duplicates". **A fork has its own window-state file**
  (`Cursor`, `Windsurf`, `Code - Insiders`, …) — reading the wrong one answers about another
  application's windows.
- **`vim` may not be a window at all.** With `mvim` or `gvim` it behaves like any other editor.
  With only `nvim`/`vim` it gets **an extra window in the clone's tmux session**, built alongside
  the configured roles so it sits beside them. Launching terminal vim as a
  subprocess would attach it to the tty `hangar` itself is on and hold the command hostage.
- **`xcode` and `eclipse` are launch-only, deliberately.** Xcode's `.xcodeproj` is a directory of
  generated state — copying it imports another checkout's index rather than a setting. Eclipse's
  `.project`/`.classpath` are normally tracked, so the sync engine refuses them anyway, and its
  per-user state lives in the `-data` workspace, which Hangar puts in the gitignored
  `.hangar/eclipse/<clone>` — outside every clone, one per clone.

**Trackedness is a floor, never a verdict.** `launch.json` and `tasks.json` are declared tracked
and are compared, never written, with no flag to force it — they are versioned per branch, so the
newest copy is not the right one. Git can only ADD to that: any artifact a clone turns out to
track is protected too, which is what catches `.idea/` (gitignored in this repo, tracked in
plenty of others). Never the reverse — a purely dynamic test would make the protection depend on
which branch happens to be checked out.

Of these, **only the VS Code path is exercised**: nothing else is installed on this machine. Each
driver header says so, and `hangar doctor` prints a row per configured editor with whether it can
actually be launched — a `code` command never installed into PATH and a Toolbox that generated no
shell scripts both mean `hangar open` silently opens no editor at all.

## The Bookmarks extension's file is a three-way merge

`.vscode/bookmarks.json` is the one VS Code file that is neither copied nor an `EditorArtifact`.
Each clone keeps its own copy, and `editor/vscode-bookmarks.ts` (pure) plus
`editor/vscode-bookmarks-sync.ts` (the reading and writing) bring them into step so that a
bookmark **created, relabelled or deleted** in one clone is created, relabelled or deleted in every
other. alefragnani.Bookmarks writes the file only with `"bookmarks.saveBookmarksInProject": true`,
so `workspaceSettings` in `clone-config.ts` generates that key into every `*.code-workspace`, and
`doctor` and `add-clone` hold every clone to it.

What the extension does, read from its 14.1.1 bundle, and what follows from each:

- **Every change rewrites the whole file from the window's in-memory set**, and it keeps no
  history. Compared only with its siblings, a missing bookmark cannot be told from one that copy
  never had, which is why the merge has a third input: **the base**, exactly what the last sync
  left in each clone, kept in `.hangar/vscode-bookmarks.json`. Each clone's change is its copy
  diffed against its own base, keyed on file and line (the extension toggles per line), and the
  changes are applied onto the last merge in ascending mtime, so where two clones touched one
  bookmark, the one that changed most recently wins.
- **It deletes the file when a window's last bookmark goes.** So a missing file with a base is a
  clone that deleted everything, competing on the mtime of its `.vscode/` directory, which the
  unlink moved. A missing file with NO base deletes nothing. That is also why `add-clone` and
  `remove-clone` drop a clone's base: a new clone reusing the index with no file would read as
  having deleted every bookmark, and the sync would empty the fleet. `doctor` reports a base whose
  clone is gone, and `--fix` drops it.
- **It reads the file only when the window starts, and writes its in-memory set back on every
  toggle AND on every edit that moves a bookmarked line** (its sticky-bookmarks handler saves).
  There is no file watcher; its Refresh command only redraws the tree. So a file rewritten under
  an open window comes back as the old set at the next keystroke, and against a base of the merge
  that reads as deleting everything the merge brought in — indistinguishable from deleting them
  on purpose. No signature can catch that, so the design avoids it: **every run reads every clone,
  but writes only a clone whose window it knows to be closed.**
  - `open` (with or without `-e`), `edit`, `reload` and `up` merge and write NOTHING into a
    clone. A clone that is not written gets its OWN copy as its next base, so its change is
    applied exactly once and its window's later writes are diffed against what that window holds.
    They write only `.hangar/vscode-bookmarks.json`, and print a line only when they merged
    something new.
  - `close` and `down` run it AFTER closing, and write exactly the clones whose VS Code window
    closed (or that had none, or whose VS Code was not running). `--no-editor`, a denied
    Accessibility permission or a failed close leaves that clone unwritten. A clone open in BOTH
    workspace twins is a gap: `closeAppWindow` closes the first window with the title, and the
    other stays open while the clone is written.
  - `ide vscode sync` and `doctor --fix` write every clone and print which windows to reload,
    because a person asked for it. That is the one place a window can be left stale, so the
    state records, per clone, what such a write took OUT of it: a copy bringing one of those back
    is reported **stale** and its change withheld rather than applied. Only that half is a
    signature: a copy MISSING what the merge brought in is exactly what deliberately deleting a
    just-arrived bookmark writes. A withheld clone starts clean, so a bookmark deliberately
    re-added on that line after a reload is a real create the next time.
  - None of the side-effect callers can fail because of it: a bookmarks failure is a warning, and a
    clone whose write fails is planned again as unwritten, so its base never claims a merge it does
    not hold.
- **Paths are relative to the workspace folder**, which is the clone root, so the file needs no
  `rootKeys` treatment. A bookmark is a line number, though, so on two clones with different
  branches the same bookmark can point at different text. Nothing here can fix that.

The extension's other store, used when the setting is off, is VS Code's own per-workspace
`state.vscdb` (an SQLite file under `workspaceStorage/<hash>/`, one per `*.code-workspace` copy,
so two or more per clone). It is the wrong place to sync: a live window holds it in memory and
writes it back, so it could only be written for a clone with every window closed.

The rest:

- **A copy is skipped** — neither read nor written, keeping its base — when it does not parse,
  when git tracks it (the floor every editor artifact has), or when git does not ignore it (a
  repo without `.vscode/*` in its `.gitignore` would get an untracked file).
- **The merge keeps the last merge's file order and appends what is new, and sorts each file's
  bookmarks by line**, because the extension sorts them so after every toggle. So a clone with
  nothing to gain compares byte-equal, is not written, and is not told to reload for nothing. An
  empty merge deletes every copy, as the extension would.
- **A missing file with a base means "deleted everything"**, so a `git clean -fdx` or a re-clone
  in place of one clone deletes every bookmark from the merge at the next run. Until a clone is
  next written it still holds its own copy, and `ide vscode sync -n` previews the loss. Remove such a
  clone's entry from the state file by hand first, or re-clone through `remove-clone` and
  `add-clone`, which drop it.
- **Losing the state file degrades the next sync to a union**: without a base, a missing bookmark
  is not evidence of a deletion, so a deletion pending at that moment comes back once.
- **A lock**, `.hangar/vscode-bookmarks.lock`, because `open` and `close` can run side by side; a
  busy lock skips the sync with a note, and one older than a minute is taken over.

`test/vscode-bookmarks.test.ts` holds the merge's properties.

## The workspace file carries the clone's own name and hue, and a sync rebuilds them

`clone-config.ts`'s `workspaceCloneValues` is one flat map of `key -> value for this clone`:
`window.title`, and the eight `workbench.colorCustomizations` entries that put the clone's hue on
the title bar and the activity bar. `workspaceSettings` builds the nested object from that map and
`editor/vscode.ts` tokenises the same keys, so all three read one list.

**Flat, and matched by KEY rather than by value.** `readStringValue`'s regex is anchored on the
quoted key, which finds a setting at any nesting depth -- the colour entries are
`"titleBar.activeBackground": "…"` in the text like any other. Matching by value would have to
replace every `#000000` in the file, and `ink` is `#000000` for most of the palette, so a colour
the developer put there themselves would be rewritten as some other clone's.

**Why they must be tokens and not just written.** The workspace file is SYNCED: the newest copy
wins, so a VS Code setup is one setup. A per-clone value copied verbatim would give every clone
the source clone's name and hue -- the one thing the fleet's colours exist to prevent, arriving as
a command reporting a successful sync. Rendered from the builder instead, a sync REPAIRS a file
somebody copied between clones. `test/editor-config.test.ts` asserts a round trip through another
clone comes out byte-identical to that clone's own render.

**`window.title` is settable from a workspace file at all** because it is registered with no
`scope`, which makes it window-scoped -- verified in the shipped bundle against
`window.menuBarVisibility` beside it, which carries `scope: 1` and could not be. The issue key
reaches the title through `${activeRepositoryBranchName}`, a real title variable
(`titleService.registerVariables`), because the branch carries the key: there is no transform that
would reduce a branch to just the key, and the two things that could -- an extension, or a
`post-checkout` hook rewriting a generated file -- are not worth a shorter string.

A workspace value **replaces** a personal `window.title` rather than extending it, and hangar
cannot read the personal one to preserve it. So the generated shape mirrors the default -- the
file, then the dirty marker -- with the clone and its branch in front, and `${rootName}` left out
because it is the workspace file's own name and so a second, worse spelling of the clone.

## The padded index survives a sync, and the token is what decides that

`indexLabelRe` reads the folder label backwards -- rendered label in hand, index to be found
inside it -- and returns the TOKEN as well as the regex. `{index2}` is the padded index, so a
label using it (`acme clone 0003`) rendered back through a bare `String(clone.index)` becomes
`acme clone 3`: a label silently rewritten, in every hangar whose `clones.pad` matters, by a
command reporting success. A label naming both forms takes the padded one, since one capture
group cannot tell them apart and losing the padding is the damaging direction.

The workspace file exists **once per entry in `editor.workspaceDirs`**, byte-identical, because
VS Code only offers a `*.code-workspace` from the directory you opened. `['.']` is the common case
— a repo only ever opened at its root — and this hangar's repo is opened at its root AND at its
app directory, so it declares both and every clone carries two copies. The name comes from
`editor.workspaceFileName`, rendered per clone.

**`doctor` compares both copies by CONTENT and `--fix` writes `workspaceContent()`**, like every
other generated per-clone file. Everything in the file is derived -- the folder label from
`editor.workspaceFolderLabel`, the path from the clone, the settings from `workspaceCloneValues` --
so an existence-only check meant a clone that had one kept whatever it was first given: a hangar
whose generated settings gained a key handed it to new clones and to nobody else, with the row
green. `ide vscode sync` renders the same values from the same builder, so the two cannot disagree
about what a clone's copy should say.

## VS Code is ranked above the other editors, and the code says so

`editor.kinds` accepts thirteen kinds; **one of them is verified against a live install and the
other twelve are written from documented contracts.** So the rank is in the code rather than in a
caveat:

- **`DEFAULT_EDITOR_KIND` (`app/src/editor/kinds.ts`) is the only place that names the default.**
  The zod default is `[DEFAULT_EDITOR_KIND]`, and the fallback for a config too broken to parse is
  `editorSchema.parse({})` — i.e. it reaches the same constant through the same default. Two
  literals here would be two things to keep in agreement, and the failure would be silent.
- **`editors()` builds the drivers in a loop with a per-kind catch**, not a `.map`. Several
  constructors probe the machine (`vimDriver` looks for four binaries, `jetbrainsDriver` resolves
  a launcher), and a `.map` would let one of them take the default editor down with it. `open`
  and `doctor` then isolate each driver again around `isAvailable`/`launch`, so `[zed, vscode]`
  cannot lose VS Code to Zed's launcher — listing order alone would have decided that.
- **It is called only where an editor was ASKED for**, through `editorsToOpen` in `open.ts`:
  `hangar open -e`, `hangar edit`, which is the whole editor half on its own, and the `C-b C-e`,
  `C-b C-t` and `C-b C-p` pickers in a clone's tmux window. `open` opens no editor without `-e`,
  so building the drivers unconditionally would put "this driver would not build" in front of a
  developer who wanted a terminal window and can do nothing with the warning.
- **The hangar keys extension is VS Code's alone** (`editor/keys-extension.ts`,
  `app/vscode-extension/extension.cjs`). `ide vscode sync` and `doctor --fix` install it with
  `code`; a fork's launcher installs into the fork's own extension directory, which nothing here
  has measured, so forks get none. **It is a `.vsix` written with `zip`, never a linked folder**:
  VS Code keeps the installed set in `~/.vscode/extensions/extensions.json` and a folder it does
  not list is not a supported install, while a `.vsix` is a zip holding the extension beside two
  XML files -- measured on 1.145: `code --install-extension` accepts it and
  `--list-extensions --show-versions` names it. No packaging tool, so no dependency to keep past
  the floor. **The manifest is generated from `KEY_TABLE`** and never tracked, so the VS Code
  chords cannot drift from tmux's, and `test/keys-vscode.test.ts` holds the manifest's commands
  equal to the ones the script registers. **Its version is a hash of what it ships**, so `doctor`
  calls an install stale the moment a key or the script changes, without asking VS Code. **One
  extension per machine**: the script finds its hangar by walking up from the workspace to
  `hangar.config.yaml`, so it names no path, and two hangars share it.
- **The palette reaches VS Code as one command per row, read out of the manifest.** Every
  `PALETTE_ONLY` command and every `keys.palette` entry is `hangar.palette.<name>`, titled with its
  name first, and the manifest carries the list again as `hangarPalette`, a field VS Code ignores
  -- the script registers by that list, so a new config entry needs no edit there, and
  `keys-vscode.test.ts` exempts exactly those ids from its declared-equals-registered rule. Each
  runs `hangar key palette --entry` with the selection as `--selection` JSON: VS Code knows what
  it has selected, so only tmux has to ask. A report's whole output goes to the `Hangar` output
  channel; an entry taking `{file}` is also on the Explorer's right-click menu. **The config's
  entries are part of the hashed manifest**, so a `keys.palette` change is a stale extension that
  `doctor --fix` reinstalls -- and with one extension per machine, a second hangar with other
  entries replaces these with its own. Accepted: one machine with two hangars of different
  palettes is not a case anybody has, and a per-hangar extension id would be one install per
  hangar to keep current.
- **Every VS Code command reads `Hangar: <slug> — what it does`, with the slug tmux's palette
  leads with** (`HangarKey.slug`, `VscodeOnlyKey.slug`, `PaletteCommand.name`), so a word learned in
  one finds the row in the other; `keys-vscode.test.ts` holds each key's title to its slug.
  **The rows with arguments reach VS Code too, as native prompts instead of fzf.** A row with
  `takes` is an input box (`showInputBox`): when the tool can suggest a text
  (`hangar-waypoint-save`, `key palette --entry <name> --suggest`) it arrives pre-filled and
  selected, so Enter takes it and any other key replaces it -- the same rule as tmux's prompt --
  and the typed text goes back as `--typed`. `hangar-waypoint-show` and `-diff` are a QuickPick
  over `key waypoint <mode> --list`, then `--choose <n>`, which posts a `changes` request to the
  window's own mailbox; the watcher opens it with `vscode.changes` and `git:` URIs. Rows with a
  tty-only picker (`pick-any-file`) stay out. **Unverified in a live window**: the input box and
  the diff viewer; the rest is covered by `keys-vscode.test.ts`.
- **`openFile` is optional, and only the VS Code family has it.** A picker that chose one file
  takes the first configured driver offering it; with none, the key says so rather than opening
  the file in some other window. It is the fallback for a machine without the hangar keys
  extension -- with it, a pick goes through the clone's mailbox -- and it is handed files only: a
  folder given to `code -r` replaces the window's workspace (`terminal-and-sessions.md`, the
  pickers).
- **`editorFor(kind)` builds only the kind asked for and does NOT catch.** Picking from
  `editors()` would make `hangar ide vscode sync` construct every other configured driver first
  and depend on all of them. And an editor the developer named by running
  `hangar ide <kind> sync` is not a bystander: its failure is the answer to that command.

Checked by hand, since the seed suite reaches none of this: with `zedDriver` made to throw at
construction and VS Code third of seven kinds, `doctor` kept VS Code's row green while
`hangar ide zed sync` raised — the intended asymmetry.

**The window-state file that makes `openWorkspaceFile` work is platform-specific, and lives on
the platform seam.** It is `~/Library/Application Support/<stateDir>/User/globalStorage/
storage.json` on macOS and `~/.config/<stateDir>/User/globalStorage/storage.json` on Linux — only
the config directory differs, which is exactly what `PlatformDriver.machineConfigDir` carries.
Written for macOS it does not fail elsewhere: it returns a plausible path, the read throws, the
catch reports "no opinion", and `open` opens a **second** window on a workspace that was already
open — the duplicate this whole mechanism exists to prevent, and the way two Claude Code sessions
end up in one clone. So it returns `undefined` on a platform whose location is unknown, and the
caller gets a nullable rather than a wrong path. `<stateDir>` matters just as much: every
fork has its own (`Code`, `Cursor`, `Windsurf`, `Code - Insiders`), and reading the wrong one
answers about a different application's windows.

`doctor`'s editor row names the two things that differ **between** these editors, both the
editor's doing: who works out which window already has the clone open (`focus-existing` when
Hangar must, `self-deduping` when the editor does, `a tmux window` for terminal vim, which is not
a window at all), and whether there is a setup to keep in step (`sync` / `sync, per-clone paths` /
`launch only`). It never prints `$PROJECT_DIR$` for Xcode or vim, which have no such mechanism.

## The `*.code-workspace` artifact is gated on the configured editors, and the gate is one predicate

`wantsWorkspaceFiles(hangar)` in `clone-config.ts` asks the same question the schema's
`rootPathKeys` cross-check asks — "is there a kind that CONSUMES it" — through the same
`isVscodeFork` predicate, rather than a second list that could disagree with the first.

**It gates the three callers that are not the driver**, and nothing else: `add-clone` writing the
file, `doctor` checking and repairing it, and `dev.ts`'s golden capture recording it.
`workspacePath`/`workspacePaths`/`workspaceContent` stay pure and ungated — they are called from
inside `editor/vscode.ts`, which only exists when a VS Code kind is configured, so gating the
builder would make the driver re-ask a question it has already answered and leave
`hangar ide vscode sync` unable to name the file it syncs.

Without it, a hangar configured `kinds: ['jetbrains']` got a `*.code-workspace` per clone for an
editor whose project IS the directory, `doctor` reported the file **missing** when you deleted it,
and `--fix` put it back. That was not a hypothetical: the gated golden baseline carried three
rendered workspace files for the `kinds: [zed]` fixture, so the net had pinned the bug as correct.
Removing those three files and their three manifest lines was the whole gated diff.

Two decisions inside it:

- **No row at all in `doctor`, rather than a green "not applicable" one.** The `editor` row
  already says what Hangar does per configured editor; a second row saying it does nothing is
  noise in the common case.
- **A workspace file left behind by a hangar that USED to list VS Code is left alone and
  unreported.** The tracker hook went the other way — `doctor` removes a stale one — and the
  difference is the cost, not consistency: a stale hook starts a Node process on every Bash tool
  call, while a stale workspace file is an inert gitignored file that nothing reads.

A hangar whose config will not parse gets `['vscode']` from the schema default and so keeps the
file. That is the recoverable answer: with the editors unknown, a typo in an unrelated line of
YAML must not start deleting an artifact from every clone. `test/editor-config.test.ts` asserts
the default is still a kind that wants one, because that is what the choice rests on.

## `isAvailable` has to be as wide as `launch`, and for JetBrains it was not

`open.ts` checks `driver.isAvailable()` and returns before it reaches `driver.launch(clone)`. So a
driver whose availability probe is **narrower** than its launch path has a launch path that cannot
be reached — and `editor/jetbrains.ts` had exactly that. `launch` falls back to
`openExternally(clone.path, app)` — `open -a "IntelliJ IDEA"` — with a comment saying why:
"Toolbox may not have installed a shell script, and then the application BUNDLE is the only handle
left." `isAvailable` modelled that same fallback as `existsSync('/Applications/<app>.app')`.

Toolbox does not install under `/Applications`. So the bundle fallback was unreachable through
`hangar open` in precisely its motivating case, and the answer was `IntelliJ IDEA is not
available` for an IDE that was installed and would have opened.

The fix is not more paths in the `existsSync` list — that is the same guess again. It is
`PlatformDriver.applicationExists`, the read-only twin of `openExternally`'s `app` argument,
gated by the **existing** `openApplicationByName` capability so the two answers have the same
reach by construction. On macOS it is `osascript -e 'id of app "<name>"'`, which is LaunchServices'
own lookup — the same resolution `open -a` performs, so it finds `~/Applications` too. On Linux it
is `false`, for the same reason `openApplicationByName` is: there is no lookup from a display name
to a `.desktop` entry.

**No new capability key**, deliberately: each fixture's `manifest.txt` captures the capability
record key by key (`platform-caps openExternally=true openApplicationByName=true …`), so a new
boolean would have moved both fixtures' gated manifests for a fact neither fixture is about.

**Still unverified, and the one thing a machine here cannot answer:** whether LaunchServices
resolves the literal `IntelliJ IDEA` for a Toolbox install (named *IntelliJ IDEA Ultimate*) or for
the Community edition (*IntelliJ IDEA CE*). The probe is strictly wider than the path check in
every case, so this is not a regression risk; if a product turns out to need alternate names,
`JETBRAINS_PRODUCTS` is where they go and `editor.jetbrains.launcher` is the escape hatch until
then.

## `doctor` says when its editor rows are the fallback's

With a config that will not parse, `editors()` resolves `kinds` to the schema default — so a
hangar configured `kinds: ['jetbrains']` printed a green `editor  VS Code — …` row naming an
editor its own config does not list, seven lines below the warning that the config does not
validate, with nothing connecting the two. `editor/index.ts` already warns about this shape ("VS
Code opened at it and no hint as to why"); `doctor` is where the hint belongs, because it is the
command you run when something is wrong and it was the one confirming the wrong answer.
`editorChoice.fellBack` was already returned and unused.

**A markdown file opened through the mailbox (`openHere`) goes to the left-most pane when the window
has more than one, and `markdown.showPreviewToSide` opens its rendered preview beside it.** The
preview follows the workbench colour theme: VS Code has no per-preview dark switch, so "dark" means
the user's theme is dark. Unverified in a live window.
