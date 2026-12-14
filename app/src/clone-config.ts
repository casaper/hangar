import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Clone } from './fleet.ts';
import { themeName } from './generate/theme-json.ts';
import { isVscodeFork } from './editor/kinds.ts';
import type { Hangar } from './hangar.ts';
import { firstShellWord, shellQuote } from './shell-quote.ts';
import { tildify } from './user-paths.ts';
import { roleUrl, type ClonePort, type ClonePorts } from './ports.ts';
import { render, type TokenValues } from './template.ts';

/**
 * The per-clone files that are NOT in git and must be recreated whenever a clone is created
 * or re-cloned. Every one of them is derived from the clone's index, so `add-clone` writes
 * them and `doctor --fix` can repair them.
 *
 * CLAUDE.md's warning applies to two of these in particular: `CLAUDE.local.md` and the
 * `.git/info/exclude` line that hides it are a PAIR. A re-clone loses both, and recreating
 * only the first leaves it as untracked noise that eventually gets committed into a branch.
 */

/**
 * The token values available for one clone.
 *
 * `{port}` is absent on purpose: it belongs to a port ROLE, not to a clone, and leaving it out
 * is what makes `render` throw rather than silently produce a truncated value.
 */
export const cloneTokens = (clone: Clone): TokenValues => ({
  id: clone.hangar.id,
  displayName: clone.hangar.config.displayName ?? clone.hangar.id,
  index: String(clone.index),
  index2: String(clone.index).padStart(clone.hangar.config.clones.pad, '0'),
  clone: clone.name,
  root: clone.path,
  secretsFile: clone.hangar.paths.envShared,
});

export const envLocalPath = (clone: Clone): string =>
  join(clone.path, clone.hangar.config.repo.cloneEnv.file);
export const envrcPrivatePath = (clone: Clone): string => join(clone.path, '.envrc.private');
export const claudeLocalMdPath = (clone: Clone): string => join(clone.path, 'CLAUDE.local.md');
export const settingsPath = (clone: Clone): string =>
  join(clone.path, '.claude', 'settings.local.json');
export const excludePath = (clone: Clone): string => join(clone.path, '.git', 'info', 'exclude');
const workspaceName = (clone: Clone): string =>
  render(
    clone.hangar.config.editor.workspaceFileName,
    cloneTokens(clone),
    'editor.workspaceFileName',
  );

/**
 * Whether any configured editor reads a `*.code-workspace` file at all.
 *
 * The workspace file is a VS Code artifact in the same way `editor.rootPathKeys` is, so it asks
 * the same question the schema's cross-check does -- "is there a kind that CONSUMES it", not "is
 * an editor configured" -- and reuses the same predicate rather than a second list that could
 * disagree with it.
 *
 * **The builders below stay ungated on purpose.** They are pure functions of the clone and are
 * called from inside the VS Code driver, which only exists when a VS Code kind is configured.
 * This is the gate for the three callers that are NOT the driver: `add-clone` writing the file,
 * `doctor` checking and repairing it, and the golden capture recording it. Without it a
 * JetBrains-only or Zed-only hangar got a workspace file per clone for an editor its config says
 * it does not use -- and `doctor --fix` put it back after you deleted it.
 *
 * A hangar whose config will not parse gets `['vscode']` from the schema default and so keeps
 * the file, which is the same fallback `editor/index.ts` documents: with the editors unknown,
 * writing the default editor's artifact is the recoverable answer.
 */
export const wantsWorkspaceFiles = (hangar: Hangar): boolean =>
  hangar.config.editor.kinds.some(isVscodeFork);

/**
 * Every directory of this clone a `*.code-workspace` copy belongs in, from `editor.workspaceDirs`.
 *
 * A list, because VS Code only offers a `*.code-workspace` from the directory you opened, and
 * this repo is opened at its root AND at its app directory -- so the file exists twice,
 * byte-identical. `workspaceDirs: ['.']` is a repo that is only ever opened at its root, which
 * is most of them; it was `['.', 'angular']` hardcoded.
 */
export const workspacePaths = (clone: Clone): string[] =>
  clone.hangar.config.editor.workspaceDirs.map((dir) =>
    join(clone.path, dir === '.' ? '' : dir, workspaceName(clone)),
  );

/** The first (and canonical) workspace copy -- the one at the clone root. */
export const workspacePath = (clone: Clone): string => join(clone.path, workspaceName(clone));

/**
 * The second copy of the workspace file, byte-identical to the first.
 *
 * VS Code only offers `*.code-workspace` files from the directory you opened, and this repo
 * is opened both at its root and at `angular/` -- so the file has to exist in both. Keep
 * them in step with `hangar ide vscode sync`.
 */

/**
 * The symlinks this hangar's config asks for, resolved against one clone.
 *
 * `repo.symlinks[]` has been in the schema since it was written and nothing read it: the one
 * link this fleet needs was hardcoded in `add-clone` and again in `doctor`, so a hangar for
 * another repo could declare a link and watch it be ignored. Each entry's `why` is required by
 * the schema and is printed by both -- nothing in the filesystem explains a symlink, which is
 * the whole reason that field is not optional.
 */
export type CloneSymlink = {
  readonly path: string;
  readonly target: string;
  readonly skipIfDirMissing: boolean;
  readonly why: string;
  readonly relPath: string;
};

export const cloneSymlinks = (clone: Clone): CloneSymlink[] =>
  clone.hangar.config.repo.symlinks.map((link) => ({
    path: join(clone.path, link.path),
    target: render(link.target, cloneTokens(clone), `repo.symlinks target for ${link.path}`),
    skipIfDirMissing: link.skipIfDirMissing,
    why: link.why,
    relPath: link.path,
  }));

/**
 * What `.git/info/exclude` has to hide, and why it cannot be the tracked `.gitignore`:
 * `/CLAUDE.local.md` is generated per clone and must never travel to a sibling.
 *
 * `tmp/` needs no line here: it is a real directory -- only the cache entries INSIDE it are
 * links -- so the repo's tracked `tmp/` rule covers it. A clone whose exclude file also carries a
 * `/tmp` line is fine; it excludes something already ignored.
 */
export const EXCLUDE_LINES = ['/CLAUDE.local.md'] as const;
/**
 * A FUNCTION, not a constant, and this is one of the five that had to change when the hangar
 * root stopped being known at import time. It embeds the root in text written into a live
 * clone's `.git/info/exclude`; evaluated at import it would have captured whatever the CLI's own
 * location happened to be -- a wrong absolute path that typechecks, lints, and is invisible
 * until someone reads the file.
 */
export const excludeBlock = (hangar: Hangar): string =>
  [
    '',
    `# Per-clone Claude Code identity (hangar: ${tildify(hangar.root)})`,
    ...EXCLUDE_LINES,
    '',
  ].join('\n');

/** The lines `.git/info/exclude` is missing, so `doctor` can append only what is absent. */
export const missingExcludeLines = (exclude: string): string[] => {
  const present = new Set(exclude.split('\n').map((line) => line.trim()));
  return EXCLUDE_LINES.filter((line) => !present.has(line));
};

/**
 * What to APPEND to an existing `.git/info/exclude`: the block's header and only the lines it
 * lacks, or nothing. Appending the whole `excludeBlock` instead is harmless with one line and
 * duplicates every line already present the moment there are two. PURE.
 */
export const excludeAddition = (hangar: Hangar, exclude: string): string => {
  const missing = missingExcludeLines(exclude);
  if (missing.length === 0) return '';
  return [
    '',
    `# Per-clone Claude Code identity (hangar: ${tildify(hangar.root)})`,
    ...missing,
    '',
  ].join('\n');
};

/**
 * How a session inside a clone asks for a port at run time, as a pasteable command.
 *
 * `repo.portCheckCommand` is the REPO's own resolver and the source of truth: it runs inside the
 * clone, where direnv has loaded that clone's dotenv, so it answers for the checkout you are
 * standing in. Hangar asks it rather than reimplementing it, for the same reason it asks the
 * tracker's own namer script rather than reproducing its filenames.
 *
 * A hangar that declares none falls back to `hangar ports`, which is always on PATH and always
 * correct but answers for the FLEET rather than for one clone. That is the honest degradation
 * and it is why this is not optional text: `node dev/ports.mjs` was hardcoded here, so every
 * clone of every hangar was told to run one repo's script -- a command that does not exist,
 * printed by the file whose whole job is to keep a session from guessing a port.
 */
export const portCheckHint = (hangar: Hangar): string =>
  hangar.config.repo.portCheckCommand?.join(' ') ?? 'hangar ports';

/**
 * A representative issue key, for prose that has to SHOW a cached filename rather than describe
 * one. Takes the first declared prefix; `tracker.keyPrefixes` is optional (absent means the open
 * pattern), so an unconfigured tracker still gets a key-shaped example rather than a real one
 * from somebody else's project.
 */
export const exampleIssueKey = (hangar: Hangar): string =>
  `${hangar.config.tracker.keyPrefixes?.[0] ?? 'ABC'}-1234`;

/**
 * A dotenv value in single quotes, which dotenv takes literally -- unless the value holds a `'`
 * itself, which single quotes cannot carry; then double quotes. Single for every ordinary path, so
 * the line reads as it always has.
 */
const dotenvQuoted = (value: string): string =>
  value.includes("'") ? `"${value.replace(/(["\\])/g, '\\$1')}"` : `'${value}'`;

export const envLocalContent = (clone: Clone): string => {
  const { rootPathEnvKey } = clone.hangar.config.repo.cloneEnv;
  return [
    '# Per-clone values ONLY. Secrets shared by every clone live one level up in',
    `# ${tildify(clone.hangar.paths.envShared)}, loaded by this clone's .envrc.private before this file`,
    '# (so anything set here still overrides the shared value).',
    '#',
    '# Ports must differ per clone: two clones sharing a dev server means a test run in one',
    `# silently verifies the other one's code. Check with \`${portCheckHint(clone.hangar)}\`.`,
    '#',
    `# Generated by \`hangar add-clone\` from the clone index (${clone.index}); repair a drifted`,
    '# value with `hangar doctor --fix` rather than by hand.',
    '',
    ...(rootPathEnvKey === undefined ? [] : [`${rootPathEnvKey}=${dotenvQuoted(clone.path)}`, '']),
    ...clone.ports.map((entry) => `${entry.role.envKey}=${String(entry.port)}`),
    // Whatever else a clone needs to itself: its own database, its own container set. Rendered
    // from the index like the ports, so adding a clone needs no bookkeeping here either.
    ...Object.entries(clone.hangar.config.repo.cloneEnv.vars).map(
      ([key, template]) =>
        `${key}=${render(template, cloneTokens(clone), `repo.cloneEnv.vars.${key}`)}`,
    ),
    '',
  ].join('\n');
};

/** `KEY=value` lines of a dotenv, one level of matching quotes taken off. PURE. */
export const dotenvValues = (text: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const raw = match[2];
    const quoted = /^(['"])(.*)\1$/.exec(raw);
    values.set(match[1], quoted?.[2] ?? raw);
  }
  return values;
};

/**
 * What in a clone's `.env.local` differs from what `envLocalContent` derives, PORTS EXCLUDED --
 * the root-path key and every `repo.cloneEnv.vars` entry. PURE given the file's text.
 *
 * Comparing the ports alone would leave a changed `cloneEnv.vars` template or a moved root green,
 * although the file's own header sends the reader to `doctor --fix` for drift -- and when the row
 * did go red, its repair would rewrite those values without a word.
 */
export const envLocalExtrasDrift = (clone: Clone, text: string): string[] => {
  const ports = new Set(clone.ports.map((entry) => entry.role.envKey));
  const actual = dotenvValues(text);
  return [...dotenvValues(envLocalContent(clone))]
    .filter(([key]) => !ports.has(key))
    .flatMap(([key, wanted]) => {
      const found = actual.get(key);
      if (found === undefined) return [`${key} missing`];
      return found === wanted ? [] : [`${key} differs from what the config derives`];
    });
};

export const envrcPrivateContent = (hangar: Hangar): string =>
  [
    '## Private direnv config for this clone -- gitignored, never committed.',
    '#',
    '# It sets no variables of its own. Two dotenv files do that:',
    '#',
    `#   ${tildify(hangar.paths.envShared)}  -- secrets identical in every clone (loaded below)`,
    `#   ./${hangar.config.repo.cloneEnv.file}  -- this clone's own ports and per-clone values`,
    '#',
    '# The file is kept because it is the only gitignored, per-clone shell hook that direnv',
    '# already sources (`.envrc` is tracked and shared, so this load cannot live there).',
    '#',
    '# ABSOLUTE paths on purpose. A repo whose `.envrc` sources this file from a SUBDIRECTORY',
    '# resolves a relative path against that subdirectory, where `dotenv_if_exists` finds',
    '# nothing and says nothing. Do not "simplify" them to relative paths.',
    '#',
    `# Loaded here, which is BEFORE this clone's own \`${hangar.config.repo.cloneEnv.file}\` -- so`,
    '# that file still wins for anything set in both.',
    '',
    envrcDotenvLine(hangar),
    `watch_file "${envSharedShellRef(hangar)}"`,
    '',
    '# The fleet orchestration CLI. direnv loads the nearest .envrc only, so this clone never',
    "# inherits the fleet root's PATH_add -- it has to be repeated here for `hangar` to be",
    '# callable by name from inside the clone. Managed by `hangar add-clone`; repair it',
    '# with `hangar doctor --fix`.',
    `PATH_add "${fleetBinShellRef(hangar)}"`,
    '',
  ].join('\n');

/** The fleet's `bin/`, as `$HOME/...` so the file reads the same on any machine. */
const fleetBinShellRef = (hangar: Hangar): string =>
  join(hangar.root, 'bin').replace(process.env['HOME'] ?? '~', '$HOME');

/**
 * The literal dotenv line, so `doctor` can assert on exactly what the generator writes.
 *
 * Its counterpart below exists for the same reason, and both are here rather than reconstructed
 * in `doctor`: a second spelling of a line one of them writes is how a check ends up green
 * against a file that says something else.
 */
export const envrcDotenvLine = (hangar: Hangar): string =>
  `dotenv_if_exists "${envSharedShellRef(hangar)}"`;

/** The literal PATH line, so `doctor` can assert on exactly what the generator writes. */
export const fleetBinPathLine = (hangar: Hangar): string =>
  `PATH_add "${fleetBinShellRef(hangar)}"`;

/** `$HOME/...` rather than a literal home path, matching the existing clones. */
const envSharedShellRef = (hangar: Hangar): string =>
  hangar.paths.envShared.replace(process.env['HOME'] ?? '~', '$HOME');

/**
 * A markdown table padded the way Prettier pads one.
 *
 * Not cosmetic: the clone's own `npm run md:check` globs `../**\/*.md` from `angular/`, and
 * `.git/info/exclude` hides this file from git, not from Prettier. An unpadded table put the
 * generated identity file into that repo's pre-existing formatting debt, where it looked like
 * the branch's doing and could not be fixed by anyone -- a clone agent that reformatted it
 * would then trip `doctor`'s content check instead.
 */
const paddedTable = (rows: readonly (readonly [string, string])[]): string[] => {
  const width = (column: 0 | 1): number =>
    rows.reduce((max, row) => Math.max(max, row[column].length), 0);
  const widths = [width(0), width(1)] as const;
  const line = (cells: readonly [string, string]): string =>
    `| ${cells[0].padEnd(widths[0])} | ${cells[1].padEnd(widths[1])} |`;
  return [
    line(['', '']),
    `| ${'-'.repeat(widths[0])} | ${'-'.repeat(widths[1])} |`,
    ...rows.map(line),
  ];
};

/**
 * The clone's identity file -- who this session is, and the handful of things that are true of
 * IT rather than of the fleet.
 *
 * A pure function of the clone, like every other per-clone artifact -- in particular it does NOT
 * enumerate the siblings. It used to, and `doctor`'s content check would then have turned every
 * `add-clone` and `remove-clone` into a fleet-wide red report until someone re-ran `--fix`: a
 * check that is red in normal operation is a check nobody reads.
 *
 * The fleet's own `CLAUDE.md` is already in this session's context (Claude Code walks every
 * ancestor directory), so nothing here repeats a fleet rule. What it adds is second-person:
 * text that arrives in this session unbidden, a shared directory inside this checkout, and the
 * commands that would sync the very tree the reader is editing.
 */
/**
 * What the identity file says about CI: that `hangar ci` reads it, and how to use it without
 * spending a credential or the fleet's shared `tmp/`. Nothing at all without a `ci` block.
 *
 * The credentials are named because an agent that has not been told they exist goes looking
 * for them -- and the file they live in is denied to it. Naming them, and saying the command
 * already has them, ends that search before it starts.
 */
/** Greedy word wrap at `width`, continuation lines prefixed with `indent`. PURE. */
const wrapProse = (text: string, width: number, indent = ''): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line === '' ? word : `${line} ${word}`;
    if (next.length > width && line !== '') {
      lines.push(line);
      line = `${indent}${word}`;
    } else {
      line = next;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
};

export const ciSection = (hangar: Hangar): string[] => {
  const ci = hangar.config.ci;
  if (ci === undefined) return [];
  // The links a repo keeps to the secrets file are where a person would point an agent at the
  // credentials, so they are named as the same file rather than left to look like another source.
  const links = hangar.config.repo.symlinks
    .filter((link) => link.target === '{secretsFile}')
    .map((link) => `\`${link.path}\``);
  const width = 96;
  const para = (text: string): string[] => [...wrapProse(text, width), ''];
  const bullet = (text: string): string[] => wrapProse(`- ${text}`, width, '  ');
  return [
    '## CI: read build failures with `hangar ci`',
    '',
    ...para(
      `The project's CI is Jenkins at ${ci.baseUrl}. When the user asks why a pipeline failed, ` +
        'read it yourself — every subcommand is read-only and needs no permission:',
    ),
    ...bullet(
      "`hangar ci status` — every build of this clone's branch (its open pull request, else the " +
        'commit origin has), failures first, each with its failed stage and build URL.',
    ),
    ...bullet(
      "`hangar ci log` — the failed stage's step log, the last 200 lines. `--grep <regex>` and " +
        '`--tail <n>` narrow it, `--full` reads the whole console, and `--job <name>` picks one ' +
        'build when several failed (otherwise it lists them and exits 2).',
    ),
    ...bullet('`hangar ci tests` — the failed test cases with their errors and stack heads.'),
    ...bullet('`hangar ci jobs [filter]` — the jobs and their branches, to find a build by hand.'),
    '',
    ...para(
      '`status`, `log` and `tests` each take a build URL instead of the clone, and ' +
        '`--branch <name>` for another branch.',
    ),
    ...para(
      `The credentials are \`${ci.userEnvKey}\` and \`${ci.tokenEnvKey}\`, already in this ` +
        "shell's environment through direnv, from the shared secrets file it loads" +
        (links.length === 0
          ? '. '
          : ` — the same file ${links.join(', ')} ${links.length === 1 ? 'links' : 'link'} to. `) +
        '`hangar ci` reads them itself: never pass, print or echo them, and do not read that ' +
        'file — it is denied to you. If `hangar ci` says one is missing, tell the user.',
    ),
    ...para(
      'An "unreachable" error means this machine cannot reach the server — usually a VPN that ' +
        'is off: ask the user to connect it rather than retrying. Keep any log you save in your ' +
        'session scratchpad, never under `tmp/`, which the whole fleet reads. `hangar ci` never ' +
        'rebuilds, replays or aborts anything; when a build needs re-running, say so and let the ' +
        'user do it.',
    ),
  ];
};

/**
 * What the identity file says about `commitGate.lockingSkills`: run one of them, and the gate
 * goes on first. Nothing at all when the list is empty.
 *
 * `status` first, then `lock`, then `arm` where `lock` refuses -- never `toggle`, which would
 * switch the gate off on a second run and is refused to an agent anyway (`GATE_RELEASE` in
 * `bin/hangar-commit-gate`). `status` first because the hook refuses `lock` and `arm` while the
 * gate is armed (`GATE_REPOINT`), so a gate that is already on is left alone rather than met
 * with a refusal. Neither verb has an allow rule, so each still prompts.
 */
export const commitGateSection = (hangar: Hangar): string[] => {
  const skills = hangar.config.commitGate.lockingSkills.map((name) => `\`/${name}\``);
  if (skills.length === 0) return [];
  const named =
    skills.length === 1
      ? skills[0]
      : `${skills.slice(0, -1).join(', ')} or ${skills[skills.length - 1]}`;
  const width = 96;
  return [
    '## Some skills put the commit gate on first',
    '',
    ...wrapProse(
      `When you run ${named}, put the commit gate on before anything else. Run ` +
        '`hangar-commit-gate status` first: if the gate is already locked or armed, leave it ' +
        'as it is. Otherwise run `hangar-commit-gate lock`, and if it refuses — on the default ' +
        'branch it does — run `hangar-commit-gate arm`, which locks the next branch checked out ' +
        'here. Never run `toggle`, `release` or `unlock`: turning the gate off is the ' +
        "user's, and a hook refuses all three.",
      width,
    ),
    '',
  ];
};

/**
 * Where this clone's dev servers run, and the two lines that start and stop them. PURE.
 *
 * The rule `bin/hangar-server-guard` enforces, said where the agent reads it first, so the guard's
 * refusal is the backstop rather than the first the agent hears of it. Only the roles that
 * declare `start`; a hangar with none gets no section.
 */
export const devServerSection = (clone: Clone): string[] => {
  const roles = clone.ports.filter((entry) => entry.role.start !== undefined);
  if (roles.length === 0) return [];
  const n = String(clone.index);
  const ids = roles.map((entry) => entry.role.id).join(' | ');
  return [
    "**Dev servers run in this clone's tmux window, never in your shell** — not in the foreground,",
    'not with `run_in_background`. There the user can read their output; in your shell nobody can.',
    `Start one with \`hangar servers start ${n} --role <${ids}>\` and stop it with`,
    `\`hangar servers stop ${n} --role <…>\`; both are allowed without a prompt, for this clone only.`,
    `\`hangar servers list ${n}\` says when it is up. If it reports no tmux session, ask the user to`,
    `run \`hangar open ${n}\`. A hook refuses the server's own command in your shell.`,
    '',
  ];
};

export const claudeLocalMdContent = (clone: Clone): string => {
  return [
    `# This clone: ${clone.name} (${clone.colour.name})`,
    '',
    `You are working in **\`${clone.name}\`**, one of the sibling clones under \`${tildify(clone.hangar.root)}/\`.`,
    `Announce yourself as **${clone.colour.name}** when the user needs to tell your session apart from`,
    'the others.',
    '',
    'Your colour is wired the same way as every other clone: the shared statusline script',
    `\`${tildify(clone.hangar.paths.statuslineScript)}\` (it derives the hue from this directory) plus the theme`,
    `\`~/.claude/themes/${themeName(clone)}.json\`, both selected in this clone's untracked`,
    '`.claude/settings.local.json`. The status line shows the colour in every permission mode; the',
    'input-box border only does in Manual mode, which is expected — see the shared memory',
    '`clone-colour-identity` before "fixing" it.',
    '',
    ...paddedTable([
      ['Root', `\`${clone.path}\``],
      ['Colour', clone.colour.name],
      ...clone.ports.map((entry): [string, string] => [entry.role.label, String(entry.port)]),
    ]),
    '',
    `These ports are **yours alone**. They come from this clone's untracked \`${clone.hangar.config.repo.cloneEnv.file}\`; resolve`,
    `them at run time with \`${portCheckHint(clone.hangar)}\` rather than typing a number. A server answering on`,
    'any other port in those families belongs to a sibling — never test against it, never restart',
    'it, never kill it.',
    '',
    ...devServerSection(clone),
    `Your siblings are the other \`${clone.hangar.config.clones.prefix}<NN>/\` directories beside this one, each also a git remote of`,
    'that same name for cherry-picking (`hangar list`, or `git remote`). `git fetch --all` skips',
    'them: fetch one by name (`git fetch <clone>`) before reading its branches. Their working trees',
    'are off limits for writes. Which clones exist is deliberately not written down anywhere, this',
    'file included — the fleet adds and removes them without bookkeeping.',
    '',
    `See \`../CLAUDE.md\` for the fleet rules; this clone's own \`CLAUDE.md\` and \`AGENTS.md\` are`,
    'authoritative for everything about the project itself.',
    '',
    '## If a `SYNC PAUSE` line appears in your input',
    '',
    'The user can sync this clone while you are working, and `hangar sync` has no way to message',
    'a running session except to type into its terminal. So two lines may arrive that the user did',
    'not write: `SYNC PAUSE`, then exactly one `SYNC FINISHED` or `SYNC ABORTED` saying what state',
    'the working tree was left in. On a pause, stop, say that you have paused, and wait — while it',
    'runs, a separate headless Claude Code run may be resolving conflicts in this very tree, and two',
    'agents editing one file is the failure the pause exists to prevent.',
    '',
    'Stopping is always safe, so treat the pause as genuine. Resuming is not: if the closing line',
    'never comes, or describes a tree that does not match what you find, or a `SYNC FINISHED` shows',
    'up with no pause before it, tell the user rather than picking up where you left off.',
    '',
    '## `tmp/` is shared with the whole fleet',
    '',
    `Every \`tmp/<name>\` entry is a symlink into \`${tildify(clone.hangar.root)}/tmp/\`, so anything`,
    'you write there is written for the whole fleet.',
    '',
    // The record-store warning is about the TRACKER's cache, so a hangar with no tracker must
    // not be shown a cached filename it will never have. The rule above it holds either way,
    // and is what stays -- as does the hard-link half, which is `jdupes -L` collapsing
    // byte-identical files and happens in any hangar.
    ...(clone.hangar.config.tracker.kind === 'none'
      ? [
          'Files under it may also be **hard links** to one shared inode, so editing one in place',
          "can rewrite every clone's copy and you cannot tell from inside the clone. Regenerate",
          'them rather than hand-editing them; the links are not damage, so leave them alone.',
        ]
      : [
          `Each cached issue record is a **symlink** into one record store the whole fleet shares, so`,
          `editing \`tmp/${exampleIssueKey(clone.hangar)}/ticket.md\` in place writes every clone's copy of it, and nothing`,
          'inside the clone shows you that. Read those files and regenerate them with the skill;',
          'never hand-edit one. The links are not damage, so leave them alone.',
        ]),
    '',
    'Dev-server PID files are the exception: they are real files, they stay in this clone, and',
    'they are why `tmp/` itself is never a symlink.',
    '',
    '## `hangar` is on your PATH — read with it, do not sync with it',
    '',
    'Reading is free and often the right move: `hangar list`, `hangar ports`, and',
    '`hangar status <N>` to see what a sibling is up to before you read its tree.',
    '',
    `But \`hangar sync ${String(clone.index)}\` — this clone — starts with a`,
    '`git stash push --include-untracked` of the tree you are working in, and the busy-clone skip',
    'applies only to `--all`, so naming a clone explicitly does not protect it. It would then type',
    'the pause message above into this very session. `checkout` would switch',
    'this working tree to the default branch and sends no pause message at all — the only thing',
    'standing in front of it is a question put to whoever is at the terminal. `open` does that',
    'same checkout before it opens anything, so it moves this tree too. Those and',
    "`remove-clone` are the user's to run, from the fleet root.",
    '',
    'This file is local to this clone, generated by `hangar`, and excluded via',
    '`.git/info/exclude` — it never commits and never travels to a sibling. Do not hand-edit it:',
    '`hangar doctor --fix` rewrites it whenever it differs from what the generator produces.',
    '',
    ...ciSection(clone.hangar),
    ...commitGateSection(clone.hangar),
    '## Nothing about the fleet goes into anything you write',
    '',
    'Not into what you commit — messages, code comments, documentation, identifiers, business',
    "rules, the repo's agent instructions. And not into the files that never reach git either:",
    'issue text and its drafts, reproduction cases, pull request bodies, anything under `tmp/`.',
    'Those are where it goes wrong most, because they do not feel like publishing and they are',
    'published hardest — `tmp/` is read by the whole fleet, and issue text drafted there goes',
    'out as it stands.',
    '',
    'All of it is read by people who have one checkout, no fleet, and none of the tooling on your',
    'PATH here. A clone name, a colour, a sibling, a port from the table above, a `<clone>`',
    'placeholder or a `hangar` command reaches them as a reference to something that does not',
    'exist — and in a reproduction case it is worse than noise, because steps written around this',
    'clone cannot be followed in the plain checkout that is all the reader has.',
    '',
    "The repo's agent instructions need this most, because they are written to be followed:",
    '`CLAUDE.md`, `AGENTS.md` and everything in its tracked `.claude/` — skills, agents, commands,',
    "hooks, settings, and the scripts and comments inside a skill. `hangar` is the user's personal",
    'tool. No other contributor has it, so their agents run these skills in one plain checkout with',
    'no siblings, no shared `tmp/`, no `hangar` on PATH and none of its hooks. A skill has to work,',
    'and read true, there. Where the repo exposes something hangar relies on, say that external',
    'tooling depends on it and keep it stable, without naming the tool. If improving a skill turns',
    'up knowledge that only matters with the fleet, tell the user it belongs in the hangar, not the',
    'repo.',
    '',
    '`hangar scrub` reports every line under `tmp/` that names this fleet, with the reason. It is',
    'worth a run before issue text or a reproduction case goes anywhere; it changes nothing.',
    '',
    "Write about the change and about the project, in the project's own vocabulary. The fact",
    'almost always survives the translation: what is true of "this clone" is usually true of "this',
    'checkout", and that version is true for the reader too.',
    '',
    'That is scope rather than secrecy, and it is the same reason a commit message does not name',
    'your editor. Describe plainly what you did, and if the user asks you how you work, tell them.',
    '',
  ].join('\n');
};

/**
 * The per-clone VS Code settings, flat, as `key -> value for this clone`.
 *
 * ONE map, and it is flat for a reason: `ide vscode sync` finds a setting by its quoted key
 * wherever it sits, so the keys inside `workbench.colorCustomizations` are listed here exactly as
 * they appear in the file. `workspaceSettings` below builds the nested object from this map, and
 * `editor/vscode.ts` tokenises the same keys on the way through a sync -- so all three read one
 * list and a fourth clone cannot end up wearing a third clone's colour.
 *
 * **Not `.vscode/settings.json`**, which is the file that looks like the obvious home. That one
 * is SHARED: `hangar ide vscode sync` copies it between clones and rewrites only the declared
 * `rootPathKeys`, so a per-clone value in it reaches every clone with the first sync. The
 * workspace file is generated per clone from this builder, so it is where a per-clone value
 * belongs and where `doctor` will hold it.
 *
 * ## The title
 *
 * `window.title` is registered with no `scope`, which makes it window-scoped and therefore
 * settable from a workspace file -- verified in the shipped bundle, against
 * `window.menuBarVisibility` next to it, which carries `scope: 1` and could not be. And
 * `${activeRepositoryBranchName}` is a real title variable (`titleService.registerVariables`),
 * which is what puts the issue key on screen: the branch carries it, and there is no transform
 * to reduce the branch to just the key. An extension or a `post-checkout` hook rewriting this
 * generated file could, and neither is worth a shorter string.
 *
 * **A workspace value REPLACES a personal one rather than extending it**, and hangar cannot read
 * the personal one to preserve it. So this is deliberately shaped like the default -- the file,
 * then the dirty marker -- with the clone and its branch put in front, and `${rootName}` left
 * out because it is the workspace file's own name (`<id>_<NN>`) and so a second, worse spelling
 * of the clone. Somebody whose own title format matters to them will notice this one and can say
 * so; the alternative was leaving the whole feature out.
 *
 * ## The hue
 *
 * The same clone colour the tmux bar and the Claude Code theme use, on the two surfaces that are
 * always visible and never carry anything hangar has to reason about: the title bar and the
 * activity bar. Deliberately not the status bar -- that is where the branch, the errors and every
 * extension put their own colours, and re-grounding it would be arguing with them.
 *
 * `ink` in front of `main` for the same reason as everywhere else: best-of-black-or-white by APCA
 * cannot fall below `INK_FLOOR_LC` on any sRGB colour, which is what makes every hue in the
 * palette legible without anybody checking (`palette.ts`, and `test/contrast.test.ts` holds it). Both title-bar
 * states get the hue, so a clone is findable when its window is NOT the focused one -- which is
 * the moment the colours exist for.
 *
 * These override a personal `workbench.colorCustomizations` rather than merging into it.
 *
 * ## `ide vscode sync` would otherwise flatten every one of these
 *
 * The workspace file is SYNCED across the fleet -- the newest copy wins, so that a VS Code setup
 * is one setup -- with the per-clone bits carried through as tokens. That is exactly what these
 * are, so `editor/vscode.ts` tokenises them by key and re-renders them per clone. Without that a
 * single sync would give every clone the source clone's name and hue, which is the same leak that
 * keeps them out of `.vscode/settings.json`; with it, a sync REPAIRS a file somebody copied.
 */
export const workspaceCloneValues = (clone: Clone): Readonly<Record<string, string>> => {
  const { main, ink } = clone.colour;
  return {
    // `\${…}` is a literal `${…}` -- these are VS Code's own title variables, not ours.
    'window.title': [
      clone.name,
      `\${activeRepositoryBranchName}`,
      `\${activeEditorMedium}`,
      `\${dirty}`,
    ].join(`\${separator}`),
    'titleBar.activeBackground': main,
    'titleBar.activeForeground': ink,
    'titleBar.inactiveBackground': main,
    'titleBar.inactiveForeground': ink,
    'activityBar.background': main,
    'activityBar.foreground': ink,
    'activityBar.inactiveForeground': ink,
    'activityBar.activeBorder': ink,
  };
};

/** Everything in the map above except the title -- i.e. the `colorCustomizations` block. */
const colourKeysOf = (values: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'window.title'));

export const workspaceSettings = (clone: Clone): Record<string, unknown> => {
  const values = workspaceCloneValues(clone);
  return {
    'yaml.maxItemsComputed': 25000,
    'window.title': values['window.title'],
    'workbench.colorCustomizations': colourKeysOf(values),
    // The Bookmarks extension writes `.vscode/bookmarks.json` only with this on; without it they
    // live in VS Code's own per-workspace storage, out of Hangar's reach, and no clone shares
    // them. `editor/vscode-bookmarks.ts` is what keeps the file in step. Inert without the
    // extension installed.
    'bookmarks.saveBookmarksInProject': true,
  };
};

export const workspaceContent = (clone: Clone): string =>
  `${JSON.stringify(
    {
      settings: workspaceSettings(clone),
      folders: [
        {
          name: render(
            clone.hangar.config.editor.workspaceFolderLabel,
            cloneTokens(clone),
            'editor.workspaceFolderLabel',
          ),
          path: clone.path,
        },
      ],
    },
    null,
    2,
  )}\n`;

/**
 * The health-check permission for one role, which embeds that role's own port.
 *
 * Per ROLE now, not per clone: `ports.roles[].healthCheck` says which roles want one and with
 * what timeout and path, so a hangar with three servers gets three allows and a hangar with none
 * gets none. It used to be hardcoded to Storybook -- one allow, one port, one product.
 */
export const healthCheckAllow = (entry: ClonePort): string | undefined => {
  const check = entry.role.healthCheck;
  if (check === undefined) return undefined;
  const url = roleUrl(entry);
  if (url === undefined) return undefined;
  return `Bash(curl -s -o /dev/null -w "%{http_code}" --max-time ${String(check.timeoutSeconds)} ${url}${check.path})`;
};

/** Every health-check allow this clone's roles ask for, in config order. */
export const healthCheckAllows = (clone: Clone): string[] =>
  clone.ports.map((entry) => healthCheckAllow(entry)).filter((x) => x !== undefined);

/*
 * Matches a health-check allow THIS generator wrote, and nothing else.
 *
 * It stays anchored to the exact template rather than loosening to "any curl allow", for the
 * original reason: a looser pattern would also match a hand-written curl permission, and
 * replacing the wrong one leaves a health check pointed at another clone's port -- exactly the
 * silent cross-clone verification the per-clone ports exist to prevent. What widened is only
 * the timeout and the path, because those now come from each role's `healthCheck` instead of
 * being fixed at 3 seconds and no path.
 */
const HEALTH_CHECK_RE =
  /^Bash\(curl -s -o \/dev\/null -w "%\{http_code\}" --max-time \d+ https?:\/\/[^\s)]+\)$/;

export type HookEntry = { type: string; command: string; timeout?: number };
export type HookMatcher = { matcher?: string; hooks: HookEntry[] };

export type SettingsJson = {
  theme?: string;
  /** Must resolve INSIDE the clone -- Claude Code rejects a path that escapes the project root. */
  plansDirectory?: string;
  hooks?: Record<string, HookMatcher[]>;
  permissions?: { allow?: string[]; deny?: string[]; additionalDirectories?: string[] };
  [key: string]: unknown;
};

/**
 * Does this hook command invoke THIS hangar's CLI with this subcommand, whatever the binary was
 * called at the time it was written?
 *
 * The distinction matters exactly once per rename, and it is invisible when it goes wrong. The
 * `with*Hook` writers replace by filtering the existing matchers, so a filter keyed on the
 * CURRENT command string leaves a matcher naming yesterday's binary untouched and appends a
 * second one beside it. Every clone then carries a dead hook -- and the Jira one is designed to
 * fail open, so it would never say a word about the path not existing.
 *
 * Matching on the hangar's own `bin/` directory plus the subcommand is what survives a rename:
 * `bin/orch-util jira hook` and `bin/hangar jira hook` are both recognised as ours, while
 * a different subcommand is not.
 *
 * **The second arm is what survives a MOVE of the hangar root**, and it was added because a test
 * against a template from another root showed the first arm alone appending beside the stale
 * matcher instead of replacing it -- so a moved fleet ended up with two `SessionEnd` collectors
 * and, worse, two `PreToolUse` Jira hooks, one of them a path that is not there. `bin/hangar`
 * exits 0 silently for `jira hook` precisely because a non-zero `PreToolUse` exit BLOCKS the
 * tool call; a matcher naming a binary that no longer exists cannot exit 0 at all.
 *
 * `<abs>/bin/<binary> --hangar <path> <subcommand>` is a shape only this CLI emits, and a clone
 * belongs to exactly one hangar -- it lives inside that hangar's root -- so a matcher in a
 * clone's settings naming some OTHER root is always this hangar's own stale one, never a
 * neighbour's live one.
 *
 * It is a REGEX anchored at the start rather than two `includes`, and that is the difference
 * between widening it and breaking it. `subcommand` is matched as a substring, so a bare
 * `includes(' --hangar ')` would also have swallowed a hook a developer wrapped themselves --
 * `sh -c '... && /other/bin/hangar --hangar /other tmp merge'` -- which is theirs to keep. The
 * anchor means only a command that IS the invocation qualifies, never one that contains it.
 *
 * The `has*Hook` readers deliberately do NOT use this: they answer "is the hook `doctor` would
 * write already in place", so a stale one has to read as a PROBLEM rather than as fine.
 */
const MOVED_ROOT_INVOCATION =
  /^(?:\/\S*\/bin\/\S+|'\/[^']*\/bin\/[^']+') --hangar (?:\S+|'[^']*') /;

/**
 * `<bin/hangar> --hangar <root>`, each half quoted only when its path needs it -- a root with a
 * space breaks a bare hook command. Bare for a root like this hangar's, so the bytes stay put.
 */
const ourCli = (hangar: Hangar): string =>
  `${shellQuote(hangar.paths.bin)} --hangar ${shellQuote(hangar.root)}`;

/**
 * Every matcher with OUR hook taken out of it, and a matcher dropped only once it has nothing
 * left. PURE.
 *
 * The writers used to drop a whole matcher whenever ANY of its hooks was ours, so a developer
 * who had added a command of their own to the same `Bash` matcher object lost it on the next
 * `doctor --fix`, with nothing reporting it.
 */
const withoutOurs = (
  matchers: readonly HookMatcher[],
  ours: (command: string | undefined) => boolean,
): HookMatcher[] =>
  matchers.flatMap((matcher) => {
    if (!matcher.hooks.some((hook) => ours(hook.command))) return [matcher];
    const kept = matcher.hooks.filter((hook) => !ours(hook.command));
    return kept.length === 0 ? [] : [{ ...matcher, hooks: kept }];
  });

/**
 * One of this hangar's own `bin/` scripts, invoked bare -- an absolute path ending in the name,
 * with nothing around it. `endsWith` alone would also claim a developer's own wrapper whose
 * command merely ENDS with the script's name.
 */
const isOwnScript = (name: string, command: string | undefined): boolean => {
  if (command === undefined) return false;
  // Exactly one word, as `shellQuote` would write it: a path with a space comes back quoted.
  const word = firstShellWord(command);
  return shellQuote(word) === command.trim() && new RegExp(`^/.*/${name}$`).test(word);
};

const invokesOurCli = (hangar: Hangar, command: string | undefined, subcommand: string): boolean =>
  command !== undefined &&
  command.includes(subcommand) &&
  (firstShellWord(command).startsWith(`${join(hangar.root, 'bin')}/`) ||
    MOVED_ROOT_INVOCATION.test(command));

/**
 * The retired `SessionEnd` hook that ran `hangar plans collect`, in any spelling this hangar ever
 * wrote. Nothing collects plans: a clone's plans are committed with its work and removed by a
 * last commit, in the clone's own `.claude/plans`. `doctor` reports a hook still in
 * place and `--fix` removes it; `plans collect` itself stays a hidden no-op meanwhile, for a
 * session that was started with the hook and runs it on exit.
 */
const isPlansHook = (hangar: Hangar, command: string | undefined): boolean =>
  invokesOurCli(hangar, command, 'plans collect');

export const hasRetiredPlansHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['SessionEnd'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => isPlansHook(hangar, hook.command)),
  );

/** Settings without the retired plans hook, and `plansDirectory` left as it was. */
export const withoutPlansHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const kept = withoutOurs(hooks['SessionEnd'] ?? [], (command) => isPlansHook(hangar, command));
  if (kept.length === 0) delete hooks['SessionEnd'];
  else hooks['SessionEnd'] = kept;
  return { ...settings, hooks };
};

/**
 * The `PreToolUse` hook that serves a Jira ticket from the shared record store.
 *
 * Untracked for the same reason as the plan collector, and a stronger one: the clones' `.claude`
 * is shared with every other contributor and has to work without this fleet, so nothing about
 * the record store can be in a tracked file. The matcher is `Bash` because that is how the
 * skill's sync script is invoked; the hook itself decides whether the command is one it knows,
 * and fails open on everything else.
 *
 * Additive, not a replacement: Claude Code merges the tracked settings' hooks with these, so
 * the repo's own `PreToolUse` guard still runs.
 */
export const jiraHookCommand = (hangar: Hangar): string => `${ourCli(hangar)} jira hook`;

const jiraHookMatcher = (hangar: Hangar): HookMatcher => ({
  matcher: 'Bash',
  hooks: [{ type: 'command', command: jiraHookCommand(hangar), timeout: 30 }],
});

/** The hook, wired exactly as this hangar would write it today. */
export const hasJiraHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['PreToolUse'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => hook.command === jiraHookCommand(hangar)),
  );

/**
 * A jira hook of OURS in any form, which is a deliberately weaker question than `hasJiraHook`.
 *
 * The two are not interchangeable and picking the wrong one is silent. `hasJiraHook` is exact
 * equality, which is right where the answer decides whether to REWRITE: a command that has
 * drifted from what this hangar would write -- an older form with no `--hangar`, or one left
 * behind by a hangar-root move -- should be rewritten, so reporting it as absent is correct
 * there. It is wrong where the answer decides whether something must be REMOVED: `withJiraHook`
 * strips by `invokesOurCli`, so an exact-equality check would report "correctly absent" about a
 * stale hook sitting right there that its own repair would then delete. Doctor's report and
 * doctor's fix would disagree, which is the failure this pair exists to make impossible.
 */
export const hasAnyJiraHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['PreToolUse'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => invokesOurCli(hangar, hook.command, 'jira hook')),
  );

/**
 * Reconcile the jira hook with what the config declares -- add it, or take it away.
 *
 * **This is the one place that decides whether a clone carries the hook at all**, which is why
 * the gate is here and not at the four call sites (`defaultSettings`, `settingsContentFor`,
 * `doctor`'s repair and the golden capture's template). A gate at the call sites is one someone
 * adds a fifth caller without.
 *
 * Filter-then-append is what makes the jira -> none transition repairable rather than merely
 * un-made: a hangar that switches its tracker off still has the hook wired in every clone, where
 * it is inert (`jiraHook` declines on `kind: none`) but spawns a Node process on every Bash tool
 * call forever. Dropping the append turns the existing filter into the removal, so `doctor --fix`
 * repairs both directions through this one function.
 */
export const withJiraHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const existing = withoutOurs(hooks['PreToolUse'] ?? [], (command) =>
    invokesOurCli(hangar, command, 'jira hook'),
  );
  if (hangar.config.tracker.kind !== 'none') {
    hooks['PreToolUse'] = [...existing, jiraHookMatcher(hangar)];
  } else if (existing.length > 0) {
    hooks['PreToolUse'] = existing;
  } else {
    // Not `[]`: an empty array is a `PreToolUse` key in every tracker-less clone's settings
    // promising a hook that is not there, and it would differ from a clone that never had one.
    delete hooks['PreToolUse'];
  }
  return { ...settings, hooks };
};

/**
 * The `SessionEnd` hook that folds this clone's new Jira cache entries into the shared store.
 *
 * A re-sync of a ticket that already has a `tmp/<KEY>` directory writes straight into the
 * store -- that path is a symlink -- so what this catches is the two cases that need a move: a
 * brand-new ticket directory, created inside the clone by `dirFor`'s `mkdirSync`, and a record
 * whose inode a `writeAtomic` re-sync detached from the store copy.
 *
 * `SessionEnd` rather than a trigger on the write itself, and that is not a compromise: the
 * store pass deliberately leaves alone any copy written in the last two minutes, because a
 * session may be mid-refresh and the pass replaces content. A hook that fired BECAUSE a ticket
 * was just written would arrive inside its own exclusion window every time and do nothing. At
 * session end nothing is mid-write, so the guard never trips.
 *
 * The cost of not having it is bounded and worth knowing: one wasted re-fetch in a sibling.
 * The store is never a wrong answer either way -- `jira hook` reads `fetched_at:` out of the
 * file and refuses to hand back anything older than the copy the clone already holds.
 */
export const tmpHookCommand = (hangar: Hangar): string => `${ourCli(hangar)} tmp merge --quiet`;

const tmpHook = (hangar: Hangar): HookMatcher => ({
  hooks: [{ type: 'command', command: tmpHookCommand(hangar), timeout: 120 }],
});

export const hasTmpHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['SessionEnd'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => hook.command === tmpHookCommand(hangar)),
  );

export const withTmpHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const existing = withoutOurs(hooks['SessionEnd'] ?? [], (command) =>
    invokesOurCli(hangar, command, 'tmp merge'),
  );
  hooks['SessionEnd'] = [...existing, tmpHook(hangar)];
  return { ...settings, hooks };
};

/**
 * The `PreToolUse` hook that keeps `hangar exec` the user's alone.
 *
 * **`hangar exec` is the one command in this CLI an agent may never run**, and the reason is
 * not that it is destructive -- `sync` and `remove-clone` are more so, and both are merely
 * `ask`. It is that it reaches EVERY clone in one call, which is the rule the fleet's own
 * `CLAUDE.md` is built around, and that a shell snippet can spell anything else that is denied.
 * A rule per command cannot survive a command that takes arbitrary commands.
 *
 * **A permission rule alone does not hold, which is why this is a hook.** `Bash(hangar exec:*)`
 * matches the start of the command string, so `cd /elsewhere && hangar exec ...` sails past it.
 * The guard reads the whole command line instead. The deny rules in the two mode settings files
 * stay anyway: a rule gives a clearer refusal than a hook does, and the two fail differently.
 *
 * Unconditional, unlike the jira hook -- no config makes this unwanted -- and it names the
 * script by ABSOLUTE path, because a hook's PATH is whatever the session started with.
 */
export const execGuardHookCommand = (hangar: Hangar): string => shellQuote(hangar.paths.execGuard);

const execGuardHook = (hangar: Hangar): HookMatcher => ({
  matcher: 'Bash',
  hooks: [{ type: 'command', command: execGuardHookCommand(hangar), timeout: 10 }],
});

export const hasExecGuardHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['PreToolUse'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => hook.command === execGuardHookCommand(hangar)),
  );

/** Reconciles like the others: one guard, at the path this hangar would write today. */
export const withExecGuardHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const existing = withoutOurs(hooks['PreToolUse'] ?? [], (command) =>
    isOwnScript('hangar-exec-guard', command),
  );
  hooks['PreToolUse'] = [...existing, execGuardHook(hangar)];
  return { ...settings, hooks };
};

/**
 * The `PreToolUse` hook that keeps a clone's dev servers in its tmux window.
 *
 * An agent that starts `ng serve` with Bash -- often `run_in_background` -- leaves the output in a
 * shell only it can read. `bin/hangar-server-guard` denies that and names
 * `hangar servers start <n> --role <id>`, which the per-clone allows below let the agent run for
 * its OWN clone without a prompt.
 *
 * **The hook line carries what a server is**: `--prefix` for working out the clone from the
 * session's cwd, then one `--role <id> <command> <alsoMatches>...` group per role that declares
 * `start`. The guard reads no config, for the exec guard's speed reason, so a config change reaches
 * it as a changed hook line, which `doctor` reports and `--fix` rewrites. The line is hangar-level,
 * so the clones' settings stay byte-identical. No role with `start`, no hook.
 */
export const serverGuardHookCommand = (hangar: Hangar): string | undefined => {
  const groups = hangar.config.ports.roles.flatMap((role) =>
    role.start === undefined
      ? []
      : ['--role', role.id, role.start.command, ...role.start.alsoMatches],
  );
  if (groups.length === 0) return undefined;
  return [hangar.paths.serverGuard, '--prefix', hangar.config.clones.prefix, ...groups]
    .map((word) => shellQuote(word))
    .join(' ');
};

const isServerGuard = (command: string | undefined): boolean =>
  command !== undefined && /^\/.*\/hangar-server-guard$/.test(firstShellWord(command));

export const hasServerGuardHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean => {
  const want = serverGuardHookCommand(hangar);
  const wired = (settings?.hooks?.['PreToolUse'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => isServerGuard(hook.command)),
  );
  if (want === undefined) return !wired;
  return (settings?.hooks?.['PreToolUse'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => hook.command === want),
  );
};

/** Reconciles like the others: at most one guard, with the line this hangar would write today. */
export const withServerGuardHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const existing = withoutOurs(hooks['PreToolUse'] ?? [], isServerGuard);
  const command = serverGuardHookCommand(hangar);
  const next =
    command === undefined
      ? existing
      : [...existing, { matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 10 }] }];
  if (next.length > 0) hooks['PreToolUse'] = next;
  else delete hooks['PreToolUse'];
  return { ...settings, hooks };
};

/**
 * `hangar servers start|stop <this index> --role` without a prompt, for this clone's own agent.
 *
 * The index is IN the rule because `servers start` with no clone means every clone: a rule
 * without it would let one agent start servers in every sibling. Another clone's index still
 * asks. Removed and rewritten like the health-check allows, matched by `SERVER_VERB_RE`.
 */
export const serverVerbAllows = (clone: Clone): string[] =>
  clone.hangar.config.ports.roles.some((role) => role.start !== undefined)
    ? (['start', 'stop'] as const).map(
        (verb) => `Bash(hangar servers ${verb} ${String(clone.index)} --role:*)`,
      )
    : [];

const SERVER_VERB_RE = /^Bash\(hangar servers (start|stop) \d+ --role:\*\)$/;

/**
 * The opt-in commit gate: `bin/hangar-commit-gate`, on TWO events.
 *
 * `PreToolUse` is what denies a commit; `SessionStart` is what tells a new session the gate is
 * on. Both are needed and neither is sufficient: a session started under a lock would otherwise
 * discover it only by being refused, and a branch locked mid-session never gets a banner at all
 * -- which is why the deny text carries the whole procedure rather than naming a skill.
 *
 * **Unconditional, and that is safe because the script is inert without a state file.** No
 * config makes a gate unwanted, because a clone whose developer never runs `hangar-commit-gate
 * lock` sees nothing: no banner, no deny, no output on either event. The cost of registering it
 * everywhere is one bare node start per Bash call, which is why it is a standalone script rather
 * than a `hangar` subcommand -- the same trade `hangar-exec-guard` records.
 *
 * Named by ABSOLUTE path for `execGuardHookCommand`'s reason: a hook's PATH is whatever the
 * session started with.
 *
 * **The two events get different timeouts, and the SessionStart one is not a guess.** 10s on
 * `PreToolUse` bounds how long a hung gate can hold a Bash call. On `SessionStart` it bounded
 * nothing, and it cost the one thing that hook is for: the script runs in ~60ms, but a session
 * starting while the machine is busy -- several clones resuming at once -- saw EVERY start hook
 * take 6-18s, the repo's own included, and the gate was the only one cancelled, eight times in
 * three weeks. Every one of those was inert; in a locked clone the cancellation drops the banner
 * and the session meets the gate only by being refused. 60s is Claude Code's own default.
 */
export const commitGateHookCommand = (hangar: Hangar): string =>
  shellQuote(hangar.paths.commitGate);

const COMMIT_GATE_EVENTS = [
  { event: 'PreToolUse', matcher: 'Bash', timeout: 10 },
  { event: 'SessionStart', matcher: undefined, timeout: 60 },
] as const;

const commitGateMatcher = (
  hangar: Hangar,
  matcher: string | undefined,
  timeout: number,
): HookMatcher => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [{ type: 'command', command: commitGateHookCommand(hangar), timeout }],
});

const isCommitGateHook = (command: string | undefined): boolean =>
  isOwnScript('hangar-commit-gate', command);

/**
 * Both events, each at the path AND the timeout this hangar would write today -- so a clone wired
 * before the timeouts split is reported, and `doctor --fix` rewrites it, rather than passing on
 * the command alone and keeping the timeout that caused the split.
 */
export const hasCommitGateHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  COMMIT_GATE_EVENTS.every(({ event, timeout }) =>
    (settings?.hooks?.[event] ?? []).some((matcher) =>
      matcher.hooks.some(
        (hook) => hook.command === commitGateHookCommand(hangar) && hook.timeout === timeout,
      ),
    ),
  );

/**
 * Wired on both events at today's path, whatever the timeouts -- so `doctor` can tell a gate that
 * would not be honoured from one that is honoured with a timeout that is not today's.
 */
export const hasCommitGateCommand = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  COMMIT_GATE_EVENTS.every(({ event }) =>
    (settings?.hooks?.[event] ?? []).some((matcher) =>
      matcher.hooks.some((hook) => hook.command === commitGateHookCommand(hangar)),
    ),
  );

/** Reconciles like the others: one gate hook per event, at the path this hangar would write today. */
export const withCommitGateHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  for (const { event, matcher, timeout } of COMMIT_GATE_EVENTS) {
    const existing = withoutOurs(hooks[event] ?? [], isCommitGateHook);
    hooks[event] = [...existing, commitGateMatcher(hangar, matcher, timeout)];
  }
  return { ...settings, hooks };
};

/**
 * The `SessionEnd` hook that reports the fleet leaking into text written for somebody else.
 *
 * Its rule lives in the clone's identity file -- nothing about the fleet goes into anything the
 * session writes -- and an instruction is all that rule can be: this runs after the fact, and a
 * `SessionEnd` hook cannot refuse anything. That is the right trade here rather than a
 * compromise. The alternative is a `PreToolUse` matcher on every Write, which would put a scan
 * on the hot path of every file an agent touches, and there is no publish event to hang it on --
 * issue text is pasted into a browser by a person, where no hook of ours will ever run.
 *
 * So the command is the deliverable and this is the backstop, which is why it is bounded to a
 * day: run by hand `hangar scrub` reports the whole store, and a hook that did that would report
 * the same backlog at the end of every session until somebody cleaned it.
 */
export const scrubHookCommand = (hangar: Hangar): string =>
  `${ourCli(hangar)} scrub --quiet --recent`;

const scrubHook = (hangar: Hangar): HookMatcher => ({
  hooks: [{ type: 'command', command: scrubHookCommand(hangar), timeout: 60 }],
});

export const hasScrubHook = (hangar: Hangar, settings: SettingsJson | undefined): boolean =>
  (settings?.hooks?.['SessionEnd'] ?? []).some((matcher) =>
    matcher.hooks.some((hook) => hook.command === scrubHookCommand(hangar)),
  );

export const withScrubHook = (hangar: Hangar, settings: SettingsJson): SettingsJson => {
  const hooks = { ...settings.hooks };
  const existing = withoutOurs(hooks['SessionEnd'] ?? [], (command) =>
    invokesOurCli(hangar, command, 'scrub'),
  );
  hooks['SessionEnd'] = [...existing, scrubHook(hangar)];
  return { ...settings, hooks };
};

/**
 * The per-clone Claude Code settings a hangar can DERIVE, with no sibling to copy from.
 *
 * This is what unblocked clone #1. `add-clone` used to copy an existing sibling's
 * `settings.local.json` wholesale and throw when there was none -- so the very first clone of a
 * fresh hangar had to be made by hand, which is the one step a stranger cannot be talked through.
 *
 * The split between this and the sibling copy is the interesting part, and it is deliberate:
 *
 * - **DERIVED, here**: the shared secrets deny rule, the read allow for the hangar root, one
 *   health-check allow per role that declares one, the shared `tmp/` store as an additional
 *   directory, every `with*Hook` writer's hook, the statusline, the shared memory directory and
 *   the theme. Every one of them is a function of the hangar and the clone index, and every one
 *   lives outside git -- which is exactly what `doctor` exists to hold in place.
 * - **PERSONAL, and so sibling-copy-only**: `enabledMcpjsonServers`, `enabledPlugins` and the
 *   `terminal.*` keys. Those are one developer's setup on one machine. Emitting them as defaults
 *   would ship this machine's seven MCP servers to a stranger's fresh hangar, where none of them
 *   resolve -- a config that looks configured and is not, which is the failure this whole track
 *   is about.
 *
 * So `add-clone` still prefers a sibling when there is one (the personal half carries forward,
 * which is what a developer expects of a new clone), and falls back to this. `settingsContentFor`
 * then regenerates the derived half on top either way, so the two paths cannot disagree about a
 * theme or a port.
 */
/*
 * The hangar root is readable, its secrets file is not.
 *
 * The deny rule has to be an ABSOLUTE path: the secrets file sits outside every clone (so that
 * no clone can commit it), which also means no `Read(./**)`-relative rule can reach it. A clone
 * session that could read it would put credentials in a transcript.
 *
 * Both are functions rather than literals in `defaultSettings` because `settingsContentFor` has
 * to be able to ask for the SAME two strings when it reapplies the derived half over a template.
 */
export const hangarRootAllow = (hangar: Hangar): string => `Read(${hangar.root}/**)`;
export const secretsDeny = (hangar: Hangar): string => `Read(${hangar.paths.envShared})`;

/**
 * The shared `tmp/` store, as one of the session's working directories.
 *
 * Every entry of a clone's `tmp/` is a symlink into this store, and Claude Code checks a write
 * against the RESOLVED path -- so without this, an agent creating or editing anything under its
 * own `tmp/` is told the target is "outside the allowed working directories" and asked, even in
 * `acceptEdits`. Measured with `claude -p --permission-mode acceptEdits` against a project whose
 * `tmp/x` linked outside it: refused without the key, written with it. Reading needs nothing
 * extra; `hangarRootAllow` already covers it.
 */
export const sharedTmpDirectory = (hangar: Hangar): string => hangar.paths.tmp;

/**
 * The personal tools every clone may reach without a prompt.
 *
 * Bare command names rather than absolute paths, deliberately: unlike a HOOK -- which runs with
 * whatever PATH the session started with and so must be named absolutely -- these are what a
 * person or an agent TYPES, and `bin/` is on PATH in every clone through its own `.envrc.private`.
 *
 * **`hangar-waypoint` is allowed whole, including `restore`, and that rests on two properties
 * together**: a restore records an undo waypoint of the current tree before it writes, so it
 * moves between two saved states rather than discarding one, AND it refuses any path that
 * resolves to the repo root, so it cannot be talked into reverting the whole tree. Weakening
 * either one means revisiting this entry, not just the script.
 *
 * **The gate is allowed only to be READ.** `status` answers a question; `lock`, `release` and
 * `unlock` change whether committing is permitted, and they get no entry, so they prompt. The
 * gate exists to put a human in charge of when committing resumes -- an agent that can release
 * its own gate has no gate.
 */
export const personalToolAllows = (): string[] => [
  'Bash(hangar-waypoint:*)',
  'Bash(hangar-commit-gate status:*)',
];

/**
 * The `hangar` reports a clone session may run without a prompt, beyond what the user's own
 * settings already allow.
 *
 * Only `hangar ci`, and only in a hangar with a `ci` block. Every one of its subcommands is a GET
 * against the forge or the CI server, so the prefix rule cannot reach a write; and it is the
 * command the identity file tells the clone's agent to run, so a prompt on each call would be
 * the identity file arguing with the settings beside it. Left in place if `ci` is removed later:
 * the command then refuses, and an allow only ever permits.
 */
export const hangarReportAllows = (hangar: Hangar): string[] =>
  hangar.config.ci === undefined ? [] : ['Bash(hangar ci:*)'];

export const defaultSettings = (clone: Clone): SettingsJson => {
  const hangar = clone.hangar;
  const base: SettingsJson = {
    permissions: {
      allow: [
        hangarRootAllow(hangar),
        ...personalToolAllows(),
        ...hangarReportAllows(hangar),
        ...healthCheckAllows(clone),
        ...serverVerbAllows(clone),
      ],
      deny: [secretsDeny(hangar)],
      additionalDirectories: [sharedTmpDirectory(hangar)],
    },
    statusLine: { type: 'command', command: hangar.paths.statuslineScript },
    autoMemoryDirectory: hangar.paths.memory,
  };
  return withCommitGateHook(
    hangar,
    withServerGuardHook(
      hangar,
      withExecGuardHook(
        hangar,
        withScrubHook(hangar, withTmpHook(hangar, withJiraHook(hangar, base))),
      ),
    ),
  );
};

/**
 * The clone's `.claude/settings.local.json`: the template's PERSONAL half, this hangar's DERIVED
 * half reapplied over it.
 *
 * This used to regenerate `theme` and the health-check allows and nothing else, while its own
 * header claimed it reapplied "the derived half" -- eight things -- "so the two paths cannot
 * disagree". Six of the eight were written once by `add-clone` and never looked at again, and
 * `doctor` held the same two. What that costs shows up at a rename or a move of the hangar root,
 * and it showed up here: after `<id>-clone-…` replaced `dvb-clone-…`, all four clones went on
 * naming `~/.claude/dvb-clone-statusline.sh` and `~/.claude/dvb-gn-memory` while the generator
 * and the hangar-root session had moved to the new names. The fleet's ONE shared memory
 * directory was two directories, and `doctor` said `No problems in 4 clone(s).` -- because the
 * only check on the statusline asked whether the named path exists, and the pre-rename script
 * was still sitting there.
 *
 * OVERLAY, never regenerate. The template carries the personal half no generator can invent --
 * `enabledMcpjsonServers`, `enabledPlugins`, the `terminal.*` keys -- and a rewrite from
 * `defaultSettings` would delete a developer's MCP servers to fix a theme.
 *
 * The two arrays are ADD-IF-ABSENT rather than replace-by-shape. Adding the CURRENT secrets deny
 * is what closes the hole -- a hangar whose root or `secrets.file` moved had every clone denying
 * a path that no longer exists while still allowing `Read(<root>/**)` over the live one. A
 * leftover deny for the old path is inert (a deny only ever restricts), and a developer's own
 * rules have to survive, so nothing here removes an entry it did not write. The health-check
 * allows are the exception, and they are removable precisely because `HEALTH_CHECK_RE` matches
 * only the exact string this generator emits.
 */
export const settingsContentFor = (clone: Clone, template: SettingsJson): string => {
  const hangar = clone.hangar;
  const settings: SettingsJson = structuredClone(template);
  settings.theme = `custom:${themeName(clone)}`;
  settings['statusLine'] = { type: 'command', command: hangar.paths.statuslineScript };
  settings['autoMemoryDirectory'] = hangar.paths.memory;

  const permissions = { ...settings.permissions };
  /*
   * Drop every health-check allow this generator wrote, then write this clone's own.
   *
   * It used to find the ONE match and replace it in place, refusing when there were two because
   * there was no way to tell which port was meant. With a role table there is no ambiguity to
   * protect against: the generated set IS the answer, however many roles declare a health check,
   * so removing and re-appending is both simpler and correct for N. The order follows
   * `ports.roles[]`, so the file is stable across runs.
   */
  const kept = (permissions.allow ?? []).filter(
    (entry) => !HEALTH_CHECK_RE.test(entry) && !SERVER_VERB_RE.test(entry),
  );
  const rootAllow = hangarRootAllow(hangar);
  permissions.allow = [
    ...kept,
    ...(kept.includes(rootAllow) ? [] : [rootAllow]),
    ...personalToolAllows().filter((entry) => !kept.includes(entry)),
    ...hangarReportAllows(hangar).filter((entry) => !kept.includes(entry)),
    ...healthCheckAllows(clone),
    ...serverVerbAllows(clone),
  ];
  const deny = permissions.deny ?? [];
  const wantDeny = secretsDeny(hangar);
  permissions.deny = deny.includes(wantDeny) ? deny : [...deny, wantDeny];
  const dirs = permissions.additionalDirectories ?? [];
  const wantDir = sharedTmpDirectory(hangar);
  permissions.additionalDirectories = dirs.includes(wantDir) ? dirs : [...dirs, wantDir];
  settings.permissions = permissions;

  const final = withCommitGateHook(
    hangar,
    withServerGuardHook(
      hangar,
      withExecGuardHook(
        hangar,
        withScrubHook(
          hangar,
          withTmpHook(hangar, withoutPlansHook(hangar, withJiraHook(hangar, settings))),
        ),
      ),
    ),
  );
  return `${JSON.stringify(final, null, 2)}\n`;
};

const readSettingsFile = (path: string): SettingsJson | undefined => {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as SettingsJson;
  } catch {
    return undefined;
  }
};

export const readSettings = (clone: Clone): SettingsJson | undefined =>
  readSettingsFile(settingsPath(clone));

/** The repo's own tracked settings -- shared with the team, and not ours to edit from here. */
export const readTrackedSettings = (clone: Clone): SettingsJson | undefined =>
  readSettingsFile(join(clone.path, '.claude', 'settings.json'));

/**
 * Where this clone's plans actually land, and whether Claude Code will accept it.
 *
 * The local settings outrank the tracked ones. A value that resolves outside the clone is
 * REJECTED (with only a debug-level log) and plans fall back to `~/.claude/plans`, mixed in
 * with every other project on the machine -- which is what happened for a day when all three
 * clones pointed at an absolute shared path.
 */
export const effectivePlansDirectory = (
  clone: Clone,
): { readonly value: string | undefined; readonly resolved: string | undefined } => {
  const value = readSettings(clone)?.plansDirectory ?? readTrackedSettings(clone)?.plansDirectory;
  if (value === undefined) return { value: undefined, resolved: undefined };
  const resolved = resolve(clone.path, value);
  const inside = resolved === clone.path || resolved.startsWith(`${clone.path}/`);
  return { value, resolved: inside ? resolved : undefined };
};

/** Ports as they are actually written in the clone's `.env.local`, for drift detection. */
export const readEnvLocalPorts = (clone: Clone): Partial<Record<string, number>> => {
  const path = envLocalPath(clone);
  const found: Record<string, number> = {};
  if (!existsSync(path)) return found;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    // The schema's own key shape, digits included: `[A-Z_]+` never matched `E2E_PORT`, so doctor
    // called a correctly written one missing for ever and `portClaims` never saw it.
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*'?"?(\d+)'?"?\s*$/.exec(line);
    if (match?.[1] && match[2]) found[match[1]] = Number.parseInt(match[2], 10);
  }
  return found;
};

/**
 * Every port a clone may be holding: what it derives AND what its `.env.local` still names.
 *
 * The two differ exactly in the window between `hangar ports unpin` and `doctor --fix`, and that
 * is the window a collision check must not be blind in: a clone released but not yet repaired has
 * already moved its derived ports while its running dev server still sits on the old one. A
 * check over derived ports alone let a sibling be released straight onto it.
 */
export const portClaims = (clone: Clone): { readonly name: string; readonly ports: ClonePorts } => {
  const actual = readEnvLocalPorts(clone);
  const written = clone.ports.flatMap((entry): ClonePort[] => {
    const port = actual[entry.role.envKey];
    return port === undefined || port === entry.port ? [] : [{ role: entry.role, port }];
  });
  return { name: clone.name, ports: [...clone.ports, ...written] };
};

/**
 * Rewrite the three files a clone's ports are written into, through the builders `doctor` holds
 * them to -- so a `ports take` leaves both clones green rather than handing over a `doctor --fix`.
 */
export const rewritePortArtifacts = (clone: Clone): void => {
  writeFileSync(envLocalPath(clone), envLocalContent(clone), 'utf8');
  const settings = readSettings(clone);
  if (settings !== undefined) {
    writeFileSync(settingsPath(clone), settingsContentFor(clone, settings), 'utf8');
  }
  writeFileSync(claudeLocalMdPath(clone), claudeLocalMdContent(clone), 'utf8');
};
