import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  headlineOf,
  MIN_RESPONSE_CHARS,
  responseLabel,
  responseMarkdown,
  responsesIn,
} from '../src/agent-responses.ts';
import { responseFile } from '../src/commands/key.ts';

const long = (first: string): string => `${first}\n\n${'a long report '.repeat(40)}`;

const line = (over: Record<string, unknown>): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: 'u-1',
    timestamp: '2026-12-10T12:00:00.000Z',
    message: { content: [{ type: 'text', text: long('# Readiness') }] },
    ...over,
  });

test('a long main-chain text reply is a response, and narration and subagent chatter are not', () => {
  const text = [
    line({ uuid: 'keep' }),
    line({
      uuid: 'short',
      message: { content: [{ type: 'text', text: 'Now running the tests.' }] },
    }),
    line({ uuid: 'side', isSidechain: true }),
    line({ uuid: 'tool', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
    line({ uuid: 'user', type: 'user' }),
    'not json at all "type":"assistant"',
  ].join('\n');
  const found = responsesIn(text, 'abcdef0123456789');
  assert.deepEqual(
    found.map((r) => r.id),
    ['keep'],
  );
  const [first] = found;
  assert.ok(first !== undefined);
  assert.equal(first.session, 'abcdef01');
  assert.ok(first.text.length >= MIN_RESPONSE_CHARS);
});

test('the text blocks of one entry join, and replies come oldest first', () => {
  const two = line({
    uuid: 'two',
    timestamp: '2026-12-10T13:00:00.000Z',
    message: {
      content: [
        { type: 'text', text: long('First') },
        { type: 'thinking', thinking: 'x' },
        { type: 'text', text: 'Second block.' },
      ],
    },
  });
  const found = responsesIn(`${two}\n${line({ uuid: 'one' })}`, 's');
  assert.deepEqual(
    found.map((r) => r.id),
    ['one', 'two'],
  );
  assert.ok(found[1]?.text.includes('Second block.'));
});

test('a headline drops markdown marks, and a label and a document name what they are', () => {
  assert.equal(headlineOf('\n## **Verdict:** ready\nbody'), 'Verdict: ready');
  assert.ok(headlineOf('x'.repeat(300)).length <= 100);
  const [r] = responsesIn(line({}), 'abcdef0123');
  assert.ok(r !== undefined);
  assert.match(responseLabel(r), /abcdef01 {2}Readiness {2}\(\d+ chars\)$/);
  const doc = responseMarkdown(r, 'clone_01');
  assert.match(doc, /^# Readiness\n\n_clone_01 · session abcdef01 · /);
  assert.ok(doc.includes('a long report'));
  assert.match(responseFile(r), /^tmp\/\.hangar-ide\/responses\/\d{12}-u-1\.md$/);
});
