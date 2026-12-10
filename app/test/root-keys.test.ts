import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WORKSPACE_ROW } from '../src/commands/key.ts';
import {
  splitArgs,
  ROOT_PALETTE,
  rootEditRows,
  rootPaletteRows,
} from '../src/commands/root-keys.ts';
import { claudeTmuxConfArtifact, keyBindings } from '../src/generate/claude-tmux-conf.ts';
import { syntheticHangar } from './fixture.ts';

/**
 * The hangar session's palette and picker. The session belongs to no clone, so nothing here may
 * need one, and nothing in the palette may act.
 */

test('the hangar palette offers reports, and acting commands only through an args prompt', () => {
  for (const command of ROOT_PALETTE) {
    // An acting row takes its arguments at a prompt, so its line is read before it runs.
    // `doctor --fix` is the one row that runs as it stands: it is the line used every time.
    if (command.acts && command.name !== 'doctor') {
      assert.ok(command.takes !== undefined, `${command.name} acts unasked`);
    }
    // Never `-y`: a skipped question is the one thing the prompt must not do.
    assert.ok(!command.argv.includes('-y'), `${command.name} skips its confirmation`);
    assert.equal(command.clone, false, `${command.name} wants a clone`);
  }
  const rows = rootPaletteRows();
  assert.equal(rows.length, ROOT_PALETTE.length, 'a clone key or a config entry slipped in');
  // A report row shows the line it runs, so fzf finds it by the command a person would type.
  assert.ok(rows.some((r) => r.label.startsWith('hangar list ')));
});

test('the hangar picker offers the root, then the changed files, else every file', () => {
  assert.deepEqual(rootEditRows(['app/src/cli.ts'], ['README.md']), [
    WORKSPACE_ROW,
    'app/src/cli.ts',
  ]);
  assert.deepEqual(rootEditRows([], ['README.md', 'app/src/cli.ts']), [
    WORKSPACE_ROW,
    'README.md',
    'app/src/cli.ts',
  ]);
});

test('C-b P and C-b C-e are bound in the hangar session, by absolute path and --hangar', () => {
  const hangar = syntheticHangar();
  const conf = claudeTmuxConfArtifact(hangar).content;
  for (const [key, action] of [
    ['P', 'root-palette'],
    ['C-e', 'root-edit'],
  ] as const) {
    const binding = keyBindings(hangar).find((b) => b[3] === key);
    assert.ok(binding !== undefined, `C-b ${key} is not bound`);
    const command = binding.at(-1) ?? '';
    assert.ok(command.includes(`${hangar.root}/bin/hangar --hangar ${hangar.root} key ${action}`));
    assert.ok(conf.includes(command), `C-b ${key} is not in the conf`);
  }
});

test('the typed line becomes argv; a snippet after -- stays one raw token', () => {
  assert.deepEqual(splitArgs('3 5'), ['3', '5']);
  assert.deepEqual(splitArgs('  2  -c --onto "release 9" '), ['2', '-c', '--onto', 'release 9']);
  assert.deepEqual(splitArgs('1 3 -n -- git commit -m "a b"'), [
    '1',
    '3',
    '-n',
    '--',
    'git commit -m "a b"',
  ]);
  assert.deepEqual(splitArgs(''), []);
  assert.equal(splitArgs('3 "oops'), undefined);
});
