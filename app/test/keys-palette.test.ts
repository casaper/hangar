import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseConfigText } from '../src/config/load.ts';
import { CliError } from '../src/exec.ts';
import { hangarConfigSchema } from '../src/config/schema.ts';
import {
  entryDoes,
  entryNeeds,
  KEY_TABLE,
  PALETTE_ONLY,
  type PaletteEntry,
  paletteRows,
  promptFor,
  RETIRED_KEYS,
} from '../src/keys.ts';
import {
  changedPaths,
  descriptionPlan,
  dirOfRow,
  dirRows,
  gateIsActive,
  waypointRows,
} from '../src/commands/key.ts';
import { EXPOSURES } from '../src/mcp/tools.ts';
import { fixtureConfigText } from './fixture.ts';

/**
 * The palette `C-b P` opens: properties only, since golden pins the binding byte for byte.
 */

const ENTRIES: readonly PaletteEntry[] = [
  { name: 'tidy-lines', run: 'background', prompt: '/tidy {ref}' },
  { name: 'tidy-files', run: 'background', prompt: '/tidy-all {file}' },
  { name: 'ship-it', run: 'session', prompt: '/ship' },
];

const rows = paletteRows(KEY_TABLE, PALETTE_ONLY, ENTRIES, []);
const commandRows = rows.flatMap((r) => (r.kind === 'command' ? [r] : []));

test('the palette offers every key but itself, every command and every entry, once', () => {
  const offered = commandRows.map((r) => r.argv.join(' '));
  for (const entry of KEY_TABLE) {
    const name = entry.argv.join(' ');
    assert.equal(offered.filter((a) => a === name).length, name === 'key palette' ? 0 : 1, name);
  }
  for (const command of PALETTE_ONLY) {
    assert.equal(offered.filter((a) => a === command.argv.join(' ')).length, 1, command.name);
  }
  for (const entry of ENTRIES) {
    assert.equal(rows.filter((r) => r.kind === 'entry' && r.entry === entry).length, 1);
  }
  assert.equal(new Set(rows.map((r) => r.label)).size, rows.length, 'two rows share a label');
  const names = PALETTE_ONLY.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, 'two built-in commands share a name');
});

test('a row starts with its slug, so a search for the word finds it, and the chord ends it', () => {
  for (const entry of KEY_TABLE.filter((k) => k.argv.join(' ') !== 'key palette')) {
    assert.ok(
      rows.some(
        (r) => r.label.startsWith(`${entry.slug} `) && r.label.endsWith(`(C-b ${entry.key})`),
      ),
      entry.slug,
    );
  }
  for (const command of PALETTE_ONLY) {
    assert.ok(
      rows.some((r) => r.label.startsWith(`${command.name} `)),
      command.name,
    );
  }
  for (const entry of ENTRIES) assert.ok(rows.some((r) => r.label.startsWith(`${entry.name} `)));
  // A slug is words joined by hyphens: never a chord, never a `hangar` line.
  for (const row of rows) assert.match(row.label, /^[a-z][a-z-]* {2,}\S/, row.label);
});

/**
 * A built-in palette command runs on one keypress with nothing typed to read first, so it is a
 * report unless it is named here. The MCP table already says which commands act; a report must
 * match an exposure that does not, or be one of the two whose only effect is a browser tab or the
 * shared `tmp/` merge every clone's `SessionEnd` hook already runs unasked.
 */
const HARMLESS_ACTING = new Set(['browse', 'tmp merge']);
const ACTING_ON_PURPOSE = new Set([
  'update-pr',
  'update-pr-ready',
  'add-pr-reviewers',
  'shift-ticket-review',
  'checkout',
  'push',
  'hangar-reload',
]);

test('a built-in palette command is a report, or one of those that act on purpose', () => {
  for (const command of PALETTE_ONLY) {
    assert.equal(command.acts, ACTING_ON_PURPOSE.has(command.name), command.name);
    if (command.acts) continue;
    // A waypoint writes one ref under refs/hangar-waypoints and can never lose work: `restore`,
    // the verb that writes the tree, is not offered.
    if (
      command.tool === 'hangar-waypoint' &&
      ['save', 'list', 'suggest'].includes(command.argv[0] ?? '')
    ) {
      continue;
    }
    // A picker is a key's popup with another argument: it changes nothing until a choice opens
    // a file, which is what its key already does.
    if (command.vscode === 'none' && command.argv[0] === 'key') continue;
    // The waypoint viewers pick one and open its diff; they change nothing either.
    if (
      [
        'key waypoint',
        'key finder-dir',
        'key response',
        'key compare',
        'key dev-browser',
        'key active-plan',
        'key target',
      ].includes(command.argv.slice(0, 2).join(' '))
    )
      continue;
    // `browse pr`: the second word is browse's argument, not a subcommand. A flag is not part of
    // the command's name either: `servers list --all` is `servers list`.
    const name =
      command.argv[0] === 'browse'
        ? 'browse'
        : command.argv.filter((word) => !word.startsWith('-')).join(' ');
    if (HARMLESS_ACTING.has(name)) continue;
    const reports = EXPOSURES.some(
      (e) => e.path.join(' ') === name && !e.acts && (e.fixed ?? []).length === 0,
    );
    assert.ok(reports, `${name} is not a report in src/mcp/tools.ts`);
  }
});

test('the palette key is not one this table retired', () => {
  assert.ok(KEY_TABLE.some((k) => k.key === 'P'));
  assert.ok(!RETIRED_KEYS.includes('P'));
});

test('a {ref} entry needs selected lines, never a bare cursor', () => {
  const lines = { editor: '@/w/a.ts#3-9', explorer: [] };
  assert.deepEqual(promptFor('/tidy {ref}', lines), { text: '/tidy @/w/a.ts#3-9' });
  assert.ok('refuse' in promptFor('/tidy {ref}', { editor: '@/w/a.ts', explorer: [] }));
  assert.ok('refuse' in promptFor('/tidy {ref}', { explorer: ['/w/b.ts'] }));
});

test('a {file} entry takes the Explorer first, else the editor with its lines stripped', () => {
  assert.deepEqual(promptFor('/all {file}', { editor: '@/w/a.ts#3-9', explorer: [] }), {
    text: '/all @/w/a.ts',
  });
  assert.deepEqual(
    promptFor('/all {file}', { editor: '@/w/a.ts#3', explorer: ['/w/b.ts', '/w/c.ts'] }),
    { text: '/all @/w/b.ts @/w/c.ts' },
  );
  assert.ok('refuse' in promptFor('/all {file}', { explorer: [] }));
  assert.deepEqual(promptFor('/ship', { explorer: [] }), { text: '/ship' });
});

test('a palette entry is refused when its tokens and its kind disagree', () => {
  const keys = hangarConfigSchema.shape.keys;
  const parse = (entry: Record<string, unknown>): boolean =>
    keys.safeParse({ palette: [entry] }).success;
  assert.ok(parse({ name: 'tidy', run: 'background', prompt: '/tidy {ref}' }));
  assert.ok(parse({ name: 'ship', run: 'session', prompt: '/ship' }));
  assert.ok(!parse({ name: 'Tidy', run: 'background', prompt: '/tidy' }), 'not kebab-case');
  assert.ok(!parse({ name: 'tidy', run: 'background', prompt: '{ref} {file}' }), 'both tokens');
  assert.ok(!parse({ name: 'ship', run: 'session', prompt: '/ship {ref}' }), 'token in a session');
  assert.ok(!parse({ name: 'ship', run: 'session', prompt: '/ship', timeoutMinutes: 3 }));
  assert.ok(!parse({ name: 'update-pr', run: 'session', prompt: '/x' }), 'a built-in name');
  assert.ok(parse({ name: 'api-start', run: 'server', role: 'api', action: 'start' }));
  assert.ok(!parse({ name: 'api-start', run: 'server', role: 'api', action: 'toggle' }));
  assert.ok(!parse({ name: 'status', run: 'server', role: 'api', action: 'stop' }), 'built-in');
  assert.ok(parse({ name: 'unit', run: 'runner', row: 'test' }));
  assert.ok(!parse({ name: 'unit', run: 'runner', row: 'test', prompt: '/x' }), 'no prompt');
});

test('a server entry needs a role that starts, a runner entry a row that exists', () => {
  const withEntry = (entry: string): string =>
    `${fixtureConfigText()}\nkeys:\n  palette:\n    - ${entry}\n`;
  const fails = (text: string): string => {
    try {
      parseConfigText(text, 'fixture');
      return '';
    } catch (error) {
      return error instanceof CliError ? `${error.message}\n${error.hint ?? ''}` : String(error);
    }
  };
  assert.match(
    fails(withEntry('{ name: x-start, run: server, role: nope, action: start }')),
    /no port role "nope"/,
  );
  assert.match(fails(withEntry('{ name: x-run, run: runner, row: nope }')), /no runner row "nope"/);
});

test('an entry with no `does` says what it runs, and only a prompt takes a selection', () => {
  const start = { name: 'a', run: 'server', role: 'api', action: 'start' } as const;
  const row = { name: 'b', run: 'runner', row: 'test' } as const;
  assert.match(entryDoes(start), /start the api server in its own tmux window/);
  assert.match(entryDoes({ ...start, action: 'stop' }), /stop the api server/);
  assert.match(entryDoes(row), /`test`.*every file/);
  assert.equal(entryNeeds(start), 'nothing');
  assert.equal(entryNeeds(row), 'nothing');
  assert.equal(entryNeeds({ name: 'c', run: 'background', prompt: '/x {ref}' }), 'lines');
});

test('the waypoint rows are named as typed, and the viewer ones are key pickers', () => {
  const names = ['list', 'suggest', 'save', 'show', 'diff'].map((v) => `hangar-waypoint-${v}`);
  for (const name of names) {
    assert.ok(
      rows.some((r) => r.label.startsWith(`${name} `)),
      name,
    );
  }
  for (const name of ['hangar-waypoint-show', 'hangar-waypoint-diff']) {
    const row = PALETTE_ONLY.find((c) => c.name === name);
    assert.equal(row?.argv[0], 'key');
    assert.equal(row.vscode, 'line', 'VS Code picks the waypoint in a QuickPick');
  }
});

test('waypoint rows and changed paths read back from git output', () => {
  assert.deepEqual(
    waypointRows('a1b2c3d\t3 minutes ago\tfix the grid\nffff000\t1 hour ago\tfirst'),
    ['0   a1b2c3d  3 minutes ago  fix the grid', '1   ffff000  1 hour ago     first'],
  );
  assert.deepEqual(changedPaths('M\ta/b.ts\nA\tc.ts\nD\td e.ts\n'), [
    { status: 'M', path: 'a/b.ts' },
    { status: 'A', path: 'c.ts' },
    { status: 'D', path: 'd e.ts' },
  ]);
});

test('keys.paletteOrder puts its slugs first, in order, and leaves the rest where they were', () => {
  const natural = paletteRows(KEY_TABLE, PALETTE_ONLY, ENTRIES, []).map(
    (r) => r.label.split(' ')[0],
  );
  const ordered = paletteRows(KEY_TABLE, PALETTE_ONLY, ENTRIES, [
    'ship-it',
    'no-such-row',
    'push',
  ]).map((r) => r.label.split(' ')[0]);
  assert.deepEqual(ordered.slice(0, 2), ['ship-it', 'push']);
  assert.deepEqual(
    ordered.slice(2),
    natural.filter((slug) => slug !== 'ship-it' && slug !== 'push'),
  );
});

test('the gate counts as active only when it locks the branch that is checked out', () => {
  assert.equal(gateIsActive('Commit gate: ACTIVE on ABC-1 (branch x).\n  State: /h'), true);
  assert.equal(gateIsActive('Commit gate: not active (clone_01, on x).'), false);
  assert.equal(gateIsActive('Commit gate: locked on y, but x is checked out here.'), false);
  assert.equal(gateIsActive('Commit gate: ARMED for ABC-1 since 2026-12-10.'), false);
});

test("finder-any-dir offers the clone's directories, then the hangar tmp ones, and resolves both", () => {
  const rows = dirRows(['a/b/c.ts', 'a/d.ts', 'e.ts'], ['ABC-1/', 'ABC-1/attachments/']);
  assert.deepEqual(rows, ['a/', 'a/b/', '@tmp/ABC-1/', '@tmp/ABC-1/attachments/']);
  assert.equal(dirOfRow('a/b/', '/h/clone_01', '/h/tmp'), '/h/clone_01/a/b/');
  assert.equal(dirOfRow('@tmp/ABC-1/', '/h/clone_01', '/h/tmp'), '/h/tmp/ABC-1/');
});

test('update-pr hands a stale description to the live session, and only to one it can reach', () => {
  const file = { path: '/h/wt-001/tmp/pr.md', mtimeMs: 1, trusted: true };
  const fresh = { kind: 'fresh', file } as const;
  const stale = { kind: 'stale', file, tipMs: 2 } as const;
  const missing = { kind: 'missing' } as const;
  const reach = { prompt: '/describe', sessionInTmux: true };
  assert.equal(descriptionPlan(fresh, reach).do, 'proceed');
  assert.deepEqual(descriptionPlan(stale, reach), {
    do: 'paste-and-wait',
    prompt: '/describe',
    state: stale,
  });
  assert.equal(descriptionPlan(missing, reach).do, 'paste-and-wait');
  // No prompt, or no session to paste into: `pr create`/`pr update` decide, as before.
  assert.equal(descriptionPlan(missing, { ...reach, prompt: undefined }).do, 'proceed');
  assert.equal(descriptionPlan(stale, { ...reach, sessionInTmux: false }).do, 'proceed');
});
