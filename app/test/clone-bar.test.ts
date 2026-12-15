import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { pullRequestLink, ticketLink, tmpLink } from '../src/commands/browse.ts';
import { DETACHED } from '../src/git.ts';
import { cloneAt } from '../src/fleet.ts';
import {
  issueKeyInBranch,
  issueKeyPattern,
  tmuxStatusArtifact,
} from '../src/generate/tmux-status-sh.ts';
import { fixtureConfigText, namesNoMachinePath, syntheticHangar } from './fixture.ts';

/**
 * The three facts on the clone bar: the branch, the ticket key and the pull request.
 *
 * The tmux half cannot be reached from here at all -- what a status line renders needs a server
 * and an attached client, and that is what the live checks in the commit body are for. What IS
 * here is either side of it: the pattern generated INTO the shell, and the links a click opens.
 */

/**
 * The fixture config with its `tracker:` block swapped for another.
 *
 * Surgery on the committed fixture rather than a config written out here: the fixture is the one
 * this repo's gated capture renders from, so a hand-built config would be a second idea of what
 * a valid one looks like -- and the schema would be the only thing to notice they had diverged.
 */
const withTracker = (tracker: string): ReturnType<typeof syntheticHangar> => {
  const text = fixtureConfigText();
  const start = text.indexOf('tracker:');
  const end = text.indexOf('\nrepo:', start);
  return syntheticHangar({ configText: `${text.slice(0, start)}${tracker}${text.slice(end)}` });
};

test('the key pattern comes from tracker.keyPrefixes, and is anchored', () => {
  assert.equal(issueKeyPattern(syntheticHangar()), '^(BE)-[0-9]+');
  const two = withTracker(
    'tracker:\n  kind: jira\n  baseUrl: https://j.invalid\n  keyPrefixes: [UI, PLAT]\n',
  );
  assert.equal(issueKeyPattern(two), '^(UI|PLAT)-[0-9]+');
  // Anchored because the shell matches against TOKENS, not the whole branch: without the `^`,
  // a branch called `feature/XABC-99_x` would report `ABC-99`. `jira.ts` gets that from a
  // lookbehind, which `grep -E` has not got.
  assert.ok(issueKeyPattern(two).startsWith('^'));
});

test('`hangar list` names the same ticket for a branch as the bar does', () => {
  const h = syntheticHangar();
  const branches = [
    'fixes/BE-1323_close_the_tab',
    'feature/XBE-99_x',
    'BE-7',
    'chore/bump_BE_deps',
    'fixes/storefront_ui-BE-12-and-BE-13',
    'feature/be-77_lower_case',
    'master',
  ];
  assert.equal(issueKeyInBranch(h, branches[0] ?? ''), 'BE-1323');
  assert.equal(issueKeyInBranch(h, 'feature/XBE-99_x'), '', 'the anchor holds per token');
  assert.equal(issueKeyInBranch(h, 'feature/be-77_lower_case'), 'BE-77');
  /*
   * The bar's own pipeline, verbatim from the generated script, over the same branches. Two
   * implementations of one rule are only safe while something runs both.
   */
  const pattern = issueKeyPattern(h);
  for (const branch of branches) {
    const shell = execFileSync(
      'sh',
      [
        '-c',
        `printf '%s' "$1" | tr -cs 'A-Za-z0-9-' '\\n' | tr 'a-z' 'A-Z' | grep -oE "$2" | head -1 || true`,
        'sh',
        branch,
        pattern,
      ],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(issueKeyInBranch(h, branch), shell, branch);
  }
  assert.equal(issueKeyInBranch(withTracker('tracker:\n  kind: none\n'), branches[0] ?? ''), '');
});

test('a hangar with no tracker, or no prefixes, gets no ticket field rather than a guess', () => {
  assert.equal(issueKeyPattern(withTracker('tracker:\n  kind: none\n')), '');
  // The interesting one: a tracker with no configured prefixes. `jira.ts` can match any
  // key-shaped token because it carries a sixteen-entry denylist of the ones that are not keys
  // (`UTF-8`, `SHA-256`), and reimplementing that list in shell is the duplicate the generated
  // script exists to avoid. Its own comment says why: a confident link to a ticket that does
  // not exist is worse than saying nothing.
  assert.equal(
    issueKeyPattern(withTracker('tracker:\n  kind: jira\n  baseUrl: https://j.invalid\n')),
    '',
  );
});

test('the script is a self-contained sh at the hangar root, naming no machine path', () => {
  const h = syntheticHangar();
  const artifact = tmuxStatusArtifact(h);
  assert.equal(artifact.path, `${h.root}/clone-tmux-status.sh`);
  assert.equal(artifact.mode, 0o755, 'tmux runs it, so it has to be executable');
  assert.ok(artifact.content.startsWith('#!/bin/sh\n'), 'sh, not bash: it runs from tmux');
  assert.ok(namesNoMachinePath(artifact.content));
  // One arm per field the conf asks for. A missing one is silent by construction -- every
  // failure in this script is `exit 0` with nothing printed, so the bar just goes quiet.
  for (const field of ['footer)', 'ticket)', 'pr)']) {
    assert.ok(artifact.content.includes(`\n${field}\n`), `no case arm for ${field}`);
  }
});

test('the build state is carried by SHAPE, so the bar reads in monochrome', () => {
  /*
   * The property that makes colour safe to use on this line at all. `contrast.test.ts` proves
   * each build colour is legible ON the bar and records that pass and fail are 1.18:1 against
   * each OTHER -- the red/green pair, which is no difference at all to a deuteranope. So the
   * glyphs have to differ, and every one of them has to survive with the colour stripped out.
   */
  const script = tmuxStatusArtifact(syntheticHangar()).content;
  const glyphs = ['pass', 'fail', 'running'].map((state) => {
    const arm = new RegExp(
      `\\n\\s*${state}\\) out="\\$out #\\[fg=[^\\]]+\\](.)#\\[default\\]"`,
    ).exec(script);
    assert.ok(arm?.[1] !== undefined, `no coloured glyph found for ci state ${state}`);
    return arm[1];
  });
  assert.equal(
    new Set(glyphs).size,
    3,
    `the build glyphs are not all distinct: ${glyphs.join('')}`,
  );
  // And none of them is a space or empty, which would make that set trivially satisfiable.
  for (const glyph of glyphs) assert.match(glyph, /\S/);
});

test('the pull-request link is the branch search until the number is known', () => {
  const ref = { workspace: 'acme', repo: 'storefront_ui' };
  const cold = pullRequestLink(ref, 'fixes/BE-12_x', undefined);
  assert.equal(cold.kind, 'url');
  // Not a consolation prize: Bitbucket's list takes a branch query, so this is a correct link
  // whether or not a PR exists -- which is what makes the bar's bare `PR` label honest, and what
  // makes this function total with no network call in it.
  assert.match(cold.url, /pull-requests\/\?query=fixes%2FBE-12_x/);

  const record = {
    branch: 'fixes/BE-12_x',
    id: 852,
    url: 'https://example.invalid/852',
    fetchedAt: 1,
    state: 'open',
    draft: false,
    ci: 'none',
    review: 'none',
    reviewers: 0,
    approvals: 0,
  } as const;
  const known = pullRequestLink(ref, 'fixes/BE-12_x', record);
  assert.deepEqual(known, { kind: 'url', url: 'https://example.invalid/852', what: '#852' });

  /*
   * The negative record -- asked, and this branch has none. Its url IS the search link, so the
   * click still lands somewhere true; what it must never do is announce `#0`, which is the one
   * reading that names a pull request nobody has ever opened.
   */
  const negative = pullRequestLink(ref, 'fixes/BE-12_x', {
    ...record,
    id: 0,
    url: 'https://example.invalid/search',
  });
  assert.equal(negative.kind, 'url');
  assert.notEqual(negative.what, '#0');
  assert.match(negative.url, /query=fixes%2FBE-12_x/);

  // No forge, and a detached HEAD: a reason, never a URL missing its host.
  assert.equal(pullRequestLink(undefined, 'fixes/BE-12_x', undefined).kind, 'none');
  assert.equal(pullRequestLink(ref, DETACHED, undefined).kind, 'none');
});

test('a hangar with no tracker is told so, rather than being handed a keyless link', () => {
  const link = ticketLink(cloneAt(withTracker('tracker:\n  kind: none\n'), 1));
  assert.equal(link.kind, 'none');
  assert.match(link.why, /no tracker/);
});

test('the footer shows the commit gate blocked exactly when the gate itself would block', () => {
  /*
   * The footer arm, run for real against a throwaway hangar: a clone that is a git repo on a
   * branch, and the state file `bin/hangar-commit-gate` writes, in the shape `writeState` writes
   * it. Three states and the one trap -- a lock naming ANOTHER branch, which the gate's own
   * `activeLock` ignores and the footer therefore must too.
   */
  const root = mkdtempSync(join(tmpdir(), 'hangar-gate-'));
  try {
    const h = syntheticHangar({ root });
    const clone = cloneAt(h, 1);
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', clone.path, ...args], { encoding: 'utf8' });
    mkdirSync(clone.path, { recursive: true });
    git('init', '-q', '-b', 'feature/BE-1323_close_the_tab');
    git(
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
      'x',
    );
    const script = join(root, 'status.sh');
    writeFileSync(script, tmuxStatusArtifact(h).content, { mode: 0o755 });
    // A fresh fetch stamp, so the footer starts no background `git fetch` to outlive `root`.
    mkdirSync(h.paths.baseFetch, { recursive: true });
    writeFileSync(join(h.paths.baseFetch, clone.name), String(Math.floor(Date.now() / 1000)));
    mkdirSync(h.paths.commitGateState, { recursive: true });
    const state = join(h.paths.commitGateState, `${clone.name}.json`);
    const footer = (gate?: object): string => {
      rmSync(state, { force: true });
      if (gate !== undefined) writeFileSync(state, `${JSON.stringify(gate, null, 2)}\n`);
      return execFileSync('sh', [script, 'footer', clone.name, clone.path], { encoding: 'utf8' });
    };

    assert.ok(
      footer().startsWith('#[bold] 1#[nobold] ▌ '),
      `the clone by its bare index: ${footer()}`,
    );
    const OPEN = ' │ ◇\u00a0 │ ';
    const BLOCKED = ' │ ◆B │ ● feature/BE-1323_close_the_tab → #[italics]trunk#[noitalics] ';
    // No origin, so no base count; the one commit is unpushed, and the tree is clean.
    assert.ok(
      footer().startsWith('#[bold] 1#[nobold] ▌ ↓? ↑1 │ '),
      `counts always, nothing else: ${footer()}`,
    );
    assert.ok(footer().includes(OPEN), `no state file, committing allowed: ${footer()}`);
    const locked = footer({
      locked: true,
      branch: 'feature/BE-1323_close_the_tab',
      ticket: 'BE-1323',
      locked_at: '2026-01-01T00:00:00.000Z',
    });
    assert.ok(locked.endsWith(BLOCKED), locked);
    const elsewhere = footer({ locked: true, branch: 'feature/BE-7_other', ticket: 'BE-7' });
    assert.ok(elsewhere.includes(OPEN), `a lock on another branch is not this one's: ${elsewhere}`);
    const armed = footer({ armed: true, ticket: 'BE-1323', armed_at: '2026-01-01T00:00:00.000Z' });
    // Armed still lets commits through: it locks the next branch naming its ticket.
    assert.ok(armed.includes(OPEN), armed);

    // Staged, unstaged and untracked: present or absent, never counted, in that order.
    writeFileSync(join(clone.path, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    writeFileSync(join(clone.path, 'a.txt'), 'b\n');
    writeFileSync(join(clone.path, 'b.txt'), 'b\n');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↓? ↑1 + ~ ? │ '), footer());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the footer says how far behind its base a branch is, and fetches only past the TTL', () => {
  /*
   * A clone with a real `origin`: a bare repo on the fixture's default branch (`trunk`). The
   * footer counts against `refs/remotes/origin/*`, so the cases are set up by moving those refs
   * with a real fetch -- the same thing the bar's own background fetch does.
   */
  const root = mkdtempSync(join(tmpdir(), 'hangar-base-'));
  // No inherited `GIT_*`: run from a git hook, `GIT_DIR` would answer for every directory.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  try {
    const h = syntheticHangar({ root });
    const clone = cloneAt(h, 1);
    const origin = join(root, 'origin.git');
    const run = (dir: string, ...args: string[]): string =>
      execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
    const commit = (dir: string, msg: string): string =>
      run(
        dir,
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
        msg,
      );
    execFileSync('git', ['init', '-q', '--bare', '-b', 'trunk', origin], { env });
    mkdirSync(clone.path, { recursive: true });
    run(clone.path, 'init', '-q', '-b', 'trunk');
    run(clone.path, 'remote', 'add', 'origin', origin);
    commit(clone.path, 'base');
    run(clone.path, 'push', '-q', 'origin', 'trunk');
    run(clone.path, 'fetch', '-q', 'origin');
    run(clone.path, 'checkout', '-q', '-b', 'feature/BE-1323_close_the_tab');

    const script = join(root, 'status.sh');
    writeFileSync(script, tmuxStatusArtifact(h).content, { mode: 0o755 });
    const stamp = join(h.paths.baseFetch, clone.name);
    const lock = join(h.paths.baseFetch, `.lock-${clone.name}`);
    const fresh = (): void => {
      mkdirSync(h.paths.baseFetch, { recursive: true });
      writeFileSync(stamp, String(Math.floor(Date.now() / 1000)));
    };
    const footer = (): string =>
      execFileSync('sh', [script, 'footer', clone.name, clone.path], { encoding: 'utf8', env });

    // Origin's trunk moves on by two commits, from a second checkout.
    const other = join(root, 'other');
    execFileSync('git', ['clone', '-q', origin, other], { env });
    const advance = (branch: string, n: number): void => {
      run(other, 'checkout', '-q', branch);
      for (let i = 0; i < n; i++) commit(other, `${branch} ${String(i)}`);
      run(other, 'push', '-q', 'origin', branch);
    };

    fresh();
    assert.ok(
      footer() ===
        '#[bold] 1#[nobold] ▌ ↓0 ↑0 │ ◇\u00a0 │ ● feature/BE-1323_close_the_tab → #[italics]trunk#[noitalics] ',
      footer(),
    );
    advance('trunk', 2);
    assert.ok(
      footer().startsWith('#[bold] 1#[nobold] ▌ ↓0 ↑0 │ '),
      'no fetch yet, so the local ref still says in sync',
    );
    run(clone.path, 'fetch', '-q', 'origin');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↓2 ↑0 │ '), footer());

    // Stacked: the branch is compared with its target, and the target with trunk.
    run(other, 'checkout', '-q', '-b', 'feat-a', 'origin/trunk~2');
    run(other, 'push', '-q', 'origin', 'feat-a');
    advance('feat-a', 1);
    run(clone.path, 'fetch', '-q', 'origin');
    run(clone.path, 'config', 'branch.feature/BE-1323_close_the_tab.hangarPrTarget', 'feat-a');
    // Its own section per hop: the branch against feat-a, then feat-a against trunk on origin.
    assert.ok(
      footer() ===
        '#[bold] 1#[nobold] ▌ ↓1 ↑0 │ ↓2 ↑1 │ ◇\u00a0 │ ◐ feature/BE-1323_close_the_tab → #[italics]feat-a#[noitalics] ',
      footer(),
    );
    // feat-a's own stored target is followed, one section per hop, a missing ref as `↓?`.
    run(clone.path, 'config', 'branch.feat-a.hangarPrTarget', 'gone2');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↓1 ↑0 │ ↓? │ ↓? │ '), footer());
    run(clone.path, 'config', '--unset', 'branch.feat-a.hangarPrTarget');
    // A target this clone has no ref for is named, never counted.
    run(clone.path, 'config', 'branch.feature/BE-1323_close_the_tab.hangarPrTarget', 'gone');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↓? ↑0 │ ↓? │ '), footer());

    // The default branch itself gets no mark: its `⇣n` against upstream says it already.
    run(clone.path, 'checkout', '-q', 'trunk');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↑0 │ '), footer());
    assert.ok(footer().endsWith(' │ ● trunk → #[italics]trunk#[noitalics] '), footer());

    // Past the TTL the footer takes the lock, stamps the start and fetches in the background.
    rmSync(stamp);
    run(clone.path, 'checkout', '-q', 'feature/BE-1323_close_the_tab');
    run(clone.path, 'config', '--unset', 'branch.feature/BE-1323_close_the_tab.hangarPrTarget');
    advance('trunk', 1);
    rmSync(join(clone.path, '.git', 'FETCH_HEAD'), { force: true }); // the test's own fetches
    footer();
    assert.ok(existsSync(stamp), 'a stale stamp starts a fetch and is rewritten');
    const deadline = Date.now() + 10_000;
    while (existsSync(lock) && Date.now() < deadline) execFileSync('sleep', ['0.1']);
    assert.ok(!existsSync(lock), 'the fetch releases its lock');
    assert.ok(footer().startsWith('#[bold] 1#[nobold] ▌ ↓3 ↑0 │ '), footer());
    assert.ok(
      !existsSync(join(clone.path, '.git', 'FETCH_HEAD')),
      'the bar never writes FETCH_HEAD',
    );

    // Inside the TTL nothing is started: the lock never appears.
    fresh();
    footer();
    assert.ok(!existsSync(lock), 'a fresh stamp starts no fetch');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the tmp folder is the ticket the issue link names, and only when it is there', () => {
  // Every answer of the pure builder side by side: the key is a parameter and so is the
  // directory check, so nothing here touches a disk or a branch.
  const h = syntheticHangar();
  const clone = cloneAt(h, 1);
  const key = { key: 'BE-1323', source: 'branch' } as const;
  const present = tmpLink(clone, key, () => true);
  assert.deepEqual(present, {
    kind: 'url',
    url: `${clone.path}/tmp/BE-1323`,
    what: 'tmp/BE-1323',
  });
  const missing = tmpLink(clone, key, () => false);
  assert.ok(
    missing.kind === 'none' && missing.why.includes('tmp/BE-1323'),
    JSON.stringify(missing),
  );
  assert.equal(tmpLink(clone, undefined, () => true).kind, 'none', 'no key, nothing to open');
  const none = withTracker('tracker:\n  kind: none\n');
  assert.equal(tmpLink(cloneAt(none, 1), key, () => true).kind, 'none', 'no tracker');
});
