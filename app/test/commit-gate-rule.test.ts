import assert from 'node:assert/strict';
import { test } from 'node:test';

import { claudeLocalMdContent, commitGateSection } from '../src/clone-config.ts';
import { cloneAt } from '../src/fleet.ts';
import { fixtureConfigText, syntheticHangar } from './fixture.ts';

test('the identity file names every locking skill, and only verbs that keep the gate on', () => {
  const hangar = syntheticHangar();
  const text = commitGateSection(hangar).join('\n');
  for (const name of hangar.config.commitGate.lockingSkills) {
    assert.ok(text.includes(`\`/${name}\``), `missing /${name}`);
  }
  // `status` first: the hook refuses `lock` and `arm` while the gate is armed.
  assert.ok(text.indexOf('hangar-commit-gate status') < text.indexOf('hangar-commit-gate lock'));
  assert.match(text, /hangar-commit-gate lock`/);
  assert.match(text, /hangar-commit-gate arm`/);
  // `toggle` would switch the gate off on a second run, and the gate refuses it to an agent.
  assert.doesNotMatch(text, /hangar-commit-gate (?:toggle|release|unlock)/);
  assert.ok(claudeLocalMdContent(cloneAt(hangar, 1)).includes(text));
});

test('a hangar with no locking skills says nothing about them', () => {
  const without = syntheticHangar({
    configText: fixtureConfigText().replace(/^commitGate:\n(?: {2}.*\n)+/m, ''),
  });
  assert.deepEqual(without.config.commitGate.lockingSkills, []);
  assert.deepEqual(commitGateSection(without), []);
  assert.doesNotMatch(
    claudeLocalMdContent(cloneAt(without, 1)),
    /lockingSkills|commit gate on first/,
  );
});

test('a skill name with a leading slash is refused', () => {
  assert.throws(() =>
    syntheticHangar({
      configText: fixtureConfigText().replace('- fixture-review', '- /fixture-review'),
    }),
  );
});
