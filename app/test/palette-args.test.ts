import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyKeys, splitArgs, type LineState } from '../src/palette-args.ts';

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

const start: LineState = { text: 'ABC-1 · main · abc1234', suggested: true };

test('Enter takes the suggestion as it stands', () => {
  const out = applyKeys(start, '\r');
  assert.equal(out.done, 'accept');
  assert.equal(out.state.text, start.text);
});

test('any other key clears the whole suggestion and is taken as text', () => {
  const out = applyKeys(start, 'f');
  assert.deepEqual(out.state, { text: 'f', suggested: false });
  assert.equal(out.done, undefined);
  const typed = applyKeys(out.state, 'ix\r');
  assert.equal(typed.done, 'accept');
  assert.equal(typed.state.text, 'fix');
  // A paste arrives as one chunk and replaces the suggestion too.
  assert.equal(applyKeys(start, 'pasted words').state.text, 'pasted words');
});

test('Backspace clears a suggestion at once, and then removes one character', () => {
  const cleared = applyKeys(start, '\x7f');
  assert.deepEqual(cleared.state, { text: '', suggested: false });
  assert.equal(applyKeys({ text: 'ab', suggested: false }, '\x7f').state.text, 'a');
});

test('Esc and C-c cancel, and an arrow key leaves the suggestion alone', () => {
  assert.equal(applyKeys(start, '\x1b').done, 'cancel');
  assert.equal(applyKeys(start, '\x03').done, 'cancel');
  const arrow = applyKeys(start, '\x1b[D');
  assert.equal(arrow.done, undefined);
  assert.deepEqual(arrow.state, start);
});
