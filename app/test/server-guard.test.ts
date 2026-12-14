import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  hasServerGuardHook,
  serverGuardHookCommand,
  serverVerbAllows,
  withServerGuardHook,
  type SettingsJson,
} from '../src/clone-config.ts';
import { cloneAt } from '../src/fleet.ts';
import { syntheticHangar } from './fixture.ts';

/*
 * `bin/hangar-server-guard` is tested by RUNNING it, for `hangar-exec-guard`'s reason: it lives
 * outside `app/`, so nothing typechecks or lints it, and a second copy of its matcher here would
 * pass while the artifact is broken. The spellings are handed in as the hook line hands them.
 */

const GUARD = fileURLToPath(new URL('../../bin/hangar-server-guard', import.meta.url));
const ARGS = [
  '--prefix',
  'wt-',
  '--role',
  'web',
  'pnpm run start',
  'pnpm run start:*',
  'ng serve',
  '--role',
  'book',
  'pnpm run storybook',
  'ng run *:storybook',
];

const verdict = (command: string, cwd = '/nowhere'): string | undefined => {
  const res = spawnSync(GUARD, ARGS, {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `the guard exited ${String(res.status)}: ${res.stderr}`);
  if (!res.stdout.includes('"deny"')) return undefined;
  const parsed = JSON.parse(res.stdout) as {
    hookSpecificOutput: { permissionDecisionReason: string };
  };
  return parsed.hookSpecificOutput.permissionDecisionReason;
};

test('the guard refuses a dev server started in the shell, however it is spelled', () => {
  for (const command of [
    'pnpm start',
    'pnpm run start',
    'cd app && pnpm start',
    'pnpm --dir app start',
    'WEB_PORT=4205 pnpm run start:env:dev',
    'npx ng serve --port 4202',
    'pnpm exec ng serve',
    'nohup pnpm start > /dev/null 2>&1 &',
    'bash -c "cd app && pnpm run storybook"',
    'pnpm storybook',
    'ng run shop:storybook --host localhost',
  ]) {
    assert.ok(verdict(command) !== undefined, command);
  }
});

test('the guard lets through what only mentions a server, or is a different script', () => {
  for (const command of [
    'pnpm run storybook:test',
    'pnpm run build-storybook',
    'pnpm test',
    'git commit -m "start it with pnpm start"',
    'echo pnpm start',
    'grep -rn "ng serve" src',
    'hangar servers start 2 --role web',
    'pnpm run build',
  ]) {
    assert.equal(verdict(command), undefined, command);
  }
});

test('the refusal names the exact line for the clone the session is in', () => {
  const reason = verdict(
    'pnpm start',
    `${fileURLToPath(new URL('../../', import.meta.url))}wt-07/app`,
  );
  assert.match(reason ?? '', /hangar servers start 7 --role web/);
  assert.match(reason ?? '', /hangar open 7/);
  // Outside a clone there is no index to name, and the reason says where to find it.
  assert.match(verdict('pnpm run storybook') ?? '', /servers start <this clone/);
});

test('the guard fails open on a payload it cannot read', () => {
  const res = spawnSync(GUARD, ARGS, { input: 'not json', encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
});

test('the hook line carries every role that starts, and reconciles to exactly one', () => {
  const hangar = syntheticHangar();
  const line = serverGuardHookCommand(hangar);
  assert.ok(line !== undefined, 'the fixture declares a start command');
  for (const role of hangar.config.ports.roles) {
    if (role.start !== undefined) assert.ok(line.includes(`--role ${role.id} `), role.id);
  }
  const stale: SettingsJson = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: '/old/bin/hangar-server-guard' }] },
      ],
    },
  };
  assert.ok(!hasServerGuardHook(hangar, stale), 'a line from another config is stale');
  const fixed = withServerGuardHook(hangar, withServerGuardHook(hangar, stale));
  assert.ok(hasServerGuardHook(hangar, fixed));
  assert.equal(fixed.hooks?.['PreToolUse']?.length, 1, 'replaced, never duplicated');
});

test('the own-server allows name the clone, so a sibling still asks', () => {
  const hangar = syntheticHangar();
  assert.deepEqual(serverVerbAllows(cloneAt(hangar, 2)), [
    'Bash(hangar servers start 2 --role:*)',
    'Bash(hangar servers stop 2 --role:*)',
  ]);
});
