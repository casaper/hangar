import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { defaultSettings, personalToolAllows } from '../src/clone-config.ts';
import { cloneAt } from '../src/fleet.ts';
import { syntheticHangar, THIS_REPOS_TICKET_PREFIX } from './fixture.ts';

/**
 * The two standalone helpers in `bin/`, which no builder renders and no capture holds.
 *
 * `gated/` pins what the CLI WRITES. These two are written by hand and shipped as files, so
 * nothing in the golden net would move if one of them started naming a company, a ticket or a
 * branch -- and both carry prose aimed at an agent, which is exactly the text that tends to. The
 * assertions below are the only thing standing between that prose and the tracked tree.
 */
const binDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin');

const script = (name: string): string => readFileSync(join(binDir, name), 'utf8');

type GateState = {
  locked?: boolean;
  armed?: boolean;
  branch?: string;
  ticket?: string | null;
} | null;
type Decision = { op: string; why?: string; replaces?: string };

/** What the gate's initial-plan-commit check asks of the repository, each as a call. */
type PlanFacts = {
  cwd: string;
  plansDir: string;
  ticket: string | null;
  staged: () => { status: string; path: string }[];
  inHead: (path: string) => boolean;
  messageFile: (path: string) => string;
};

/** The gate's pure half -- it exports it when required rather than run. */
const gate = createRequire(import.meta.url)(join(binDir, 'hangar-commit-gate')) as {
  GATE_STATE: RegExp;
  commits: (command: string) => boolean;
  releasesGate: (command: string) => boolean;
  renamesBranch: (command: string) => boolean;
  initialPlanCommit: (command: string, facts: PlanFacts) => { ok: boolean; why?: string };
  planItems: (text: string) => { open: string[]; partial: string[]; done: number };
  toggleDecision: (facts: {
    branch: string;
    isDefault: boolean;
    unlockableWhy: string | null;
    state: GateState;
  }) => Decision;
};

/**
 * Literals belonging to the repository this hangar happens to manage.
 *
 * The same list `generic-text.test.ts` guards the builders with, and for the same reason: a
 * hangar manages any repo, so a helper that names this one is wrong in every other.
 */
const THIS_REPOS_OWN = [
  'dvb',
  THIS_REPOS_TICKET_PREFIX,
  'clone_0',
  'angular/',
  'bitbucket',
  'jira',
] as const;

for (const name of ['hangar-waypoint', 'hangar-commit-gate']) {
  test(`${name} names no repository, ticket or organisation`, () => {
    const text = script(name).toLowerCase();
    for (const literal of THIS_REPOS_OWN) {
      assert.ok(!text.includes(literal.toLowerCase()), `${name} names "${literal}"`);
    }
  });
}

test('the waypoint ref namespace is the hangar’s, not this fleet’s', () => {
  /*
   * The one literal the port had to change. Upstream this was `refs/dvb-waypoints/<branch>`,
   * which names the repo it was built in -- harmless there and wrong in a tool that ships.
   */
  const text = script('hangar-waypoint');
  assert.match(text, /refs\/hangar-waypoints/);
  assert.ok(!text.includes('dvb-waypoints'));
});

test('the commit gate suspends committing without naming another repo’s rule numbering', () => {
  /*
   * The version this was ported from opened its banner by suspending three of its repo's
   * NUMBERED workflow rules. That text is wrong in every other repo and breaks the moment the
   * project renumbers, so the generated half says only that the gate is on and what the two
   * permitted next actions are. Project-specific prose belongs in the skill that drives this.
   */
  const text = script('hangar-commit-gate');
  assert.ok(!/Critical Workflow Rule/i.test(text));
  assert.ok(!/Git Workflow Rule/i.test(text));
  // What it must still carry: the field a deny's text actually reaches the agent by.
  assert.match(text, /permissionDecisionReason/);
});

test('the gate guards its own release, because a permission rule cannot', () => {
  /*
   * `Bash(hangar-commit-gate status:*)` in `allow` with no entry for `release` reads like a
   * boundary and is not one. A permission rule matches the START of the command string, so
   * `hangar-commit-gate status && hangar-commit-gate release` begins with the approved prefix.
   * Measured against the real hook before this guard existed: that line, a bare `release`, and
   * `rm .../.hangar/commit-gate/<clone>.json` were ALL allowed.
   *
   * Same finding, same shape and same answer as `hangar-exec-guard`: the rule stays because it
   * refuses more clearly, but the half that holds is the hook, which sees the whole line.
   */
  const text = script('hangar-commit-gate');
  assert.match(text, /GATE_RELEASE/);
  assert.match(text, /GATE_STATE/);

  // The patterns themselves, exactly as the hook applies them. The state guard is matched on the
  // DIRECTORY name rather than a resolved path, so a relative spelling, a glob or a `$HOME` form
  // is caught as well. `toggle` and `hangar key gate` (`C-b C-g`) release a lock as surely as
  // `release` does, under names the first pattern never saw.
  for (const line of [
    'hangar-commit-gate status && hangar-commit-gate release',
    'hangar-commit-gate release',
    'hangar-commit-gate unlock',
    'hangar-commit-gate toggle',
    'hangar key gate 2',
    'hangar --hangar /some/root key gate clone_02',
    '/abs/bin/hangar key gate 2',
  ]) {
    assert.ok(gate.releasesGate(line), `a release escape is not caught: ${line}`);
  }
  // Quoting the verb is still the verb.
  for (const line of ['hangar-commit-gate "release"', "hangar-commit-gate 'unlock'"]) {
    assert.ok(gate.releasesGate(line), `a quoted release escape is not caught: ${line}`);
  }
  for (const line of [
    'rm -rf .hangar/commit-gate',
    'echo x > $HOME/h/.hangar/commit-gate/c.json',
    // The directory that holds it, whole or globbed.
    'rm -rf ../.hangar',
    'rm -rf /h/.hangar/*',
  ]) {
    assert.ok(gate.GATE_STATE.test(line), `a state-file escape is not caught: ${line}`);
  }
  // Reading is not escaping, and ordinary work must stay untouched on the hot path.
  for (const line of [
    'hangar-commit-gate status',
    'git status',
    'npm test',
    'hangar key fetch 2',
    'hangar status 2',
  ]) {
    assert.ok(!gate.releasesGate(line) && !gate.GATE_STATE.test(line), `wrongly caught: ${line}`);
  }
});

test('the gate reads a commit and a branch rename wherever the shell would run one', () => {
  // Each of these passes a pattern that wants `git` right after a line start or `&&`/`;`.
  for (const line of [
    'git commit -m x',
    'true | git commit -m x',
    '(git commit -m x)',
    'GIT_EDITOR=true git commit',
    'env git commit',
    '/usr/bin/git commit',
    'git --git-dir .git commit',
    'git -C /x -c user.name=a commit --amend',
    'ls && git commit -F /tmp/m',
  ]) {
    assert.ok(gate.commits(line), `a commit is not caught: ${line}`);
  }
  for (const line of [
    'echo "then git commit"',
    'git log --grep commit',
    'git status',
    'cat commit.txt',
    'grep -n "git commit" a.md',
  ]) {
    assert.ok(!gate.commits(line), `wrongly read as a commit: ${line}`);
  }
  for (const line of ['git branch -m new', 'git branch -M old new', 'git branch --move a b']) {
    assert.ok(gate.renamesBranch(line), `a rename is not caught: ${line}`);
  }
  for (const line of ['git branch', 'git branch --merged', 'git branch -c a b', 'git branch -a']) {
    assert.ok(!gate.renamesBranch(line), `wrongly read as a rename: ${line}`);
  }
});

test('the gate toggle has an answer for every state, and never drops a lock silently', () => {
  const on = (branch: string, isDefault: boolean, state: GateState, why: string | null = null) =>
    gate.toggleDecision({ branch, isDefault, unlockableWhy: why, state });
  // The default branch arms and disarms; a lock elsewhere is never dropped from there.
  assert.equal(on('main', true, null).op, 'arm');
  assert.equal(on('main', true, { armed: true, ticket: null }).op, 'disarm');
  assert.equal(on('main', true, { armed: true, ticket: 'ABC-1' }).op, 'disarm');
  const refused = on('main', true, { locked: true, branch: 'feature/x' });
  assert.equal(refused.op, 'refuse');
  assert.match(refused.why ?? '', /feature\/x/);
  // A branch that cannot carry a lock is refused with the gate's own reason.
  assert.deepEqual(on('release/1', false, null, 'release/1 -- protected'), {
    op: 'refuse',
    why: 'release/1 -- protected',
  });
  // A lockable branch: release here, lock otherwise -- and say what a lock replaces.
  assert.equal(on('feature/x', false, { locked: true, branch: 'feature/x' }).op, 'release');
  assert.equal(on('feature/x', false, null).op, 'lock');
  assert.match(
    on('feature/y', false, { locked: true, branch: 'feature/x' }).replaces ?? '',
    /lock on feature\/x/,
  );
  assert.match(on('feature/y', false, { armed: true, ticket: 'ABC-1' }).replaces ?? '', /ABC-1/);
});

test('restore is pre-approved whole, and the gate only to be read', () => {
  /*
   * The asymmetry is the security property, so it is asserted rather than left to review. A
   * `Bash(hangar-commit-gate:*)` here would let an agent release the gate it is being held by,
   * which is the one thing the gate exists to prevent.
   */
  const allows = personalToolAllows();
  assert.ok(allows.includes('Bash(hangar-waypoint:*)'));
  assert.ok(allows.includes('Bash(hangar-commit-gate status:*)'));
  assert.ok(
    !allows.some((entry) => entry.includes('hangar-commit-gate:')),
    'the gate must not be allowed whole — lock/release/unlock have to ask',
  );
});

test('the whole-tree spellings the upstream guard let through are refused', () => {
  /*
   * `restore`'s no-paths guard does not bound the blast radius on its own. Measured against a
   * real repo: `.` is rejected by `missingFrom`, so it LOOKS as though a root revert is already
   * impossible -- but `./` and the empty string both resolve to the root tree, exit 0, sail past
   * the check and hand `git restore` the entire working tree. With `Bash(hangar-waypoint:*)`
   * pre-approved that happens with no prompt.
   */
  const text = script('hangar-waypoint');
  assert.match(text, /REPO_ROOT_PATHS/);
  for (const spelling of ["''", "'.'", "'./'", "'/'"]) {
    assert.ok(text.includes(spelling), `the root-path guard does not cover ${spelling}`);
  }
  // And the guard must run BEFORE anything is written, or a refusal still burns a waypoint slot.
  const guardAt = text.indexOf('revertsWholeTree(path, root)');
  const writeAt = text.indexOf("git(['rev-parse', entry(index)]");
  assert.ok(guardAt !== -1 && writeAt !== -1);
  assert.ok(guardAt < writeAt, 'the whole-tree guard must precede resolving and writing');
});

/**
 * The publish refusal, exercised against the real guard.
 *
 * These cases live in a test FILE rather than a shell probe for a reason worth knowing: the guard
 * runs on every Bash call in this repo too, and it cannot tell a command from data -- so a probe
 * whose own command line spelled these out was denied by the thing it was testing. A file is read
 * by the runner and never appears on a command line, so the literals are safe here.
 */
const guardSays = (command: string): boolean => {
  const out = execFileSync('node', [join(binDir, 'hangar-exec-guard')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
  });
  return out.trim() !== '';
};

test('publishing is refused in every spelling, and nothing else is', () => {
  for (const command of [
    'git push',
    'git push --force origin main',
    'git push --force-with-lease',
    // The spelling a permission rule cannot hold: a rule matches the START of the string.
    'cd /elsewhere && git -C /x push',
    'git send-pack origin',
    'gh pr create --fill',
    'gh pr merge 42',
    '/usr/bin/git push',
    // hangar's own two forge writers, `-y` being the spelling that skips their confirmation.
    'hangar pr create -y',
    'hangar pr update 2 --ready -y',
    'cd /x && hangar --hangar /h pr create',
    'node app/src/cli.ts pr update',
    // A dry run elsewhere on the line is not this invocation's.
    'hangar pr create -y && ls -n',
    // Nor is a `-n` inside a quoted argument: the shell hands the title over as one word.
    'hangar pr create -y --title "fix -n flag"',
    "hangar push 1 --message '-n'",
    // gh's own alias for `create`, and the API it wraps.
    'gh pr new --fill',
    'gh api repos/o/r/pulls -f head=x -f base=main',
    'gh api --method POST repos/o/r/pulls/7/merge',
    'gh release create v1.0.0',
    // A global option whose value would otherwise be read as the subcommand.
    'git --namespace x push',
    'git --config-env a=B push',
    // An alias defined on the command line.
    'git -c alias.p=push p',
    'git -c "alias.p=!git push" p',
  ]) {
    assert.ok(guardSays(command), `publishing was ALLOWED: ${command}`);
  }

  // False positives matter as much: a guard that blocks ordinary work gets switched off.
  for (const command of [
    'git status',
    'git log --grep=push',
    'git commit -m "prepare to push"',
    'cat src/push.ts',
    'npm run push-docs',
    'git fetch origin',
    'gh pr view 42',
    'docker exec -it c sh',
    'hangar pr create -n',
    'hangar pr update --dry-run',
    'hangar pr refresh',
    'hangar status 2',
    'hangar pr create -n --title "a title"',
    'gh pr view 7 --json title',
    'gh api repos/o/r/pulls/7',
    'gh api -X GET repos/o/r/pulls -f state=open',
    'gh release view v1.0.0',
    'git -c core.pager=cat log',
    'git --namespace x log',
    'git log --grep release',
  ]) {
    assert.ok(!guardSays(command), `ordinary work was denied: ${command}`);
  }
});

test('the rewrite tool refuses published history and never publishes', () => {
  /*
   * `hangar-rewrite` exists because a blanket "never rewrite" rule is a proxy for the thing that
   * actually matters -- never rewrite what other people already have. It enforces the real rule
   * instead of the proxy, so the proxy's protection is kept rather than traded away.
   *
   * These assert the properties are IN the script; the refusals themselves were exercised
   * against a live repo (a published HEAD, and three remote-reaching argument forms).
   */
  const text = script('hangar-rewrite');
  assert.match(
    text,
    /branch.*--remotes.*--contains|--remotes/,
    'it must ask git what is published',
  );
  assert.match(text, /refusePublished/);
  assert.match(text, /REMOTE_REACHING|REMOTE_WORDS/);
  // Every rewrite is undoable, which is what makes the capability safe to have at all.
  assert.match(text, /hangar-waypoint/);
  /*
   * It must build no publishing invocation of its own. Asserted on the CALL shape rather than on
   * the words: the script necessarily contains `push` and `send-pack` inside the pattern that
   * REFUSES them, and a naive substring check fails on its own guard -- which it did, first try.
   */
  for (const call of ["run(['push'", "['push',", '"push"', "'push']"]) {
    assert.ok(!text.includes(call), `the rewrite tool builds a publish: ${call}`);
  }
});

test('the rewrite tool rebases only an unpublished range, and never leaves one stopped', () => {
  /*
   * A repo that forbids `git rebase` forbids `--abort` and `--continue` with it, so a session left
   * mid-rebase has no way out through git. The verb aborts on conflict and exits 2 for "merge
   * instead". Checking HEAD alone would let one local commit on top of pushed ones through, so the
   * whole range is checked. Both were exercised against a scratch upstream and clone.
   */
  const text = script('hangar-rewrite');
  const verb = /const rebase = [\s\S]*?\n};\n/.exec(text)?.[0] ?? '';
  assert.ok(verb !== '', 'the rebase verb must exist');
  assert.match(verb, /refusePublishedRange\(/);
  assert.match(verb, /waypoint\(/);
  assert.match(verb, /'rebase', '--abort'/);
  assert.match(verb, /process\.exit\(2\)/);
  assert.match(text, /--not', '--remotes'/);
  // `autosquash` replays a range too, so it owes both properties for the same reasons.
  const squash = /const autosquash = [\s\S]*?\n};\n/.exec(text)?.[0] ?? '';
  assert.match(squash, /refusePublishedRange\(/);
  assert.match(squash, /'rebase', '--abort'/);
});

test('the rewrite status lists exactly the commits no remote holds', () => {
  /*
   * `git log --not --remotes` with no positive revision lists nothing at all, so without `HEAD`
   * `status` tells every repo that all of its history is published and nothing can be
   * rewritten. The verbs ask per commit and would still work, but the report would steer toward
   * correcting forward. A repo with one published commit and one local one tells the two apart.
   */
  const root = mkdtempSync(join(tmpdir(), 'hangar-rewrite-'));
  try {
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    const commit = (cwd: string, message: string): void => {
      git(
        cwd,
        '-c',
        'user.email=t@e.invalid',
        '-c',
        'user.name=t',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        message,
      );
    };
    const upstream = join(root, 'upstream');
    const work = join(root, 'work');
    execFileSync('git', ['init', '-q', '-b', 'main', upstream]);
    commit(upstream, 'published commit');
    execFileSync('git', ['clone', '-q', upstream, work]);
    const status = (): string =>
      execFileSync('node', [join(binDir, 'hangar-rewrite'), 'status'], {
        cwd: work,
        encoding: 'utf8',
      });

    assert.match(status(), /Nothing here is unpublished/);
    commit(work, 'local commit');
    const out = status();
    assert.match(out, /local commit/);
    assert.doesNotMatch(out, /published commit/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the rewrite tool is deliberately NOT pre-approved', () => {
  // "Only if I ask for it" is enforced by absence: with no allow entry, every call prompts.
  assert.ok(
    !personalToolAllows().some((entry) => entry.includes('hangar-rewrite')),
    'rewriting history must ask every time',
  );
});

test('both hooks are wired into a clone, and the gate on both events', () => {
  const hangar = syntheticHangar();
  const settings = defaultSettings(cloneAt(hangar, 1));
  const commands = (event: string): string[] =>
    (settings.hooks?.[event] ?? []).flatMap((matcher) => matcher.hooks.map((h) => h.command));

  // Absolute, because a hook's PATH is whatever the session started with.
  assert.ok(commands('PreToolUse').some((c) => c.endsWith('/bin/hangar-commit-gate')));
  assert.ok(commands('SessionStart').some((c) => c.endsWith('/bin/hangar-commit-gate')));
  // Half a gate is the worst of the three states: a deny in a session never told why.
  assert.equal(
    commands('PreToolUse').filter((c) => c.endsWith('hangar-commit-gate')).length,
    1,
    'exactly one gate hook per event',
  );
});

/**
 * The one commit a lock lets through: the branch's initial plan commit. The hook is probed end to
 * end from a scratch copy (root-tools.md); this holds the pure verdict to the same cases, and adds
 * what a probe cannot stage -- a fact that throws must deny, because the rest of the gate fails
 * open and this exception must not.
 */
const PLAN = '.claude/plans/p.md';
const planFacts = (over: Partial<PlanFacts> = {}): PlanFacts => ({
  cwd: '',
  plansDir: '.claude/plans',
  ticket: 'ABC-1323',
  staged: () => [],
  inHead: () => false,
  messageFile: () => 'chore(plan): ABC-1323 add the implementation plan\n',
  ...over,
});
const SUBJECT = "'chore(plan): ABC-1323 add the implementation plan'";

test('the initial plan commit passes in its three spellings, and only those', () => {
  const allowed: [string, PlanFacts][] = [
    [`git add -f ${PLAN} && git commit -m ${SUBJECT} -m 'body'`, planFacts()],
    [`git commit -q -m ${SUBJECT}`, planFacts({ staged: () => [{ status: 'A', path: PLAN }] })],
    ['git commit -F /x/msg', planFacts({ staged: () => [{ status: 'A', path: PLAN }] })],
    [`git add --force plans/p.md && git commit -m ${SUBJECT}`, planFacts({ cwd: '.claude' })],
  ];
  for (const [line, facts] of allowed)
    assert.ok(gate.initialPlanCommit(line, facts).ok, `refused: ${line}`);
});

test('every other commit stays denied, plan commits included', () => {
  const add = `git add -f ${PLAN}`;
  const one = planFacts({ staged: () => [{ status: 'A', path: PLAN }] });
  const denied: [string, PlanFacts][] = [
    [`${add} && git commit -m 'chore(plan): ABC-9 add the plan'`, planFacts()],
    [`${add} && git commit -m "$(cat <<'X'\nx\nX\n)"`, planFacts()],
    [`${add} && git commit -m "\`id\`"`, planFacts()],
    [`${add} && git commit -a -m ${SUBJECT}`, planFacts()],
    [`git commit --amend -m ${SUBJECT}`, one],
    [`git commit --allow-empty -m ${SUBJECT}`, one],
    [`git commit -m ${SUBJECT} -- src`, one],
    [`${add}; git commit -m ${SUBJECT}`, planFacts()],
    [`git add src/a.ts && ${add} && git commit -m ${SUBJECT}`, planFacts()],
    [`git add -f .claude/plans/*.md && git commit -m ${SUBJECT}`, planFacts()],
    [`git add -f :/x.md && git commit -m ${SUBJECT}`, planFacts()],
    [`git add -f ../x/.claude/plans/p.md && git commit -m ${SUBJECT}`, planFacts()],
    [`GIT_INDEX_FILE=x git commit -m ${SUBJECT}`, one],
    [`git -C .. commit -m ${SUBJECT}`, one],
    [`git commit -m ${SUBJECT}`, planFacts()],
    [`git commit -F -`, one],
    [
      `${add} && git commit -m ${SUBJECT}`,
      planFacts({ staged: () => [{ status: 'A', path: 'src/a.ts' }] }),
    ],
    [`git commit -m ${SUBJECT}`, planFacts({ staged: () => [{ status: 'M', path: PLAN }] })],
    [`git commit -m ${SUBJECT}`, planFacts({ staged: () => [{ status: 'A', path: 'docs/p.md' }] })],
    [
      `git commit -m ${SUBJECT}`,
      planFacts({ staged: () => [{ status: 'A', path: '.claude/plans/a/p.md' }] }),
    ],
    [`${add} && git commit -m ${SUBJECT}`, planFacts({ inHead: () => true })],
    [`git rm ${PLAN} && git commit -m ${SUBJECT}`, planFacts()],
  ];
  for (const [line, facts] of denied)
    assert.ok(!gate.initialPlanCommit(line, facts).ok, `let through: ${line}`);
});

test('a fact that cannot be read denies, rather than opening the gate', () => {
  const boom = () => {
    throw new Error('odd repository state');
  };
  const verdict = gate.initialPlanCommit(
    `git add -f ${PLAN} && git commit -m ${SUBJECT}`,
    planFacts({ staged: boom }),
  );
  assert.equal(verdict.ok, false);
  assert.ok(
    !gate.initialPlanCommit(
      'git commit -F m',
      planFacts({ messageFile: boom, staged: () => [{ status: 'A', path: PLAN }] }),
    ).ok,
  );
});

test('a lock with no ticket checks the staged set alone', () => {
  const facts = planFacts({ ticket: null, staged: () => [{ status: 'A', path: PLAN }] });
  assert.ok(gate.initialPlanCommit("git commit -m 'add the plan'", facts).ok);
});

test('status reads a plan checklist up to the next heading', () => {
  const items = gate.planItems(
    [
      '# Plan items',
      '',
      '- [x] [A](#a) - one',
      '  - [~] [B](#b) - two',
      '- [ ] [C](#c) - three',
      '- [X] plain item - four',
      '',
      '## A',
      '- [ ] [Not an item](#n)',
    ].join('\n'),
  );
  assert.deepEqual(items, { open: ['C'], partial: ['B'], done: 2 });
  assert.deepEqual(gate.planItems('# Other\n- [ ] x'), { open: [], partial: [], done: 0 });
});
