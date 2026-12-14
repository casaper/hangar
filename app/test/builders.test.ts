import assert from 'node:assert/strict';
import { test } from 'node:test';

import { join } from 'node:path';

import {
  claudeLocalMdContent,
  cloneSymlinks,
  defaultSettings,
  envLocalContent,
  envrcPrivateContent,
  excludeAddition,
  excludeBlock,
  hangarRootAllow,
  healthCheckAllows,
  secretsDeny,
  settingsContentFor,
  sharedTmpDirectory,
  type SettingsJson,
  workspaceContent,
  workspacePaths,
} from '../src/clone-config.ts';
import { cloneAt } from '../src/fleet.ts';
import { themeName } from '../src/generate/theme-json.ts';
import { hangarClaudeLocalMdContent } from '../src/hangar-files.ts';
import { namesNoMachinePath, syntheticHangar } from './fixture.ts';

/**
 * The byte-compared builders -- asserted by PROPERTY, never by snapshot.
 *
 * `gated/fixture/` already pins every one of these byte for byte, and a second copy of the
 * expected text here would be a second oracle to hand-update on every prose edit -- exactly the
 * work the golden net exists to absorb. So nothing below compares whole output. What it asserts
 * is the handful of things that are TRUE of the text regardless of how it is worded, and each
 * one is a rule that was broken once:
 *
 * - a value derived from config actually reaches the file (`{index2}` rendered, offset applied);
 * - the identity files name their own subject and nothing about the fleet's shape;
 * - the health-check permission is per role that declares one, and anchored.
 */

const hangar = (): ReturnType<typeof syntheticHangar> => syntheticHangar();

test('envLocalContent carries every role at this clone’s port, under its own env key', () => {
  const text = envLocalContent(cloneAt(hangar(), 3));
  assert.match(text, /^FIXTURE_API_PORT=3237$/m);
  assert.match(text, /^FIXTURE_DB_PORT=5669$/m);
  assert.match(text, /^FIXTURE_SWAGGER_PORT=8317$/m);
  // The root path key is the config's, not a hardcoded name.
  assert.match(text, /^FIXTURE_REPO_ROOT=/m);
});

test('envLocalContent renders the templated per-clone variables', () => {
  /*
   * This is what gives a SQL clone its own database. `{index2}` is padded by `clones.pad`, which
   * the fixture sets to 3 -- so a renderer that ignored the pad, or one that wrote the token
   * through verbatim, both show up here rather than in a running server pointed at the wrong
   * database.
   */
  const text = envLocalContent(cloneAt(hangar(), 3));
  assert.match(text, /^PGDATABASE=warehouse_003$/m);
  assert.match(text, /^COMPOSE_PROJECT_NAME=wt-003$/m);
  assert.match(text, /^PGRST_DB_SCHEMA=api_3$/m);
  assert.ok(!text.includes('{'), 'a token reached the dotenv unrendered');
});

test('claudeLocalMdContent names its own clone and no sibling', () => {
  /*
   * The rule the builder's own header records: an earlier version listed the siblings by name,
   * which made `doctor` red on every surviving clone after each `add-clone` or `remove-clone`
   * until someone re-ran `--fix`. Which clones exist stays underived from any file.
   */
  const text = claudeLocalMdContent(cloneAt(hangar(), 2));
  assert.ok(text.includes('wt-002'));
  for (const sibling of ['wt-001', 'wt-003', 'wt-004']) {
    assert.ok(!text.includes(sibling), `the identity file names ${sibling}`);
  }
  assert.ok(namesNoMachinePath(text));
});

test('the identity file keeps the fleet out of the repo, as scope and not as secrecy', () => {
  /*
   * A clone session can see the whole fleet, and almost none of it is the managed repo's subject:
   * a commit message naming a helper on this PATH, or a code comment naming a sibling, is a
   * reference to something no contributor with one checkout has. This is the only place that rule
   * reaches a clone session, and it is the right one -- the file is untracked and excluded, so
   * saying it here costs the managed repo nothing.
   *
   * The second half is asserted because it is the half an edit would quietly drop. "Do not
   * mention the tooling" and "do not tell the user what you are doing" are one word apart and
   * completely different instructions; the first is hygiene and the second is something this
   * fleet does not ask for. The counterweight sentence is what keeps them apart.
   */
  const text = claudeLocalMdContent(cloneAt(hangar(), 2));
  assert.match(text, /## Nothing about the fleet goes into anything you write/);
  assert.match(text, /code comments, documentation, identifiers, business/);

  /*
   * The half that is NOT about committing, and the half a real leak came through. A draft issue
   * description said "this clone's own `node_modules`" and its reproduction steps named one
   * clone's dev-server port -- neither file was tracked, both were bound for a tracker, and a
   * rule that said "the repo" had nothing to say about either. `tmp/` is named explicitly
   * because it is shared fleet-wide AND is where issue text is drafted before it goes out.
   */
  assert.match(text, /never reach git either/);
  assert.match(text, /`tmp\/`/);
  assert.match(text, /reproduction case/);

  /*
   * The repo's own agent instructions, named surface by surface, and why. Clone agents improving
   * the repo's skills wrote "a sibling clone's ref" and a hangar hook's name into them: text every
   * contributor's agent then follows in a checkout with no fleet and no hangar at all.
   */
  for (const surface of ['`CLAUDE.md`', '`AGENTS.md`', 'skills, agents, commands']) {
    assert.ok(text.includes(surface), `the rule does not name ${surface}`);
  }
  assert.match(text, /personal\ntool\. No other contributor has it/);
  assert.match(text, /belongs in the hangar, not the\nrepo/);

  assert.match(text, /scope rather than secrecy/);
  assert.match(text, /if the user asks you how you work, tell them/);

  // Named by CATEGORY, never by a roster of tool names -- a list goes stale the next time one is
  // added, leaving a rule that reads complete and is not. Judged on the rule's own section: the
  // commit-gate section elsewhere names the gate because it tells the agent to run it.
  const rule = text.slice(text.indexOf('## Nothing about the fleet'));
  for (const tool of ['hangar-waypoint', 'hangar-commit-gate', 'hangar-rewrite']) {
    assert.ok(!rule.includes(tool), `the rule enumerates ${tool} instead of the category`);
  }
});

test('hangarClaudeLocalMdContent takes the hangar and nothing else', () => {
  // Same rule one level up, and the reason the ports appear as a FORMULA plus a role table
  // rather than a per-clone grid: a grid here would be a second answer to `hangar ports`.
  const text = hangarClaudeLocalMdContent(hangar());
  assert.match(text, /base \+ 37 \+ \(index - 1\) \* 100/);
  // The PATTERN plus one worked example -- never a roster. `wt-001` appears twice on purpose
  // (`e.g.` and the `git -C` line), and a SECOND index appearing is what a list would look like.
  assert.match(text, /`wt-<NN>`/);
  for (const later of ['wt-002', 'wt-003', 'wt-004']) {
    assert.ok(!text.includes(later), `the hangar identity file lists ${later}`);
  }
  // The database role declares `url: null`, so the table must say so rather than publish a link
  // to nothing. This is the row the fixture got wrong until `ports.test.ts` was written.
  assert.match(text, /\| PostgreSQL \| `FIXTURE_DB_PORT` \| 5432 \| _none_ \|/);
});

test('one health-check permission per role that declares one, anchored to its port', () => {
  /*
   * The fixture declares a health check on `api` alone. A permission entry per ROLE would give
   * the db and swagger roles one too, and a broadened pattern would let a clone curl a SIBLING's
   * port -- which reports the wrong server as healthy, silently.
   */
  const clone = cloneAt(hangar(), 2);
  const allows = healthCheckAllows(clone);
  assert.equal(allows.length, 1);
  assert.match(allows[0] ?? '', /http:\/\/localhost:3137\/ready\)$/);
  assert.ok(!allows[0]?.includes('5569'), 'the db role got a health check it never declared');

  const rendered = settingsContentFor(clone, defaultSettings(clone));
  assert.ok(rendered.includes('3137/ready'));
  assert.ok(!rendered.includes('3237'), 'clone 2 was allowed to curl clone 3');
});

test('defaultSettings denies the secrets file and allows only its own clone', () => {
  /*
   * The path `add-clone` takes for clone #1, which used to throw -- the only reason the README
   * once told a stranger to create the first clone by hand. Asserting it parses would pass for
   * `{}`, so what is checked is the two entries that actually do something:
   *
   * - the DENY on the hangar's secrets file. It is the one line keeping a clone session from
   *   reading every credential the fleet has, and it must name the CONFIGURED file rather than
   *   `.env.shared`, which is only the default.
   * - the allow scoped to this hangar's root, so a session cannot read a second hangar's tree.
   */
  const clone = cloneAt(hangar(), 1);
  const settings = defaultSettings(clone);
  const permissions = settings.permissions;
  assert.ok(permissions !== undefined, 'defaultSettings produced no permissions block');
  assert.deepEqual(permissions.deny, ['Read(/wt/.env.fixture-shared)']);
  // Exactly these, and nothing else. A permission list is a security boundary, so "contains" is
  // the wrong assertion: an entry that appeared here without anyone deciding to add it is the
  // failure, and only an exhaustive comparison catches that.
  assert.deepEqual(permissions.allow, [
    'Read(/wt/**)',
    // Pre-approved because a waypoint cannot lose work: `restore` records an undo snapshot before
    // it writes AND refuses any path resolving to the repo root. The gate is allowed only to be
    // READ -- `lock`/`release`/`unlock` have no entry, so releasing a gate asks a human.
    'Bash(hangar-waypoint:*)',
    'Bash(hangar-commit-gate status:*)',
    // Only because the fixture has a `ci` block, and safe as a prefix: every `hangar ci`
    // subcommand is a GET. `ci.test.ts` asserts a hangar without one gets no such entry.
    'Bash(hangar ci:*)',
    'Bash(curl -s -o /dev/null -w "%{http_code}" --max-time 7 http://localhost:3037/ready)',
    // Its OWN servers, by index: `servers start` with no clone would mean every clone. A
    // sibling's index matches neither rule, so it still asks.
    'Bash(hangar servers start 1 --role:*)',
    'Bash(hangar servers stop 1 --role:*)',
  ]);

  const text = settingsContentFor(clone, settings);
  const parsed: unknown = JSON.parse(text);
  assert.ok(typeof parsed === 'object' && parsed !== null);
  assert.ok(namesNoMachinePath(text));
});

test('the git exclude block hides the identity file', () => {
  // Excluded via `.git/info/exclude` rather than the tracked `.gitignore`, so it never commits
  // and never travels to a sibling.
  assert.match(excludeBlock(hangar()), /^\/CLAUDE\.local\.md$/m);
});

test('a repair appends only the exclude lines that are missing, and nothing when none are', () => {
  const block = excludeBlock(hangar());
  assert.equal(excludeAddition(hangar(), block), '');
  assert.equal(excludeAddition(hangar(), `# ours\n/CLAUDE.local.md\n`), '');
  const added = excludeAddition(hangar(), '# a repo of its own\n');
  assert.match(added, /^\/CLAUDE\.local\.md$/m);
  // Appended to what it was computed from, every line is present exactly once.
  const repaired = `# a repo of its own\n${added}`;
  assert.equal(excludeAddition(hangar(), repaired), '');
  assert.equal(repaired.split('\n').filter((line) => line === '/CLAUDE.local.md').length, 1);
});

test('symlinks render {secretsFile} and each carries its why', () => {
  const links = cloneSymlinks(cloneAt(hangar(), 1));
  assert.equal(links.length, 1);
  const link = links[0];
  assert.ok(link !== undefined);
  assert.equal(link.relPath, 'sql/local.env');
  // The target is the hangar's secrets file by its CONFIGURED name, rendered from the token.
  assert.equal(link.target, '/wt/.env.fixture-shared');
  // `why` is required by the schema because it is the only place a reader learns why the link
  // exists -- `doctor` prints it when the link is missing.
  assert.ok(link.why.length > 0);
});

test('workspace files come from editor.workspaceDirs and workspaceFileName', () => {
  const clone = cloneAt(hangar(), 2);
  const paths = workspacePaths(clone);
  // Two things at once: the fixture declares ONE workspace directory where this hangar declares
  // two (a hardcoded pair would give a length of 2), and `{index2}` pads to `clones.pad` -- 3
  // here -- rather than to the literal 2 its name suggests.
  assert.deepEqual(paths, ['/wt/wt-002/wt-002.fixture-workspace']);
  assert.ok(namesNoMachinePath(workspaceContent(clone)));
});

test('a hangar under $HOME is written as $HOME, not as a literal home path', () => {
  /*
   * The one place a builder reads the environment rather than the threaded hangar
   * (`envSharedShellRef` in `clone-config.ts`), and so the one live subject
   * `namesNoMachinePath` has -- every other test here passes it by construction, because a
   * synthetic root cannot contain a home directory to leak.
   *
   * `$HOME` rather than `/Users/someone` is what lets the generated `.envrc.private` be read by
   * a human without it looking like one machine's file, and it is what the existing clones
   * already carry. A regression here is invisible: both forms work on the machine that wrote
   * them.
   */
  const realHome = process.env['HOME'];
  assert.ok(realHome !== undefined && realHome !== '', 'this test needs $HOME set');
  const underHome = syntheticHangar({ root: join(realHome, 'synthetic-hangar') });
  const text = envrcPrivateContent(underHome);
  assert.match(text, /\$HOME\/synthetic-hangar\/\.env\.fixture-shared/);
  assert.ok(!text.includes(realHome), 'the literal home path reached the generated file');
});

test('settingsContentFor reapplies the whole derived half over a foreign template', () => {
  /*
   * The regression this exists for is a rename, and it is the one a capture cannot show: both
   * fixtures capture `settingsContentFor` against a template belonging to the SAME hangar, so
   * every derived value is already right in them and would stay right however little the
   * builder reapplied.
   *
   * What happened here: after `<id>-clone-…` replaced `dvb-clone-…`, every clone went on naming
   * the old statusline script and the old memory directory, because this builder reapplied
   * `theme` and the health-check allows and nothing else. The fleet's one shared memory
   * directory was two directories and `doctor` reported no problems at all.
   *
   * So the template below is a PLAUSIBLE WRONG one -- another hangar's derived half, plus the
   * personal keys no generator may invent -- and what is asserted is that none of the other
   * hangar's values survive and all of the personal ones do.
   */
  const other = syntheticHangar({ root: '/other', claudeDir: '/other-claude' });
  const otherClone = cloneAt(other, 1);
  const template = {
    ...defaultSettings(otherClone),
    enabledMcpjsonServers: ['playwright', 'sentry'],
    enabledPlugins: { 'frontend-design@official': false },
    'terminal.external.osxExec': 'iTerm.app',
  };

  const clone = cloneAt(hangar(), 2);
  const rendered = settingsContentFor(clone, template);
  const parsed = JSON.parse(rendered) as Record<string, unknown>;

  /*
   * Every SCALAR the other hangar set is gone, the hooks included -- `invokesOurCli` matches on
   * a hangar's own `bin/`, so a matcher naming yesterday's root is replaced rather than appended
   * beside. That is the half that has to be exact: two `SessionEnd` collectors or a memory
   * directory belonging to another fleet are silent wrong answers.
   */
  assert.ok(!JSON.stringify(parsed['hooks']).includes('/other'), rendered);

  assert.deepEqual(parsed['statusLine'], {
    type: 'command',
    command: clone.hangar.paths.statuslineScript,
  });
  assert.equal(parsed['autoMemoryDirectory'], clone.hangar.paths.memory);
  assert.equal(parsed['theme'], `custom:${themeName(clone)}`);

  const permissions = parsed['permissions'] as { allow: string[]; deny: string[] };
  assert.ok(permissions.allow.includes(hangarRootAllow(clone.hangar)));
  assert.ok(permissions.deny.includes(secretsDeny(clone.hangar)));
  for (const want of healthCheckAllows(clone)) assert.ok(permissions.allow.includes(want));
  /*
   * The two ARRAYS are add-if-absent, so the other hangar's entries are still there -- asserted
   * rather than merely tolerated, because it is the deliberate half of the policy. A stale deny
   * only ever restricts, and a stale allow cannot be told apart from a rule the developer wrote
   * themselves without knowing every root this fleet has ever had. What matters is that THIS
   * hangar's deny is present: its absence is what let `Read(<root>/**)` reach a live secrets
   * file after a move.
   */
  assert.ok(permissions.deny.includes(secretsDeny(otherClone.hangar)));

  // The personal half is the template's to keep: a rewrite from `defaultSettings` would delete
  // a developer's MCP servers to fix a theme, which is why this is an overlay and not a rebuild.
  assert.deepEqual(parsed['enabledMcpjsonServers'], ['playwright', 'sentry']);
  assert.deepEqual(parsed['enabledPlugins'], { 'frontend-design@official': false });
  assert.equal(parsed['terminal.external.osxExec'], 'iTerm.app');
  assert.ok(namesNoMachinePath(rendered));
});

test('a hook a developer wrapped themselves is not mistaken for a stale one', () => {
  /*
   * The limit of the moved-root arm, asserted so it cannot quietly widen again. It exists to
   * replace `<abs>/bin/hangar --hangar <old root> tmp merge` after a move, and it is anchored at
   * the start of the command precisely so that a hook wrapping the CLI in something else stays
   * the developer's. `subcommand` is matched as a substring, so an unanchored test would have
   * swallowed this one.
   */
  const clone = cloneAt(hangar(), 1);
  const mine = "sh -c 'make audit && /other/bin/hangar --hangar /other tmp merge'";
  const rendered = settingsContentFor(clone, {
    ...defaultSettings(clone),
    hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: mine }] }] },
  });
  assert.ok(rendered.includes('make audit'), rendered);
});

test('settingsContentFor adds the secrets deny without discarding a foreign one', () => {
  /*
   * Add-if-absent, not replace-by-shape. Adding the CURRENT deny is what closes the hole a moved
   * hangar root opens -- every clone denying a path that is gone while still allowing
   * `Read(<root>/**)` over the live secrets file. A leftover deny only ever restricts, and a
   * developer's own rules have to survive, so nothing is removed that this generator did not
   * write.
   */
  const clone = cloneAt(hangar(), 1);
  const template = defaultSettings(clone);
  const rendered = settingsContentFor(clone, {
    ...template,
    permissions: { allow: ['Read(./docs/**)'], deny: ['Read(./.env)'] },
  });
  const permissions = (JSON.parse(rendered) as { permissions: { allow: string[]; deny: string[] } })
    .permissions;
  assert.deepEqual(permissions.deny, ['Read(./.env)', secretsDeny(clone.hangar)]);
  assert.ok(permissions.allow.includes('Read(./docs/**)'));
  assert.ok(permissions.allow.includes(hangarRootAllow(clone.hangar)));
});

test('the shared tmp store is an additional directory, added once and beside foreign ones', () => {
  /*
   * Every `tmp/` entry is a symlink into the store, and Claude Code checks a write against the
   * resolved path -- so without this entry an agent is asked before every write under its own
   * `tmp/`. Add-if-absent for the same reason as the secrets deny: a developer's own directories
   * survive, and a second `--fix` writes nothing new.
   */
  const clone = cloneAt(hangar(), 2);
  const want = sharedTmpDirectory(clone.hangar);
  assert.equal(want, join(clone.hangar.root, 'tmp'));

  const dirsOf = (text: string): string[] =>
    (JSON.parse(text) as { permissions: { additionalDirectories: string[] } }).permissions
      .additionalDirectories;
  const fresh = settingsContentFor(clone, defaultSettings(clone));
  assert.deepEqual(dirsOf(fresh), [want]);
  assert.deepEqual(dirsOf(settingsContentFor(clone, JSON.parse(fresh) as SettingsJson)), [want]);

  const template = defaultSettings(clone);
  const foreign = settingsContentFor(clone, {
    ...template,
    permissions: { ...template.permissions, additionalDirectories: ['/srv/shared'] },
  });
  assert.deepEqual(dirsOf(foreign), ['/srv/shared', want]);
  assert.ok(namesNoMachinePath(want), want);
});
