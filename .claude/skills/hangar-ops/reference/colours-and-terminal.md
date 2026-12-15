# The clones' colour identity

The colour is not decoration — it is how the developer tells near-identical terminal windows apart,
and an agent that does not know which clone it is in is the failure this fleet is most prone to. It
is wired the same way in every clone and none of it is in git (it cannot be:
`.claude/settings.json` is tracked and shared, so a colour set there would apply to every clone for
every developer).

What `hangar colours sync` writes, and how the hues are derived from `src/palette.ts`, is in
`hangar-internals/reference/colours.md`. This file is the part a user asks about.

## Changing a colour

**The tools, for the three commands below:** `colours_list` reports; `colours_check` is the
`--check` gate and `colours_sync_preview` the `-n` report, both pre-approved; `colours_sync` and
`colours_change` act and both ask. `colours change` has no preview because the command has no
`-n` — `colours_list` beforehand is the report.

To change what a hue LOOKS LIKE, edit `src/palette.ts` — or, for this hangar alone, set
`palette.hues` (a replacement list) or `palette.rotate` in `hangar.config.yaml` — and run
`hangar colours sync`. To give
one clone a different hue, `hangar colours change 4 red` — that is the only per-clone value in
the fleet that is not a pure function of the index, so it is remembered in
`.hangar/colour-assignments.json` (sparse: a clone that was never re-coloured is not in it,
which is why `add-clone` and `remove-clone` still need no bookkeeping). It is **not tracked, and
nothing regenerates it** — the one file in the fleet that is both. `hangar colours change` is its
only writer. A copy at the hangar root, `colour-assignments.json`, is read too (permanently), and
`hangar doctor --fix` moves it into `.hangar/`. The command
rebuilds everything that names the colour, which is the reason it exists rather than being three
manual edits: the four generated artifacts, the clone's `.claude/settings.local.json` (it selects
the theme by NAME, and a theme that no longer exists makes Claude Code fall back to the default
one — the clone then looks like every other clone) and its `CLAUDE.local.md` (which tells the
agent which colour to announce). It also deletes the theme file for the old hue, which is named
after it and would otherwise linger. Picking the hue the index formula would have given clears
the assignment instead of writing one, so going back is the same command; a hue a sibling already
has is refused unless you pass `--force`, and `hangar doctor` reports it if you do.
`hangar colours list` paints the whole palette with who holds what.

## Where the colour actually shows

The **status line** is the reliable signal: it shows the clone colour in every permission mode.
The theme's input-box border only does so in Manual mode, because `promptBorder` is mode-specific
(auto mode uses `warning`, plan mode `planMode`, accept-edits `autoAccept`) and those are
deliberately left alone — permission mode is safety information and must stay readable.

A theme change needs a Claude Code restart in that clone before it shows up.

## The terminal colour hook

The same hues colour **the terminal** whenever the shell's `PWD` is inside a clone (any
subdirectory included), via `clone-terminal.sh` at the hangar root. It is a `chpwd` hook (zsh) or a
`PROMPT_COMMAND` entry (bash), not a direnv hook, deliberately: direnv only fires on entering or
leaving a directory that has an `.envrc`, redirects that file's stdout, and has no notion of
"left the fleet entirely", so escape codes emitted from `.envrc` would be both fragile and
incomplete. direnv owns the environment; the shell owns terminal I/O. The hook resets only what
it set, so a tab coloured by hand is left alone — and so that two hangars sourced into one shell
do not undo each other.

It paints **three independent layers**, because the emulators support wildly different amounts:

| layer  | how                                    | where                                        |
| ------ | -------------------------------------- | -------------------------------------------- |
| chrome | `tmux set -w` window options, full hue | every window `hangar open` creates           |
| chrome | iTerm2's OSC 6 tab colour, at full hue | iTerm2, in a shell outside tmux              |
| chrome | the same OSC 6, sent once at creation  | the iTerm2 tab `hangar open` creates         |
| chrome | OSC 11 background, darkened to a tint  | Konsole, GNOME Terminal/VTE, xterm, kitty, … |
| chrome | nothing at all                         | Terminal.app, which ignores OSC 11           |
| title  | OSC 0 (plus OSC 30 for Konsole's tab)  | everywhere recognised                        |
| env    | `HANGAR_CLONE*` variables              | everywhere, with no terminal support at all  |

**An iTerm2 tab that `hangar open` creates has no shell outside tmux**, so the hook can never
send its tab colour: the tab prints the clone's OSC 6 itself, once, before it starts tmux. A tab
that is already open keeps what it had until it is closed and reopened — `open` on an open clone
only raises it. **The `hangar up` tab carries no clone colour**: `up` resets the iTerm2 tab before
it attaches, so a shell that once stood in a clone does not hand its hue to the hangar tab.

The **env layer is the floor** and the reason this works on terminals nobody has thought about: a
prompt or a starship config can colour itself from `HANGAR_CLONE_SGR` (a real escape sequence,
24-bit or 256-colour depending on `$COLORTERM`) with no emulator co-operation. The others are
`HANGAR_CLONE`, `_RGB`, `_HEX`, `_X256`, `_COLOUR` and `HANGAR_ID`.

The background is a **tint** (`terminal.colour.tint`, 16% by default), not the hue: a saturated
colour behind text is unreadable *when nothing chose that text*. iTerm2 escapes this because it
colours a tab, where full strength is exactly right; so does tmux's status bar, but for a
different reason -- there Hangar owns the text too, so it puts the hue behind it and a computed
ink in front. On an **unrecognised** terminal the
chrome and title layers are skipped entirely — a stray escape in someone's output is corruption,
not colour. If your terminal ignores the OSC 111 reset, set `HANGAR_TERM_BG` to your real
background and the hook restores that instead. **Terminal.app understands neither sequence**, so
a plain shell there gets the title and env layers only -- and a Hangar window there is not a plain
shell, it is a tmux client, where the chrome comes from tmux's window options like everywhere
else.

**Under tmux the hook sets five window options** rather than emitting escapes, which tmux would
swallow: `@hangar_colour` plus `window-status-style`, `window-status-current-style` and both pane
border styles. So a clone shows up in tmux's own status line and on its pane borders, and it
works for a window you made yourself with `C-b c`, not only one `hangar open` created. They are
**window**-scoped and cleared with `set -u`, so a window you `cd` out of restores what it had and
nothing leaks into a sibling. `tmux show -w` is how to see what painted a window.

## What the status bar looks like, and why it is readable

The bar is two lines. The top one is **neutral** -- a dark background with grey text -- with the
window tabs on the left and the issue key, the pull request and the clock on the right; the
current tab arrives on it as a **background block** in the clone's hue. The bottom line is the
**footer**, drawn on the pane border: the clone's index and a `▌`, then ` │ `-separated
sections: where in it the pane stands, the git state -- behind its target (`↓4`, `↓0` in sync),
unpushed (`↑2`), then `+` staged, `~` unstaged, `?` untracked -- one more `↓a ↑b` per stacked
hop, the commit gate (`◇` committing allowed, `◆B` blocked) and the branch, `●` targeting the
default branch or `◐` stacked, then `branch → target`, never shortened, on a band of the clone's
hue. The clone number is bold and the target italic; the rest is normal weight. The base is kept
fresh by a background `git fetch` at most every `forge.baseFetchTtlSeconds` (120 s).

```
 1 claude   2 shell   3 app                      ABC-1323  ✎#862 ✗ ≈  10:11
└─────────┘
 the window you are in: the hue, with an ink on it
 1 ▌ web/src │ ↓4 ↑0 ~ ? │ ◇  │ ● ABC-1323-storefront-checkout → master
└─────────────────────────────────────────────────────────────────────────┘
 the footer: the clone's hue, edge to edge
```

**The clone is named on the footer, not up top** -- `status-left` is empty. `hangar open` paints
the footer onto each window it creates, with the hue baked in, so the bar is right the instant
the window attaches, before any shell has printed a prompt; the tabs get their hue from the hook
on the first `cd`.

**The ink on the hue is chosen for you, and cannot be unreadable.** It is pure black or pure white,
whichever contrasts more by APCA -- which for any colour at all is never worse than Lc 54, so every
hue in the palette reads without anybody checking a pair by hand. A window that is *not* current
shows the hue as text instead, lifted just far enough to read on the dark bar; seventeen of the
twenty hues need no lift at all and appear at full strength.

**This is worth knowing because tmux's own default is the opposite of readable.** Its built-in
`status-style` is `bg=green,fg=black` -- a saturated colour, not a neutral one -- so a bar that has
not been given a background of its own draws every clone hue as text on green: 1.00:1 to 2.64:1
across the palette, and the `green` clone at exactly 1.00, the same colour twice. That is what the
conf's own neutrals are for, and what `hangar colours sync` puts onto a server already running.

**A running tmux server does not read a regenerated `clone-tmux.conf`** (`-f` is read once, at
server start), so `hangar colours sync` writes the bar's styles straight onto the live server and
re-paints every open session and window. Nothing restarts and no session is disturbed. That is why
a bar that looks wrong is usually fixed by `hangar colours sync` rather than by closing anything.

The windows `hangar open` creates live on Hangar's own tmux socket, `tmux -L hangar-<id>`, one
session per clone. That is where to look when a window is open but not in front, or when the
emulator was closed and the session is still running: `tmux -L hangar-<id> ls`, then
`tmux -L hangar-<id> attach -t '=<clone>:'`. The socket is private, so the tmux you run for your
own work never sees any of it -- and a bare `tmux ls` will not find these.

`hangar doctor` reports which emulator was detected and what the tmux server is doing, whether an rc
actually sources the hook, and — the trap worth knowing — **whether an rc names a file under this
hangar that no longer exists.** The idiomatic `[ -r X ] && . X` guard means a renamed artifact fails
_silently_: the colours simply stop, with nothing anywhere to say why.
