import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import type { ClaudeTranscript } from '../src/claude-sessions.ts';
import {
  CLAUDE_WINDOW,
  claudeWindowCommand,
  describeResume,
  resolveClaudeBinary,
  SHELL_WINDOW,
  shimPath,
} from '../src/commands/up.ts';
import { syntheticHangar } from './fixture.ts';

/**
 * `hangar up`'s pure half.
 *
 * **A golden capture cannot reach any of this**: the command's output is a live tmux server and
 * an attached terminal. What it gets right or wrong is which command a window runs and which
 * session it resumes, and the failures are all "runs, and does the wrong thing quietly":
 *
 * - a window running a bare `claude`, which a tmux server's inherited PATH can resolve to the
 *   real binary -- a session in no mode at all, under the window's badge;
 * - `resolveClaudeBinary` finding the shim and reporting Claude Code installed when it is not.
 *
 * The mode's own flags, and their order ahead of `--resume`, are the shim's and are held by
 * `claude-shim.test.ts`. Properties rather than snapshots, per this package's convention.
 */

const hangar = syntheticHangar();

const transcript = (over: Partial<ClaudeTranscript>): ClaudeTranscript => ({
  id: 'id',
  file: '/x.jsonl',
  cwd: hangar.root,
  branch: undefined,
  title: undefined,
  firstPrompt: undefined,
  lastPrompt: undefined,
  startedAt: undefined,
  modifiedAtMs: 0,
  lastActiveAtMs: 0,
  bytes: 0,
  live: false,
  ...over,
});

test('Claude and the shell get windows of their own', () => {
  assert.notEqual(CLAUDE_WINDOW, SHELL_WINDOW);
});

test('a Claude window runs the shim by absolute path, and --resume comes after it', () => {
  const fresh = claudeWindowCommand(hangar, undefined);
  assert.equal(fresh, shimPath(hangar));
  assert.ok(fresh.startsWith(`${hangar.root}/`), 'a window must never run a bare claude');
  assert.equal(shimPath(hangar), join(hangar.root, '.local', 'bin', 'claude'));

  const resumed = claudeWindowCommand(hangar, 'abc-123');
  assert.equal(resumed, `${shimPath(hangar)} --resume abc-123`);
});

test('every fallback to a fresh session is a warning, and a resume is not', () => {
  const session = transcript({ id: 'abcdef1234', title: 'fix the bar' });
  const resume = describeResume({ kind: 'resume', session }, false);
  assert.equal(resume.warn, false);
  assert.ok(resume.text.includes('fix the bar') && resume.text.includes('abcdef12'));

  for (const choice of [
    { kind: 'live', session },
    { kind: 'gone', session },
    { kind: 'none' },
  ] as const) {
    assert.equal(describeResume(choice, true).warn, true, choice.kind);
  }
  // A running session is attached to, not resumed into -- a fact, not a warning.
  assert.equal(describeResume({ kind: 'window-exists' }, false).warn, false);
});

test('the proxy directory is skipped, so the shim can never resolve to itself', () => {
  const shim = join(hangar.root, '.local', 'bin');
  // Nothing exists under a synthetic root, so the honest answer is "not found" -- and the
  // property under test is that the shim is not it.
  assert.equal(resolveClaudeBinary(shim, hangar.root), undefined);
  assert.notEqual(resolveClaudeBinary(`${shim}:/usr/bin`, hangar.root), join(shim, 'claude'));
  assert.equal(resolveClaudeBinary(undefined, hangar.root), undefined);
  assert.equal(resolveClaudeBinary('', hangar.root), undefined);
});

test('a real binary on PATH is found, and the shim ahead of it does not shadow it', () => {
  // `/usr/bin/env` exists everywhere this suite runs, so it stands in for `claude`: the question
  // is only which DIRECTORY the walk accepts, never what the file is.
  const shim = join(hangar.root, '.local', 'bin');
  assert.equal(resolveClaudeBinary('/usr/bin', hangar.root, 'env'), '/usr/bin/env');
  assert.equal(resolveClaudeBinary(`${shim}:/usr/bin`, hangar.root, 'env'), '/usr/bin/env');
});
