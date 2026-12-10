import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  defaultSettings,
  hasRetiredPlansHook,
  settingsContentFor,
  withoutPlansHook,
} from '../src/clone-config.ts';
import { cloneAt } from '../src/fleet.ts';
import { syntheticHangar } from './fixture.ts';

/**
 * The retired `plans collect` hook: no builder writes it, and the repair takes it out of a clone
 * that still has it without touching anything else.
 */

const hangar = syntheticHangar();
const retired = (command: string) => ({
  hooks: { SessionEnd: [{ hooks: [{ type: 'command' as const, command, timeout: 60 }] }] },
});
const ours = `${hangar.root}/bin/hangar --hangar ${hangar.root} plans collect --quiet`;

test('no clone settings builder writes the plans hook any more', () => {
  const clone = cloneAt(hangar, 1);
  assert.equal(hasRetiredPlansHook(hangar, defaultSettings(clone)), false);
  const merged = JSON.parse(settingsContentFor(clone, retired(ours))) as Parameters<
    typeof hasRetiredPlansHook
  >[1];
  assert.equal(hasRetiredPlansHook(hangar, merged), false, 'a merge kept the retired hook');
});

test('the remover takes out only the retired hook, and keeps a plansDirectory doctor wrote', () => {
  const theirs = '/usr/local/bin/my-plans-collector';
  const settings = {
    plansDirectory: '.claude/plans',
    hooks: {
      SessionEnd: [
        { hooks: [{ type: 'command' as const, command: ours, timeout: 60 }] },
        { hooks: [{ type: 'command' as const, command: theirs, timeout: 5 }] },
      ],
    },
  };
  assert.equal(hasRetiredPlansHook(hangar, settings), true);
  const cleaned = withoutPlansHook(hangar, settings);
  assert.equal(hasRetiredPlansHook(hangar, cleaned), false);
  assert.equal(cleaned.plansDirectory, '.claude/plans');
  assert.deepEqual(
    (cleaned.hooks?.['SessionEnd'] ?? []).flatMap((m) => m.hooks.map((h) => h.command)),
    [theirs],
  );
  // A SessionEnd list left empty is dropped rather than written as `[]`.
  assert.equal(withoutPlansHook(hangar, retired(ours)).hooks?.['SessionEnd'], undefined);
});
