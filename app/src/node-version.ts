import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { tryDefaultBranch } from './config/default-branch.ts';
import type { InstallStep } from './config/schema.ts';
import { discoverClones, type Clone } from './fleet.ts';
import { applyArtifact, type ArtifactOutcome } from './generate/index.ts';
import { gitTry } from './git.ts';
import type { Hangar } from './hangar.ts';
import { ok } from './ui.ts';

/**
 * The hangar's own Node follows the managed repo's default branch.
 *
 * The version lives in an untracked, generated file (`.hangar/node-version`), never in the tracked
 * `.nvmrc`. A hard link from `.nvmrc` into a clone did not survive: a checkout replaces the
 * file and the link silently becomes a copy. And a tracked file that a command rewrites is a
 * merge conflict on every pull, with a value that is per hangar anyway. So `.envrc` prefers the
 * generated file and falls back to the tracked `.nvmrc`, which is the CLI's own pin and floor.
 */
export const NODE_VERSION_FILE = join('.hangar', 'node-version');

/** Where the source pin is: a clone-relative path, read at `origin/<defaultBranch>`. */
export type NodeVersionSource = { readonly ref: string; readonly path: string };

export type FollowedNodeVersion =
  | { readonly kind: 'version'; readonly version: string }
  | { readonly kind: 'skip'; readonly reason: string };

/**
 * The first install step that declares `nodeVersionFile`, as a path on the default branch.
 *
 * The step's directory falls back to `repo.appDir` exactly as `hangar install` resolves it.
 * Undefined when no step names a version file: that repo is not a Node repo, and the hangar keeps
 * its tracked pin.
 */
export const nodeVersionSource = (
  install: readonly InstallStep[],
  appDir: string,
  defaultBranch: string,
): NodeVersionSource | undefined => {
  const step = install.find((s) => s.nodeVersionFile !== undefined);
  if (step?.nodeVersionFile === undefined) return undefined;
  const dir = step.dir ?? (appDir === '' ? '.' : appDir);
  return {
    ref: `refs/remotes/origin/${defaultBranch}`,
    path: posix.normalize(posix.join(dir, step.nodeVersionFile)),
  };
};

/** `v26.13.1`, ` 26 ` and `26.13` parse; `lts/*` and `node` do not. */
export const parseNodePin = (raw: string): string | undefined => {
  const version = raw.trim().replace(/^v/, '');
  return /^\d+(\.\d+){0,2}$/.test(version) ? version : undefined;
};

const majorOf = (version: string): number => Number(version.split('.')[0]);

/**
 * What the hangar should run, given the source file's raw content and the CLI's floor major.
 *
 * Below the floor is skipped rather than followed: the CLI's `engines` would refuse it, and a
 * hangar that will not start is not "in sync". `floorMajor` is undefined only when the tracked
 * `.nvmrc` is missing or unreadable, and then nothing is refused.
 */
export const followedNodeVersion = (
  raw: string | undefined,
  floorMajor: number | undefined,
  where: string,
): FollowedNodeVersion => {
  if (raw === undefined) return { kind: 'skip', reason: `${where} is not readable` };
  const version = parseNodePin(raw);
  if (version === undefined) {
    return { kind: 'skip', reason: `${where} holds "${raw.trim()}", not a Node version` };
  }
  if (floorMajor !== undefined && majorOf(version) < floorMajor) {
    return {
      kind: 'skip',
      reason: `${where} pins Node ${version}, below the CLI's own floor (Node ${String(floorMajor)})`,
    };
  }
  return { kind: 'version', version };
};

/** The major of the tracked `.nvmrc`, which is the CLI's floor. */
export const trackedFloorMajor = (root: string): number | undefined => {
  try {
    const pinned = parseNodePin(readFileSync(join(root, '.nvmrc'), 'utf8'));
    return pinned === undefined ? undefined : majorOf(pinned);
  } catch {
    return undefined;
  }
};

/**
 * Read the pin from the clone whose `origin/<default>` is newest.
 *
 * Every clone fetches on its own schedule, so the freshest ref is the best answer the machine
 * has. Read-only: `for-each-ref` and `show`, never a fetch.
 */
export const resolveNodeVersion = (
  hangar: Hangar,
  clones: readonly Clone[],
): FollowedNodeVersion => {
  const branch = tryDefaultBranch(hangar);
  if (branch === undefined) return { kind: 'skip', reason: 'no forge.defaultBranch is known yet' };
  const source = nodeVersionSource(hangar.config.repo.install, hangar.config.repo.appDir, branch);
  if (source === undefined) {
    return { kind: 'skip', reason: 'no repo.install[] step declares a nodeVersionFile' };
  }
  let newest: { clone: Clone; time: number } | undefined;
  for (const clone of clones) {
    const time = Number(
      gitTry(clone.path, ['for-each-ref', '--format=%(committerdate:unix)', source.ref]) ?? '',
    );
    if (time > 0 && (newest === undefined || time > newest.time)) newest = { clone, time };
  }
  const where = `${source.path} on origin/${branch}`;
  if (newest === undefined) return { kind: 'skip', reason: `no clone has ${source.ref}` };
  const raw = gitTry(newest.clone.path, ['show', `${source.ref}:${source.path}`]);
  return followedNodeVersion(raw, trackedFloorMajor(hangar.root), where);
};

export const readNodeVersionFile = (path: string): string | undefined => {
  try {
    return parseNodePin(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};

export type NodeVersionRefresh = {
  readonly followed: FollowedNodeVersion;
  readonly previous: string | undefined;
  /** Undefined when nothing was resolved, so nothing was compared. */
  readonly outcome: ArtifactOutcome | undefined;
};

/**
 * Bring `.hangar/node-version` to the resolved version.
 *
 * Every `SessionEnd` hook in the fleet can run this at once; `applyArtifact` writes through a
 * rename, so a twin sees the old content or the new and never half of either, and the content is
 * a pure function of the refs so both write the same bytes. A skip leaves an existing file alone.
 * It never throws: a hook must not fail on it.
 */
export const refreshNodeVersion = (
  hangar: Hangar,
  clones: readonly Clone[],
  dryRun: boolean,
): NodeVersionRefresh => {
  const previous = readNodeVersionFile(hangar.paths.nodeVersionFile);
  try {
    const followed = resolveNodeVersion(hangar, clones);
    if (followed.kind === 'skip') return { followed, previous, outcome: undefined };
    const outcome = applyArtifact(
      {
        path: hangar.paths.nodeVersionFile,
        content: `${followed.version}\n`,
        what: 'the Node version this hangar follows',
      },
      dryRun,
    );
    return { followed, previous, outcome };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { followed: { kind: 'skip', reason }, previous, outcome: undefined };
  }
};

/**
 * The one line a command prints after a refresh, or nothing when the version did not move.
 *
 * Names what is still on the old Node: open shells reload on their own (direnv watches the file),
 * the tmux server and the two mode sessions do not.
 */
export const nodeVersionRefreshLine = (refresh: NodeVersionRefresh): string | undefined => {
  const { followed, previous, outcome } = refresh;
  if (followed.kind === 'skip' || outcome === undefined || outcome === 'unchanged') {
    return undefined;
  }
  const verb = outcome === 'written' ? 'now follows' : 'would follow';
  const from = previous === undefined ? '' : ` (was ${previous})`;
  return [
    `hangar Node ${verb} ${followed.version}${from}.`,
    outcome === 'written'
      ? 'Shells at the hangar root reload it; `hangar colours sync` moves the tmux server, and `hangar down` then `hangar up` the hangar session.'
      : undefined,
  ]
    .filter((line) => line !== undefined)
    .join(' ');
};

/**
 * The refresh every fetching command runs: `sync`, `checkout-default`, `catch-up`, and `tmp merge`
 * from each clone's `SessionEnd` hook. Reads every clone, never just the one that fetched -- a
 * fetch of a sibling's ref leaves this clone's `origin/<default>` old, and following it would move
 * the version backwards. ~0.4s over a 16-clone fleet. Silent unless the version moved.
 */
export const refreshNodeVersionQuietly = (hangar: Hangar, dryRun: boolean): void => {
  const line = nodeVersionRefreshLine(refreshNodeVersion(hangar, discoverClones(hangar), dryRun));
  if (line !== undefined) ok(line);
};
