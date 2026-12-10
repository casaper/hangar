import { join } from 'node:path';

import type { Hangar } from '../hangar.ts';
import { MODE_COLOUR, STATUS_BAR_BG, STATUS_BAR_DIM, STATUS_BAR_FG } from '../palette.ts';
import { shellQuote } from '../shell-quote.ts';
import { claudeSocketName } from '../tmux.ts';
import { type Artifact, artifactHeader } from './index.ts';
import {
  type BarOption,
  boundHangar,
  claudeCodeSettingLines,
  quoteTmuxValue,
} from './tmux-conf.ts';

/**
 * `.hangar/claude-tmux.conf` -- the config the hangar-ROOT session server starts under.
 *
 * `hangar up` starts the hangar's one tmux session: Claude Code in the hangar mode in window 1, a
 * plain shell in window 2, and `C-b C` opens another Claude window whenever one is wanted. That
 * is a second server on its own socket (`claudeSocketName`), and `src/tmux.ts` says why -- every
 * session on the clone socket is expected to name a clone.
 *
 * ## Why this one is not written by `colours sync`
 *
 * `clone-tmux.conf` is, and `doctor` byte-compares it, because nothing else would notice it
 * going stale. This file is rewritten by `hangar up` immediately before it starts the
 * server, and `hangar up` is the only thing that reads it -- so stale is not a state it can
 * reach, there is nothing for `doctor` to check, and it needs no `.gitignore` entry because
 * `.hangar/` already has one.
 *
 * ## The bar options are a TABLE, because two consumers write them
 *
 * `-f` is read once, when the server starts. Everything in `BAR_OPTIONS` is a global SESSION
 * option rather than a server option, so the command also writes the same list onto a server
 * that is already running -- the same split `clone-tmux.conf` and `TmuxServer.restyle` live on,
 * and the reason `kill-server` is not needed to change how the bar looks. One table, two
 * consumers; two copies of it would drift and the symptom would be a bar that looks right on a
 * fresh server and wrong on yesterday's.
 *
 * ## The header is one line, and the width budget is the reason it is shaped this way
 *
 * tmux reserves `status-left-length` and `status-right-length` first and gives the window list
 * whatever remains. So `status-left` is empty with a length of 0: the whole width goes to the
 * tabs. `status` is `on` (one line) and not `2`; tmux truncates a status line rather than
 * wrapping it, so the requirement that it never becomes two lines is a property of that one
 * setting.
 *
 * The current tab is painted with the mode's hue when it is a Claude window -- one tagged
 * `@hangar_mode` -- and neutral when it is the shell, which runs no mode. One conditional
 * format rather than one per window, so a window `C-b C` opens needs only its tag.
 */

/**
 * The status bar, as data.
 *
 * Every entry is a global SESSION option -- checked deliberately, because that is what makes the
 * live-apply pass possible. A server option in here would be a setting `hangar up` could
 * write into the conf and never onto a running server, with nothing to say which had happened.
 */
export const BAR_OPTIONS: readonly BarOption[] = [
  { name: 'status', value: 'on' },
  { name: 'status-position', value: 'top' },
  { name: 'status-style', value: `bg=${STATUS_BAR_BG},fg=${STATUS_BAR_FG}` },
  // Empty, with a length of 0, so the tab list gets the entire width. See the header.
  { name: 'status-left', value: '' },
  { name: 'status-left-length', value: '0' },
  // Zero-width until C-b is pressed, and 3 is what the widest tab row leaves room for at 39
  // columns. The prefix indicator is the one thing worth spending the right-hand side on.
  { name: 'status-right', value: '#{?client_prefix,^B ,}' },
  { name: 'status-right-length', value: '3' },
  { name: 'window-status-style', value: `fg=${STATUS_BAR_DIM}` },
  { name: 'window-status-format', value: ' #W ' },
  // A Claude window on the mode's hue, anything else neutral. No comma inside either branch:
  // `#{?…}` splits on them, so each style attribute is a `#[…]` of its own.
  {
    name: 'window-status-current-format',
    value:
      `#{?#{@hangar_mode},` +
      `#[bg=${MODE_COLOUR.main}]#[fg=${MODE_COLOUR.ink}]#[bold] #W #[default],` +
      ` #[fg=${STATUS_BAR_FG}]#[bold]#W#[default] }`,
  },
];

/**
 * `bind-key -T root MouseDown1Status select-window -t =` -- click a tab, go to that window.
 *
 * The one key this conf binds, and it exists because tmux's own default for it does not do what
 * its name suggests. 3.7c binds `switch-client -t =`, and from tmux's manual: "As a special case,
 * -t may refer to a pane (a target that contains ':', '.' or '%'), to change session, window and
 * pane". `=` contains none of the three, so the default changes the SESSION and selects no window
 * -- and this socket holds exactly one session, so clicking a tab switched to the session it was
 * already in and nothing moved. `select-window -t =` is the command that selects the window under
 * the mouse.
 *
 * A bare binding rather than `clone-tmux.conf`'s `if-shell`: that one falls through to this same
 * command because it has `range=user` regions of its own to test for first, and this bar has none.
 *
 * A LIST, because `hangar up` writes `BAR_OPTIONS` onto a server that is already running, and a
 * binding is a command rather than an option, so there is nothing for `set` to carry it. One
 * source read by the conf and by that pass, exactly as `keyBindings` and `TmuxServer.restyle` are
 * on the other socket -- a key that reaches only servers started later is a key that works for
 * whoever last restarted.
 */
export const keyBindings = (hangar: Hangar): readonly (readonly string[])[] => [
  ['bind-key', '-T', 'root', 'MouseDown1Status', 'select-window -t ='],
  ['bind-key', '-T', 'prefix', 'C', newClaudeWindow(hangar)],
  rootPopup(hangar, 'P', 'root-palette'),
  rootPopup(hangar, 'C-e', 'root-edit'),
];

/**
 * `C-b P` and `C-b C-e` in the hangar session: the root's own palette and VS Code picker, in a
 * popup. The same `run-shell -C 'display-popup …'` shape as a clone's popup key (`keyBinding` in
 * `tmux-conf.ts`), so `boundHangar`'s doubled `#` is expanded back exactly as it is there; the
 * command names the hangar with `--hangar`, because a popup runs in the pane's directory.
 */
const rootPopup = (hangar: Hangar, key: string, action: string): readonly string[] => [
  'bind-key',
  '-T',
  'prefix',
  key,
  'run-shell',
  '-C',
  `display-popup -E -w 80% -h 70% -T " hangar " "${boundHangar(hangar)} key ${action}"`,
];

/** The shim a Claude window runs, by absolute path: `.local/bin/claude` gives it the mode. */
export const shimPath = (hangar: Hangar): string => join(hangar.root, '.local', 'bin', 'claude');

/** The window name every Claude window carries, and the shell's. */
export const CLAUDE_WINDOW_NAME = 'claude';
export const SHELL_WINDOW_NAME = 'shell';

/**
 * A tmux word in double quotes. `$`, `"` and `\` are escaped for tmux's parser; `#` is doubled
 * only where tmux expands formats, which `-c` does and a window's command does not -- measured on
 * 3.8 with a root named `it's #1 root`: a doubled `#` in the command reached the shell as `##`.
 */
const tmuxWord = (value: string, format: boolean): string => {
  const escaped = value.replace(/[\\"$]/g, (c) => `\\${c}`);
  return `"${format ? escaped.replace(/#/g, '##') : escaped}"`;
};

/**
 * `C-b C`: another Claude window in the hangar mode, as one tmux command list. PURE.
 *
 * The same three things `hangar up` gives window 1 -- the hangar root, `HANGAR_MODE`, the shim
 * by absolute path -- and then the `@hangar_mode` tag, which is what the bar paints and what
 * `down` reads. The `set -w` lands on the new window because `new-window` without `-d` makes it
 * current; measured on 3.8, the tag arrives. The command is shell-quoted INSIDE the tmux word,
 * because tmux hands it to `sh -c`, which would split a root with a space in it.
 */
export const newClaudeWindow = (hangar: Hangar): string =>
  [
    'new-window',
    '-c',
    tmuxWord(hangar.root, true),
    '-e',
    'HANGAR_MODE=hangar',
    '-n',
    CLAUDE_WINDOW_NAME,
    tmuxWord(shellQuote(shimPath(hangar)), false),
    ';',
    'set',
    '-w',
    '@hangar_mode',
    'hangar',
  ].join(' ');

/**
 * One binding as a line of the conf. A command LIST goes in braces, tmux 3.2's syntax for a
 * command that contains `;`: single quotes around it would close at the first `'` a shell-quoted
 * path carries, and `source-file` then refuses the whole line.
 */
const bindingLine = (argv: readonly string[]): string => {
  const command = argv.at(-1) ?? '';
  const head = argv.slice(0, -1).map(quoteTmuxValue).join(' ');
  return command.includes(' ; ') ? `${head} { ${command} }` : `${head} ${quoteTmuxValue(command)}`;
};

export const claudeTmuxConfArtifact = (hangar: Hangar): Artifact => {
  const socket = claudeSocketName(hangar.id);
  return {
    path: hangar.paths.claudeTmuxConf,
    mode: 0o644,
    what: `tmux config for this hangar's root-session server (tmux -L ${socket})`,
    content: `${[
      artifactHeader(
        hangar,
        `tmux config for the hangar-root session server: tmux -L ${socket}`,
        [
          'Rewritten each time `hangar up` starts the server, immediately before -- so',
          'editing it by hand lasts exactly until the next start.',
        ],
        'hangar up',
      ),
      '',
      '# ---- Claude Code inside tmux ------------------------------------------------------',
      '# The same four settings the clone server gets, and for the same reason: the windows here',
      '# run Claude Code. Two of the settings are SERVER options, which is why this is a server',
      "# of its own rather than a session on somebody else's.",
      ...claudeCodeSettingLines(),
      '',
      '# ---- whose sessions these are -----------------------------------------------------',
      `set -g @hangar_id ${hangar.id}`,
      '',
      '# ---- the windows ------------------------------------------------------------------',
      '# Claude is window 1 and the shell window 2; `C-b C` adds more Claude windows after them.',
      '# `renumber-windows off` keeps every window where it was when another one closes, so a',
      '# tab never moves under the developer for a reason they cannot see.',
      'set -g  base-index 1',
      'set -gw pane-base-index 1',
      'set -g  renumber-windows off',
      '',
      '# ---- the status line --------------------------------------------------------------',
      '# One line, and the whole width goes to the tabs. `hangar up` writes this same list',
      '# onto a server that is already running, since every one of them is a session option.',
      ...BAR_OPTIONS.map((o) => `set -g ${o.name} ${quoteTmuxValue(o.value)}`),
      '',
      '# ---- the keys ----------------------------------------------------------------------',
      '# A click on a tab switches to it. tmux does NOT do this by default: its own binding for',
      '# this key changes the session and selects no window, and this socket has one session.',
      '# C-b C opens another Claude window in the hangar mode; C-b P is a palette of fleet-wide',
      '# reports and C-b C-e a VS Code picker over the hangar repo, changed files first.',
      ...keyBindings(hangar).map(bindingLine),
      '',
      '# Which hangar, in the TERMINAL WINDOW title -- the bar has no width to spare for it.',
      'set -g set-titles on',
      `set -g set-titles-string '${hangar.id} - #{window_name}'`,
      '',
      '# ---- the rest ---------------------------------------------------------------------',
      "set -g default-terminal 'tmux-256color'",
      'set -g escape-time 10',
      'set -g history-limit 50000',
      'set -g focus-events on',
    ].join('\n')}\n`,
  };
};
