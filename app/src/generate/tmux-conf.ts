import type { Hangar } from '../hangar.ts';
import { type CloneColour, STATUS_BAR_BG, STATUS_BAR_DIM, STATUS_BAR_FG } from '../palette.ts';
import { type HangarKey, KEY_TABLE, RETIRED_KEYS } from '../keys.ts';
import { type Artifact, artifactHeader } from './index.ts';
import { tmuxShellWord } from '../shell-quote.ts';

/**
 * `clone-tmux.conf` -- the config this hangar's OWN tmux server starts under.
 *
 * Every window `hangar open` creates is a tmux window on a private socket, `tmux -L hangar-<id>`
 * (see `src/tmux.ts`). A private socket is what makes this file safe to be opinionated in: no
 * session of the developer's own lives on that server, so prefix keys, status-line format and
 * server-scope options are this hangar's to set. Two hangars are two sockets and two of these.
 *
 * ## Why a file and not a run of `set` commands
 *
 * Two of the four settings Claude Code documents are SERVER options (`extended-keys`,
 * `terminal-features`), and a server option is the one thing a tool may not write onto a server
 * it does not own. Hangar owns this one, so it can -- and `-f` is the way that cannot be missed:
 * every route into the server goes through `tmuxArgv`, which carries `-f` on the one subcommand
 * that may start it.
 *
 * The file also buys `hangar colours sync --check`, `-n` and the written/unchanged/would-change
 * reporting for free, because it is an `Artifact` like the two shell helpers beside it.
 *
 * ## A missing `-f` file is SILENTLY IGNORED, which is why `open` checks
 *
 * Measured against tmux 3.7c: `tmux -L probe -f /nonexistent new-session -d -s x` exits 0,
 * prints nothing, and creates the session -- unconfigured. So nothing downstream can notice a
 * conf that was never generated; `hangar open` verifies the file exists before it starts a
 * server, and `hangar doctor` compares it with this builder byte for byte.
 *
 * ## It is read ONCE, when the server starts
 *
 * Editing this file -- or regenerating it -- reaches no running server. That is a property of
 * tmux and not of this code, so `doctor` reads the live server's options back and says when they
 * disagree with the table below rather than leaving the developer to wonder.
 *
 * ## Nothing per-clone belongs in here -- but the BAR's own colours do
 *
 * No clone hue appears in this file. The hue is a SESSION option set when `open` creates a
 * clone's session, and the window options are the generated shell hook's; a hue here would be
 * per-clone data in a file the whole hangar shares, so whichever clone was opened last would
 * colour every other clone's bar. `test/tmux-conf.test.ts` asserts that none of them is here.
 *
 * The bar's own background and text are a different thing and belong here, because they are
 * hangar-level and because nothing else can set them. Without a `status-style` tmux uses its
 * built-in `bg=green,fg=black` -- and that is not a neutral default but a saturated one, so
 * every clone hue was being drawn as text on green. Measured across the palette: 1.00:1 to
 * 2.64:1, failing even the 3.0 that large text wants, with the `green` clone at exactly 1.00 --
 * the same colour twice, and invisible. `src/palette.ts` owns those three neutrals, because
 * `barText` is derived by measuring AGAINST the background and two files holding different
 * ideas of it would be wrong with nothing to report it.
 */

/** How to read one setting back off a live server, and how to compare what comes out. */
export type TmuxSetting = {
  /** The flags `set-option` gets in the conf. */
  readonly set: string;
  /** The flags `show-options` gets when `doctor` reads it back. */
  readonly show: string;
  readonly name: string;
  readonly value: string;
  /**
   * `contains` for a setting written with `-a` (append): the live value is a SUPERSET of what
   * was appended, so an equality check would go red on a correctly configured server.
   */
  readonly match: 'exact' | 'contains';
  readonly why: string;
};

/**
 * The four settings Claude Code documents for running inside tmux, plus one more value of the
 * fourth's `terminal-features`: `hyperlinks`, without which tmux drops the OSC 8 links a pane
 * prints -- `hangar list`'s ticket and pull request -- before they reach the terminal outside.
 *
 * One table, two consumers -- rendered into the conf here, and read back off the live server by
 * `doctor`. Two copies of a four-entry table that must agree is the drift this repo keeps
 * finding, and the symptom would be a `doctor` that passes on a server missing a setting.
 *
 * `allow-passthrough` is a PANE option and `-g` is still right: tmux infers the scope from the
 * option name, and `-g` on a pane option sets the global WINDOW option every pane inherits.
 * That is what Claude Code's own documentation says to write.
 */
export const TMUX_SETTINGS: readonly TmuxSetting[] = [
  {
    set: '-s',
    show: '-sv',
    name: 'extended-keys',
    value: 'on',
    match: 'exact',
    why: 'Shift+Enter inserts a newline in Claude Code instead of submitting',
  },
  {
    set: '-as',
    show: '-sv',
    name: 'terminal-features',
    value: 'xterm*:extkeys',
    match: 'contains',
    why: 'advertises extended keys to the terminal outside -- the other half of Shift+Enter',
  },
  {
    set: '-as',
    show: '-sv',
    name: 'terminal-features',
    value: 'xterm*:hyperlinks',
    match: 'contains',
    why: "passes OSC 8 links through to the terminal outside -- `hangar list`'s ticket and PR",
  },
  {
    set: '-g',
    show: '-gv',
    name: 'allow-passthrough',
    value: 'on',
    match: 'exact',
    why: "lets Claude Code's notifications through tmux to the terminal outside",
  },
  {
    set: '-g',
    show: '-gv',
    name: 'mouse',
    value: 'on',
    match: 'exact',
    why: "mouse-wheel scrolling in Claude Code's fullscreen rendering",
  },
];

/** One variable every pane on a hangar server starts with. */
export type TmuxEnvironment = {
  readonly name: string;
  readonly value: string;
  readonly why: string;
};

/**
 * What Claude Code needs in its ENVIRONMENT inside tmux, as `TMUX_SETTINGS` is what it needs in
 * tmux's options -- and with the same two consumers plus a third: the conf, `doctor`, and
 * `tmuxServer`, which writes it onto a server that is already running.
 *
 * `CLAUDE_CODE_TMUX_TRUECOLOR`: with `$TMUX` set, Claude Code drops its colour level from 24-bit
 * to 256 unless this is set -- read out of the 2.1.318 binary, where the rule is
 * `if (TMUX && level > 2) level = 2`, and it is not documented. Every hue in a clone's theme was
 * then rounded to the nearest xterm-256 colour (magenta `#ff00cc` drawn as index 163), right
 * beside the tmux footer and the shell prompt, which draw the exact hue. Safe on any outer
 * terminal: tmux itself rounds 24-bit down for a client without the `RGB` feature.
 *
 * In the conf because tmux reads `-f` before `new-session` spawns window 1 -- measured, a
 * `printenv` in the first window sees it -- and that window is the one running Claude Code.
 */
export const CLAUDE_CODE_ENVIRONMENT: readonly TmuxEnvironment[] = [
  {
    name: 'CLAUDE_CODE_TMUX_TRUECOLOR',
    value: '1',
    why: "keeps Claude Code's theme in 24-bit colour; inside tmux it rounds to 256 otherwise",
  },
];

/**
 * Single-quote a value that needs it, and leave a bare word bare.
 *
 * Load-bearing rather than cosmetic: an unquoted `#` starts a tmux comment, so a status format
 * or a hex colour written bare would silently truncate the line it is on.
 */
export const quoteTmuxValue = (value: string): string =>
  /^[A-Za-z0-9_.:-]+$/.test(value) ? value : `'${value}'`;

/**
 * `set -s extended-keys on   # why`, aligned so the reasons form a column.
 *
 * Exported because there are two servers, not one: `generate/claude-tmux-conf.ts` renders the
 * same block for the hangar-root session server. Both run Claude Code, so both need all four --
 * and the alternative is a second copy of a table this file spends a paragraph explaining why
 * there must only be one of.
 */
export const claudeCodeSettingLines = (): string[] => {
  const rows = [
    ...TMUX_SETTINGS.map((s) => ({
      lhs: `set ${s.set.padEnd(3)} ${s.name} ${quoteTmuxValue(s.value)}`,
      why: s.why,
    })),
    ...CLAUDE_CODE_ENVIRONMENT.map((e) => ({
      lhs: `set-environment -g ${e.name} ${quoteTmuxValue(e.value)}`,
      why: e.why,
    })),
  ];
  const width = Math.max(...rows.map((r) => r.lhs.length));
  return rows.map((r) => `${r.lhs.padEnd(width)}   # ${r.why}`);
};

/**
 * A global session option: renderable into the conf, and writable onto a live server.
 *
 * Shared with `generate/claude-tmux-conf.ts`, which renders the same shape for the other server.
 */
export type BarOption = { readonly name: string; readonly value: string };

/** The two clickable regions, and the `hangar-` prefix that keeps them ours. See `barOptions`. */
const TICKET_RANGE = 'hangar-ticket';
const PR_RANGE = 'hangar-pr';

/**
 * How often tmux re-runs the three `#()` jobs below.
 *
 * tmux's own default is 15. Ten is chosen against what the line REPORTS rather than against
 * cost: a branch changes under a developer who is watching, and half a minute of a bar naming
 * the branch they just left is the kind of wrong that gets believed. Three `sh` forks per
 * attached client per interval, each one shell plus git at 0.02-0.04s measured -- which is also
 * why the refresh calls a generated script and never `hangar` itself, at 0.24-0.28s.
 */
const STATUS_INTERVAL = 10;

/**
 * The status bar, the branch line under it and the window title, as data.
 *
 * **Every entry is a global SESSION or WINDOW option, deliberately**, and that is what makes the
 * live-apply pass in `TmuxServer.restyle` possible: `-f` is read once when the server starts, so
 * an option that lived only in this file would reach nobody who is working right now -- and
 * `doctor --fix` refuses `kill-server`, because that ends every live agent in the fleet. A SERVER
 * option in here would be a setting `colours sync` could write into the conf and never onto a
 * running server, with nothing to say which had happened.
 *
 * One table, two consumers, and it has to stay one: a list of globals written out in `restyle`
 * beside the formats written out here would be two half-copies of the same thing, which is the
 * drift this repo keeps finding. The symptom is a bar that is right on a fresh server and a
 * version behind on the one somebody is working in.
 *
 * `pane-border-format` IS here, and only as the neutral fallback: a clone's own session gets
 * the hue baked in by `paintSession`, and a global carrying one clone's colour would paint every
 * bar on the socket with it.
 *
 * ## What the `#()` jobs are, and why the clone comes from the session tag
 *
 * `#{@hangar_clone}` is expanded into the command TEXT, not read by the script from a pane's
 * working directory. Two reasons, and the second is a correctness bug rather than a preference:
 *
 * - Identity is the session, which is this module's oldest rule. A pane that has been `cd`d out
 *   of the clone is still that clone's pane, and `#{pane_current_path}` would have it report
 *   nothing -- or, standing in a sibling clone, report the sibling's branch.
 * - **A tmux job is keyed on the EXPANDED command**, so two sessions whose formats expand to the
 *   same shell command share one job and one answer. Measured on 3.7c: with the clone name in
 *   the text, `clone_01` and `clone_02` rendered their own branches at the same moment on one
 *   server. Without something session-specific in there, every bar in the fleet would show
 *   whichever clone's job ran first.
 *
 * The border's job runs at the same cadence as the status line's -- measured on 3.7c, 19
 * expansions of each over 25 seconds with one attached client -- which is what makes a git-state
 * glyph down there worth drawing rather than a fact that goes stale until the next resize.
 */
export const barOptions = (hangar: Hangar): readonly BarOption[] => {
  const job = statusJob(hangar);
  return [
    { name: 'status', value: 'on' },
    { name: 'status-position', value: 'top' },
    { name: 'status-style', value: `bg=${STATUS_BAR_BG},fg=${STATUS_BAR_FG}` },
    { name: 'status-right-style', value: `fg=${STATUS_BAR_DIM}` },
    { name: 'window-status-style', value: `fg=${STATUS_BAR_DIM}` },
    { name: 'window-status-current-style', value: `fg=${STATUS_BAR_FG},bold` },
    /*
     * Empty, and a length of nothing, so the whole width goes to the tabs and the right side.
     *
     * The clone's name is on the FOOTER now, in its own hue, where there is room for the path
     * and the git state beside it. A badge here as well would be the third place one window
     * says which clone it is -- after the footer and `set-titles-string` -- and the two facts
     * this bar has no other home for, the issue key and the pull request, are the ones that
     * were being squeezed. It is written globally rather than left unset because tmux's own
     * default is `[#S] `, which would put the raw session name back.
     */
    { name: 'status-left', value: '' },
    { name: 'status-left-length', value: '0' },
    { name: 'status-interval', value: String(STATUS_INTERVAL) },
    /*
     * The ticket and the pull request, each in its own clickable range, then the prefix
     * indicator and the clock.
     *
     * The ranges are what makes them clickable AT ALL: tmux 3.7c has no hyperlink style, and a
     * literal OSC 8 sequence in a status format is drawn as visible garbage with the ESC
     * stripped (measured, and `capture-pane -H` finds no hyperlink) -- so `range=user` plus a
     * mouse binding is the mechanism rather than a fallback. They are also status-line-only:
     * `#[range=…]` in `pane-border-format` is accepted and silently does nothing, which is why
     * the two short clickable facts are up here and the long branch is on the border.
     *
     * Each job prints its own surrounding space, or nothing at all -- so a clone with no ticket
     * key gets a shorter bar rather than a gap, and an empty range is unclickable because there
     * is nothing of it to click.
     */
    {
      name: 'status-right',
      value:
        `#[range=user|${TICKET_RANGE}]${job('ticket')}#[norange]` +
        `#[range=user|${PR_RANGE}]${job('pr')}#[norange]` +
        `#{?client_prefix,^B ,}%H:%M`,
    },
    /*
     * A MAXIMUM, not a width, so headroom is free. The widest right side this can render is a
     * twelve-character key, a five-digit pull request and its three state glyphs:
     * ` ABCDEF-12345  ✎#12345 ✗ ≈ ^B 12:34` -- 36 columns.
     *
     * The headroom also covers a question nothing on a running server can answer. The value is
     * far more characters of `#[range=…]`, `#(…)` and `#[fg=…]` markup than it is text, and
     * whether tmux measures the expanded string or only the cells it paints decides whether the
     * facts fit -- the option holds the format, not the render, so `show-options` cannot be
     * asked. Set past both readings rather than betting on one.
     *
     * **Truncation here is silent and takes the RIGHT side first**, which is the clock and then
     * the pull request -- so a value that is merely tight does not look wrong, it looks like a
     * bar that has quietly stopped mentioning things.
     */
    { name: 'status-right-length', value: '64' },
    { name: 'window-status-format', value: ' #I #W ' },
    { name: 'window-status-current-format', value: ' #I #W ' },
    { name: 'pane-border-status', value: 'bottom' },
    /*
     * The neutral footer, for a session on this socket that names no clone. A clone's own
     * session gets the hue version from `paintSession`; see `paneBorderFormat`.
     */
    { name: 'pane-border-format', value: paneBorderFormat(hangar) },
    /*
     * The clone in the TERMINAL WINDOW title, which is how a developer with one tab per clone
     * tells them apart at the level the emulator draws. A window name is the role alone, so this
     * and the footer are the two places the clone is named.
     *
     * `@hangar_clone_label` and not `@hangar_clone`: the title is drawn in a width the emulator
     * decides and then truncates from the right, and the directory prefix is the same on every
     * tab in the fleet, so it spends characters on nothing. `paintSession` writes both.
     *
     * In the table rather than hand-written into the conf below because both are ordinary global
     * session options -- so `colours sync` can put a title change onto a server that is already
     * running, which is the whole reason this table exists.
     */
    { name: 'set-titles', value: 'on' },
    { name: 'set-titles-string', value: '#{@hangar_clone_label} - #{window_name}' },
  ];
};

/**
 * The footer: the clone, where in it this pane is standing, its git state and its branch.
 *
 * Written at SESSION scope by `paintSession` with the clone's hue, and globally by `barOptions`
 * without one. The hue has to be baked in rather than read from `@hangar_colour` inside the
 * `#[…]` spec, which is the same call `claude-tmux-conf.ts`'s window format makes and for
 * the same reason: a user option expands inside a format perfectly well, and inside a style
 * specification it is not known to.
 *
 * Three things about the format are constraints rather than choices:
 *
 * - **Not a second status line.** `status-position` is one option for the whole status block, so
 *   `status 2` puts both lines at the top and a header-plus-footer is unreachable. The pane
 *   border is the only bottom line tmux has, and it renders with a single pane -- measured.
 * - **`#{?pane_active,…,}`** because a split window draws one border line per pane, and the
 *   extra copies would each carry the same answer. The others keep a plain border.
 * - **The comma is escaped as `#,`.** `#{?…}` splits its arms on the first comma it sees, so a
 *   bare two-part style like `bg=x,fg=y` cuts the format in half and leaves the rest as text.
 *
 * The pane's path is passed IN, from `#{pane_current_path}`, rather than looked up: tmux already
 * knows it, and a pane that has wandered out of the clone is then something the footer can say
 * rather than something it gets wrong. It is also the only `#{…}` in the command besides the
 * clone, which matters -- a job is keyed on its expanded command, so `#{pane_width}` in here
 * would spawn a fresh shell per column while a pane is being dragged.
 */
export const paneBorderFormat = (hangar: Hangar, colour?: CloneColour): string => {
  const job = statusJob(hangar)('footer', 'pane_current_path');
  /*
   * `bold` on the hue version, and it is legibility rather than emphasis: `colour.ink` is pure
   * black on most of the palette, and pure black at normal weight on a saturated hue is thinner
   * on screen than its contrast ratio suggests. The neutral fallback stays unbold -- grey text on
   * the terminal's own background has the opposite problem.
   */
  const style =
    colour === undefined
      ? `#[fg=${STATUS_BAR_FG}]`
      : `#[bg=${colour.main}#,fg=${colour.ink}#,bold]`;
  return `#{?pane_active,${style}${job}#[default],}`;
};

/**
 * `#(clone-tmux-status.sh <field> <clone> …)`, the one place the job's shape is written.
 *
 * **Every expansion goes through tmux's `q:` modifier, never bare inside quotes.** tmux
 * substitutes `#{…}` into the job's text BEFORE handing it to `sh -c`, escaping nothing, so a
 * `"#{pane_current_path}"` in a pane `cd`'d into a directory named `$(…)` runs that command on
 * every redraw, in every attached client -- measured on 3.8, together with `q:` passing the same
 * path through as one inert argument. `q:` escapes for sh(1) itself, which is also why there are
 * no quotes around it: they would be quoting an already-quoted word. And still no single quote
 * anywhere in here: the whole value is single-quoted on its way into the conf.
 *
 * So the rest arguments name FORMAT VARIABLES (`pane_current_path`), not finished `#{…}` text.
 */
const statusJob =
  (hangar: Hangar) =>
  (field: string, ...variables: readonly string[]): string =>
    `#(${tmuxShellWord(hangar.paths.tmuxStatusScript)} ${field} #{q:@hangar_clone}${variables
      .map((v) => ` #{q:${v}}`)
      .join('')})`;

/**
 * `bin/hangar --hangar <root>`: how every binding here starts the CLI.
 *
 * **`--hangar`, because the command runs wherever the PANE is.** The CLI finds its hangar by
 * walking up from the working directory, and a key or a click runs in the directory of the pane
 * it was pressed over -- measured on 3.8, a popup over a pane in a scratch directory got "no
 * hangar.config.yaml here or in any parent directory". A pane `cd`'d into another hangar would be
 * worse: the walk would find THAT one. The flag outranks the walk, so the key acts on the hangar
 * whose conf bound it, from any pane.
 */
export const boundHangar = (hangar: Hangar): string =>
  `${tmuxShellWord(hangar.paths.bin)} --hangar ${tmuxShellWord(hangar.root)}`;

/**
 * `bind-key -T root MouseDown1Status …` -- one binding, as argv, for the conf and for `restyle`.
 *
 * A key binding is not an option, so it is the one part of the bar the live-apply pass has to
 * issue as a command rather than write as a value. It is listed beside the table for that reason
 * instead of hiding in it.
 *
 * **The fall-through is the whole shape of it**, and it is NOT tmux's default restated. The
 * condition tests for OUR ranges by their `hangar-` prefix; `#{m:…}` is a glob match and
 * `#{s/hangar-//:…}` strips it, so the range name IS the argument and there is no table mapping
 * one to the other. A click anywhere else on the bar has to go on switching windows, which is
 * what a bare rebinding would take away from every window in the fleet in order to add a link.
 *
 * **`select-window -t =`, and tmux's own default for this key cannot do that job.** 3.7c binds
 * `switch-client -t =`, which reads like click-a-tab-to-switch and is not -- from tmux's manual:
 * "As a special case, -t may refer to a pane (a target that contains ':', '.' or '%'), to change
 * session, window and pane". `=` contains none of the three, so the command changes the SESSION
 * and selects no window at all: clicking a tab in the session you are already in switches you to
 * the session you are already in, and nothing moves. It is invisible on a socket holding one
 * session per clone, which is every hangar -- the default is only ever useful for clicking into
 * a session you are not in, and this bar never shows one. So the fall-through names the command
 * that selects a window rather than inheriting a default that does not.
 *
 * It calls `hangar` and not the generated script, which is the one place in this feature that
 * can afford to: a click is a human action once in a while, so a quarter of a second of Node
 * startup is free, and the URLs come from `issueUrl`/`prSearchUrl` in TypeScript rather than
 * being re-derived in shell. `bin/hangar` by ABSOLUTE path -- the shell tmux runs here inherits
 * the SERVER's environment, which is whatever started the server and need not have direnv's PATH.
 * That environment is also why `TmuxServer.ensureNodeOnPath` exists: an absolute path reaches
 * `bin/hangar`, and `bin/hangar` still has to find `node`.
 *
 * **`if-shell -b`, and not `run-shell`**, for the reason `keyBinding` below spells out and
 * this binding learned the hard way: run-shell puts a command's stdout in view mode, so every
 * click threw `hangar browse`'s own two lines of output over whatever the developer was looking
 * at -- Claude Code, a dev server -- and a failure arrived the same way. Both streams are
 * redirected and the answer is one `display-message` line on the bar either way. The nesting
 * round-trips: tmux parses `\"` inside a double-quoted argument, so the whole branch survives
 * `quoteTmuxValue`'s single quotes, verified by loading the rendered line from a conf and reading
 * the binding back off the server.
 */
export const statusClickBinding = (hangar: Hangar): readonly string[] => {
  const what = '#{s/hangar-//:mouse_status_range}';
  const browse = [
    'if-shell',
    '-b',
    `"${boundHangar(hangar)} browse ${what} #{@hangar_clone} >/dev/null 2>&1"`,
    `"display-message \\"opened ${what} for #{@hangar_clone}\\""`,
    `"display-message \\"hangar browse ${what} failed for #{@hangar_clone} -- run it in a shell to see why\\""`,
  ].join(' ');
  return [
    'bind-key',
    '-T',
    'root',
    'MouseDown1Status',
    'if-shell',
    '-F',
    '#{m:hangar-*,#{mouse_status_range}}',
    browse,
    'select-window -t =',
  ];
};

/**
 * `bind-key -T prefix <key>` for one row of `KEY_TABLE`.
 *
 * **`report` is `if-shell -b`, and not `run-shell -b`.** From tmux's own documentation for
 * `run-shell`: "If -C is not given, any output to stdout is displayed in view mode (in the pane
 * specified by -t or the current pane)". `hangar edit` reports what it opened, so `run-shell` would
 * throw whatever the developer is looking at -- Claude Code, a dev server -- into a scratch view
 * on every press. `if-shell` branches on the EXIT STATUS instead, both streams are redirected for
 * the same reason, and the answer is one `display-message` line on the status bar either way. A
 * `hangar key` action puts its own line on the bar, so its success branch is empty -- accepted by
 * 3.8 -- and only a command that could not run at all reaches the failure branch.
 *
 * **`popup` is `run-shell -C 'display-popup …'`, because a popup expands no formats.** Measured on
 * 3.8: `display-popup`'s command, its `-e` values and the same line bound to a key all arrive
 * with `#{@hangar_clone}` unexpanded. `run-shell -C` expands the line and then runs it as a tmux
 * command, so the popup is handed the clone's name. `-E` closes the popup whenever the command
 * exits; a failure stays on screen because the action itself waits for a key (`holdOnFailure`),
 * not because of `-EE`, whose failed popup Escape and C-c were seen not to dismiss on 3.8.
 *
 * A session with no `@hangar_clone` -- one made by hand on this socket -- expands to an empty
 * argument and the command fails, which is the whole degradation; there is no second `if-shell`
 * testing for the option first.
 *
 * `bin/hangar` by ABSOLUTE path, for the same reason as the click: the shell tmux runs here
 * inherits the SERVER's environment, which need not have direnv's PATH.
 */
export const keyBinding = (hangar: Hangar, entry: HangarKey): readonly string[] => {
  const command = [boundHangar(hangar), ...entry.argv].join(' ');
  if (entry.run === 'popup') {
    return [
      'bind-key',
      '-T',
      'prefix',
      entry.key,
      'run-shell',
      '-C',
      `display-popup -E -w 80% -h 70% -T " hangar " "${command} #{@hangar_clone}"`,
    ];
  }
  const fail =
    entry.fail ??
    `hangar ${entry.argv.join(' ')} failed for #{@hangar_clone} -- run it in a shell to see why`;
  return [
    'bind-key',
    '-T',
    'prefix',
    entry.key,
    'if-shell',
    '-b',
    `${command} "#{@hangar_clone}" >/dev/null 2>&1`,
    entry.ok === undefined ? '' : `display-message "${entry.ok}"`,
    `display-message "${fail}"`,
  ];
};

/**
 * Every key this conf binds, in one list -- the shape `barOptions` has, and for the same reason.
 *
 * A binding is a command rather than an option, so it is the part of the layer `restyle` has to
 * ISSUE rather than `set`. Both consumers read this list, which is what keeps a new key from
 * reaching servers that start later and no others.
 */
export const keyBindings = (hangar: Hangar): readonly (readonly string[])[] => [
  statusClickBinding(hangar),
  ...KEY_TABLE.map((entry) => keyBinding(hangar, entry)),
];

/** `unbind-key` for each of `RETIRED_KEYS`, issued by `restyle` and never written to the conf. */
export const retiredKeyUnbindings = (): readonly (readonly string[])[] =>
  RETIRED_KEYS.map((key) => ['unbind-key', '-T', 'prefix', key]);

/**
 * One `bind-key` argv as a line of conf, quoting each word the way `set` values are quoted.
 *
 * The binding is argv rather than a string because `restyle` hands it straight to tmux, where
 * quoting would be part of the argument. Rendering is therefore the derived form, not the
 * source -- the other direction would need the conf line parsed back apart.
 */
const renderBinding = (argv: readonly string[]): string => argv.map(quoteTmuxValue).join(' ');

export const tmuxConfArtifact = (hangar: Hangar): Artifact => {
  const socket = `hangar-${hangar.id}`;
  return {
    path: hangar.paths.tmuxConf,
    mode: 0o644,
    what: `tmux config for this hangar's own server (tmux -L ${socket})`,
    content: `${[
      artifactHeader(hangar, `tmux config for this hangar's own server: tmux -L ${socket}`, [
        'Read ONCE, when that server starts -- regenerating it reaches nothing already',
        'running, and `hangar doctor` reads the live options back and says so.',
      ]),
      '',
      '# ---- Claude Code inside tmux ------------------------------------------------------',
      '# The reason this hangar runs its own server: two of these are SERVER options, and a',
      '# server option must never be written onto a server somebody else owns.',
      ...claudeCodeSettingLines(),
      '',
      '# ---- whose sessions these are -----------------------------------------------------',
      '# A global session option, so every session on this socket inherits it and there is',
      '# exactly one writer. `open` sets @hangar_clone per session; a session carrying this id',
      '# and no @hangar_clone was made by hand on this socket rather than by hangar.',
      `set -g @hangar_id ${hangar.id}`,
      '',
      '# ---- windows are numbered like the clones -----------------------------------------',
      'set -g  base-index 1',
      'set -gw pane-base-index 1',
      'set -g  renumber-windows on',
      '',
      '# ---- the status line, the footer under it, and the window title -------------------',
      '# The bar names its own background, and carries no hue. Both halves matter -- see the',
      '# header: without a `status-style` tmux draws every clone hue on its own saturated',
      '# green, and a hue in here would paint every clone with whichever was opened last.',
      '#',
      '# So the neutrals are the FLOOR, and a clone lands on top of them: `hangar open` gives',
      "# the session a `pane-border-format` in the clone's hue with an ink chosen for it, and",
      '# the shell hook gives the current window and its borders the same treatment. Both fall',
      '# back to exactly these values, which is what `set -uw` on the way out restores.',
      '#',
      '# The last two are the clone in the TERMINAL WINDOW title, for a window in the dock with',
      '# no bar to read -- shortened to the index, because the emulator decides that width and',
      '# truncates from the right.',
      '#',
      '# Every line below is a global session or window option, which is what lets',
      '# `hangar colours sync` write the same table onto a server that is already running --',
      '# this file reaches only servers that start after it is written.',
      ...barOptions(hangar).map((o) => `set -g ${o.name} ${quoteTmuxValue(o.value)}`),
      '',
      '# ---- the keys ----------------------------------------------------------------------',
      '# A click on the ticket or the pull request opens it; a click anywhere else on the bar',
      '# switches to that window -- which tmux does NOT do by default, since its own binding for',
      '# this key changes the session and selects no window. See `statusClickBinding`.',
      '# The prefix keys are `KEY_TABLE` in src/keys.ts, and `C-b C-k` shows them.',
      ...keyBindings(hangar).map(renderBinding),
      '',
      '# ---- the rest ---------------------------------------------------------------------',
      "set -g default-terminal 'tmux-256color'",
      'set -g escape-time 10',
      'set -g history-limit 50000',
      'set -g focus-events on',
    ].join('\n')}\n`,
  };
};
