import assert from 'node:assert/strict';
import { test } from 'node:test';

import { claudeAtPrompt, lockServes } from '../src/commands/ide-connect.ts';

const RULE = '─'.repeat(60);
const idle = ['⏺ Done.', RULE, '❯ ', RULE, '  ● 251k/1M · Sonnet 5.5', '  ⏵⏵ auto mode on'].join(
  '\n',
);

test('an empty prompt is a session to type into', () => {
  assert.equal(claudeAtPrompt(idle), true);
});

test('a dialog, a running turn and a half-typed prompt are not', () => {
  const dialog = ['⏺ Bash(rm -rf x)', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n');
  assert.equal(claudeAtPrompt(dialog), false);
  assert.equal(claudeAtPrompt(idle.replace('❯ ', '❯ fix the bug')), false);
  assert.equal(claudeAtPrompt(`${idle}\n✻ Working · esc to interrupt`), false);
  assert.equal(claudeAtPrompt(''), false);
  // A numbered list in the reply above is not a dialog, and an IDE marker is not typed text.
  assert.equal(claudeAtPrompt(`1. first point\n${idle}`), true);
  assert.equal(claudeAtPrompt(idle.replace('❯ ', '❯ [⧉ In a.ts]')), true);
});

test('a lock serves the clone when its folder is the clone or inside it, and its pid lives', () => {
  const clone = '/h/clone_02';
  const alive = (): boolean => true;
  const lock = (folders: string[]): unknown => ({ pid: 7, workspaceFolders: folders });
  assert.equal(lockServes(lock([clone]), clone, alive), true);
  assert.equal(lockServes(lock([`${clone}/angular`]), clone, alive), true);
  assert.equal(lockServes(lock(['/h/clone_020']), clone, alive), false);
  assert.equal(
    lockServes(lock([clone]), clone, () => false),
    false,
  );
  assert.equal(lockServes(null, clone, alive), false);
});
