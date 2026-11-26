import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nodeMatchesPin } from '../src/environment.ts';
import {
  followedNodeVersion,
  nodeVersionRefreshLine,
  nodeVersionSource,
  parseNodePin,
} from '../src/node-version.ts';
import { first, fixtureVscodeConfigText, syntheticHangar } from './fixture.ts';

/**
 * The hangar's Node follows the managed repo's default branch. Properties of the pure half only:
 * the reader runs git against real clones, and the file it writes is a single version line.
 */
const nodeStep = () =>
  first(
    syntheticHangar({ configText: fixtureVscodeConfigText() }).config.repo.install,
    'install step',
  );

test('a repo with no Node step has no source, so the hangar keeps its tracked pin', () => {
  assert.equal(nodeVersionSource(syntheticHangar().config.repo.install, '', 'trunk'), undefined);
});

test('the source is read at origin/<default branch>, resolved from the step dir', () => {
  const step = { ...nodeStep(), dir: 'app', nodeVersionFile: '.nvmrc' };
  assert.deepEqual(nodeVersionSource([step], '', 'trunk'), {
    ref: 'refs/remotes/origin/trunk',
    path: 'app/.nvmrc',
  });
  const atRoot = { ...nodeStep(), dir: '.', nodeVersionFile: '.node-version' };
  assert.equal(nodeVersionSource([atRoot], '', 'trunk')?.path, '.node-version');
});

test('a step with no dir falls back to repo.appDir, as hangar install does', () => {
  const { dir: _dir, ...step } = { ...nodeStep(), nodeVersionFile: '.nvmrc' };
  assert.equal(nodeVersionSource([step], 'client', 'trunk')?.path, 'client/.nvmrc');
});

test('pins parse with a v prefix and whitespace; aliases do not', () => {
  assert.equal(parseNodePin(' v26.13.1\n'), '26.13.1');
  assert.equal(parseNodePin('26'), '26');
  assert.equal(parseNodePin('lts/*'), undefined);
  assert.equal(parseNodePin('node'), undefined);
});

test('a pin below the floor is skipped, not followed', () => {
  assert.equal(followedNodeVersion('22.1.0', 26, 'x').kind, 'skip');
  assert.deepEqual(followedNodeVersion('26.13.1', 26, 'x'), {
    kind: 'version',
    version: '26.13.1',
  });
  assert.deepEqual(followedNodeVersion('28', undefined, 'x'), { kind: 'version', version: '28' });
  assert.equal(followedNodeVersion(undefined, 26, 'x').kind, 'skip');
  assert.equal(followedNodeVersion('lts/*', 26, 'x').kind, 'skip');
});

test('an exact pin is compared exactly, a major by major', () => {
  assert.equal(nodeMatchesPin('26.13.1', '26.13.1'), true);
  assert.equal(nodeMatchesPin('26.13.1', '26.0.0'), false);
  assert.equal(nodeMatchesPin('26', '26.0.0'), true);
  assert.equal(nodeMatchesPin('26', '24.21.0'), false);
  assert.equal(nodeMatchesPin(undefined, '24.21.0'), true);
});

test('the refresh line speaks only when the version moved', () => {
  const followed = { kind: 'version', version: '26.13.1' } as const;
  assert.equal(
    nodeVersionRefreshLine({ followed, previous: '26.13.1', outcome: 'unchanged' }),
    undefined,
  );
  assert.equal(
    nodeVersionRefreshLine({
      followed: { kind: 'skip', reason: 'r' },
      previous: undefined,
      outcome: undefined,
    }),
    undefined,
  );
  const moved = nodeVersionRefreshLine({ followed, previous: '24.21.0', outcome: 'written' }) ?? '';
  assert.match(moved, /26\.13\.1/);
  assert.match(moved, /24\.21\.0/);
  assert.match(moved, /colours sync/);
  const planned = nodeVersionRefreshLine({
    followed,
    previous: undefined,
    outcome: 'would-create',
  });
  assert.match(planned ?? '', /would follow 26\.13\.1/);
});
