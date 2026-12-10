import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  barOptions,
  CLAUDE_CODE_ENVIRONMENT,
  claudeCodeSettingLines,
  keyBinding,
  keyBindings,
  retiredKeyUnbindings,
  paneBorderFormat,
  statusClickBinding,
  TMUX_SETTINGS,
  tmuxConfArtifact,
} from '../src/generate/tmux-conf.ts';
import { isSessionLeak, leakedInEnvironment, pathWithNode, scrubbedEnv } from '../src/tmux.ts';
import {
  claudeTmuxConfArtifact,
  BAR_OPTIONS as CLAUDE_BAR_OPTIONS,
  keyBindings as claudeKeyBindings,
  newClaudeWindow,
} from '../src/generate/claude-tmux-conf.ts';
import {
  colourFor,
  PALETTE,
  STATUS_BAR_BG,
  STATUS_BAR_DIM,
  STATUS_BAR_FG,
} from '../src/palette.ts';
import { cloneAt } from '../src/fleet.ts';
import { KEY_TABLE, RETIRED_KEYS, keyHelpLines } from '../src/keys.ts';
import { fetchKeyRemotes, fetchReport, gateReport } from '../src/commands/key.ts';
import { fetchArgs } from '../src/git.ts';
import { namesNoMachinePath, syntheticHangar } from './fixture.ts';

/**
 * The tmux config this hangar's own server starts under.
 *
 * Properties, not bytes -- `dev/golden/gated/*` pins the bytes of both fixtures' renders, and a
 * second copy of the expected text here would be one more thing to hand-update on every prose
 * edit. What is asserted instead is what a capture structurally cannot say: that all four of the
 * settings Claude Code documents are PRESENT (a dropped one is silent -- Shift+Enter simply stops
 * inserting a newline, in a terminal nobody suspects), and that nothing per-clone leaked into a
 * file the whole hangar shares.
 */

test('every Claude Code setting is rendered with its own flags and value', () => {
  const { content } = tmuxConfArtifact(syntheticHangar());
  for (const setting of TMUX_SETTINGS) {
    assert.match(
      content,
      new RegExp(`^set ${setting.set}\\s+${setting.name}\\s`, 'm'),
      `${setting.name} must be set with ${setting.set} -- the flags ARE the scope`,
    );
    assert.ok(content.includes(setting.value), `${setting.name} must carry ${setting.value}`);
  }
});

test('all four settings tmux needs for Claude Code are named, by name', () => {
  const { content } = tmuxConfArtifact(syntheticHangar());
  // Literal names on purpose. `TMUX_SETTINGS` is the table both the conf and `doctor` read, so a
  // test that only walks it would pass a table somebody had deleted an entry from.
  for (const name of ['extended-keys', 'terminal-features', 'allow-passthrough', 'mouse']) {
    assert.ok(content.includes(name), `${name} is one of the four; a missing one fails silently`);
  }
});

test('pane hyperlinks reach the terminal outside, or `hangar list` links die in a clone tab', () => {
  const { content } = tmuxConfArtifact(syntheticHangar());
  assert.match(content, /^set -as\s+terminal-features\s+'xterm\*:hyperlinks'/m);
});

test('terminal-features is the appended one, so it is compared as a substring', () => {
  const appended = TMUX_SETTINGS.filter((s) => s.set.includes('a'));
  assert.deepEqual([...new Set(appended.map((s) => s.name))], ['terminal-features']);
  // The pairing is the assertion, not the string: `-a` appends, so the live value is a superset
  // and an equality check would report a correctly configured server as wrong.
  for (const setting of appended) assert.equal(setting.match, 'contains');
  for (const setting of TMUX_SETTINGS.filter((s) => !s.set.includes('a'))) {
    assert.equal(setting.match, 'exact');
  }
});

test('the conf is hangar-level: it names no clone and no clone HUE', () => {
  const hangar = syntheticHangar();
  const { content } = tmuxConfArtifact(hangar);
  // The hue is a SESSION option set by `open`, and the window options are the shell hook's. A
  // clone name or a clone's hue in here would mean per-clone data in a file the whole hangar
  // shares -- whichever clone was opened last would colour every other clone's status bar.
  //
  // The palette's own hexes, not `/#[0-9a-fA-F]{6}/`. That regex was what this asserted while
  // the conf carried no colour at all, and it went red the moment the bar was given its own
  // neutral background -- which is hangar-level and belongs here. Naming what is forbidden
  // guards strictly more than forbidding the shape did: it covers the DERIVED values too, and
  // a shimmer or a border leaking in is the likelier mistake than a raw palette entry.
  for (const entry of PALETTE) {
    const colour = colourFor(PALETTE, 1, entry.name);
    for (const [what, value] of [
      ['main', colour.main],
      ['shimmer', colour.shimmer],
      ['border', colour.border],
      ['barText', colour.barText],
      ['mainTriple', colour.mainTriple],
    ] as const) {
      assert.ok(!content.includes(value), `${entry.name}'s ${what} (${value}) is per-clone data`);
    }
  }
  assert.doesNotMatch(content, /wt-00[0-9]/, 'no clone directory belongs in a shared conf');
  assert.ok(content.includes(`@hangar_id ${hangar.id}`), 'the hangar id is the one identity here');
});

test('the bar carries its own background, so no clone hue is ever drawn on tmux green', () => {
  const { content } = tmuxConfArtifact(syntheticHangar());
  // The bug this file exists to prevent a return of. With no `status-style` tmux uses its
  // built-in `bg=green,fg=black`, and every clone hue was then text on saturated green -- the
  // whole palette between 1.00:1 and 2.64:1, the `green` clone at exactly 1.00. Nothing else
  // can set this: it is not per-clone, so neither `open` nor the shell hook owns it, and a
  // server started without it is unconfigured in a way tmux reports as success.
  assert.match(
    content,
    new RegExp(`^set -g status-style '.*bg=${STATUS_BAR_BG}`, 'm'),
    'the bar must name its own background',
  );
  assert.ok(content.includes(`fg=${STATUS_BAR_FG}`), 'and its own text colour, not fg=default');
  assert.ok(content.includes(`fg=${STATUS_BAR_DIM}`), 'and the tone a non-current window takes');
  // Both window styles, because the hook and `open` write over these per window and per
  // session, and `set -uw` on the way out restores exactly what is here. A missing base is a
  // window that falls back to tmux's green rather than to the bar.
  for (const option of ['window-status-style', 'window-status-current-style']) {
    assert.match(content, new RegExp(`^set -g ${option} '`, 'm'), `${option} needs a neutral base`);
  }
});

test('the conf lands at the hangar root and names no machine path', () => {
  const hangar = syntheticHangar();
  const artifact = tmuxConfArtifact(hangar);
  assert.equal(artifact.path, `${hangar.root}/clone-tmux.conf`);
  assert.ok(namesNoMachinePath(artifact.content));
});

test('each hangar writes its own conf, at its own root', () => {
  const a = tmuxConfArtifact(syntheticHangar({ root: '/wt-a' }));
  const b = tmuxConfArtifact(syntheticHangar({ root: '/wt-b' }));
  // Two hangars with two roots write two files. The SOCKET is derived from the id rather than
  // the root, which is deliberate -- two checkouts of one hangar id are one fleet and share a
  // server -- so what has to differ here is the destination, and `dev.ts` captures it.
  assert.notEqual(a.path, b.path);
  assert.ok(a.content.startsWith('# GENERATED'), 'the generated header comes first, as a warning');
});

/**
 * The bar table, and what it may not contain.
 *
 * These are the properties a golden capture cannot state. It pins the rendered conf byte for
 * byte, so it would record a server option sitting in a table of session options -- which reads
 * as correct on a fresh server and can never be applied to a running one -- exactly as happily
 * as it records the right thing.
 */
test('every expansion inside a status job is shell-quoted by tmux, never bare', () => {
  /*
   * tmux pastes `#{…}` into a `#()` job's text before `sh -c` runs it, escaping nothing: a bare
   * `"#{pane_current_path}"` ran a `$(…)` in a directory NAME on every redraw. Only `#{q:…}`
   * reaches the job as one inert word.
   */
  const hangar = syntheticHangar();
  const formats = [
    ...barOptions(hangar).map((o) => o.value),
    paneBorderFormat(hangar),
    paneBorderFormat(hangar, colourFor(PALETTE, 1, PALETTE[0].name)),
  ];
  let jobs = 0;
  for (const format of formats) {
    for (const [job] of format.matchAll(/#\([^)]*\)/g)) {
      jobs += 1;
      for (const [expansion] of job.matchAll(/#\{[^}]*\}/g)) {
        assert.match(expansion, /^#\{q:/, `a bare expansion in a status job: ${job}`);
      }
    }
  }
  assert.ok(jobs >= 3, `found only ${String(jobs)} status jobs -- did the shape change?`);
});

test('every bar option is rendered into the conf, from the one table', () => {
  const hangar = syntheticHangar();
  const { content } = tmuxConfArtifact(hangar);
  for (const option of barOptions(hangar)) {
    assert.match(
      content,
      new RegExp(`^set -g ${option.name} `, 'm'),
      `${option.name} is in the table and not in the conf`,
    );
  }
});

test('no SERVER option is in the bar table, because a live server could never be given one', () => {
  const names = new Set(barOptions(syntheticHangar()).map((o) => o.name));
  // The table's whole purpose is that `colours sync` can write all of it onto a running server.
  // A server option in there is a setting that reaches the conf and nothing else, with nothing
  // to say which happened -- and the repair for one really is `kill-server`, which `doctor`
  // refuses because it ends every live agent in the fleet.
  for (const setting of TMUX_SETTINGS.filter((s) => s.set.includes('s'))) {
    assert.ok(!names.has(setting.name), `${setting.name} is a server option`);
  }
  // Literal, for the same reason the four are named literally above: walking the table alone
  // would pass one somebody had emptied.
  for (const name of ['extended-keys', 'terminal-features']) assert.ok(!names.has(name));
});

test('every clickable region is ours by prefix, and inside tmux 15-byte limit', () => {
  const hangar = syntheticHangar();
  const right = barOptions(hangar).find((o) => o.name === 'status-right');
  const ranges = [...(right?.value ?? '').matchAll(/#\[range=user\|([^\]]+)\]/g)].map((m) => m[1]);
  assert.ok(ranges.length >= 2, 'the ticket and the pull request are both clickable');
  for (const range of ranges) {
    assert.ok(range !== undefined);
    // `X must be at most 15 bytes in length` -- tmux's own documentation, and a longer one is
    // not reported: the range simply does not fire.
    assert.ok(range.length <= 15, `range name too long: ${range}`);
    // The prefix is what the fall-through condition tests, so a range without it would be dead
    // and a range WITH it that the condition does not expect would swallow a tab click.
    assert.ok(range.startsWith('hangar-'), `${range} is not distinguishable from tmux's own`);
  }
  const binding = statusClickBinding(hangar);
  assert.ok(
    binding.some((word) => word.includes('#{m:hangar-*,#{mouse_status_range}}')),
    'the condition must match exactly the prefix the ranges carry',
  );
});

test('a click that is not on one of ours still selects that window', () => {
  const binding = statusClickBinding(syntheticHangar());
  assert.equal(binding[4], 'if-shell');
  /*
   * `select-window`, and NOT tmux's own default for this key -- which is the whole content of
   * this assertion. 3.7c binds `switch-client -t =`, which reads like click-a-tab-to-switch and
   * is not: from tmux's manual, "-t may refer to a pane (a target that contains ':', '.' or
   * '%'), to change session, window and pane". `=` has none of the three, so it changes the
   * SESSION and selects no window, and on a socket holding one session per clone that is a click
   * onto the session you are already in. Nothing moves, nothing errors, and the bar looks fine.
   *
   * Both spellings render, load into tmux without complaint and pass every other gate, so a
   * regression here is silent in the one way this fleet cannot see: by hand, with a mouse.
   */
  assert.equal(binding.at(-1), 'select-window -t =');
  assert.ok(
    !binding.some((word) => word.includes('switch-client')),
    'switch-client changes the session and selects no window -- see above',
  );
});

test('a click on one of ours reports on the bar, and never into the pane', () => {
  /*
   * `run-shell` puts a command's stdout in VIEW MODE, in the pane the developer is looking at --
   * so every click threw `hangar browse`'s own two lines of output over Claude Code or a running
   * dev server, and a failure arrived the same way. `editorKeyBinding` had already learned this
   * and said so in its header; this binding had not.
   */
  const binding = statusClickBinding(syntheticHangar());
  const branch = binding.find((word) => word.includes('browse')) ?? '';
  assert.ok(!branch.includes('run-shell'), "run-shell displays stdout in the developer's pane");
  assert.ok(branch.startsWith('if-shell -b '), branch);
  // Both streams, because either one reaches the same place.
  assert.ok(branch.includes('>/dev/null 2>&1'), branch);
  // And the answer comes back on the status line rather than nowhere: a click that silently does
  // nothing is exactly the state this whole feature spent a session being in.
  assert.equal(branch.match(/display-message/g)?.length, 2, branch);
  /*
   * No SINGLE quote anywhere in it. `quoteTmuxValue` wraps a value in single quotes and cannot
   * escape one, so a single quote in this branch would render a conf line that ends early --
   * which tmux would load without complaint, since what follows is still valid syntax.
   */
  assert.ok(!branch.includes("'"), branch);
});

test('both sockets bind the tab click, and each one reaches a LIVE server too', () => {
  /*
   * The property that broke: `-f` is read once when a server starts, so a binding that lives only
   * in a conf works for whoever last restarted and for nobody else. Each server has a list, its
   * conf renders that list, and its live-apply pass issues it -- `TmuxServer.restyle` for the
   * clones, `applyBar` in `commands/up.ts` for the hangar session.
   */
  const hangar = syntheticHangar();
  const cloneConf = tmuxConfArtifact(hangar).content;
  for (const binding of keyBindings(hangar)) {
    assert.ok(cloneConf.includes(binding[3] ?? ''), `${String(binding[3])} is not in the conf`);
  }
  const fleetConf = claudeTmuxConfArtifact(hangar).content;
  assert.match(fleetConf, /bind-key -T root MouseDown1Status 'select-window -t ='/);
  // A command LIST goes in braces: single quotes would close at a shell-quoted path's own `'`.
  assert.ok(fleetConf.includes(`bind-key -T prefix C { ${newClaudeWindow(hangar)} }`));
  assert.equal(claudeKeyBindings(hangar).length, 4, 'the tab click, C-b C, C-b P and C-b C-e');
});

test('C-b C opens a Claude window in the mode, at the root, and tags it', () => {
  const awkward = syntheticHangar({ root: "/h/it's #1 root" });
  const command = newClaudeWindow(awkward);
  assert.ok(command.startsWith('new-window -c "/h/it\'s ##1 root" -e HANGAR_MODE=hangar'));
  // The shim by absolute path, shell-quoted inside the tmux word -- and `#` NOT doubled there,
  // since tmux expands formats in `-c` and not in a window's command.
  // The shell's own `\'` escape reaches tmux doubled, which its double-quoted word undoes.
  assert.ok(command.includes(`"'/h/it'\\\\''s #1 root/.local/bin/claude'"`), command);
  assert.ok(command.endsWith(' ; set -w @hangar_mode hangar'));
});

test('the current tab wears the mode hue only on a Claude window', () => {
  const format =
    CLAUDE_BAR_OPTIONS.find((o) => o.name === 'window-status-current-format')?.value ?? '';
  assert.match(format, /^#\{\?#\{@hangar_mode\},/);
  // Two arms, so exactly one bare comma: a style with a comma in it would cut the format in half.
  assert.equal(format.replace(/^#\{\?#\{@hangar_mode\},/, '').split(',').length, 2);
});

test('the footer renders for the active pane only', () => {
  const border = barOptions(syntheticHangar()).find((o) => o.name === 'pane-border-format');
  // A split window draws one border line per pane, and every copy would carry the same answer.
  assert.match(border?.value ?? '', /^#\{\?pane_active,/);
  // No BARE comma may appear inside either arm of a `#{?…}`: it splits on the first one, so a
  // two-part style like `bg=x,fg=y` would cut the format in half and the rest is drawn as text.
  assert.equal((border?.value ?? '').split('#{?pane_active,')[1]?.split(',').length, 2);
});

test('the hue footer escapes the comma its two-part style needs', () => {
  const hangar = syntheticHangar();
  const clone = cloneAt(hangar, 1);
  const hued = paneBorderFormat(hangar, clone.colour);
  // The neutral fallback needs one attribute and the hue version needs three, which is the only
  // reason this format has a comma in it at all. `#,` is how tmux is told the comma is content
  // rather than the separator between the conditional's arms -- and getting it wrong does not
  // error, it silently draws the second half of the style as text on the border.
  assert.ok(hued.includes(`#[bg=${clone.colour.main}#,fg=${clone.colour.ink}#,bold]`));
  // The LAST comma is the separator before the empty else arm and is meant to be bare. Every
  // other one is inside the true arm, so a bare one there would end it early.
  const trueArm = (hued.split('#{?pane_active,')[1] ?? '').replace(/,\}$/, '');
  for (let i = trueArm.indexOf(','); i !== -1; i = trueArm.indexOf(',', i + 1)) {
    assert.equal(trueArm[i - 1], '#', `bare comma at ${String(i)} would end the arm: ${trueArm}`);
  }
});

test('the per-session options reach a live server too, or the table is the only half applied', () => {
  const hangar = syntheticHangar();
  const clone = cloneAt(hangar, 1);
  // `barOptions` is written globally by `restyle`; `paneBorderFormat` is written per session by
  // `paintSession`, from the same pass. The split is what lets one clone's hue onto its own
  // footer without painting every session on the socket -- and the risk it carries is that an
  // option moving from the table to the session takes itself out of the live-apply guarantee
  // with nothing to say so. So both halves are asserted here, not just the table.
  const global = barOptions(hangar).find((o) => o.name === 'pane-border-format');
  assert.ok(global !== undefined, 'the neutral fallback belongs in the table');
  assert.ok(!global.value.includes(clone.colour.main), 'a global must carry no clone hue');
  assert.ok(paneBorderFormat(hangar, clone.colour).includes(clone.colour.main));
});

test('both the jobs and the click name their program by absolute path', () => {
  const hangar = syntheticHangar();
  const values = barOptions(hangar).map((o) => o.value);
  // tmux's `#()` jobs and `run-shell` inherit the SERVER's environment, which is whatever shell
  // started it and need not have direnv's PATH -- the same reason `iterm2.ts` names tmux
  // absolutely. A bare `clone-tmux-status.sh` would silently print nothing for ever.
  for (const field of ['footer', 'ticket', 'pr']) {
    assert.ok(
      values.some((v) => v.includes(`#(${hangar.paths.tmuxStatusScript} ${field} `)),
      `the ${field} job must name the generated script by path`,
    );
  }
  assert.ok(
    statusClickBinding(hangar).some((word) =>
      word.includes(`${hangar.paths.bin} --hangar ${hangar.root} browse `),
    ),
    'the click must name bin/hangar by path, and its hangar',
  );
});

test('every binding names its hangar, so a pane cd-ed anywhere still reaches this one', () => {
  // A binding runs in the directory of the pane it was pressed over, and the CLI's walk up from
  // there finds no hangar -- or, from a pane in another hangar, the wrong one. Measured on 3.8.
  const hangar = syntheticHangar();
  for (const binding of keyBindings(hangar)) {
    assert.ok(
      binding.some((word) => word.includes(`${hangar.paths.bin} --hangar ${hangar.root} `)),
      `${String(binding[3])} does not pass --hangar`,
    );
  }
});

test('every key binding is rendered into the conf, from the one list', () => {
  const hangar = syntheticHangar();
  const { content } = tmuxConfArtifact(hangar);
  // The same property the bar options have, and it exists for the same reason: `restyle` issues
  // this list onto a running server and the conf renders it for the ones that start later. A
  // binding in only one of the two is a key that works on half the fleet, with nothing to say
  // which half.
  for (const binding of keyBindings(hangar)) {
    const key = binding[3];
    assert.ok(key !== undefined);
    assert.equal(
      content.split('\n').filter((line) => line.startsWith(`bind-key -T ${binding[2]} ${key} `))
        .length,
      1,
      `${key} is in the list and not in the conf exactly once`,
    );
    // Every one of them shells out, and `run-shell` inherits the SERVER's environment.
    assert.ok(
      binding.some((word) => word.includes(`${hangar.paths.bin} `)),
      `${key} must name bin/hangar by path`,
    );
  }
});

test('the hangar keys take no key tmux binds, and none a terminal cannot tell apart', () => {
  // Measured on 3.7c and 3.8: the prefix table binds C-b, C-o and C-z among the Ctrl letters, and
  // these plain letters. C-h, C-i, C-j and C-m are Backspace, Tab, line feed and Enter on the wire.
  const tmuxOwn = ['C-b', 'C-o', 'C-z', 'c', 'd', 'f', 'g', 'i', 'l', 'm', 'n', 'o', 'p', 'q'];
  const ambiguous = ['C-h', 'C-i', 'C-j', 'C-m', 'C-?'];
  for (const entry of KEY_TABLE) {
    assert.ok(!tmuxOwn.includes(entry.key), `${entry.key} is tmux's own`);
    assert.ok(!ambiguous.includes(entry.key), `${entry.key} is a control byte in disguise`);
    assert.ok(!RETIRED_KEYS.includes(entry.key), `${entry.key} is both bound and retired`);
  }
  const keys = keyBindings(syntheticHangar()).map((b) => `${String(b[2])} ${String(b[3])}`);
  assert.equal(new Set(keys).size, keys.length, 'two bindings claim one key');
});

test('a report key never opens a view pane, and a popup key hands the popup its clone', () => {
  const hangar = syntheticHangar();
  for (const entry of KEY_TABLE) {
    const binding = keyBinding(hangar, entry);
    assert.deepEqual(binding.slice(1, 4), ['-T', 'prefix', entry.key]);
    if (entry.run === 'report') {
      // `if-shell`, not `run-shell`: tmux displays a run-shell's stdout in view mode in the
      // current pane, over whatever the developer was looking at. Both streams are redirected.
      assert.equal(binding[4], 'if-shell');
      assert.ok(binding.some((word) => word.includes('"#{@hangar_clone}" >/dev/null 2>&1')));
      // A command that does not report by itself names its success line; one that does leaves
      // the branch empty so its own line is not covered by a fixed one.
      assert.equal(binding[7] === '', entry.ok === undefined, `${entry.key}'s success branch`);
    } else {
      // A popup expands no formats (measured on 3.8); `run-shell -C` expands the line first.
      assert.deepEqual(binding.slice(4, 6), ['run-shell', '-C']);
      assert.match(binding[6] ?? '', /^display-popup -E .* #\{@hangar_clone\}"$/);
    }
    // `quoteTmuxValue` wraps in single quotes and cannot escape one.
    assert.ok(!binding.some((word) => word.includes("'")), `${entry.key} carries a single quote`);
  }
});

test('a retired key is unbound on a running server, and never written to the conf', () => {
  const unbindings = retiredKeyUnbindings();
  assert.deepEqual(
    unbindings.map((u) => u.at(-1)),
    [...RETIRED_KEYS],
  );
  const { content } = tmuxConfArtifact(syntheticHangar());
  for (const key of RETIRED_KEYS) {
    assert.ok(!content.includes(`-T prefix ${key} `), `${key} is still in the conf`);
  }
});

test('the help table names every key, and the key that shows it', () => {
  const help = keyHelpLines(KEY_TABLE).join('\n');
  for (const entry of KEY_TABLE) assert.ok(help.includes(`C-b ${entry.key} `), entry.key);
  assert.ok(KEY_TABLE.some((entry) => entry.argv.join(' ') === 'key help'));
  // tmux's own help key stays tmux's, and the table says where it is.
  assert.match(help, /C-b \?/);
});

test('a fetch press says which clone, which remotes and what git said', () => {
  assert.equal(fetchReport('clone_02', 0, { ok: true, stderr: '' }), 'clone_02: fetched origin');
  assert.equal(
    fetchReport('clone_02', 3, {
      ok: false,
      stderr: '\nfatal: could not read from remote\nmore',
    }),
    'clone_02: fetch from origin and 3 sibling(s) failed -- fatal: could not read from remote',
  );
});

test('a fetch NAMES every remote it wants, because --all skips the siblings', () => {
  // `remote.<sibling>.skipFetchAll` makes git's own `--all` mean origin alone, so a press that
  // asked for the siblings has to name each one.
  for (const all of [false, true]) {
    const argv = fetchArgs(fetchKeyRemotes(all, ['clone_01', 'clone_03']));
    assert.ok(!argv.includes('--all'), argv.join(' '));
    assert.ok(argv.includes('--prune'));
    assert.equal(argv.includes('clone_01') && argv.includes('clone_03'), all);
    assert.ok(argv.includes('origin'));
  }
  // One remote needs no `--multiple`, which git refuses to mix with a refspec.
  assert.deepEqual(fetchArgs(['origin']), ['fetch', '--prune', 'origin']);
});

test('node is prepended to the server PATH, once, and never replaces what is there', () => {
  /*
   * What the bar STARTS runs in the tmux server's environment, and which environment that is
   * depends on who created the server: `hangar open` gives it direnv's PATH, while the
   * emulator's own `new-session -A` gives it launchd's `/usr/bin:/bin:/usr/sbin:/sbin`, where
   * there is no node. `bin/hangar` then answers with its bootstrap error, which is a click that
   * does nothing, a `C-b C-e` that fails and a pull-request field that never refreshes.
   */
  const node = '/opt/node/bin';
  assert.equal(pathWithNode('/usr/bin:/bin', node), '/opt/node/bin:/usr/bin:/bin');
  // Idempotent, which is what lets every route into a server simply do it rather than ask first.
  assert.equal(pathWithNode('/opt/node/bin:/usr/bin', node), undefined);
  // Not only at the front: a server that has it anywhere needs nothing written.
  assert.equal(pathWithNode('/usr/bin:/opt/node/bin', node), undefined);
  // A server with no PATH at all, and the empty segments a `:`-joined value picks up. Both are
  // input rather than output, which is why this is a pure function and not a branch inside the
  // tmux call that would need a server to reach.
  assert.equal(pathWithNode(undefined, node), node);
  assert.equal(pathWithNode('', node), node);
  assert.equal(pathWithNode(':/usr/bin:', node), '/opt/node/bin:/usr/bin');
});

test('a tmux server never inherits the session that started it', () => {
  /*
   * Property, not text: whatever else the environment carries survives, and what names the
   * calling session does not. `NO_COLOR` is the one that cost a clone its colours, because the MCP
   * server sets it on every `hangar` it spawns.
   */
  const env = scrubbedEnv({
    NO_COLOR: '1',
    CLAUDECODE: '1',
    HANGAR_MODE: 'ops',
    CLAUDE_CODE_SESSION_ID: 'x',
    PATH: '/usr/bin',
    HOME: '/home/a',
  });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
  // A server already standing: removals (`-NAME`) are not values, and unrelated names stay.
  assert.deepEqual(
    leakedInEnvironment(
      'NO_COLOR=1\nPATH=/usr/bin\n-CLAUDECODE\nHANGAR_MODE=hangar\nCLAUDE_CODE_X=1',
    ),
    ['NO_COLOR', 'HANGAR_MODE', 'CLAUDE_CODE_X'],
  );
});

test('what Claude Code needs in its environment survives the leak scrub, and only that', () => {
  // The prefix rule still holds for every other name; the exemption is by exact name.
  assert.ok(CLAUDE_CODE_ENVIRONMENT.length > 0);
  for (const wanted of CLAUDE_CODE_ENVIRONMENT) {
    assert.equal(isSessionLeak(wanted.name), false, wanted.name);
    assert.ok(wanted.name.startsWith('CLAUDE_CODE_'), 'the exemption must be exercised');
    assert.ok(
      claudeCodeSettingLines().some((line) =>
        line.startsWith(`set-environment -g ${wanted.name} ${wanted.value} `),
      ),
      `the conf block sets ${wanted.name}`,
    );
  }
  assert.equal(isSessionLeak('CLAUDE_CODE_TMPDIR'), true);
  assert.equal(isSessionLeak('CLAUDE_CODE_TMUX_TRUECOLORX'), true);
  const shown = CLAUDE_CODE_ENVIRONMENT.map((e) => `${e.name}=${e.value}`).join('\n');
  assert.deepEqual(leakedInEnvironment(`${shown}\nCLAUDE_CODE_X=1`), ['CLAUDE_CODE_X']);
});

test('a gate press reports the gate’s own first line, or its refusal', () => {
  assert.equal(
    gateReport('clone_02', {
      ok: true,
      stdout: 'Commit gate LOCKED on feature/x.\nCommits are denied.',
      stderr: '',
    }),
    'clone_02: Commit gate LOCKED on feature/x.',
  );
  assert.equal(
    gateReport('clone_02', { ok: false, stdout: '', stderr: 'Commit gate unchanged: why.\n' }),
    'clone_02: Commit gate unchanged: why.',
  );
});
