import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join, relative } from 'node:path';

import { editors, type EditorDriver } from '../editor/index.ts';
import { CliError, run } from '../exec.ts';
import { discoverClones, knownClonesHint, requireClone, type Clone } from '../fleet.ts';
import type { Hangar } from '../hangar.ts';
import { plansCollect } from './plans.ts';
import { platform } from '../platform/index.ts';
import { allClaudeSessions, claudeSessionsIn } from '../procs.ts';
import { killPlan, scanFleet, stopServer, type ServerRecord } from './servers.ts';
import {
  claudeSocketName,
  scrubbedEnv,
  tmuxBinary,
  tmuxServer,
  tmuxSessionName,
  tmuxSocketName,
  type TmuxServer,
} from '../tmux.ts';
import { tmpMerge } from './tmp.ts';
import { confirm, note, ok, step, warn } from '../ui.ts';
import { syncVscodeBookmarks } from '../editor/vscode-bookmarks-sync.ts';

/**
 * `hangar close <clone>…` -- take a clone's working set down. The other end of `hangar open`.
 *
 * ## There is one tmux server per HANGAR, not one per clone
 *
 * Worth saying first because the obvious reading of "close the clone's tmux" is a `kill-server`,
 * and that would end every other clone's session -- every live agent in the fleet -- along with
 * it. A clone is a SESSION on this hangar's one socket, so closing it is `kill-session`, and the
 * server going away afterwards is tmux's own doing: `exit-empty` is on by default, so the server
 * exits when its last session closes. That is also what makes the next `hangar open` read a
 * freshly generated conf, with nothing here needing to arrange it.
 *
 * ## The plans are collected AFTER the kill, and that ordering is the point
 *
 * Each clone runs `plans collect` and `tmp merge` from a `SessionEnd` hook, and a killed Claude
 * Code process does not run its hooks -- so this command does that work itself, or a session's
 * plan stays in the clone it was written in and never reaches the shared archive.
 *
 * It runs after `kill-session` and never before. The root `CLAUDE.md` is explicit that session
 * end is *also the first moment a plan is safe to move, because nothing can rewrite it any more*;
 * collecting first races the very session being closed, which can still be writing.
 *
 * ## What it refuses, and what it merely warns about
 *
 * One refusal: closing the clone whose session this process is running INSIDE. That kills the
 * terminal the command was typed in, half way through the command. `--force` is the way past it,
 * because a session opened from inside another clone's window is a real case.
 *
 * Everything else is a warning inside one confirmation. A live Claude Code session is not a
 * warning at all: ending it is what the command is for.
 *
 * ## The dev servers are STOPPED, and not left to die with the session
 *
 * They used to be named as dying with it, which was an assumption rather than a fact. It holds
 * for a server started by `hangar servers start`, which types the line into a pane's own shell,
 * and it does not hold for one that was detached, re-parented by a watcher, or started outside
 * tmux altogether -- and the failure is quiet in the worst way: the port stays held by a server
 * belonging to a clone nobody has open, so the next thing pointed at that port is testing a
 * checkout that is no longer being worked in. `hangar servers list` calls that state `untracked`.
 *
 * So `close` stops them itself, through `killPlan` and nothing of its own -- the same four guards
 * `hangar servers kill` applies, which exist because a pid is a small integer the kernel reissues.
 * Two consequences of reusing that planner rather than signalling the scan: a `stray` is refused
 * unless it is asked for by pid, so closing a clone never stops the editor's own language server,
 * and a `recycled` record is never signalled at all.
 *
 * **Before the `kill-session`, deliberately.** A tracked server removes its own pid file when it
 * exits, and killing the pane out from under it takes that chance away -- leaving a file naming a
 * dead process, which is the `stale` record `servers prune` then has to clear up. Asking it to
 * stop while its pane is still there is what lets it clean up after itself.
 *
 * ## It returns once the confirmation is answered, and a detached child does the rest
 *
 * Only the question needs the terminal. What follows it is ordered and slow -- an `osascript` per
 * editor window, up to five seconds per dev server for SIGTERM to land, a `tmp merge` that can
 * queue behind other clones' `SessionEnd` hooks -- and none of it needs anybody watching. So the
 * run hands the clones it would act on to `hangar close <names> --yes --wait --background-child`,
 * detached with its output in `.hangar/logs/`, and the child says how it went three ways: the
 * log, a desktop notification and a line on every attached client of both hangar tmux servers.
 *
 * The child PLANS AGAIN rather than being handed the parent's plan, so every guard runs a second
 * time against what is there by then -- the safe direction, seconds apart. Being detached also
 * puts it in its own process group, which is what lets `--force` from inside the clone finish:
 * the `kill-session` that ends the terminal it was typed in does not end the child. `--wait` runs
 * it in the foreground, and the MCP tool fixes `--wait`, since a tool's answer is its output.
 */
export type CloseOptions = {
  all?: boolean | undefined;
  /** `--no-editor`, matching `open`: leave every editor window alone. */
  editor?: boolean | undefined;
  yes?: boolean | undefined;
  force?: boolean | undefined;
  dryRun?: boolean | undefined;
  /** Do the work in this process instead of handing it to a detached child. */
  wait?: boolean | undefined;
  /** Hidden: this process IS that child, so it reports its outcome when it ends. */
  backgroundChild?: boolean | undefined;
};

/** Everything `close` reads before it decides anything. */
export type CloseFacts = {
  readonly clone: Clone;
  readonly sessionExists: boolean;
  /** The roles that have a window in the clone's session. */
  readonly roles: readonly string[];
  /** How many Claude Code processes are running in the clone. */
  readonly claudeSessions: number;
  /** The dev servers this close will stop, already past `killPlan`'s four guards. */
  readonly servers: readonly ServerRecord[];
  /** Servers `killPlan` matched and refused, each with why -- a stray, or a recycled record. */
  readonly serversRefused: readonly string[];
  /** True when `lsof` could not be asked, so `servers` being empty means nothing. */
  readonly serversUnknown: boolean;
  /** True when THIS process is inside the clone's own session. */
  readonly fromInside: boolean;
  /** The editors that can close a window, in config order. */
  readonly closers: readonly EditorDriver[];
};

export type CloseAction =
  | { readonly kind: 'nothing-open'; readonly clone: string }
  | { readonly kind: 'refuse-from-inside'; readonly clone: string }
  | { readonly kind: 'close-editor'; readonly clone: string; readonly editor: string }
  | {
      readonly kind: 'stop-servers';
      readonly clone: string;
      readonly servers: readonly ServerRecord[];
    }
  | { readonly kind: 'kill-session'; readonly clone: string; readonly roles: readonly string[] }
  | { readonly kind: 'collect'; readonly clone: string };

/**
 * The facts turned into a list of actions, and nothing else.
 *
 * Pure, and exported, for the reason every decision in this CLI is: `-n` renders exactly this
 * list and stops, so a dry run cannot describe something different from what the real run does,
 * and every branch of it can be printed side by side in a test without a clone to close.
 */
export const closePlan = (facts: CloseFacts, opts: CloseOptions): CloseAction[] => {
  const clone = facts.clone.name;
  if (facts.fromInside && opts.force !== true) return [{ kind: 'refuse-from-inside', clone }];
  const actions: CloseAction[] = [];
  if (opts.editor !== false) {
    for (const driver of facts.closers)
      actions.push({ kind: 'close-editor', clone, editor: driver.kind });
  }
  /*
   * Before the session goes, and independent of whether there IS one: a server outlives the tab
   * that started it, so a clone with no session at all can still be holding its ports.
   */
  if (facts.servers.length > 0)
    actions.push({ kind: 'stop-servers', clone, servers: facts.servers });
  if (facts.sessionExists) {
    actions.push({ kind: 'kill-session', clone, roles: facts.roles });
    // Only when there was a session to kill: with nothing running there was no SessionEnd hook
    // skipped, so there is nothing here that the clone's own hook has not already done.
    actions.push({ kind: 'collect', clone });
  } else if (actions.length === 0) {
    actions.push({ kind: 'nothing-open', clone });
  }
  return actions;
};

/** One line per action, for the dry run and for the confirmation. */
export const describeCloseAction = (action: CloseAction): string => {
  switch (action.kind) {
    case 'nothing-open':
      return `${action.clone}: no session and no editor window — nothing to close`;
    case 'refuse-from-inside':
      return `${action.clone}: refusing — this command is running inside that clone's own session`;
    case 'close-editor':
      return `${action.clone}: close the ${action.editor} window`;
    case 'stop-servers':
      return `${action.clone}: stop ${String(action.servers.length)} dev server(s): ${action.servers
        .map((r) => `${r.name} (pid ${String(r.pid)})`)
        .join(', ')}`;
    case 'kill-session':
      return `${action.clone}: kill the tmux session (${action.roles.length} window(s): ${action.roles.join(', ')})`;
    case 'collect':
      return `${action.clone}: collect its plans and merge its tmp, which the killed session cannot`;
  }
};

/** What a confirmation has to say before anything is killed. */
export const closeWarnings = (facts: CloseFacts): string[] => {
  const out: string[] = [];
  if (facts.claudeSessions > 0)
    out.push(
      `${String(facts.claudeSessions)} live Claude Code session(s) — a tool call in flight is interrupted`,
    );
  if (facts.servers.length > 0)
    out.push(`dev server(s) that will be stopped: ${facts.servers.map((r) => r.name).join(', ')}`);
  // Named rather than silently skipped: a stray is usually the editor's own language server, and
  // the developer is the only one who can say whether stopping it is what they meant.
  for (const why of facts.serversRefused) out.push(`left running: ${why}`);
  if (facts.serversUnknown)
    out.push('`lsof` could not be run, so a running dev server would not have been noticed');
  return out;
};

const factsFor = (
  clone: Clone,
  hangarRoot: string,
  server: TmuxServer,
  drivers: readonly EditorDriver[],
): CloseFacts => {
  const sessionExists = server.hasSession(clone);
  /*
   * The same scan and the same planner `hangar servers kill` runs, with no selection flags -- so
   * everything this clone owns is considered and the four guards decide, rather than `close`
   * holding a second opinion about which process is safe to signal.
   */
  const scan = scanFleet([clone]);
  const sessions = allClaudeSessions();
  const plan = killPlan(
    scan.records,
    hangarRoot,
    new Set(sessions.map((session) => session.pid)),
    {},
  );
  return {
    clone,
    sessionExists,
    roles: sessionExists ? server.roles(clone) : [],
    claudeSessions: claudeSessionsIn(clone.path, sessions).length,
    servers: plan.kill,
    serversRefused: plan.refused.map(({ record, why }) => `${record.name} — ${why}`),
    serversUnknown: !scan.scanned,
    fromInside: server.currentSession() === tmuxSessionName(clone),
    closers: drivers.filter((d) => d.capabilities.closeWindow && d.closeWindow !== undefined),
  };
};

/** Ascending by index, each clone once. Same shape as `open`'s. */
const resolveClones = (hangar: Hangar, refs: readonly string[], opts: CloseOptions): Clone[] => {
  if (opts.all === true) return discoverClones(hangar);
  if (refs.length === 0)
    throw new CliError('close needs a clone name, or --all', knownClonesHint(hangar));
  const byIndex = new Map<number, Clone>();
  for (const ref of refs) {
    const clone = requireClone(hangar, ref);
    byIndex.set(clone.index, clone);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
};

/**
 * Ask the editor to close the clone's window, and say what came back.
 *
 * Every arm of the outcome is printed as itself. `denied` in particular: Accessibility is a
 * permission a person grants in ten seconds once they are told which box to tick, and a run that
 * flattened it to "could not close the window" would send them looking for a bug instead.
 */
const closeEditorWindow = (driver: EditorDriver, clone: Clone): boolean => {
  const close = driver.closeWindow;
  if (close === undefined) return false;
  const outcome = close(clone);
  switch (outcome.kind) {
    case 'closed':
      ok(`closed the ${driver.label} window`);
      return true;
    case 'no-window':
      note(
        `${driver.label} has no window whose title names ${clone.name} — it may predate the generated window title, which \`hangar doctor --fix\` writes`,
      );
      return true;
    case 'not-running':
      note(`${driver.label} is not running`);
      return true;
    case 'denied':
      warn(`${driver.label}'s window is still open: ${outcome.hint}`);
      return false;
    case 'unsupported':
      note(
        `closing an editor window is macOS-only, so the ${driver.label} window stays open — close it with Cmd+Shift+W, or its own equivalent`,
      );
      return false;
    case 'failed':
      warn(`could not close the ${driver.label} window: ${outcome.why}`);
      return false;
  }
};

/**
 * The argv after `bin/hangar` that a background close runs with. PURE.
 *
 * `--all` is already resolved into `names` -- the clones the parent found work in -- and `-n`
 * never gets here, since a dry run does not detach. `--yes` because the question was asked in
 * the foreground; `--wait` so the child does the work itself instead of detaching again.
 */
export const closeChildArgs = (
  root: string,
  names: readonly string[],
  opts: CloseOptions,
): string[] => [
  '--hangar',
  root,
  'close',
  ...names,
  '--yes',
  '--wait',
  '--background-child',
  ...(opts.editor === false ? ['--no-editor'] : []),
  ...(opts.force === true ? ['--force'] : []),
];

/** What a background close says when it ends, as a notification and a tmux line. PURE. */
export const closeOutcome = (
  names: readonly string[],
  problems: readonly string[],
  log: string | undefined,
): { readonly title: string; readonly body: string } => {
  const title = `hangar close ${names.join(', ')}`;
  if (problems.length === 0) return { title, body: `${names.join(', ')} closed` };
  const counted = `${String(problems.length)} problem${problems.length === 1 ? '' : 's'}`;
  const first = problems[0] ?? '';
  const more = problems.length > 1 ? ` (+${String(problems.length - 1)} more)` : '';
  return {
    title,
    body: `closed with ${counted}: ${first}${more}${log === undefined ? '' : ` — ${log}`}`,
  };
};

/** Every clone's facts and actions, decided before anything is printed or killed. */
export type ClonePlans = readonly { readonly facts: CloseFacts; readonly actions: CloseAction[] }[];

/**
 * Read and decide, touching nothing -- split from the execution so `hangar down` can put every
 * clone's warnings into ONE confirmation alongside its own, instead of asking twice.
 */
export const planCloses = (
  hangar: Hangar,
  refs: readonly string[],
  opts: CloseOptions,
): ClonePlans => {
  const clones = resolveClones(hangar, refs, opts);
  const server = tmuxServer(hangar);
  const drivers = opts.editor === false ? [] : editors(hangar).drivers;
  return clones.map((clone) => {
    const facts = factsFor(clone, hangar.root, server, drivers);
    return { facts, actions: closePlan(facts, opts) };
  });
};

export const reportCloses = (plans: ClonePlans): void => {
  for (const { facts, actions } of plans) {
    step(`close ${facts.clone.name}`);
    for (const action of actions) note(describeCloseAction(action));
    for (const line of closeWarnings(facts)) warn(line);
  }
};

/** The clones a run would actually take something down in -- what a confirmation names. */
export const clonesBeingKilled = (plans: ClonePlans): ClonePlans =>
  plans.filter(({ actions }) =>
    actions.some((a) => a.kind === 'kill-session' || a.kind === 'stop-servers'),
  );

export const closeClones = (hangar: Hangar, refs: readonly string[], opts: CloseOptions): void => {
  const plans = planCloses(hangar, refs, opts);
  reportCloses(plans);

  if (opts.dryRun === true) {
    syncVscodeBookmarks(hangar, { dryRun: true, write: editorClosingClones(plans) });
    note('(dry run — nothing was closed)');
    return;
  }

  /*
   * `stop-servers` counts as killing, and it has to: a clone whose tab was closed days ago has no
   * session to kill and can still be holding its ports, so without this a `close` that signals
   * somebody's dev server would ask nothing at all.
   */
  const killing = clonesBeingKilled(plans);
  const warned = killing.some(({ facts }) => closeWarnings(facts).length > 0);
  if (killing.length > 0 && warned && opts.yes !== true) {
    if (!confirm(`Close ${killing.map(({ facts }) => facts.clone.name).join(', ')}?`)) {
      note('nothing was closed');
      return;
    }
  }

  const working = plans.filter(({ actions }) => actions.some(isWork));
  if (opts.wait !== true && working.length > 0) {
    const names = working.map(({ facts }) => facts.clone.name);
    const log = startBackgroundClose(hangar, names, opts);
    // The plans with nothing to do only print their one line; that needs no child.
    executeCloses(
      hangar,
      plans.filter((plan) => !working.includes(plan)),
    );
    ok(`closing ${names.join(', ')} in the background — ${relative(process.cwd(), log) || log}`);
    return;
  }

  if (opts.backgroundChild !== true) {
    // After the windows are gone: only a clone whose editor window this run saw close is written.
    syncVscodeBookmarks(hangar, { write: executeCloses(hangar, plans).windowsGone });
    return;
  }
  /*
   * The child reports whatever happens, a throw included: nobody is watching its terminal, so an
   * exception that skipped the report would leave only a stack trace in a log nobody opens.
   */
  const problems: string[] = [];
  try {
    const result = executeCloses(hangar, plans);
    problems.push(...result.problems);
    syncVscodeBookmarks(hangar, { write: result.windowsGone });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    problems.push(message.split('\n')[0] ?? message);
    console.error(error);
    process.exitCode = 1;
  } finally {
    tellOutcome(
      hangar,
      closeOutcome(
        plans.map(({ facts }) => facts.clone.name),
        problems,
        process.env['HANGAR_CLOSE_LOG'],
      ),
    );
  }
};

/** An action that does something, as opposed to one that only says why nothing happens. */
const isWork = (action: CloseAction): boolean =>
  action.kind !== 'nothing-open' && action.kind !== 'refuse-from-inside';

/** Start the detached child and return its log's path. */
const startBackgroundClose = (
  hangar: Hangar,
  names: readonly string[],
  opts: CloseOptions,
): string => {
  const dir = join(hangar.root, '.hangar', 'logs');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(':', '').slice(0, 15);
  const log = join(dir, `close-${stamp}-${names.join('-')}.log`);
  const fd = openSync(log, 'a');
  try {
    // TMUX_PANE dropped as `key.ts`'s `childEnv` drops it: the child belongs to no pane.
    const { TMUX_PANE: _pane, ...env } = process.env;
    const child = spawn(hangar.paths.bin, closeChildArgs(hangar.root, names, opts), {
      cwd: hangar.root,
      env: { ...env, HANGAR_CLOSE_LOG: log },
      detached: true,
      stdio: ['ignore', fd, fd],
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
  return log;
};

/**
 * The end of a background close, said where the developer is looking: a desktop notification,
 * and a status-line message on every client attached to either hangar tmux server -- the clones'
 * and `hangar up`'s. Each is best effort; the log already holds every line.
 */
const tellOutcome = (
  hangar: Hangar,
  outcome: { readonly title: string; readonly body: string },
): void => {
  console.log(outcome.body);
  platform().notify(outcome.title, outcome.body);
  const env = scrubbedEnv(process.env);
  for (const socket of [tmuxSocketName(hangar.id), claudeSocketName(hangar.id)]) {
    const listed = run(tmuxBinary(), ['-L', socket, 'list-clients', '-F', '#{client_name}'], {
      env,
    });
    if (!listed.ok) continue;
    for (const client of listed.stdout.split('\n').filter((line) => line.trim() !== ''))
      run(tmuxBinary(), ['-L', socket, 'display-message', '-c', client.trim(), outcome.body], {
        env,
      });
  }
};

/** What `executeCloses` did: the clones whose editor window went, and what did not go to plan. */
export type CloseResult = {
  readonly windowsGone: ReadonlySet<string>;
  readonly problems: readonly string[];
};

/** Carry out decided plans. Asks nothing: the caller has already confirmed, or had no need to. */
export const executeCloses = (hangar: Hangar, plans: ClonePlans): CloseResult => {
  const server = tmuxServer(hangar);
  let killed = 0;
  const windowsGone = new Set<string>();
  const problems: string[] = [];
  for (const { facts, actions } of plans) {
    let gone = actions.some((a) => a.kind === 'close-editor');
    for (const action of actions) {
      switch (action.kind) {
        case 'refuse-from-inside':
          warn(
            `${facts.clone.name} is the clone this session is running in — closing it would kill this terminal. \`--force\` if that is what you want.`,
          );
          problems.push(`${facts.clone.name}: refused, it is this session's own clone`);
          break;
        case 'nothing-open':
          note(`${facts.clone.name} was not open`);
          break;
        case 'close-editor': {
          const driver = facts.closers.find((d) => d.kind === action.editor);
          const closed = driver !== undefined && closeEditorWindow(driver, facts.clone);
          if (!closed) problems.push(`${facts.clone.name}: its ${action.editor} window is open`);
          gone = closed && gone;
          break;
        }
        case 'stop-servers':
          /*
           * SIGTERM and no escalation. `hangar servers kill --force` is where SIGKILL is asked
           * for on purpose, and a server that declines to stop is worth a line rather than a
           * harder signal from a command whose subject is the window, not the process.
           */
          for (const record of action.servers) {
            if (stopServer(record, 'SIGTERM'))
              ok(`${facts.clone.name}: stopped ${record.name} (pid ${String(record.pid)})`);
            else {
              warn(
                `${facts.clone.name}: ${record.name} (pid ${String(record.pid)}) is still running — \`hangar servers kill ${facts.clone.name} --force\``,
              );
              problems.push(`${facts.clone.name}: ${record.name} is still running`);
            }
          }
          break;
        case 'kill-session':
          if (server.killSession(facts.clone)) {
            ok(`killed ${facts.clone.name}'s tmux session`);
            killed += 1;
          } else {
            warn(`could not kill ${facts.clone.name}'s tmux session`);
            problems.push(`${facts.clone.name}: its tmux session is still there`);
          }
          break;
        case 'collect':
          break;
      }
    }
    if (gone) windowsGone.add(facts.clone.name);
  }

  /*
   * Once, after every session is down, rather than once per clone: both of these scan the whole
   * fleet, so calling them per clone would do the same walk N times for one extra plan each.
   */
  if (plans.some(({ actions }) => actions.some((a) => a.kind === 'collect'))) {
    plansCollect(hangar, { quiet: true });
    tmpMerge(hangar, { quiet: true });
  }

  if (killed > 0 && !server.running())
    note(
      'the tmux server exited with its last session — the next `hangar open` reads a fresh conf',
    );
  return { windowsGone, problems };
};

/**
 * The clones a run will close an editor window in -- what a dry run previews writing bookmarks
 * into, since it cannot know whether the close would succeed.
 */
export const editorClosingClones = (plans: ClonePlans): ReadonlySet<string> =>
  new Set(
    plans
      .filter(({ actions }) => actions.some((a) => a.kind === 'close-editor'))
      .map(({ facts }) => facts.clone.name),
  );
