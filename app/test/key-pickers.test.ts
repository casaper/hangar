import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lastPlanPath } from '../src/claude-sessions.ts';
import {
  ACTIVE_PLAN_MARK,
  changedRows,
  editRows,
  markPlan,
  planRows,
  unmarkPlan,
  ticketRows,
  WORKSPACE_ROW,
  targetRows,
} from '../src/commands/key.ts';

/**
 * What the pickers behind `C-b C-e`, `C-b C-t` and `C-b C-p` offer. Properties, not snapshots:
 * the first row is what Enter picks before anything is typed, so it is the one that matters.
 */

test('C-b C-e offers the clone first, then each directory once, then the files', () => {
  const rows = editRows(['README.md', 'src/app/a.ts', 'src/app/b.ts', 'src/main.ts']);
  assert.equal(rows[0], WORKSPACE_ROW, 'Enter with nothing typed opens the clone, as before');
  assert.deepEqual(
    rows.filter((row) => row.endsWith('/')),
    ['src/', 'src/app/'],
  );
  // A directory row ends in `/` and a file row never does: that slash is how `openPicked` tells
  // a folder (file manager) from a file (editor) without asking the disk again.
  assert.deepEqual(
    rows.filter((row) => row !== WORKSPACE_ROW && !row.endsWith('/')),
    ['README.md', 'src/app/a.ts', 'src/app/b.ts', 'src/main.ts'],
  );
});

test('C-b C-e with changes offers the clone first, then the changed files and no directory', () => {
  const rows = changedRows(['src/app/a.ts', 'README.md']);
  assert.equal(rows[0], WORKSPACE_ROW);
  assert.deepEqual(rows.slice(1), ['src/app/a.ts', 'README.md'], "git's order, untouched");
  assert.ok(!rows.some((row) => row.endsWith('/')));
});

test('C-b C-t offers the ticket folder first, then its files, all under tmp/<KEY>/', () => {
  const rows = ticketRows('ABC-1323', ['ticket.md', 'attachments/x.png']);
  assert.deepEqual(rows, [
    'tmp/ABC-1323/',
    'tmp/ABC-1323/ticket.md',
    'tmp/ABC-1323/attachments/x.png',
  ]);
});

test('C-b C-p lists the newest session plan first, and the ticket plan last', () => {
  const rows = planRows(
    [
      { path: '.claude/plans/old.md', mtimeMs: 1 },
      { path: '.claude/plans/new.md', mtimeMs: 2 },
    ],
    'tmp/ABC-1323/plan_ABC-1323.md',
  );
  assert.deepEqual(rows, [
    '.claude/plans/new.md',
    '.claude/plans/old.md',
    'tmp/ABC-1323/plan_ABC-1323.md',
  ]);
  assert.deepEqual(planRows([], undefined), [], 'nothing to open is an empty list, not a picker');
});

test('C-b C-p leads with the session plan, marks it, and gives the plain path back', () => {
  const plans = [
    { path: '.claude/plans/old.md', mtimeMs: 1 },
    { path: '.claude/plans/new.md', mtimeMs: 2 },
  ];
  const rows = planRows(plans, undefined, '.claude/plans/old.md');
  assert.deepEqual(rows, ['.claude/plans/old.md', '.claude/plans/new.md']);
  assert.deepEqual(planRows(plans, undefined, 'elsewhere.md'), planRows(plans, undefined));
  const shown = markPlan('.claude/plans/old.md', '.claude/plans/old.md');
  assert.ok(shown.endsWith(ACTIVE_PLAN_MARK));
  assert.equal(unmarkPlan(shown), '.claude/plans/old.md');
  assert.equal(markPlan('.claude/plans/new.md', '.claude/plans/old.md'), '.claude/plans/new.md');
});

test('the last planFilePath in a transcript is the active plan, and only this clone counts', () => {
  const line = (path: string): string => `{"planFilePath":"${path}"}\n`;
  const text = line('/h/clone_01/.claude/plans/a.md') + line('/h/clone_01/.claude/plans/b.md');
  assert.equal(lastPlanPath(text, '/h/clone_01'), '.claude/plans/b.md');
  assert.equal(lastPlanPath(line('/h/clone_02/.claude/plans/a.md'), '/h/clone_01'), undefined);
  assert.equal(lastPlanPath('no plan here', '/h/clone_01'), undefined);
});

test('targetRows puts the default branch first and leaves the branch itself out', () => {
  assert.deepEqual(
    targetRows(['HEAD', 'feature-b', 'master', 'feature-a', 'feature-b', 'mine'], 'master', 'mine'),
    ['master', 'feature-a', 'feature-b'],
  );
});
