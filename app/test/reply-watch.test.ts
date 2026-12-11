import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentResponse } from '../src/agent-responses.ts';
import { pickWatchedReply } from '../src/commands/key.ts';

const reply = (id: string, atMs: number): AgentResponse => ({
  id,
  session: 'abcd1234',
  atMs,
  text: id,
});

test('nothing newer than the paste is not a reply to it', () => {
  assert.equal(pickWatchedReply([reply('old', 100)], 200, 0, 1_000_000), undefined);
});

test('a reply is held back until the transcript has been quiet', () => {
  const rows = [reply('report', 500)];
  assert.equal(pickWatchedReply(rows, 200, 990_000, 1_000_000, 15_000), undefined);
  assert.equal(pickWatchedReply(rows, 200, 900_000, 1_000_000, 15_000)?.id, 'report');
});

test('the latest long reply wins over the narration before it', () => {
  const rows = [reply('report', 900), reply('narration', 400), reply('before', 100)];
  assert.equal(pickWatchedReply(rows, 200, 0, 1_000_000)?.id, 'report');
});
