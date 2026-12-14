import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import pc from 'picocolors';

import {
  claudeLocalMdContent,
  effectivePlansDirectory,
  hasAnyJiraHook,
  hasCommitGateCommand,
  hasCommitGateHook,
  hasExecGuardHook,
  hasServerGuardHook,
  hasJiraHook,
  hasRetiredPlansHook,
  hasScrubHook,
  hasTmpHook,
  withCommitGateHook,
  withExecGuardHook,
  withServerGuardHook,
  withJiraHook,
  withoutPlansHook,
  withScrubHook,
  withTmpHook,
  claudeLocalMdPath,
  envLocalContent,
  envLocalExtrasDrift,
  envLocalPath,
  envrcDotenvLine,
  envrcPrivateContent,
  envrcPrivatePath,
  excludeAddition,
  EXCLUDE_LINES,
  fleetBinPathLine,
  excludePath,
  missingExcludeLines,
  cloneSymlinks,
  portClaims,
  readEnvLocalPorts,
  readSettings,
  type SettingsJson,
  settingsContentFor,
  settingsPath,
  healthCheckAllows,
  serverVerbAllows,
  hangarReportAllows,
  hangarRootAllow,
  secretsDeny,
  sharedTmpDirectory,
  workspacePaths,
  workspaceContent,
  workspacePath,
  wantsWorkspaceFiles,
} from '../clone-config.ts';
import { configJsonSchemaText } from '../config/json-schema.ts';
import {
  CONFIG_FILENAME,
  containingHangars,
  jsonSchemaFileName,
  loadConfigFile,
} from '../config/load.ts';
import {
  colourAssignmentFor,
  colourAssignments,
  colourAssignmentsLabel,
  colourAssignmentsSource,
  migrateColourAssignments,
} from '../colour-assignments.ts';
import { usesBitbucket } from '../bitbucket.ts';
import { editors, type EditorDriver } from '../editor/index.ts';
import {
  defaultExtensionsDir,
  installKeysExtension,
  keysExtensionProblem,
  keysExtensionState,
} from '../editor/keys-extension.ts';
import { CliError, run } from '../exec.ts';
import { skillDriftRows } from './skills.ts';
import { discoverClones, paletteOf, requireClone, type Clone } from '../fleet.ts';
import { nodeVersionRefreshLine, refreshNodeVersion } from '../node-version.ts';
import { applyArtifact, type Artifact } from '../generate/index.ts';
import { themeArtifact, themeName, themePath } from '../generate/theme-json.ts';
import {
  defaultBranchFromGit,
  gitTry,
  FLEET_GIT_CONFIG,
  loudSiblingRemotes,
  quietSiblingRemote,
  isGitRepo,
  remotes,
  setFleetGitConfig,
  wrongFleetGitConfig,
} from '../git.ts';

import { home, themesDir, tildify } from '../user-paths.ts';
import {
  expectedSecretVariables,
  hangarOwnSecretVariables,
  secretVariableProblem,
  secretVariableStatuses,
} from '../secrets.ts';
import {
  isLinkedIntoStore,
  storeEntries,
  strayPidFilesInStore,
  tmpIsOwnDirectory,
} from '../tmp.ts';
import { paletteEntry } from '../palette.ts';
import { portPins } from '../port-pins.ts';
import { describeCollision, portCollisions, portSummary, slotOf } from '../ports.ts';
import { platform } from '../platform/index.ts';
import { allClaudeSessions, claudeSessionDiagnostic, claudeSessionsIn } from '../procs.ts';
import { terminal, type EmulatorCapabilities, type MouseReporting } from '../terminal/index.ts';
import { CLAUDE_CODE_ENVIRONMENT, TMUX_SETTINGS, tmuxConfArtifact } from '../generate/tmux-conf.ts';
import { tmuxStatusArtifact } from '../generate/tmux-status-sh.ts';
import { tmuxServer, tmuxSessionName, tmuxSocketName, type TmuxSessionRow } from '../tmux.ts';
import {
  hangarClaudeLocalMdContent,
  hangarClaudeLocalMdPath,
  hangarSettingsContent,
  hangarSettingsPath,
  STORE_GIT_FENCE_CONTENT,
  storeGitFencePath,
} from '../hangar-files.ts';
import { inspectEnvironment, installHint } from '../environment.ts';
import { installChecks } from '../install.ts';
import { extraWorktrees, worktreeRow } from '../worktrees.ts';
import { secretsFileContent } from './setup.ts';
import { cloneLabel, fail, heading, note, ok, warn } from '../ui.ts';
import type { Hangar } from '../hangar.ts';
import {
  forgetCloneBookmarks,
  orphanedBookmarkStates,
  previewVscodeBookmarks,
  syncVscodeBookmarks,
} from '../editor/vscode-bookmarks-sync.ts';
import { bookmarkSyncSummary, hasNewChanges, touchedClones } from '../editor/vscode-bookmarks.ts';
import { firstShellWord } from '../shell-quote.ts';

/**
 * `hangar doctor` -- the regression net for everything `add-clone` sets up.
 *
 * Every check here corresponds to one artifact that lives OUTSIDE git and therefore cannot
 * be restored by a pull: the per-clone ports, the identity file and the `.git/info/exclude`
 * line that hides it, the shared-secrets hook, the playwright symlink, the theme, and the
 * sibling remotes. A re-clone silently loses all of them.
 *
 * `--fix` rewrites only what is fully derivable from the clone index. It never touches git
 * remotes (a network/name decision) or `tmp/` (it holds live PID files -- `hangar tmp merge`
 * is what shares the cache in it). The fleet's git CONFIG it does set: `checkout.defaultRemote`
 * has one correct value here and is a consequence of those remotes existing.
 */
export type DoctorOptions = { all?: boolean | undefined; fix?: boolean | undefined };

type Check = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  /** Present when `--fix` can repair this check. */
  readonly repair?: (() => void) | undefined;
  /**
   * Not a pass and not a failure: there is no way to tell from here.
   *
   * `ok` stays true, so it never counts as a problem, but it is rendered dim rather than green
   * -- a row that reads like a verified pass while verifying nothing is worse than saying so.
   * The install steps are the only source of these today: a Maven or Go install leaves nothing
   * inside the clone to look at.
   */
  readonly unverified?: boolean | undefined;
};

const symlinkTarget = (path: string): string | undefined => {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Where a symlink POINTS, which is not the same question as what is at the other end.
 *
 * `realpathSync` first, because it is the only one that resolves a symlinked path COMPONENT --
 * a hangar reached through `/tmp` -> `/private/tmp`, or a clone under a symlinked home. But it
 * throws on a DANGLING link, and that is the normal state of the one link this fleet declares:
 * `repo.symlinks[]` points at the shared secrets file, which does not exist until somebody
 * creates it. So a correct link to an absent file used to answer `undefined` and be reported as
 * the wrong link entirely -- "expected a symlink resolving to <root>/.env.shared, found
 * ../../../.env.shared", of a link that lands exactly there.
 *
 * Worse than the wrong message: the repair below then refused (`exists and is not the expected
 * symlink`), and refusing THROWS, which ended the whole `doctor --all --fix` run at the first
 * clone. Deleting the link and re-running recreated the identical one and reported it broken
 * again -- a closed loop nothing in the output explained, on the last command the README's
 * setup walkthrough tells a new hangar to run.
 *
 * The lexical fallback answers the same question without touching the target, so a link is
 * judged on where it points rather than on whether the file it points at has been filled in yet.
 */
const resolveLink = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    // Not a link at all -> undefined, exactly as before. A dangling one -> where it points.
    const target = symlinkTarget(path);
    return target === undefined ? undefined : resolve(dirname(path), target);
  }
};

const writeFile = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
};

/**
 * Reconcile one hook with the clone's settings, reading the file again first.
 *
 * All three hook checks are built from ONE `readSettings` at the top of `checksFor`, and
 * `--fix` runs every repair in that same pass -- so a repair rendering that captured object
 * would drop the hook a previous repair had just written. A clone missing two of them is the
 * normal case for a fresh clone, which is exactly when it would go unnoticed.
 *
 * "Reconcile" rather than "add" because `withJiraHook` REMOVES on a hangar that declares no
 * tracker; the plans and tmp hooks are unconditional and so are still pure adds through here.
 */
const reconcileHook =
  (clone: Clone, apply: (settings: SettingsJson) => SettingsJson): (() => void) =>
  () => {
    const current = readSettings(clone);
    if (current === undefined) return;
    writeFile(settingsPath(clone), `${JSON.stringify(apply(current), null, 2)}\n`);
  };

/** `statusLine.command` out of a mode settings file, or undefined if it has none. */
const readModeStatusLine = (path: string): string | undefined => {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      statusLine?: { command?: unknown };
    };
    const command = parsed.statusLine?.command;
    return typeof command === 'string' ? command : undefined;
  } catch {
    return undefined;
  }
};

/** A clone's remotes, read once per run however many siblings ask about it. */
type RemotesOf = (path: string) => Map<string, string>;

const checksFor = (
  hangar: Hangar,
  clone: Clone,
  siblings: readonly Clone[],
  remotesOf: RemotesOf,
): Check[] => {
  const checks: Check[] = [];

  const isRepo = isGitRepo(clone.path);
  checks.push({
    name: 'git repo',
    ok: isRepo,
    detail: isRepo ? clone.path : 'not a git repository',
  });

  // --- ports -------------------------------------------------------------------------
  const actual = readEnvLocalPorts(clone);
  const portProblems = [
    ...clone.ports.flatMap((entry) => {
      const key = entry.role.envKey;
      const found = actual[key];
      if (found === undefined) return [`${key} missing`];
      return found === entry.port
        ? []
        : [`${key}=${String(found)}, formula says ${String(entry.port)}`];
    }),
    // The rest of what the file is generated from: the root key and `repo.cloneEnv.vars`.
    ...(existsSync(envLocalPath(clone))
      ? envLocalExtrasDrift(clone, readFileSync(envLocalPath(clone), 'utf8'))
      : []),
  ];
  /*
   * A repair must not write a port a sibling already claims. `ports unpin` refuses to release a
   * clone onto one, so this is the net for a pin file edited by hand: the row stays red with no
   * repair, and the hangar-level collision says which sibling is in the way.
   */
  const contested = portCollisions(siblings.map(portClaims)).filter((collision) =>
    collision.claims.some((claim) => claim.clone === clone.name),
  );
  const slot = slotOf(hangar, clone.ports);
  const summary = `${portSummary(clone.ports)}${
    slot !== undefined && slot !== clone.index
      ? ` (slot ${String(slot)})`
      : clone.portsPinned
        ? ' (pinned)'
        : ''
  }`;
  checks.push({
    name: '.env.local ports',
    ok: portProblems.length === 0,
    detail: portProblems.length === 0 ? summary : portProblems.join('; '),
    repair:
      contested.length > 0
        ? undefined
        : () => {
            writeFile(envLocalPath(clone), envLocalContent(clone));
          },
  });

  // --- shared secrets ----------------------------------------------------------------
  const envrc = existsSync(envrcPrivatePath(clone))
    ? readFileSync(envrcPrivatePath(clone), 'utf8')
    : '';
  /*
   * Two PREDICATES rather than a byte-compare, and the exception is deliberate: this file is
   * hand-editable in a way the other generated ones are not -- a developer may legitimately add
   * a `PATH_add` or a `use flake` line of their own, and a byte-compare would call that drift and
   * `--fix` would delete it. What must be true is that it loads the secrets and puts the hangar's
   * `bin/` on PATH; everything else is theirs.
   *
   * The load is checked against the CONFIGURED secrets path, not the literal `.env.shared`. That
   * literal made this check permanently red in any hangar whose `secrets.file` is named anything
   * else -- and red for a file that was in fact correct, which is worse than no check. It is
   * matched as the exact line the generator writes, which is also what rules out the relative
   * form the old `!envrc.includes('"../.env.shared"')` clause was there to catch: a relative
   * target resolves against a subdirectory, where `dotenv_if_exists` finds nothing and says
   * nothing.
   */
  const wantDotenv = envrcDotenvLine(hangar);
  const loadsShared = envrc.split('\n').some((l) => l.trim() === wantDotenv);
  // The clone never inherits the hangar root's PATH_add -- direnv loads the nearest .envrc
  // only -- so without this line `hangar` is not callable from inside the clone.
  const hasFleetBin = envrc.split('\n').some((l) => l.trim() === fleetBinPathLine(hangar));
  checks.push({
    name: '.envrc.private',
    ok: loadsShared && hasFleetBin,
    detail:
      loadsShared && hasFleetBin
        ? `loads ${tildify(hangar.paths.envShared)}, puts the fleet bin/ on PATH`
        : [
            loadsShared
              ? undefined
              : `missing, or does not load ${tildify(hangar.paths.envShared)} by absolute path`,
            hasFleetBin ? undefined : 'does not put the fleet bin/ on PATH (no hangar here)',
          ]
            .filter((x) => x !== undefined)
            .join('; '),
    repair: () => {
      writeFile(envrcPrivatePath(clone), envrcPrivateContent(hangar));
    },
  });

  /*
   * One check per configured symlink, from `repo.symlinks[]`.
   *
   * The link may be written relative or absolute -- what matters is where it LANDS, so compare
   * resolved paths rather than raw targets. Each entry's `why` is what the failure prints: this
   * fleet's one link exists because the tracked `tests/.env` sets USER_READWRITE_PASSWORD empty
   * and direnv loads it after `.envrc.private`, and nothing in the filesystem says so.
   */
  for (const link of cloneSymlinks(clone)) {
    const dirMissing = !existsSync(dirname(link.path));
    if (dirMissing && link.skipIfDirMissing) continue;
    const target = symlinkTarget(link.path);
    const resolves = target !== undefined && resolveLink(link.path) === link.target;
    checks.push({
      name: link.relPath,
      ok: resolves,
      detail: resolves
        ? `symlink -> ${tildify(link.target)}`
        : `expected a symlink resolving to ${tildify(link.target)}, found ${target ?? 'no symlink'} — ${link.why}`,
      repair: dirMissing
        ? undefined
        : () => {
            if (existsSync(link.path) || target !== undefined) {
              throw new CliError(
                `${tildify(link.path)} exists and is not the expected symlink`,
                'Inspect and remove it by hand, then re-run `hangar doctor --fix`.',
              );
            }
            symlinkSync(relative(dirname(link.path), link.target), link.path);
          },
    });
  }

  /*
   * --- install steps ------------------------------------------------------------------
   *
   * DECLARATION ONLY. Nothing here spawns a package manager, and the reason is worth stating
   * where someone might be tempted to "make doctor actually check it": `npm ci` deletes
   * `node_modules` outright, so a doctor that ran the step list would wipe every clone's
   * install -- with their dev servers running -- every time somebody asked whether the fleet
   * was healthy. Running an install is `hangar install <clone>`, which a human types.
   */
  for (const item of installChecks(clone)) {
    checks.push({
      name: item.name,
      ok: item.ok,
      detail: item.detail,
      unverified: item.unverifiable,
    });
  }

  // --- extra worktrees ------------------------------------------------------------------
  // Read-only. Nothing is pruned here: see `src/worktrees.ts`.
  const worktreeList = gitTry(clone.path, ['worktree', 'list', '--porcelain']);
  const worktrees =
    worktreeList === undefined ? undefined : worktreeRow(clone.path, extraWorktrees(worktreeList));
  if (worktrees !== undefined) checks.push({ name: 'worktrees', ...worktrees });

  // --- identity ----------------------------------------------------------------------
  // Content, not just existence. This file is generated, says so, and tells its reader not to
  // hand-edit it -- so an exact comparison is the right test rather than an over-strict one.
  // Existence alone was the check for a while, and three clones spent that while telling their
  // sessions the fleet had three clones, and the fourth one four. A generated file whose
  // content rots unnoticed is precisely what this command exists to catch.
  const identityPath = claudeLocalMdPath(clone);
  const wantIdentity = claudeLocalMdContent(clone);
  const identity = existsSync(identityPath) ? readFileSync(identityPath, 'utf8') : undefined;
  checks.push({
    name: 'CLAUDE.local.md',
    ok: identity === wantIdentity,
    detail:
      identity === undefined
        ? 'missing — the session will not know which clone it is in'
        : identity === wantIdentity
          ? `${identity.split('\n').length - 1} lines, as generated`
          : 'differs from what the generator produces — stale, or hand-edited; --fix rewrites it',
    repair: () => {
      writeFile(identityPath, wantIdentity);
    },
  });

  const exclude = existsSync(excludePath(clone)) ? readFileSync(excludePath(clone), 'utf8') : '';
  const missingExcludes = missingExcludeLines(exclude);
  const excluded = missingExcludes.length === 0;
  checks.push({
    name: '.git/info/exclude',
    ok: excluded,
    detail: excluded
      ? `hides ${EXCLUDE_LINES.join(', ')}`
      : `missing ${missingExcludes.join(', ')} — untracked noise that eventually gets committed`,
    repair: () => {
      writeFile(excludePath(clone), exclude + excludeAddition(hangar, exclude));
    },
  });

  // --- Claude Code settings ----------------------------------------------------------
  const settings = readSettings(clone);
  const wantTheme = `custom:${themeName(clone)}`;

  /*
   * Does the theme this clone NAMES actually resolve, and does its statusline command exist?
   *
   * The check below this one compares `theme` against the name the generator would produce,
   * which correctly goes red after a rename. Neither of them used to assert that the target is
   * on disk -- and that is the failure Claude Code SWALLOWS: an unresolvable theme silently
   * falls back to the default, so the whole fleet goes identically coloured, which is the exact
   * thing the colours exist to prevent, and it surfaces at the next session start rather than
   * now. Same for a `statusLine.command` pointing at a path that is not there: the status line
   * just stops.
   *
   * Read off the settings file rather than from the generator, so a hand-edited value is caught
   * too. There is no repair: the file naming a missing artifact is a different problem from the
   * artifact being absent, and `colours sync` is what writes artifacts.
   */
  const namedTheme = typeof settings?.theme === 'string' ? settings.theme : undefined;
  const namedThemeFile =
    namedTheme?.startsWith('custom:') === true
      ? join(themesDir, `${namedTheme.slice('custom:'.length)}.json`)
      : undefined;
  const statusCommand = (settings?.['statusLine'] as { command?: unknown } | undefined)?.command;
  const statusPath = typeof statusCommand === 'string' ? firstShellWord(statusCommand) : undefined;
  const unresolved = [
    namedThemeFile !== undefined && !existsSync(namedThemeFile)
      ? `theme ${namedTheme ?? ''} → ${tildify(namedThemeFile)}`
      : undefined,
    statusPath !== undefined && !existsSync(statusPath)
      ? `statusLine → ${tildify(statusPath)}`
      : undefined,
  ].filter((x) => x !== undefined);
  checks.push({
    name: 'settings targets',
    ok: unresolved.length === 0,
    detail:
      unresolved.length === 0
        ? 'the theme and statusline it names are both on disk'
        : `${unresolved.join('; ')} — Claude Code fails both SILENTLY; run \`hangar colours sync\``,
  });
  /*
   * The DERIVED half of the settings file, all of it -- not just the two keys that used to be
   * checked here.
   *
   * `theme` and the health-check allows were held; `statusLine`, `autoMemoryDirectory`, the
   * hangar-root read allow and the shared-secrets deny were not, and the check above only asks
   * whether the statusline PATH exists. That combination is green for a fleet whose clones name
   * a previous hangar id: after `<id>-clone-…` replaced `dvb-clone-…` here, four clones went on
   * pointing at `~/.claude/dvb-clone-statusline.sh` (still on disk, so the existence check
   * passed) and `~/.claude/dvb-gn-memory`, which quietly split the fleet's ONE shared memory
   * directory in two while this command reported no problems at all.
   *
   * The deny is the one with teeth. It is an absolute path at the secrets file, and it sits
   * beside an allow for `Read(<hangar root>/**)` -- so a hangar whose root or `secrets.file`
   * moved leaves every clone denying a path that is not there any more and allowing a read of
   * the one that is. There is no reason for that to be discovered later than the rename.
   *
   * All of it repairs through the existing hook below: `settingsContentFor` now reapplies the
   * derived half over the file's own personal half, so widening the builder widened `--fix`.
   */
  const wantAllows = [...healthCheckAllows(clone), ...serverVerbAllows(clone)];
  const themeOk = settings?.theme === wantTheme;
  const allow = settings?.permissions?.allow ?? [];
  const missingAllows = wantAllows.filter((want) => !allow.includes(want));
  const allowOk = missingAllows.length === 0;
  const wantStatus = clone.hangar.paths.statuslineScript;
  const rawStatus = (settings?.['statusLine'] as { command?: unknown } | undefined)?.command;
  const haveStatus = typeof rawStatus === 'string' ? rawStatus : undefined;
  const statusOk = haveStatus === wantStatus;
  const wantMemory = clone.hangar.paths.memory;
  const rawMemory = settings?.['autoMemoryDirectory'];
  const haveMemory = typeof rawMemory === 'string' ? rawMemory : undefined;
  const memoryOk = haveMemory === wantMemory;
  const wantRootAllow = hangarRootAllow(clone.hangar);
  const rootAllowOk = allow.includes(wantRootAllow);
  // Without this check an allow added after a clone was made never reaches it: the row is green,
  // so `--fix` never rewrites the file, and the identity file tells the agent to run a command
  // its settings then prompt for.
  const missingReportAllows = hangarReportAllows(clone.hangar).filter((a) => !allow.includes(a));
  const wantDeny = secretsDeny(clone.hangar);
  const denyOk = (settings?.permissions?.deny ?? []).includes(wantDeny);
  const wantTmpDir = sharedTmpDirectory(clone.hangar);
  const tmpDirOk = (settings?.permissions?.additionalDirectories ?? []).includes(wantTmpDir);
  checks.push({
    name: 'settings.local.json',
    ok:
      settings !== undefined &&
      themeOk &&
      allowOk &&
      statusOk &&
      memoryOk &&
      rootAllowOk &&
      missingReportAllows.length === 0 &&
      denyOk &&
      tmpDirOk,
    detail:
      settings === undefined
        ? 'missing or unparseable'
        : [
            themeOk ? undefined : `theme is ${String(settings.theme)}, expected ${wantTheme}`,
            allowOk
              ? undefined
              : `health-check or own-server allow missing or aimed elsewhere: ${missingAllows.join('; ')}`,
            statusOk
              ? undefined
              : `statusLine is ${haveStatus === undefined ? 'unset' : tildify(haveStatus)}, expected ${tildify(wantStatus)}`,
            memoryOk
              ? undefined
              : `autoMemoryDirectory is ${haveMemory === undefined ? 'unset' : tildify(haveMemory)}, expected ${tildify(wantMemory)} — this clone's memory is not the fleet's`,
            rootAllowOk ? undefined : `no read allow for the hangar root (${wantRootAllow})`,
            missingReportAllows.length === 0
              ? undefined
              : `no allow for ${missingReportAllows.join(', ')} — the identity file tells the agent to run it`,
            denyOk
              ? undefined
              : `the shared secrets are not denied (${wantDeny}) — and ${wantRootAllow} would reach them`,
            tmpDirOk
              ? undefined
              : `${tildify(wantTmpDir)} is not an additional directory — every write under this clone's tmp/ asks for permission`,
          ]
            .filter((x) => x !== undefined)
            .join('; ') || `${wantTheme}, ${String(wantAllows.length)} health check(s)`,
    repair:
      settings === undefined
        ? undefined
        : () => {
            writeFile(settingsPath(clone), settingsContentFor(clone, settings));
          },
  });

  // Where this clone's plans land. `plansDirectory` MUST resolve inside the clone: Claude Code
  // resolves it against the project root and rejects anything that escapes, symlinks followed,
  // then falls back to ~/.claude/plans with only a debug-level log -- outside the repo, where a
  // plan cannot be committed with its work. So the value stays `.claude/plans`.
  const plans = effectivePlansDirectory(clone);
  checks.push({
    name: 'plansDirectory',
    ok: plans.resolved !== undefined,
    detail:
      plans.value === undefined
        ? 'unset — plans land in ~/.claude/plans, shared with every other project on this machine'
        : plans.resolved === undefined
          ? `${plans.value} resolves outside the clone — Claude Code REJECTS that and silently uses ~/.claude/plans instead`
          : `${plans.value}${settings?.plansDirectory === undefined ? ' (from the repo settings)' : ''}`,
    // Through `reconcileHook`, which reads the file again: the `settings` above is read once
    // for every check, and writing it back here would undo the `settings.local.json` repair that
    // runs earlier in the same `--fix` -- "repaired", and red again on the next run.
    repair:
      plans.resolved === undefined && settings !== undefined
        ? reconcileHook(clone, (current) => ({
            ...current,
            plansDirectory: PLANS_DIRECTORY,
          }))
        : undefined,
  });

  // The retired `plans collect` hook, reported only while it is still there. Harmless meanwhile:
  // `plans collect` is a hidden no-op, so the hook only costs a node start at each session's end.
  if (hasRetiredPlansHook(hangar, settings)) {
    checks.push({
      name: 'retired plans hook',
      ok: false,
      detail:
        'still runs `hangar plans collect` at session end — a no-op now that plans are committed with their work',
      repair: reconcileHook(clone, (s) => withoutPlansHook(hangar, s)),
    });
  }

  /*
   * The tracker hook is the one check whose CORRECT answer depends on the config, so the row
   * asks the opposite question on a hangar that declares no tracker: not "is it wired" but "is
   * it gone". Both directions repair through the same `withJiraHook`, which reconciles.
   *
   * The two predicates are not interchangeable here. Enabled, the question is whether to
   * rewrite, so exact equality is right -- a drifted command should be rewritten. Disabled, the
   * question is whether to remove, and `withJiraHook` removes by `invokesOurCli`; asking exact
   * equality would report "correctly absent" about a stale hook the repair then deletes.
   */
  const trackerOff = hangar.config.tracker.kind === 'none';
  const jiraOk = trackerOff ? !hasAnyJiraHook(hangar, settings) : hasJiraHook(hangar, settings);
  checks.push({
    name: 'jira record hook',
    ok: jiraOk,
    detail: trackerOff
      ? jiraOk
        ? 'correctly absent — this hangar declares no tracker'
        : 'wired, but this hangar declares `tracker.kind: none` — it serves nothing and starts a process on every Bash call'
      : jiraOk
        ? 'a ticket fetched in the last hour is served from the shared record store, not re-fetched'
        : 'missing — every `jira-ticket-sync` run re-fetches the ticket and its whole neighbourhood',
    repair:
      settings === undefined ? undefined : reconcileHook(clone, (s) => withJiraHook(hangar, s)),
  });

  const tmpHookOk = hasTmpHook(hangar, settings);
  checks.push({
    name: 'tmp SessionEnd hook',
    ok: tmpHookOk,
    // Not "Jira cache entries": this hook shares every `tmp/` entry, and naming only the
    // tracker's promised a hangar with no tracker something it would never get.
    detail: tmpHookOk
      ? "folds this clone's new `tmp/` entries into the shared store at session end"
      : 'missing — anything first written here reaches the siblings only when `hangar tmp merge` is run by hand',
    repair:
      settings === undefined ? undefined : reconcileHook(clone, (s) => withTmpHook(hangar, s)),
  });

  /*
   * Unconditional, unlike the tracker hook above: no config makes this one unwanted, because
   * what it protects is not a feature of this hangar but a rule about every hangar -- an agent
   * stays in its own clone, and `hangar exec` is the one command that reaches all of them.
   */
  const execGuardOk = hasExecGuardHook(hangar, settings);
  checks.push({
    name: 'exec guard hook',
    ok: execGuardOk,
    detail: execGuardOk
      ? "`hangar exec` is refused in this clone — it is the user's, from the hangar root"
      : 'missing — an agent in this clone could run `hangar exec` and reach every sibling working tree',
    repair:
      settings === undefined
        ? undefined
        : reconcileHook(clone, (s) => withExecGuardHook(hangar, s)),
  });

  // Config-driven: the hook line names each role's start spellings, so a changed `start` is a
  // stale line here, and a hangar with no `start` anywhere wants no guard at all.
  const serverGuardOk = hasServerGuardHook(hangar, settings);
  checks.push({
    name: 'server guard hook',
    ok: serverGuardOk,
    detail: serverGuardOk
      ? "dev servers start in this clone's tmux window, never in an agent's shell"
      : 'missing or stale — an agent here can start a dev server in its own shell, where nobody can read it',
    repair:
      settings === undefined
        ? undefined
        : reconcileHook(clone, (s) => withServerGuardHook(hangar, s)),
  });

  /*
   * Unconditional for a different reason than the guard above: not because it protects a rule,
   * but because it does NOTHING until someone opts in. The script is silent on both events with
   * no state file, so a clone that never locks a branch cannot tell it is registered -- which is
   * what makes "wired everywhere, opted into per clone" the right shape.
   *
   * Both events are checked together, because half a gate is the worst of the three states: a
   * `PreToolUse` without its `SessionStart` denies commits in a session that was never told why.
   */
  const commitGateOk = hasCommitGateHook(hangar, settings);
  checks.push({
    name: 'commit gate hook',
    ok: commitGateOk,
    detail: commitGateOk
      ? 'wired on both events — inert until `hangar-commit-gate lock` is run in this clone'
      : hasCommitGateCommand(hangar, settings)
        ? 'wired, but with a timeout that is not today’s — a busy session start can cancel its banner'
        : 'missing or partial — `hangar-commit-gate lock` would not be honoured here',
    repair:
      settings === undefined
        ? undefined
        : reconcileHook(clone, (s) => withCommitGateHook(hangar, s)),
  });

  /*
   * The backstop behind the identity file's rule that nothing about the fleet goes into anything
   * the session writes. It only ever reports, so its absence costs a report rather than a
   * protection -- which is why this row exists at all: with nothing to see when it is missing and
   * nothing to see when it is present and clean, a wrong answer here is invisible from inside the
   * clone.
   */
  const scrubOk = hasScrubHook(hangar, settings);
  checks.push({
    name: 'scrub hook',
    ok: scrubOk,
    detail: scrubOk
      ? 'reports fleet references in this clone’s tmp/ as the session ends'
      : 'missing — a draft naming a clone, a port or a path would go out unremarked',
    repair:
      settings === undefined ? undefined : reconcileHook(clone, (s) => withScrubHook(hangar, s)),
  });

  const strayPlanDirs = planDirsIn(clone).filter(
    (dir) => dir !== join(clone.path, '.claude', 'plans'),
  );
  if (strayPlanDirs.length > 0) {
    checks.push({
      name: 'stray plan dirs',
      ok: false,
      detail: `${strayPlanDirs.map((d) => relative(clone.path, d)).join(', ')} — a session started in a subdirectory resolved the project root there; move its plans into .claude/plans`,
    });
  }

  const theme = themeArtifact(clone);
  const themeCurrent = existsSync(theme.path) ? readFileSync(theme.path, 'utf8') : undefined;
  checks.push({
    name: 'theme json',
    ok: themeCurrent === theme.content,
    detail:
      themeCurrent === undefined
        ? `missing ${tildify(themePath(clone))}`
        : themeCurrent === theme.content
          ? tildify(themePath(clone))
          : 'differs from the generated theme',
    repair: () => {
      applyArtifact(theme, false);
    },
  });

  // --- fleet wiring ------------------------------------------------------------------
  // Through `remotesOf`: every clone asks the same question of every sibling, so reading each
  // clone's remotes afresh here would be N squared `git remote` spawns for `doctor --all`.
  const mine = remotesOf(clone.path);
  const missingOut = siblings
    .filter((s) => s.index !== clone.index && !mine.has(s.name))
    .map((s) => s.name);
  const missingIn = siblings
    .filter((s) => s.index !== clone.index && !remotesOf(s.path).has(clone.name))
    .map((s) => s.name);
  checks.push({
    name: 'sibling remotes',
    ok: missingOut.length === 0 && missingIn.length === 0,
    detail:
      missingOut.length === 0 && missingIn.length === 0
        ? `${siblings.length - 1} sibling(s), both directions`
        : [
            missingOut.length > 0 ? `not a remote here: ${missingOut.join(', ')}` : undefined,
            missingIn.length > 0
              ? `this clone missing as a remote in: ${missingIn.join(', ')}`
              : undefined,
          ]
            .filter((x) => x !== undefined)
            .join('; '),
  });

  /*
   * A sibling is fetched by NAME only. Without `skipFetchAll`, every `git fetch --all` -- a
   * person's, an editor's -- walks every clone in the fleet, and the refs it leaves are half of
   * this clone's remote-tracking refs. The repair also drops the refs a remote already has:
   * nothing refreshes them afterwards, and the unpushed and published checks trust any of them.
   */
  const siblingNames = siblings.filter((s) => s.index !== clone.index).map((s) => s.name);
  const loud = loudSiblingRemotes(clone.path, siblingNames);
  checks.push({
    name: 'sibling fetch',
    ok: loud.length === 0,
    detail:
      loud.length === 0
        ? 'fetch --all skips the siblings; fetch one by name'
        : `fetch --all also fetches ${loud.length > 3 ? `${String(loud.length)} siblings` : loud.join(', ')} (a repair also drops their stale refs)`,
    repair: () => {
      const failed = loud.flatMap((name) => quietSiblingRemote(clone.path, name).failed);
      if (failed.length > 0) throw new CliError(`could not write ${failed.join(', ')}`);
    },
  });

  // The config those remotes make necessary. It lives in `.git/config`, so a re-clone loses
  // it exactly like the rest of this list -- and its absence shows up as `git checkout
  // <branch>` refusing an unambiguous-looking branch name, which reads like a git problem
  // rather than a missing fleet setting.
  const wrongConfig = wrongFleetGitConfig(clone.path);
  checks.push({
    name: 'git config',
    ok: wrongConfig.length === 0,
    detail:
      wrongConfig.length === 0
        ? FLEET_GIT_CONFIG.map(([key, value]) => `${key}=${value}`).join(', ')
        : wrongConfig.map(({ key, want, is }) => `${key} is ${is}, want ${want}`).join('; '),
    repair: () => {
      setFleetGitConfig(clone.path);
    },
  });

  // The clone's OWN directory is the thing to check. Its PID files live there, so a `tmp` that
  // is a symlink means they are the fleet's -- one clone's dev server blocking the others and a
  // `pids.mjs --kill` reaching a sibling. How much of the store it links is NOT a check: a
  // ticket fetched here reaches the others at the next `tmp merge`, which is inherent to
  // linking per entry, and a check that is red in normal operation is a check nobody reads.
  const ownTmp = tmpIsOwnDirectory(clone);
  const linked = storeEntries(hangar).filter((name) => isLinkedIntoStore(clone, name)).length;
  checks.push({
    name: 'tmp/ is its own',
    ok: ownTmp,
    detail: ownTmp
      ? `a real directory; ${String(linked)} of ${String(storeEntries(hangar).length)} shared entries linked into it`
      : `a symlink to ${tildify(hangar.paths.tmp)} — its PID files are the whole fleet's; run \`hangar tmp merge\``,
  });

  /*
   * Both copies: VS Code only offers a `*.code-workspace` from the directory you opened, and
   * this repo is opened at its root and at `angular/`.
   *
   * **Compared by CONTENT, not merely for existence**, and byte for byte like every other
   * generated per-clone file. Everything in this one is derived -- the folder label from
   * `editor.workspaceFolderLabel`, the path from the clone, and the settings from
   * `workspaceCloneValues`, which carries the clone's name and its hue. Checking only that the
   * file was there meant a clone that had one kept whatever it was first given: a hangar whose
   * generated settings gained a key would hand it to new clones and to nobody else, silently,
   * because the row was green. `hangar ide vscode sync` re-renders the same values from the same
   * builder, so the two cannot disagree about what a clone's copy should say.
   *
   * **No row at all when no configured editor reads one**, rather than a green "not applicable":
   * the `editor` row below already says what Hangar does per configured editor, and this check
   * was unconditional -- so a hangar declaring `kinds: ['jetbrains']` was told a VS Code file was
   * missing, and `--fix` created it. That is worse than a stale row, because the repair is what
   * put the file there.
   *
   * A workspace file left behind by a hangar that USED to list VS Code is deliberately left
   * alone and unreported. The tracker hook went the other way -- `doctor` removes a stale one --
   * and the difference is the cost: a stale hook starts a process on every Bash tool call, while
   * a stale workspace file is an inert gitignored file that nothing reads.
   */
  const readIfPresent = (path: string): string | undefined => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  };
  if (wantsWorkspaceFiles(hangar)) {
    const wsPaths = workspacePaths(clone);
    const wanted = workspaceContent(clone);
    const wsMissing = wsPaths.filter((p) => !existsSync(p));
    const wsStale = wsPaths.filter((p) => existsSync(p) && readIfPresent(p) !== wanted);
    const where = (paths: readonly string[]): string =>
      paths.map((path) => relative(clone.path, dirname(path)) || 'root').join(' and ');
    checks.push({
      name: 'code-workspace',
      ok: wsMissing.length === 0 && wsStale.length === 0,
      detail:
        wsMissing.length === 0 && wsStale.length === 0
          ? `${workspacePath(clone).split('/').pop() ?? ''} (${where(wsPaths)})`
          : [
              wsMissing.length > 0 ? `missing in ${where(wsMissing)}` : '',
              wsStale.length > 0 ? `not what the builder renders in ${where(wsStale)}` : '',
            ]
              .filter((part) => part !== '')
              .join('; '),
      repair: () => {
        for (const path of [...wsMissing, ...wsStale]) writeFile(path, wanted);
      },
    });
  }

  // Two clones one colour, however it happened: the palette wrapped (more clones than hues) or
  // someone forced an assignment onto a hue a sibling already had. Either way the hue has
  // stopped being an identity, which is the only thing it is for.
  const sameHue = siblings.filter(
    (other) => other.index !== clone.index && other.colour.name === clone.colour.name,
  );
  if (sameHue.length > 0) {
    checks.push({
      name: 'colour',
      ok: false,
      detail: clone.colour.reused
        ? `the palette has wrapped — ${clone.colour.name} is also ${sameHue.map((c) => c.name).join(', ')}. Add a hue to the config's \`palette.hues\`, or to src/palette.ts if it sets none.`
        : `${clone.colour.name} is also ${sameHue.map((c) => c.name).join(', ')} — recolour one with \`hangar colours change\``,
    });
  }

  // An assignment naming a hue that is not in the palette: `colourFor` falls back to the
  // formula, so the file looks edited and changes nothing. A hand-edit typo, always.
  const assigned = colourAssignmentFor(hangar, clone.index);
  if (assigned !== undefined && paletteEntry(paletteOf(hangar), assigned) === undefined) {
    checks.push({
      name: 'colour assignment',
      ok: false,
      detail: `${colourAssignmentsLabel(hangar)} assigns "${assigned}" to index ${String(clone.index)}, which is not a palette colour — it is being ignored, ${clone.colour.name} comes from the index formula`,
    });
  }

  return checks;
};

/** Relative on purpose -- see the plansDirectory check. */
const PLANS_DIRECTORY = '.claude/plans';

/**
 * A clone's plan directories. Normally just `.claude/plans`, but a session started in a
 * subdirectory (`angular/`) can resolve the project root there and create a second one, which
 * is worth reporting: a plan written there is outside the place its work commits it from.
 */
const planDirsIn = (clone: Clone): string[] => {
  const root = join(clone.path, PLANS_DIRECTORY);
  // `-prune`, not `-not -path`: the latter filters the OUTPUT and descends the directory
  // anyway, so this walked every clone's `node_modules` to print nothing -- 6.8s across six
  // clones. Pruning gives the same answer in 0.3s.
  const nested = run('find', [
    clone.path,
    '-maxdepth',
    '4',
    '-name',
    'node_modules',
    '-prune',
    '-o',
    '-name',
    '.git',
    '-prune',
    '-o',
    '-type',
    'd',
    '-path',
    '*/.claude/plans',
    '-print',
  ]);
  const found = nested.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && line !== root);
  return [...(existsSync(root) ? [root] : []), ...found];
};

/**
 * The capability names as `doctor` prints them.
 *
 * Two, because the emulator is asked for two things. `raise` is the one a caller has to degrade
 * around, so a `false` there is worth reading off a row rather than discovering when a clone that
 * is already open stays where it is.
 */
const CAPABILITY_LABELS = [
  ['openTab', 'tab'],
  ['openWindow', 'window'],
  ['raiseByTty', 'raise'],
] as const satisfies readonly (readonly [keyof EmulatorCapabilities, string])[];

/**
 * What the `emulator` row says about mouse reporting, if anything.
 *
 * Deliberately not a `problem()` and deliberately not counted. Whether an emulator reports clicks
 * is the developer's own setting, and turning it on costs them native drag-select -- so an
 * emulator with it off is a trade somebody made, exactly like the capability rows the tally above
 * keeps out for being facts about the machine. `clicks` and `unknown` both render as nothing at
 * all, which keeps this the same one line on every machine but the one it has something to say
 * about.
 */
export const mouseReportingBadge = (state: MouseReporting): string | undefined => {
  switch (state) {
    case 'wheel-only':
      return 'clicks not reported';
    case 'off':
      return 'no mouse reporting';
    default:
      return undefined;
  }
};

/**
 * tmux: is it installed, is the generated conf current, and is the RUNNING server using it?
 *
 * The third question is the one nothing else asks and the one that will actually bite. `-f` is
 * read once, when the server starts, so regenerating `clone-tmux.conf` reaches nothing already
 * running -- a developer who ran `colours sync` after opening a clone has a correct file on disk
 * and a server that never saw it. The symptom is Shift+Enter submitting in Claude Code instead of
 * inserting a newline, in a terminal nobody suspects.
 *
 * So each `TMUX_SETTINGS` entry is read back off the live server and compared per its own
 * `match` -- `contains` for `terminal-features`, because `-a` appends and the live value is a
 * superset of what was written.
 *
 * **`--fix` deliberately does nothing here, and must not.** The repair is `kill-server`, which
 * would take every live Claude Code session in the fleet with it. So this names the command and
 * stops, exactly as the shell-hook row names the rc line and stops.
 */
const reportTmux = (hangar: Hangar): readonly string[] => {
  const problems: string[] = [];
  const server = tmuxServer(hangar);
  const socket = tmuxSocketName(hangar.id);

  if (!server.installed()) {
    const text = 'tmux is not on PATH, so `hangar open` has no window to put a clone in';
    problems.push(text);
    warn(text);
    note('Install it: `brew install tmux`, or your package manager.');
    return problems;
  }

  /*
   * Both generated files this server needs, compared byte for byte against their builders.
   *
   * The status script gets a row for the same reason the conf does: `colours sync` writes it and
   * nothing else would notice it going stale -- and a stale one is silent by construction, since
   * every failure in it is `exit 0` with nothing printed. A bar that has simply stopped naming
   * the branch reads as tmux being tmux.
   *
   * (`.hangar/claude-tmux.conf` deliberately has no row anywhere: `hangar up` rewrites it
   * immediately before starting the server that reads it, so stale is not a state it reaches.)
   */
  const generated: readonly (readonly [Artifact, string])[] = [
    // tmux ignores a missing `-f` file silently -- measured -- so nothing but this row would say.
    [tmuxConfArtifact(hangar), 'so the tmux server would start unconfigured'],
    [tmuxStatusArtifact(hangar), 'so the bar names no branch, ticket or pull request'],
  ];
  for (const [wanted, cost] of generated) {
    let onDisk: string | undefined;
    try {
      onDisk = readFileSync(wanted.path, 'utf8');
    } catch {
      onDisk = undefined;
    }
    if (onDisk === undefined) {
      const text = `no ${basename(wanted.path)}, ${cost}`;
      problems.push(text);
      warn(text);
      note('Run `hangar colours sync`. tmux ignores a missing -f file without a word.');
    } else if (onDisk !== wanted.content) {
      const text = `${basename(wanted.path)} is not what the builder renders`;
      problems.push(text);
      warn(text);
      note('Run `hangar colours sync`; it is generated, so hand edits are reverted anyway.');
    }
  }

  if (!server.running()) {
    ok(`${'tmux'.padEnd(22)} ${pc.dim(`${socket} — no server running yet`)}`);
    return problems;
  }

  const rows = server.sessions();
  const clones = discoverClones(hangar);
  const bySessionName = new Map(clones.map((clone) => [tmuxSessionName(clone), clone]));
  const byCloneName = new Map(clones.map((clone) => [clone.name, clone]));
  const mine = rows.filter((row) => row.clone !== undefined);
  ok(
    `${'tmux'.padEnd(22)} ${pc.dim(
      `${socket} — ${String(mine.length)} clone session(s), ${String(rows.length - mine.length)} other`,
    )}`,
  );

  /*
   * Is there a `node` on the server's own PATH -- which decides whether the bar can start
   * anything at all.
   *
   * Three things it starts run as `sh` jobs in the SERVER's environment: the click that runs
   * `hangar browse`, `C-b C-e`'s `hangar edit`, and `clone-tmux-status.sh`'s detached
   * `hangar pr refresh`. Which environment that is depends on who created the server -- one
   * `hangar open` starts has direnv's PATH, one the emulator's own `new-session -A` created has
   * launchd's, with no node in it -- so `bin/hangar` answers with its bootstrap error and exits
   * non-zero. Two of those three fail in total silence, and the third did it in view mode over
   * whatever the developer was looking at.
   *
   * `TmuxServer.ensureNodeOnPath` repairs it on touch, which is exactly why this row exists: a
   * server nothing has touched since the emulator made it is wrong until something does, and the
   * next restart of the emulator puts it back.
   */
  if (server.nodeOnPath() === false) {
    const text = `the ${socket} server has no node on its PATH, so the bar's click and its PR refresh cannot run`;
    problems.push(text);
    warn(text);
    note(
      'Run `hangar colours sync`; it writes it onto the running server, with nothing restarted. A server the terminal created rather than `hangar open` starts this way.',
    );
  }

  /*
   * A session whose NAME is a live clone's and which carries no `@hangar_clone`.
   *
   * It used to fall into the "other" count above -- dim, green, and reading as a session somebody
   * made by hand. It is not: `attachCommand` is `new-session -A`, so an emulator tab that comes
   * back up with the server gone creates the session itself, unpainted. What follows is a blank
   * footer, a window title with no clone in it, and a click binding handing `hangar browse` an
   * empty clone -- none of which says why, because the status script's every failure is a silent
   * `exit 0`. The whole fleet went that way at once here, after the terminal restored its tabs.
   */
  const unpainted = rows.filter((row) => row.clone === undefined && bySessionName.has(row.name));
  if (unpainted.length > 0) {
    const text = `${String(unpainted.length)} tmux session(s) carry no clone tag, so their bar says nothing`;
    problems.push(text);
    warn(text);
    note(
      `${unpainted.map((row) => row.name).join(', ')} — \`hangar colours sync\` adopts them by name and repaints, with nothing killed.`,
    );
  }

  /*
   * DERELICT: a session for a live clone with no client, no role window and no agent in it.
   *
   * Reported and never killed, which is the same rule `staleSessions` follows below and for the
   * same reason -- a session is cheap to keep and somebody's work is not. All three conditions
   * together, because each one alone is ordinary: a detached session is exactly what a clone
   * whose tab was closed looks like, and `hangar open` is expected to reattach to it with its
   * scrollback intact. What makes these derelict is that there is nothing in them to come back
   * to: `new-session -A` built them on a dead server, so they hold one bare shell and no role.
   *
   * The tag has nothing to do with it, and tying the two together was a bug worth recording:
   * checking only UNTAGGED sessions made this row disappear the moment `colours sync` adopted
   * them, which is to say it went quiet exactly when the other repair ran and left the empty
   * sessions unreported. A derelict session is derelict painted or not.
   */
  // One `ps` + `lsof` for the whole list, not one per detached session.
  const sessions = allClaudeSessions();
  const derelict = rows.filter((row) => {
    if (row.attached) return false;
    const clone =
      row.clone === undefined ? bySessionName.get(row.name) : byCloneName.get(row.clone);
    // A tag naming a clone that is gone is `staleSessions`' business, reported just below.
    if (clone === undefined) return false;
    return server.roles(clone).length === 0 && claudeSessionsIn(clone.path, sessions).length === 0;
  });
  for (const row of derelict) {
    const text = `tmux session ${row.name} holds no role window, no client and no agent`;
    problems.push(text);
    warn(text);
    note(
      `Nothing built it but a reattach onto a dead server. \`tmux -L ${socket} kill-session -t '=${row.name}:'\`, or \`hangar open ${row.name}\` to give it its windows back.`,
    );
  }

  const stale: readonly TmuxSessionRow[] = server.staleSessions(clones);
  for (const row of stale) {
    const text = `tmux session ${row.name} names a clone that is gone`;
    problems.push(text);
    warn(text);
    note(
      `Nothing kills it automatically -- it may hold a live agent. \`tmux -L ${socket} kill-session -t '=${row.name}:'\``,
    );
  }

  // Unlike the settings below, these need no restart of the server: `colours sync` writes them on.
  // A Claude Code already running keeps the colour level it started with all the same.
  const unset = CLAUDE_CODE_ENVIRONMENT.filter((e) => server.environment(e.name) !== e.value);
  if (unset.length > 0) {
    const text = `the ${socket} server's environment is missing what Claude Code needs in its panes`;
    problems.push(text);
    warn(text);
    for (const e of unset) note(`${e.name}=${e.value}: ${e.why}`);
    note(
      'Run `hangar colours sync`; it writes it onto the running server. A Claude Code session already open needs `hangar reload` to pick it up.',
    );
  }

  const behind = TMUX_SETTINGS.filter((setting) => {
    const live = server.setting(setting.show, setting.name);
    if (live === undefined) return true;
    return setting.match === 'contains' ? !live.includes(setting.value) : live !== setting.value;
  });
  if (behind.length > 0) {
    const text = `the running tmux server is missing ${String(behind.length)} setting(s) its panes need`;
    problems.push(text);
    warn(text);
    for (const setting of behind) note(`${setting.name}: ${setting.why}`);
    note(
      `The config is read once at server start. Close the clone windows, then ` +
        `\`tmux -L ${socket} kill-server\` -- \`--fix\` will not, because that would end every live agent.`,
    );
  }
  return problems;
};

/** The rc files a login or interactive shell reads, in the order a developer would edit them. */
const SHELL_RC_FILES = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'] as const;

/**
 * The two home-relative forms a shell rc writes, resolved to an absolute path.
 *
 * One function, because the positive and the stale halves of `reportShellHook` both need it and
 * two copies written separately is how they came to disagree in the first place.
 */
const expandHome = (token: string): string => token.replace(/^\$HOME/, home).replace(/^~/, home);

/**
 * The platform row: what this operating system can do for Hangar, and what it refuses BY NAME.
 *
 * Printed on every OS, including the one it was written on. A row that only appeared when
 * something was wrong would be a row nobody had ever seen working, which is how this CLI ended
 * up shipping three macOS-only paths in the first place -- none of them failed loudly anywhere,
 * because nowhere else ever ran them.
 *
 * The session line is the important half and is a DIAGNOSTIC, not a pass: it says how many rows
 * `ps` returned and how many the Claude Code matcher accepted. Zero matched on a machine with
 * `claude` running is the Linux failure this fleet cannot test for -- see
 * `claudeSessionDiagnostic` -- and it is indistinguishable from an idle machine unless the row
 * prints both numbers.
 */
const reportPlatform = (): void => {
  const os = platform();
  const caps = [
    os.capabilities.openExternally ? 'open externally' : undefined,
    os.capabilities.openApplicationByName ? 'name an application' : undefined,
    os.capabilities.vscodeWindowState ? 'VS Code window state' : undefined,
  ].filter((c) => c !== undefined);
  ok(
    `${'platform'.padEnd(22)} ${pc.dim(`${os.label} — ${caps.length === 0 ? 'no desktop integration' : caps.join(', ')}`)}`,
  );
  if (!os.capabilities.vscodeWindowState) {
    note(
      'Hangar does not know where a VS Code-family editor keeps its window state here, so ' +
        '`hangar open` cannot tell that a clone’s workspace is ALREADY open and may open a ' +
        'second window on it.',
    );
  }
  if (!os.capabilities.openApplicationByName) {
    note(
      'An application cannot be addressed by display name here, so a JetBrains install with no ' +
        'launcher on PATH has nothing to fall back to. Generate the shell scripts from Toolbox.',
    );
  }

  const seen = claudeSessionDiagnostic();
  const label = 'claude sessions'.padEnd(22);
  if (!seen.psOk) {
    warn(`${label} \`ps\` failed, so no live session can be detected`);
    note(
      '`hangar sync --all` cannot skip a busy clone and cannot deliver `SYNC PAUSE`; it will ' +
        'ask before touching each clone instead.',
    );
    return;
  }
  ok(
    `${label} ${pc.dim(`${String(seen.matched)} found (${String(seen.withCwd)} located) in ${String(seen.rows)} processes`)}`,
  );
  if (seen.matched === 0 && seen.nearMisses.length > 0) {
    // The one line that answers the open Linux question. `argv[0]` is `claude` on macOS; if
    // procps reports something else, that something else is standing right here.
    warn(
      `no process has \`claude\` as argv[0], but ${String(seen.nearMisses.length)} command name(s) ` +
        `mention it: ${seen.nearMisses.join(', ')}`,
    );
    note(
      'If a Claude Code session IS running, this is the detector missing it — every busy-clone ' +
        'skip and the whole `SYNC PAUSE` protocol are off. Report the command names above.',
    );
  }
  if (seen.matched > seen.withCwd) {
    note(
      `${String(seen.matched - seen.withCwd)} session(s) have no working directory — \`lsof\` ` +
        'could not read them, so they belong to no clone as far as `sync` is concerned.',
    );
  }
};

/**
 * One warning, kept as well as printed.
 *
 * Every hangar-level check both prints its warning where its row would have been and contributes
 * it to the closing recap. One helper rather than the same two lines in each reporter: a check
 * that remembered only to print would go silently missing from the summary, which is the exact
 * failure the recap exists to fix.
 */
const collectWarnings = (): {
  readonly seen: readonly string[];
  readonly problem: (m: string) => void;
} => {
  const seen: string[] = [];
  return {
    seen,
    problem: (message: string): void => {
      seen.push(message);
      warn(message);
    },
  };
};

/** A warning this run printed, and which half of the report it came from. */
export type DoctorWarning = {
  /** The clone it belongs to, or undefined for a hangar-level one. */
  readonly clone?: string | undefined;
  readonly text: string;
};

/**
 * The closing recap: every warning this run printed, repeated below the summary.
 *
 * Pure and exported per this repo's first convention, and it exists because the COUNT alone was
 * not actionable. `doctor` prints upwards of a hundred `ok` rows before its summary, so
 * `1 problem(s) (above the clones)` left the reader scrolling back through all of them to find
 * out which -- and an unsourced terminal hook sat unnoticed through several sessions in exactly
 * that gap, with the check working correctly and printing the fix the whole time.
 *
 * Each warning is repeated VERBATIM rather than re-worded. The line at the point of discovery is
 * the one somebody may already have searched the output for, and two phrasings of one finding
 * read as two findings.
 */
export const doctorRecap = (warnings: readonly DoctorWarning[]): readonly string[] =>
  warnings.map(({ clone, text }) => (clone === undefined ? `· ${text}` : `· ${clone}  ${text}`));

/**
 * Is the terminal colour hook sourced from a shell rc, and does any rc name a file that is gone?
 *
 * The second half is the important one, and it is why this check exists at all. The idiomatic way
 * to source an optional file is `[[ -r <path> ]] && source <path>`, which means a RENAMED or
 * DELETED artifact does not produce an error -- the colours simply stop happening, with nothing
 * anywhere to say why. So every path under this hangar's root that an rc mentions is checked for
 * existence, which catches that case generically rather than by knowing any particular old name.
 *
 * **Both halves match on the RESOLVED PATH, and the positive one used to match on the BASENAME.**
 * `clone-terminal.sh` is written inside the hangar root, so by this CLI's naming rule it carries
 * no hangar id -- which makes that name byte-identical in every hangar on the machine. A second
 * hangar therefore reported `terminal hook sourced from .zshrc` on the strength of the FIRST
 * hangar's line, and its own colours silently did nothing. The stale-path half was already
 * scoped with `startsWith(hangar.root)`; this makes the two agree, through one normalisation
 * rather than two written separately -- an rc that sources the hook as `$HOME/code/.../` has to
 * match, and that is the exact form the note below tells people to add.
 */
const reportShellHook = (hangar: Hangar): readonly string[] => {
  const hookPath = hangar.paths.terminalHookScript;
  const hookName = basename(hookPath);
  const sourcing: string[] = [];
  // A set: the idiomatic guard names the same path twice on one line (`[ -r X ] && . X`), and
  // reporting it twice would read as two separate problems.
  const stale = new Set<string>();

  for (const rc of SHELL_RC_FILES) {
    const path = join(home, rc);
    let content: string;
    try {
      content = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    // Any path-shaped token; the `startsWith(hangar.root)` filter is what makes it this hangar's
    // business. It used to match the literal `dvb_gn`, which made the comment above -- that this
    // catches a stale path "generically rather than by knowing any particular old name" -- false
    // for every hangar but one.
    let sourced = false;
    for (const match of content.matchAll(/[^\s"'`]*\/[^\s"'`)]*/g)) {
      const named = expandHome(match[0]);
      if (named === hookPath) sourced = true;
      if (!named.startsWith(hangar.root)) continue;
      if (named === hangar.root || existsSync(named)) continue;
      stale.add(`${rc} → ${tildify(named)}`);
    }
    if (sourced) sourcing.push(rc);
  }

  const { seen, problem } = collectWarnings();
  if (stale.size > 0) {
    problem(`a shell rc sources a file that no longer exists: ${[...stale].join(', ')}`);
    note('Guarded with `[[ -r … ]]`, so this fails SILENTLY — the colours just stop.');
  }
  if (sourcing.length === 0) {
    problem(`no shell rc sources ${hookName}, so no shell colours itself per clone`);
    // `$HOME`, not `~`: a tilde inside double quotes is not expanded, so the `~/…` form
    // `tildify` produces would be a line that silently never matches.
    const quotable = hangar.paths.terminalHookScript.startsWith(home)
      ? `$HOME${hangar.paths.terminalHookScript.slice(home.length)}`
      : hangar.paths.terminalHookScript;
    note(`Add to ~/.zshrc (or ~/.bashrc):  [ -r "${quotable}" ] && . "${quotable}"`);
  } else {
    ok(`${'terminal hook'.padEnd(22)} ${pc.dim(`sourced from ${sourcing.join(', ')}`)}`);
  }
  return seen;
};

/**
 * The machine's required tooling -- one row, and it speaks up only about what is missing.
 *
 * `inspectEnvironment` had exactly ONE caller, `hangar setup`. But README's fastest way into a
 * fleet somebody has already configured is "copy the example config and stop", which never runs
 * `setup` -- so the check that README introduces with "hangar setup checks all of this for you"
 * never ran for the people it was written for. They met the missing tool later, as whatever it
 * broke: no `lsof` is indistinguishable from an idle machine, because zero live sessions is what
 * both look like.
 *
 * `doctor` is the command someone runs when something is wrong, and the machine's tooling is a
 * thing that can be wrong, so it belongs here. Unlike `setup` it never throws -- `doctor` reports
 * -- and unlike `setup` it prints ONE green line when everything is present rather than a row per
 * tool. A dozen green rows on every run is a wall people learn to scroll past, and the recommended
 * tools stay out of here entirely: `setup` is where you are choosing what to install.
 */
/*
 * Whether `.hangar/node-version` holds what the managed repo's default branch pins
 * (`node-version.ts`). Counted, because `--fix` closes it; a skip -- no Node step, a pin below the
 * CLI's floor -- is a fact about the repo and only noted.
 */
const reportNodeVersion = (
  hangar: Hangar,
  clones: readonly Clone[],
  fix: boolean,
): readonly string[] => {
  const label = 'node follows default';
  const refresh = refreshNodeVersion(hangar, clones, !fix);
  const { followed, previous, outcome } = refresh;
  if (followed.kind === 'skip') {
    ok(`${label.padEnd(22)} ${pc.dim(`not followed — ${followed.reason}`)}`);
    note(
      previous === undefined
        ? 'The hangar runs the tracked .nvmrc.'
        : `${tildify(hangar.paths.nodeVersionFile)} still says ${previous}; delete it to fall back to the tracked .nvmrc.`,
    );
    return [];
  }
  if (outcome === 'unchanged') {
    ok(`${label.padEnd(22)} ${pc.dim(`Node ${followed.version}`)}`);
    return [];
  }
  if (outcome === 'written') {
    ok(`wrote ${tildify(hangar.paths.nodeVersionFile)}`);
    note(nodeVersionRefreshLine(refresh) ?? '');
    return [];
  }
  const message =
    previous === undefined
      ? `${tildify(hangar.paths.nodeVersionFile)} is missing — the hangar runs the tracked .nvmrc, not the repo's Node ${followed.version}`
      : `${tildify(hangar.paths.nodeVersionFile)} says ${previous}, the repo's default branch pins ${followed.version}`;
  warn(message);
  note('`hangar doctor --fix` writes it; `sync`, `checkout`, `catch-up` and `tmp merge` do too.');
  return [message];
};

const reportEnvironmentRow = (hangar: Hangar): readonly string[] => {
  const report = inspectEnvironment(hangar.root);
  if (report.missingRequired.length === 0) {
    const count = report.statuses.filter((s) => s.tool.kind === 'required').length + 1;
    ok(`${'tooling'.padEnd(22)} ${pc.dim(`${String(count)} required programs present`)}`);
    return [];
  }
  const missing = `missing required tooling: ${report.missingRequired.join(', ')}`;
  warn(missing);
  for (const { tool, present } of report.statuses) {
    if (present || tool.kind !== 'required') continue;
    note(`${tool.name.padEnd(18)} ${tool.why}\n  ${installHint(tool)}`);
  }
  if (report.nodeManager.found === undefined) {
    note(
      `${'fnm or nvm'.padEnd(18)} resolves the .nvmrc Node version per directory\n  brew install fnm`,
    );
  }
  if (report.homebrew.needed && !report.homebrew.present) {
    note(
      `${'homebrew'.padEnd(18)} the GNU userland and every install hint on macOS\n  https://brew.sh`,
    );
  }
  note('`hangar setup` prints the same list with the recommended tools, and refuses to continue.');
  return [missing];
};

/**
 * `secrets.variables[]` against what the shared secrets file actually sets.
 *
 * A HANGAR-level row, not a per-clone one: there is one secrets file for the whole fleet, so
 * four clones would print the same lines four times.
 *
 * Reported and never repaired, because there is nothing to repair. A credential cannot be
 * derived from the clone index the way a port can, which makes this the one gap in the fleet
 * that `doctor --fix` structurally cannot close -- and so the one most worth naming out loud.
 * Declared and unset is a warning; declared `optional: true` and unset is dim, because a hangar
 * whose owner never runs the Playwright suite should not have a permanently red `doctor`: a
 * check that is red in normal operation is a check nobody reads.
 *
 * A hangar that declares nothing gets NO row at all. Silence beats "0 variables declared" for
 * the majority of hangars that never fill this in, and the empty default is legal.
 */
const reportSecretVariables = (hangar: Hangar, fix: boolean): readonly string[] => {
  const expected = expectedSecretVariables(
    hangarOwnSecretVariables({
      forgeKind: usesBitbucket(hangar.config.forge) ? 'bitbucketCloud' : 'none',
      forgeTokenEnvKey: hangar.config.forge.tokenEnvKey,
      trackerKind: hangar.config.tracker.kind,
      ci: hangar.config.ci,
    }),
    hangar.config.secrets.variables,
  );
  if (expected.length === 0) return [];

  const path = hangar.paths.envShared;

  /*
   * The FILE, before its contents -- and `--fix` creates it.
   *
   * `setup` was the only thing that had ever written this file, and README's fastest way into a
   * fleet somebody else has already configured is "copy the example config and stop", which never
   * runs `setup`. Running it afterwards answers "already exists and is valid" and stops, so there
   * was no route back to the one file every credential lives in. Each clone's `.envrc.private`
   * loads it with `dotenv_if_exists`, so an absent one loads NOTHING and says NOTHING -- the
   * silent-failure shape the hangar's own guidance warns about by name, reached by omission.
   *
   * Creating it is not deriving a credential, which is why this is a legal repair where filling
   * it in never will be: what gets written is the same commented-out scaffold `setup` writes,
   * every line inert. `{ mode: 0o600 }` on the create rather than a following `chmod`, because
   * between the two syscalls a world-readable file is sitting where credentials are about to go.
   */
  const { seen, problem: report } = collectWarnings();
  let justCreated = false;
  if (!existsSync(path)) {
    if (fix) {
      writeFileSync(path, secretsFileContent(expected), { mode: 0o600, flag: 'wx' });
      justCreated = true;
      ok(`created ${tildify(path)} (mode 600) — every line commented out`);
    } else {
      report(`the shared secrets file ${tildify(path)} does not exist`);
      note(
        '`hangar doctor --fix` creates it, commented out. Every clone loads it with ' +
          '`dotenv_if_exists`, so an absent one loads nothing and reports nothing.',
      );
    }
  }

  // A read failure is the same answer as an absent file -- `secretVariableStatuses` takes
  // `undefined` for both. The file is mode 600, so EACCES here is real rather than theoretical.
  let text: string | undefined;
  try {
    text = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    text = undefined;
  }

  const statuses = secretVariableStatuses(expected, text);
  const unset = statuses.filter((s) => s.state !== 'set');
  if (unset.length === 0) {
    ok(`${'secrets'.padEnd(22)} ${pc.dim(`${String(expected.length)} expected, all set`)}`);
    return seen;
  }
  for (const s of unset) {
    const problem = secretVariableProblem(s);
    if (problem === undefined) continue;
    // The dim `optional:` rows are notes, not problems, and stay out of the count for the same
    // reason they are dim: a hangar whose owner never syncs must not be permanently non-zero.
    if (s.optional) note(pc.dim(`optional: ${problem}`));
    else report(problem);
  }
  // A run that just created the file would otherwise report it created and then report every
  // variable absent, which reads as two contradictory findings rather than one expected state.
  note(
    justCreated
      ? `That scaffold is what is now unset: uncomment and fill in ${tildify(path)}.`
      : `Fill them in at ${tildify(path)}; nothing derives a credential, so \`--fix\` cannot.`,
  );
  return seen;
};

/**
 * One editor's row: whether it can be launched, and what Hangar does for it.
 *
 * The two facts worth printing are the two that differ between these editors, and both are the
 * editor's doing rather than Hangar's: who works out which window already has the clone open,
 * and whether there is a project setup to keep in step at all. Terminal vim has neither -- it is
 * a tab, not a window -- and Xcode and Eclipse are launch-only, so saying `$PROJECT_DIR$` of
 * them (as this row once did) described a mechanism they do not have.
 */
const reportEditor = (editor: EditorDriver, clones: readonly Clone[]): readonly string[] => {
  if (!editor.isAvailable()) {
    const cannot = `${editor.label} cannot be launched`;
    warn(cannot);
    note(editor.unavailableHint());
    return [cannot];
  }
  const { seen, problem } = collectWarnings();
  /*
   * A `rootKeys` table with no file in any clone to apply it to.
   *
   * `editor.rootPathKeys` is the config half of the only per-clone TEXT transform in this CLI:
   * a handful of VS Code settings hold an absolute path into the checkout, and each clone's copy
   * has to name its own root. But the file those keys live in -- `.vscode/settings.json` -- is
   * untracked and personal, so a fresh fleet has none of it, and `ide vscode sync` answers "no
   * clone has this file, nothing to sync" and stops. The keys are then INERT: correctly
   * declared, describing a rewrite of a file that does not exist.
   *
   * That is what a colleague copying a committed example config gets. The config reads
   * configured, `ide vscode sync` reads healthy, `doctor`'s editor row is green -- and their
   * VS Code resolves stylelint, prettier and jest against nothing. Every other symptom of it
   * shows up inside the editor, where nothing connects it back to the fleet.
   *
   * Gated on the table being DECLARED, exactly as the secrets row is gated on a variable being
   * declared: a hangar with no such keys gets no row, and this one goes quiet the moment one
   * clone has the file. Nothing to repair -- the contents are the developer's, and inventing
   * them is what `defaultSettings` splits derived from personal to avoid.
   */
  // No clones is not "no clone has it": there is nothing to be inert yet, and `add-clone` writes
  // the workspace file itself. Without this guard a hangar before its first clone reported every
  // untracked artifact as inert, including the one it was about to create.
  for (const artifact of clones.length === 0 ? [] : editor.artifacts) {
    if (artifact.tracked || Object.keys(artifact.rootKeys).length === 0) continue;
    if (clones.some((clone) => artifact.copies(clone).some((path) => existsSync(path)))) continue;
    problem(
      `${artifact.id} is in no clone, so ${editor.label}'s ${String(Object.keys(artifact.rootKeys).length)} per-clone path setting(s) are inert`,
    );
    note(
      `Set them up in one clone, then \`hangar ide ${editor.kind} sync\` gives every other clone ` +
        'the same file with its own root. Nothing generates it: the contents are yours.',
    );
  }
  const how =
    editor.capabilities.inTerminalTab === true
      ? 'a terminal tab'
      : editor.capabilities.focusExisting
        ? 'focus-existing'
        : 'self-deduping';
  const setup = !editor.capabilities.syncArtifacts
    ? 'launch only'
    : editor.capabilities.rewritesRootPaths
      ? 'sync, per-clone paths'
      : 'sync';
  ok(`${'editor'.padEnd(22)} ${pc.dim(`${editor.label} — ${how}, ${setup}`)}`);
  return seen;
};

/**
 * `forge.defaultBranch` against what the clones' own `origin/HEAD` says.
 *
 * The config value is detected once and trusted afterwards -- that is the whole point of having
 * it, and the price is that a repo which RENAMES its default branch leaves the hangar
 * confidently wrong, with every command agreeing. This is the row that notices.
 *
 * Local refs only, never a network call: `doctor` has to work on a train, and a check that
 * sometimes hangs for twenty seconds is a check people stop running.
 *
 * A WARNING with no repair, deliberately. Which of the two is right is genuinely unknown here:
 * `origin/HEAD` is a local symref that git writes at clone time and then never updates, so a
 * clone predating the rename keeps the old answer for good and the config may well be the newer
 * one. Naming both and letting the developer decide is the honest report.
 */
const reportDefaultBranch = (
  recorded: string | undefined,
  clones: readonly Clone[],
): readonly string[] => {
  if (recorded === undefined) {
    const unrecorded = '`forge.defaultBranch` is not recorded yet';
    warn(unrecorded);
    note('The next command that needs it detects it from git and writes the line itself.');
    return [unrecorded];
  }

  // Each clone asked once: the agreement count below reads the same answers.
  const seen = clones.map((clone) => ({ clone, branch: defaultBranchFromGit(clone.path) }));
  const disagree = seen.filter((one) => one.branch !== undefined && one.branch !== recorded);
  if (disagree.length > 0) {
    const renamed = `${CONFIG_FILENAME} says the default branch is ${recorded}, but ${disagree
      .map((one) => `${one.clone.name} says ${String(one.branch)}`)
      .join(', ')}`;
    warn(renamed);
    note(
      `Edit \`forge.defaultBranch\` if the repo renamed it, or refresh a stale clone ` +
        `(\`git -C <clone> remote set-head origin --auto\`). Every command trusts the config.`,
    );
    return [renamed];
  }

  const agree = seen.filter((one) => one.branch === recorded).length;
  ok(
    `${'default branch'.padEnd(22)} ${pc.dim(
      agree === 0
        ? `${recorded} — from the config; no clone has an origin/HEAD to compare with`
        : `${recorded} — origin/HEAD agrees in ${String(agree)} clone(s)`,
    )}`,
  );
  return [];
};

export const doctor = (hangar: Hangar, ref: string | undefined, opts: DoctorOptions): void => {
  const all = discoverClones(hangar);
  /*
   * The hangar-level tally, and the line it draws.
   *
   * `problems` used to count only the per-clone checks, so a fresh hangar printed five warnings
   * about its identity file, its settings, its mode statuslines and its secrets and then said
   * `No problems in 0 clone(s).` -- a summary contradicting the report immediately above it,
   * which is worse than no summary at all.
   *
   * `problem()` counts; a bare `warn()` does not, and the difference is whether anyone can ACT
   * on it. Everything about this hangar's own state counts, including the one-time manual steps
   * (`.claude/modes/*.settings.json`) that `--fix` deliberately will not close: those go to zero
   * once somebody does them, which is exactly what a setup check should drive. What stays out is
   * the machine's CAPABILITIES -- a `ps` that will not run, an emulator that cannot raise a
   * window it opened. Those are facts about where the fleet is running, permanent on some
   * platforms, and counting them would leave a correctly configured GNOME Terminal hangar
   * permanently non-zero: a check that is red in normal operation is a check nobody reads.
   *
   * The EXIT CODE stays 0 either way, and that is this CLI's convention rather than an
   * oversight: a `--check` flag is the gate (`config schema --check` and `colours sync --check`
   * both exit 1), and a report is a report. `doctor` has no `--check`.
   */
  const hangarWarnings: string[] = [];
  const problem = (message: string): void => {
    hangarWarnings.push(message);
    warn(message);
  };

  // Assignments left behind by a clone that no longer exists. Harmless until `add-clone`
  // reuses the index -- `nextFreeIndex(hangar)` fills gaps -- and then it silently hands a brand-new
  // clone the old one's hue. `add-clone` and `remove-clone` both drop it; this catches a
  // directory removed by hand.
  const orphans = [...colourAssignments(hangar).keys()].filter(
    (index) => !all.some((clone) => clone.index === index),
  );
  if (orphans.length > 0) {
    problem(
      `${colourAssignmentsLabel(hangar)} assigns a colour to ${orphans
        .map((index) => `index ${String(index)}`)
        .join(', ')}, which no clone has`,
    );
    note('Harmless now; `hangar add-clone` reuses free indices, so it would inherit the hue.');
  }
  // The same for a port pin, with the same consequence: a reused index inheriting it would put
  // a brand-new clone on the ports of the one that used to live there.
  const pinOrphans = [...portPins(hangar).keys()].filter(
    (index) => !all.some((clone) => clone.index === index),
  );
  if (pinOrphans.length > 0) {
    problem(
      `${tildify(hangar.paths.portPinsFile)} pins ${pinOrphans
        .map((index) => `index ${String(index)}`)
        .join(', ')}, which no clone has`,
    );
    note('`hangar ports unpin <index>` removes it.');
  }
  /*
   * Two clones on one port, over the clones that EXIST. The schema proves one layout apart, but
   * while `hangar ports pin` holds some clones on an earlier layout two layouts coexist, and a
   * clone released onto the new one can land exactly on a port a pinned sibling still holds.
   */
  for (const collision of portCollisions(all.map(portClaims))) {
    problem(`two clones claim port ${describeCollision(collision)}`);
  }
  /*
   * The hangar root's own `.claude/settings.json`, by CONTENT, like every generated artifact.
   *
   * It was tracked with one machine's home directory in two of its three values, so on any
   * other machine the memory directory pointed at nothing and the status line's command was not
   * there -- and Claude Code fails both SILENTLY. No error, no log; the mode badge simply never
   * appears. That is the failure this hangar could never observe, because here the paths happen
   * to be right.
   */
  /*
   * The hangar's own `CLAUDE.local.md`, by CONTENT -- the ninth byte-compared builder.
   *
   * Same convention as the per-clone identity file, and for the same reason: it reaches every
   * clone session through the ancestor walk, so a stale one tells four sessions the wrong ports
   * or the wrong repo, and there is no other check on it. Improving the text is one edit plus
   * `doctor --fix`.
   */
  const identityFile = hangarClaudeLocalMdPath(hangar.root);
  const wantIdentity = hangarClaudeLocalMdContent(hangar);
  const haveIdentity = existsSync(identityFile) ? readFileSync(identityFile, 'utf8') : undefined;
  if (haveIdentity !== wantIdentity) {
    if (opts.fix === true) {
      writeFile(identityFile, wantIdentity);
      ok(`wrote ${tildify(identityFile)}`);
    } else {
      problem(
        haveIdentity === undefined
          ? `${tildify(identityFile)} is missing — every clone session loses this hangar's identity`
          : `${tildify(identityFile)} differs from what the generator produces`,
      );
      note('`hangar doctor --fix` writes it. It reaches every clone session at its next start.');
    }
  }

  const settingsFile = hangarSettingsPath(hangar.root);
  const wantHangarSettings = hangarSettingsContent(hangar.root);
  const haveHangarSettings = existsSync(settingsFile)
    ? readFileSync(settingsFile, 'utf8')
    : undefined;
  if (haveHangarSettings !== wantHangarSettings) {
    if (opts.fix === true) {
      writeFile(settingsFile, wantHangarSettings);
      ok(`wrote ${tildify(settingsFile)}`);
      note('A fleet-root session reads it at startup, so this one is still on the old values.');
    } else {
      problem(
        haveHangarSettings === undefined
          ? `${tildify(settingsFile)} is missing — no plans directory and no mode badge for a root session`
          : `${tildify(settingsFile)} differs from what the generator produces`,
      );
      note('`hangar doctor --fix` writes it. Claude Code fails silently on both values.');
    }
  }

  // The store's git fence (`storeGitFencePath`). `tmp merge` writes it at every session end, so a
  // missing one means no session has ended since the store was made, or someone removed it.
  const fenceFile = storeGitFencePath(hangar.paths.tmp);
  const haveFence = existsSync(fenceFile) ? readFileSync(fenceFile, 'utf8') : undefined;
  if (existsSync(hangar.paths.tmp) && haveFence !== STORE_GIT_FENCE_CONTENT) {
    if (opts.fix === true) {
      writeFile(fenceFile, STORE_GIT_FENCE_CONTENT);
      ok(`wrote ${tildify(fenceFile)}`);
    } else {
      problem(
        `${tildify(fenceFile)} is ${haveFence === undefined ? 'missing' : 'not the git fence'} — git run inside a clone's tmp/<name> link finds the hangar repo`,
      );
      note('`hangar doctor --fix` or the next `hangar tmp merge` writes it.');
    }
  }

  /*
   * The VS Code bookmarks merge, previewed. A clone behind on bookmarks is normal for the minutes
   * between a toggle and the next `open`/`close`, which is why every one of those runs the merge
   * too -- this row is for the fleet nobody has opened or closed anything in since.
   *
   * A base for a clone that no longer exists is the dangerous half: `add-clone` reuses the index,
   * and a base with no file reads as "every bookmark deleted". Both remove it; this catches a
   * directory removed by hand.
   */
  const bookmarkPlan = previewVscodeBookmarks(hangar);
  if (bookmarkPlan !== undefined) {
    for (const name of orphanedBookmarkStates(hangar)) {
      if (opts.fix === true) {
        if (forgetCloneBookmarks(hangar, name)) ok(`dropped the VS Code bookmarks base of ${name}`);
      } else {
        problem(
          `${tildify(hangar.paths.vscodeBookmarksState)} keeps a base for ${name}, which no clone has`,
        );
        note(
          'A clone added at that index would read as having deleted every bookmark. `--fix` drops it.',
        );
      }
    }
    // A change no run has merged yet is the problem. A clone BEHIND the merge is not: that is
    // every clone whose window is open, all day, and a row red in normal operation is unread.
    if (hasNewChanges(bookmarkPlan)) {
      if (opts.fix === true) syncVscodeBookmarks(hangar, { write: 'all' });
      else {
        problem('VS Code bookmarks have changes no hangar command has merged yet');
        for (const line of bookmarkSyncSummary(bookmarkPlan, { dryRun: true, openWindows: true }))
          note(line);
        note('`hangar doctor --fix` or `hangar ide vscode sync` merges them into every clone.');
      }
    } else if (touchedClones(bookmarkPlan).length > 0) {
      note(
        `VS Code bookmarks: ${touchedClones(bookmarkPlan).join(', ')} behind the merge — they get it when \`hangar close\` closes their window, or at \`hangar ide vscode sync\``,
      );
    }
  }

  /*
   * The hangar keys' VS Code extension, when VS Code is one of this hangar's editors. Stale is a
   * real state: its version is a hash of the key table and the script, so a key added to the
   * table is a stale install until something reinstalls it. `--fix` does, through the same
   * installer `ide vscode sync` uses.
   */
  if (editors(hangar).drivers.some((driver) => driver.kind === 'vscode')) {
    const keysProblem = keysExtensionProblem(
      keysExtensionState(hangar, defaultExtensionsDir(home)),
    );
    if (keysProblem !== undefined) {
      if (opts.fix === true) {
        const failed = installKeysExtension(hangar, 'code');
        if (failed === undefined) ok('installed the hangar keys extension in VS Code');
        else problem(failed);
      } else {
        problem(keysProblem);
        note('`hangar doctor --fix` or `hangar ide vscode sync` installs it.');
      }
    }
  }

  /*
   * The mode's settings file, REPORTED and never repaired.
   *
   * There is deliberately NO `--fix`, and this is the one check where that is a security property
   * rather than a limitation. `hangar.settings.json`'s `allow`/`ask`/`deny` entries ARE the mode's
   * permission list, and a session can run `doctor_fix` unasked, so a repair that rewrote that
   * file would let a session edit its own permission list through a tool it is permitted to run.
   * `setup` does not write it either, for the same reason.
   *
   * WHAT is checked changed when the value stopped naming a machine. `statusLine.command` used to
   * be an absolute path into this hangar, so a fresh clone of a published hangar carried the
   * previous owner's home directory -- and Claude Code fails silently on it, exactly like an
   * unresolvable theme: the badge simply never appeared, and a session with no badge is one whose
   * permission rules nobody can see at a glance. Fixing it meant a hand edit that then stayed
   * modified in `git status` and conflicted on every pull, in the one file nobody should resolve
   * a conflict in carelessly.
   *
   * It is `hangar-statusline hangar`, resolved on PATH, so the file is byte-identical on every
   * machine. This row therefore does not ask "does this absolute path exist here". It asks
   * whether the command is the expected one, and whether
   * `bin/hangar-statusline` is present and executable in THIS hangar -- which is what a partial
   * checkout or a lost permission bit actually looks like. `hangar-internals/reference/modes.md`
   * has why a name on PATH is sound here and still refused for the clone hooks.
   */
  const launcher = join(hangar.root, 'bin', 'hangar-statusline');
  const executable = (path: string): boolean => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  const modeSettings = join(hangar.root, '.claude', 'modes', 'hangar.settings.json');
  const want = 'hangar-statusline hangar';
  const command = existsSync(modeSettings) ? readModeStatusLine(modeSettings) : want;
  if (command === want) {
    if (!executable(launcher)) {
      problem(
        `${tildify(launcher)} is missing or not executable, so \`${want}\` resolves to nothing`,
      );
      note('Claude Code fails SILENTLY on it: the badge never appears. `chmod +x` or restore it.');
    }
  } else {
    const path = modeSettings;
    problem(
      `${tildify(path)}: statusLine.command ${
        command === undefined ? 'is missing' : `is \`${command}\``
      }, expected \`${want}\``,
    );
    /*
     * A `sed` rather than a repair: `--fix` must never write this file (a session can run
     * `doctor_fix` and this file is what constrains it), but nothing stops us handing over the
     * exact edit. `|` as the delimiter, because the value this replaces was a path.
     *
     * Written to a temp file and moved, NOT `sed -i`. In-place editing is the one sed flag the
     * GNU and BSD versions spell incompatibly (`-i` versus `-i ''`), and this hangar's own
     * `.envrc` puts GNU sed ahead of BSD on macOS -- so the obvious `sed -i ''` form is correct
     * in a plain terminal and silently wrong inside the hangar, where it reads the script as a
     * filename. This line is going to be pasted into a shell nobody here can see.
     */
    note(`  sed 's|"command": ".*statusline.*"|"command": "${want}"|' ${path} > ${path}.tmp \\`);
    note(`    && mv ${path}.tmp ${path}`);
    note("Not repairable on purpose: that file is the hangar mode's permission list.");
  }

  /*
   * The personal skill overrides, REPORTED and never repaired.
   *
   * No `--fix`, and for a reason of scope rather than security: a repair would mean re-deriving
   * an override from a tracked original that has moved, which is an editorial judgement about
   * prose, not a reconciliation a builder can do. What `doctor` can answer is the question that
   * is otherwise unanswerable -- a personal skill shadows a project one SILENTLY, so a stale
   * override is indistinguishable from a current one until it recommends something the project
   * now refuses.
   *
   * `not-compared`, `standalone` and `pending` are not failures. A shallow clone, an unfetched
   * default branch, a skill with no counterpart and a skill adopted before its branch merged are
   * all normal, and a check that is red in normal operation is a check nobody reads. `pending` is
   * the newest of them and was learned the hard way: it read as "the link was never made".
   * `retire` IS a failure: a copy marked `retireOnMerge` whose original has landed, and it names
   * the removal that clears it.
   */
  for (const row of skillDriftRows(hangar)) {
    if (row.ok) continue;
    problem(`${row.name}: ${row.detail}`);
  }

  /*
   * The colour assignments, if they are still at the old tracked root-level path.
   *
   * Not a silent auto-migration: the file is operator INPUT that nothing regenerates, so the
   * move gets reported and, with `--fix`, done byte for byte -- never reserialised, because a
   * hand-edited `_` note or an assignment this version does not understand would be dropped on
   * the way. Reading it from either place is permanent, so an un-migrated hangar is correct,
   * just still conflicting on every pull.
   */
  const assignments = colourAssignmentsSource(hangar);
  if (assignments?.legacy === true) {
    if (opts.fix === true) {
      const moved = migrateColourAssignments(hangar);
      if (moved !== undefined) {
        ok(`moved ${tildify(moved.from)} -> ${tildify(moved.to)}`);
        note('`git rm --cached colour-assignments.json` finishes it: the old path was tracked.');
      }
    } else {
      problem(`${tildify(assignments.path)} is at the old root-level path`);
      note(
        '`hangar doctor --fix` moves it under .hangar/. Tracked there, it conflicts on every pull.',
      );
    }
  }

  /*
   * The config and its schema, checked here for the same reason every other generated
   * artifact is: `hangar.schema.json` is rendered from the zod schema, so an installed tool
   * newer than the file on disk means the editor is validating against yesterday's rules --
   * and unlike a stale theme, nothing about that is visible while you type.
   */
  const configPath = join(hangar.root, CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    problem(`no ${CONFIG_FILENAME} in ${tildify(hangar.root)}`);
    note('`hangar setup` writes one, deriving what it can from the clones that already exist.');
  } else {
    const schemaPath = join(hangar.root, jsonSchemaFileName);
    const rendered = configJsonSchemaText();
    if (!existsSync(schemaPath)) {
      problem(`${tildify(schemaPath)} is missing, so editors cannot validate the config`);
      note('`hangar config schema` writes it.');
    } else if (readFileSync(schemaPath, 'utf8') !== rendered) {
      problem(`${tildify(schemaPath)} is out of date`);
      note('`hangar config schema` regenerates it from src/config/schema.ts.');
    }
    try {
      hangarWarnings.push(
        ...reportDefaultBranch(loadConfigFile(configPath).forge.defaultBranch, all),
      );
    } catch (error) {
      problem(`${tildify(configPath)} does not validate`);
      note(error instanceof CliError ? (error.hint ?? error.message) : String(error));
    }
  }

  const nested = containingHangars(hangar.root);
  if (nested.length > 0) {
    // Nearest-wins makes this WORK, but it is never intentional: every path below the inner
    // root has two defensible answers to "which hangar am I in".
    problem(`this hangar is nested inside ${nested.map((r) => tildify(r)).join(', ')}`);
    note('Move it out, or merge the two configs. `hangar setup` refuses to create a nested one.');
  }

  /*
   * The terminal, and whether the colour hook is actually reaching a shell.
   *
   * Reported rather than repaired: which emulator is installed is a fact about the machine, and
   * the one place Hangar cannot write is the developer's shell rc. All three halves are worth a
   * row -- an emulator that cannot raise a window changes what `open` can do for a clone that is
   * already open, a tmux server running under a stale config drops settings Claude Code needs
   * with nothing to say so, and a hook nobody sources is a colour scheme that quietly does not
   * exist.
   */
  reportPlatform();
  hangarWarnings.push(...reportEnvironmentRow(hangar));
  hangarWarnings.push(...reportNodeVersion(hangar, all, opts.fix === true));
  hangarWarnings.push(...reportSecretVariables(hangar, opts.fix === true));

  const { driver, source } = terminal(hangar);
  const can = CAPABILITY_LABELS.filter(([key]) => driver.capabilities[key]).map(
    ([, label]) => label,
  );
  if (driver.kind === 'none') {
    // Not a problem, and deliberately not counted as one: `terminal.kind: none` is a mode. `open`
    // still builds every clone's session and prints the line that attaches to it.
    ok(
      `${'emulator'.padEnd(22)} ${pc.dim(`${driver.label} — sessions are built, no window opens`)}`,
    );
    note(driver.unavailableHint());
  } else {
    /*
     * The capabilities, then whether a click even leaves the emulator.
     *
     * The second half is the one nothing else would ever say: the bar's window tabs, issue key
     * and pull request are all clicks, and an emulator withholding button presses leaves every
     * one of them dead with the bindings correct and every gate green.
     */
    const report = driver.mouseReporting?.();
    const badge = report === undefined ? undefined : mouseReportingBadge(report.state);
    const mouse = badge === undefined ? '' : `; ${badge}`;
    ok(
      `${'emulator'.padEnd(22)} ${pc.dim(`${driver.label} (${source}) — ${can.join(', ')}${mouse}`)}`,
    );
    // One `note` per line: the helper indents a whole message once, so a multi-line hint passed
    // as one string would put its first line under the row and the rest at column zero.
    for (const line of report?.hint?.split('\n') ?? []) note(line);
  }
  hangarWarnings.push(...reportTmux(hangar));
  hangarWarnings.push(...reportShellHook(hangar));

  /*
   * The editors, and whether each one can actually be launched.
   *
   * Reported rather than repaired, like the terminal: which IDE is installed is a fact about the
   * machine. Worth a row because the failure is quiet in both directions -- a `code` command that
   * was never installed into PATH, and a JetBrains Toolbox that generated no shell scripts, both
   * mean `hangar open` silently opens no editor at all.
   */
  const editorChoice = editors(hangar);
  /*
   * Say when the rows below are the FALLBACK's editors rather than this hangar's.
   *
   * With a config that will not parse, `editor.kinds` resolves to the schema default -- so a
   * hangar configured `kinds: ['jetbrains']` printed a green `editor  VS Code — …` row naming
   * an editor its own config does not list, seven lines under the warning that says the config
   * does not validate, with nothing connecting the two. That is the exact case `editor/index.ts`
   * warns about ("VS Code opened at it and no hint as to why"), and `doctor` is where the hint
   * belongs: it is the command you run when something is wrong, and it was the one confirming
   * the wrong answer.
   */
  if (editorChoice.fellBack) {
    // `warn`, not `problem`: the fault itself -- a config that does not parse -- is already a
    // counted problem above, and counting it twice would put a number on the footer that no
    // amount of repair can bring down. What this adds is PLACE: the same fact, next to the rows
    // it makes untrustworthy.
    warn('the editor row(s) below are the DEFAULT, not this hangar’s — the config did not parse');
    note('`hangar config validate` says what is wrong; until it does, `hangar open` uses these.');
  }
  for (const bad of editorChoice.broken) {
    problem(`the ${bad.kind} editor driver would not build: ${bad.reason}`);
    note('`hangar open` skips it and still opens the others.');
  }
  for (const editor of editorChoice.drivers) {
    try {
      hangarWarnings.push(...reportEditor(editor, all));
    } catch (err) {
      // Same isolation as `open`: an optional editor's probe must not end the health report that
      // the DEFAULT editor's row is in.
      problem(
        `${editor.label} could not be checked: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const strays = strayPidFilesInStore(hangar);
  if (strays.length > 0) {
    problem(`PID files in ${tildify(hangar.paths.tmp)}: ${strays.join(', ')}`);
    note(
      'The store holds shared cache only; PID files are never moved into it. These were written ' +
        'by a clone whose whole tmp/ was the store, and they belong to no clone in particular.',
    );
  }
  const targets = opts.all === true || ref === undefined ? all : [requireClone(hangar, ref)];
  let problems = 0;
  /*
   * What is still wrong AFTER this run, which is not the same as what was wrong when it started.
   *
   * A check `--fix` repaired stays in `problems` -- the count is of what the run FOUND -- but it
   * must not reach the recap, whose whole job is to list what the reader still has to act on.
   * Listing a repaired artifact there would send somebody to fix a file this command just wrote.
   */
  const cloneWarnings: DoctorWarning[] = [];

  const remotesRead = new Map<string, Map<string, string>>();
  const remotesOf: RemotesOf = (path) => {
    const known = remotesRead.get(path);
    if (known !== undefined) return known;
    const read = remotes(path);
    remotesRead.set(path, read);
    return read;
  };

  for (const clone of targets) {
    heading(cloneLabel(clone));
    for (const check of checksFor(hangar, clone, all, remotesOf)) {
      if (check.ok) {
        if (check.unverified === true) note(`${check.name.padEnd(22)} ${check.detail}`);
        else ok(`${check.name.padEnd(22)} ${pc.dim(check.detail)}`);
        continue;
      }
      problems += 1;
      if (opts.fix === true && check.repair) {
        /*
         * One repair that throws must not end the fleet run.
         *
         * This was a bare call, inside two loops -- per check, per clone -- so the first repair
         * that refused took every LATER check in that clone and every later CLONE with it. The
         * symlink repair refuses by design when something unexpected is already at the path, and
         * it fired on every clone of a hangar whose secrets file did not exist yet: `--fix`
         * printed one error and stopped, with the ports, hooks, remotes and theme of three other
         * clones silently unvisited and nothing saying they had been skipped.
         *
         * A refusal is information about ONE artifact. Report it where that artifact's row would
         * have been and carry on -- `--fix` is the pass people run without reading, so the one
         * thing it must not do is quietly do less than it says.
         */
        try {
          check.repair();
          warn(`${check.name.padEnd(22)} ${check.detail}`);
          note('repaired');
        } catch (error) {
          fail(`${check.name.padEnd(22)} ${check.detail}`);
          note(
            `could not repair: ${error instanceof CliError ? (error.hint ?? error.message) : String(error)}`,
          );
          cloneWarnings.push({ clone: clone.name, text: `${check.name} — ${check.detail}` });
        }
      } else if (check.repair) {
        fail(`${check.name.padEnd(22)} ${check.detail}`);
        note('fixable with `hangar doctor --fix`');
        cloneWarnings.push({ clone: clone.name, text: `${check.name} — ${check.detail}` });
      } else {
        fail(`${check.name.padEnd(22)} ${check.detail}`);
        cloneWarnings.push({ clone: clone.name, text: `${check.name} — ${check.detail}` });
      }
    }
  }

  console.log('');
  const hangarProblems = hangarWarnings.length;
  const total = hangarProblems + problems;
  // The two halves are named separately because they are fixed in different places: a clone
  // problem is almost always derivable, and a hangar one is as often a decision (a credential to
  // paste, one line in a tracked settings file) that `--fix` will never close.
  const where =
    hangarProblems === 0
      ? `in ${String(targets.length)} clone(s)`
      : problems === 0
        ? 'above the clones'
        : `${String(hangarProblems)} above the clones, ${String(problems)} in ${String(targets.length)} clone(s)`;
  if (total === 0) note(`No problems in ${String(targets.length)} clone(s).`);
  else if (opts.fix === true) {
    note(`${String(total)} problem(s) seen (${where}); the fixable ones were repaired.`);
    note('A repaired .env.local needs `direnv allow` in that clone; a theme needs a restart.');
  } else {
    note(`${String(total)} problem(s) (${where}). Re-run with --fix to repair the derivable ones.`);
  }

  /*
   * The recap, and it goes LAST on purpose: it is the part meant to survive a scrollback that
   * ate everything above it.
   */
  const recap = doctorRecap([
    ...hangarWarnings.map((text): DoctorWarning => ({ text })),
    ...cloneWarnings,
  ]);
  if (recap.length > 0) {
    // A `heading`, because the bullets themselves go through `note` and are dim: under the
    // equally dim summary sentence they read as a footnote to the count rather than as the
    // thing to act on, which is the defect this whole block exists to fix. The bold label is
    // what makes the list findable in a hundred-row report.
    heading('still to fix');
    for (const line of recap) note(line);
  }
};
