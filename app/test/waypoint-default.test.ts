import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, '..', '..', 'bin', 'hangar-waypoint');
const { defaultMessage } = createRequire(import.meta.url)(script) as {
  defaultMessage: (facts: {
    key: string | undefined;
    branch: string;
    sha: string;
    changed: number;
    date: Date;
  }) => string;
};

/** The default text of a waypoint saved with none: ticket, branch, commit, what changed, when. */

test('the default text names the ticket, branch, commit, changes and a short time', () => {
  const date = new Date(2026, 11, 10, 9, 5);
  const text = defaultMessage({
    key: 'ABC-12',
    branch: 'feat/x',
    sha: 'a1b2c3d',
    changed: 3,
    date,
  });
  assert.equal(text, 'ABC-12 · feat/x · a1b2c3d · 3 changed · 10 Dec 09:05');
});

test('a part with nothing to say is left out rather than printed empty', () => {
  const date = new Date(2026, 0, 2, 23, 59);
  const text = defaultMessage({ key: undefined, branch: 'main', sha: 'a1b2c3d', changed: 0, date });
  assert.equal(text, 'main · a1b2c3d · 2 Jan 23:59');
});
