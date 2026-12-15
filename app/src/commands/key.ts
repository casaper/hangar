import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { openPullRequests, repoRef } from '../bitbucket.ts';
import {
  agentResponsesOf,
  responseLabel,
  responseMarkdown,
  type AgentResponse,
} from '../agent-responses.ts';
import { requireDefaultBranch } from '../config/default-branch.ts';
import { landOnBranch } from './checkout-default.ts';
import { prTarget } from './pr-target.ts';
import { activePlanOf, newestTranscriptFiles } from '../claude-sessions.ts';
import { claudeBinary, runHeadlessClaude } from '../claude-headless.ts';
import { discoverClones, requireClone, type Clone } from '../fleet.ts';
import { CliError, run, sleepSync } from '../exec.ts';
import { pick, pickMany } from '../fuzzy.ts';
import { platform } from '../platform/index.ts';
import { roleUrl, type ClonePort } from '../ports.ts';
import { listenersOn } from '../procs.ts';
import { changedFiles, currentBranch, fetchArgs, git, gitTry, remotes } from '../git.ts';
import type { Hangar } from '../hangar.ts';
import { inferTicket, ticketKeyOf } from '../jira.ts';
import {
  DEFAULT_BACKGROUND_TOOLS,
  type IdeSelection,
  KEY_TABLE,
  keyHelpLines,
  PALETTE_ONLY,
  type PaletteEntry,
  paletteNeeds,
  paletteRows,
  promptFor,
} from '../keys.ts';
import { defaultExtensionsDir, keysExtensionState } from '../editor/keys-extension.ts';
import { argsFromTyped, askRowArgs } from '../palette-args.ts';
import { moveTicket } from '../jira-transition.ts';
import { confirm, note, ok, warn } from '../ui.ts';
import { home, tildify } from '../user-paths.ts';
import { ALL_ROW, isServerRow, runnerAction, runnerRole, type RunnerEntry } from '../runner.ts';
import {
  scrubbedEnv,
  tmuxArgv,
  tmuxBinary,
  tmuxServer,
  tmuxTarget,
  type TmuxServer,
} from '../tmux.ts';
import { rolePanes, runServerVerb, scanFleet, startRoleServer, stopRoleServer } from './servers.ts';
import { editorsToOpen, openEditors } from './open.ts';
import {
  describeDescriptionState,
  prCreate,
  prUpdate,
  tipCommitMs,
  type MissingOrStale,
} from './pr.ts';
import {
  descriptionsIn,
  descriptionState,
  pickDescription,
  type DescriptionState,
} from '../pr-description.ts';

/**
 * `hangar key <action> <clone>` -- what a hangar key in a clone's tmux session runs.
 *
 * HIDDEN, and nothing about it is promised to an operator: it is the far end of `KEY_TABLE`
 * (`src/keys.ts`), and a key is how it is meant to be reached. Running one by hand does the same
 * thing and prints the same line.
 *
 * **Every action reports by itself, on the bar of the clone it acted on**, as well as on stdout.
 * A key bound with `if-shell` can only choose between two fixed lines, and an action's answer --
 * which remote failed, what git said -- is neither. So an action that could run exits 0 whatever
 * it found, having said what that was; only one that could not run at all reaches the binding's
 * failure line.
 */

/**
 * One line on the clone's bar, and the same line on stdout.
 *
 * `display-message -t` on the clone's session reaches every client attached to it, which is the
 * developer who pressed the key. A clone with no session, or no server, gets stdout only: the
 * command was run by hand.
 */
export const say = (hangar: Hangar, clone: Clone, line: string): void => {
  console.log(line);
  run(tmuxBinary(), tmuxArgv(hangar, ['display-message', '-t', tmuxTarget(clone), line]), {
    env: scrubbedEnv(process.env),
  });
};

/** The first line of git's complaint, which is the one that names what went wrong. Pure. */
const firstLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? 'no output';

/**
 * The remotes a fetch press fetches, in order. PURE.
 *
 * `--all` names each sibling clone as well as origin, explicitly: a sibling remote carries
 * `skipFetchAll` (`SIBLING_REMOTE_CONFIG`), so git's own `--all` would mean origin alone.
 */
export const fetchKeyRemotes = (
  all: boolean,
  siblingRemotes: readonly string[],
): [string, ...string[]] => (all ? ['origin', ...siblingRemotes] : ['origin']);

/**
 * What a fetch press reports. PURE.
 *
 * With siblings, the failure that matters is usually one of them, and git's first line says which.
 */
export const fetchReport = (
  clone: string,
  siblings: number,
  result: { readonly ok: boolean; readonly stderr: string },
): string => {
  const what = siblings === 0 ? 'origin' : `origin and ${String(siblings)} sibling(s)`;
  return result.ok
    ? `${clone}: fetched ${what}`
    : `${clone}: fetch from ${what} failed -- ${firstLine(result.stderr)}`;
};

export const keyFetch = (
  hangar: Hangar,
  ref: string,
  opts: { all?: boolean | undefined },
): void => {
  const clone = requireClone(hangar, ref);
  // Only the siblings this clone has as a remote: a missing one is `doctor`'s row, not a reason
  // for the whole press to fail.
  const wired = remotes(clone.path);
  const siblings =
    opts.all === true
      ? discoverClones(hangar)
          .map((other) => other.name)
          .filter((name) => name !== clone.name && wired.has(name))
      : [];
  const result = git(clone.path, fetchArgs(fetchKeyRemotes(opts.all === true, siblings)));
  say(hangar, clone, fetchReport(clone.name, siblings.length, result));
};

/**
 * What a gate press reports: the gate's own first line, or its refusal. PURE.
 *
 * The gate prints what it did on stdout and why it refused on stderr; either way its FIRST line is
 * the sentence, and the rest is detail a bar has no room for.
 */
export const gateReport = (
  clone: string,
  result: { readonly ok: boolean; readonly stdout: string; readonly stderr: string },
): string => `${clone}: ${firstLine(result.ok ? result.stdout : result.stderr || result.stdout)}`;

/** Whether `hangar-commit-gate status` says the gate is locking THIS branch right now. PURE. */
export const gateIsActive = (statusOutput: string): boolean =>
  /^Commit gate: ACTIVE on /m.test(statusOutput);

/**
 * Release the clone's gate when it is active, for a palette entry that commits on the user's
 * behalf (`releaseGate`). The press is the user's own, which is what the gate asks for; an agent
 * running `key palette --entry` is refused by the same guard as `key gate`. Returns what it said.
 */
const releaseGateIfActive = (hangar: Hangar, clone: Clone): string | undefined => {
  const gate = join(hangar.root, 'bin', 'hangar-commit-gate');
  const status = run(gate, ['status'], { cwd: clone.path, env: childEnv() });
  if (!status.ok || !gateIsActive(status.stdout)) return undefined;
  const released = run(gate, ['unlock'], { cwd: clone.path, env: childEnv() });
  return gateReport(clone.name, released);
};

/**
 * `C-b C-g`: `hangar-commit-gate toggle`, run IN the clone -- the gate finds its repository from
 * its working directory, and a key runs in whichever directory the pane is in.
 *
 * The script and not a reimplementation: the gate's state file has three readers already (the
 * hook, the bar, `status`), and only the script writes it. `toggle` is guarded by the gate's own
 * hook under this command's name too, so an agent cannot release its gate through the key.
 */
export const keyGate = (hangar: Hangar, ref: string): void => {
  const clone = requireClone(hangar, ref);
  const result = run(join(hangar.root, 'bin', 'hangar-commit-gate'), ['toggle'], {
    cwd: clone.path,
  });
  say(hangar, clone, gateReport(clone.name, result));
};

/**
 * The help table, in the popup `C-b C-k` opens, until a key is pressed.
 *
 * The clone is accepted and unused, so every key in the table runs the same way. A popup closes
 * the moment its command exits, hence the wait.
 */
export const keyHelp = (): void => {
  console.log(keyHelpLines(KEY_TABLE).join('\n'));
  waitForKey();
};

/** Wait for one key, on a terminal only: a pipe has nobody to press anything. */
export const waitForKey = (): void => {
  if (!process.stdin.isTTY) return;
  console.log('\n(any key closes this)');
  process.stdin.setRawMode(true);
  try {
    // A raw stdin can be non-blocking, and then a read with nothing typed yet is EAGAIN rather
    // than a wait.
    for (;;) {
      try {
        readSync(0, Buffer.alloc(8));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      }
    }
  } finally {
    process.stdin.setRawMode(false);
  }
};

/**
 * Run a popup key's action, and keep its failure on screen until a key is pressed.
 *
 * **The popup is `display-popup -E`, so it closes whenever the command exits**, and this is what
 * keeps an error readable instead. `-EE` did that job by leaving a failed popup open for tmux to
 * dismiss on Escape or C-c -- and in a clone's session on 3.8 neither key dismissed it (seen, not
 * yet explained), so a palette whose process was killed left the developer in an empty box with
 * no way out but `display-popup -C` from another terminal. Our own wait reads the raw tty, so any key closes it; and a killed process
 * now closes its popup instead of stranding it.
 *
 * Off a terminal -- the VS Code extension, a pipe -- the error goes to the usual reporter.
 */
export const holdOnFailure = async (action: () => void | Promise<void>): Promise<void> => {
  try {
    await action();
  } catch (error) {
    if (!process.stdin.isTTY) throw error;
    if (error instanceof CliError) {
      console.error(`error: ${error.message}`);
      if (error.hint !== undefined) console.error(`       ${error.hint}`);
    } else {
      console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
    waitForKey();
    process.exitCode = 1;
  }
};

/** The env every palette child gets: the tmux pane under the popup is not the child's own. */
const childEnv = (): NodeJS.ProcessEnv => {
  // A popup may carry the pane it was opened over as TMUX_PANE, and `reload` skips the pane it
  // thinks it runs in -- which would be the very Claude Code the reload was asked to restart.
  const { TMUX_PANE: _pane, ...rest } = process.env;
  return rest;
};

export type KeyPaletteOptions = {
  /** Run this row or entry by name, and ask nothing -- the VS Code extension's way in. */
  readonly entry?: string | undefined;
  /** VS Code's selection as `IdeSelection` JSON, which the extension knows and tmux must ask. */
  readonly selection?: string | undefined;
  /** Print the names `--entry` takes, as JSON. */
  readonly list?: boolean | undefined;
  /** With --entry on a row that takes text: the text, typed in VS Code's input box. */
  readonly typed?: string | undefined;
  /** With --entry on a row that suggests text: print the suggestion and run nothing. */
  readonly suggest?: boolean | undefined;
};

/**
 * `C-b P`: every key, every `PALETTE_ONLY` command and every `keys.palette` entry in one fzf list,
 * and the chosen row run.
 *
 * **A command row runs as `bin/hangar <argv> [clone]`, never through a map to the `key*`
 * functions** -- a map would be a second table beside `KEY_TABLE`, and a row missing from it would
 * show here and do nothing. The child inherits the popup's tty, so a picker row opens its own fzf
 * in place, and it runs in the clone, so `pr` finds the clone it is for.
 *
 * **A failed row waits for a key before the palette exits**, because the popup (`-E`) closes the
 * moment it does. A `key` row holds its own failure through `holdOnFailure`, so it is not held
 * twice; anything else is held here.
 *
 * Cmd+P cannot reach tmux -- a macOS terminal keeps Command for itself -- so the header names
 * the iTerm2 key mapping that turns it into this key.
 */
export const keyPalette = (hangar: Hangar, ref: string, opts: KeyPaletteOptions = {}): void => {
  const clone = requireClone(hangar, ref);
  const entries = hangar.config.keys.palette;
  const rows = paletteRows(KEY_TABLE, PALETTE_ONLY, entries, hangar.config.keys.paletteOrder);
  if (opts.list === true) {
    console.log(
      JSON.stringify([...PALETTE_ONLY.map((c) => c.name), ...entries.map((e) => e.name)]),
    );
    return;
  }
  // Asked ONCE, outside `find`: a pick inside its predicate opens fzf again for every row compared.
  const chosen =
    opts.entry === undefined
      ? pick(
          rows.map((r) => r.label),
          {
            prompt: `${clone.name} > `,
            header: 'Enter runs it · Esc cancels · Cmd+P: map it in iTerm2 to send hex 0x02 0x50',
          },
        )
      : undefined;
  const row =
    opts.entry === undefined
      ? rows.find((r) => r.label === chosen)
      : rows.find((r) =>
          r.kind === 'entry' ? r.entry.name === opts.entry : r.name === opts.entry,
        );
  if (row === undefined) {
    if (opts.entry !== undefined) throw new CliError(`no palette entry "${opts.entry}"`);
    return;
  }
  if (row.kind === 'entry') {
    runPaletteEntry(hangar, clone, row.entry, opts.selection);
    return;
  }
  const binary =
    row.tool === undefined ? hangar.paths.bin : join(dirname(hangar.paths.bin), row.tool);
  let argv = row.argv;
  if (opts.suggest === true) {
    if (row.takes?.suggest === undefined)
      throw new CliError(`${row.name ?? 'row'} suggests nothing`);
    const offered = run(binary, [...row.takes.suggest], { cwd: clone.path, env: childEnv() });
    if (!offered.ok) throw new CliError(`${row.name ?? 'row'}: ${offered.stderr.trim()}`);
    console.log(offered.stdout.trim());
    return;
  }
  if (row.takes !== undefined) {
    // A row's own default answer, asked of the tool that will use it, in the clone's root.
    let suggestion: string | undefined;
    if (row.takes.suggest !== undefined && opts.typed === undefined) {
      const offered = run(binary, [...row.takes.suggest], { cwd: clone.path, env: childEnv() });
      if (!offered.ok) throw new CliError(`${row.name ?? 'row'}: ${offered.stderr.trim()}`);
      suggestion = offered.stdout.trim();
    }
    // VS Code typed it in its own input box, which is the prompt and the confirmation both.
    const typed =
      opts.typed === undefined
        ? askRowArgs(row.name ?? 'hangar', row.takes, suggestion)
        : argsFromTyped(row.takes, opts.typed, row.takes.suggest !== undefined);
    if (typed === undefined) return;
    argv = [...argv, ...typed];
    if (opts.typed === undefined && typed.length > 0 && !row.takes.asks && !confirm('Run it?')) {
      return;
    }
  }
  const result = run(
    binary,
    // `--hangar` for the binding's reason (`boundHangar`): the popup runs in the pane's directory.
    [
      ...(row.tool === undefined ? ['--hangar', hangar.root] : []),
      ...argv,
      ...(row.clone ? [clone.name] : []),
    ],
    { inherit: true, cwd: clone.path, env: childEnv() },
  );
  const line = result.ok ? row.ok : row.fail;
  if (line !== undefined) console.log(line.replaceAll('#{@hangar_clone}', clone.name));
  if (!result.ok) {
    // A `key` action holds its own failure (`holdOnFailure`); anything else exits at once.
    if (row.argv[0] !== 'key') waitForKey();
    process.exitCode = result.code > 0 ? result.code : 1;
    return;
  }
  if (row.waits) waitForKey();
};

/**
 * Ask the clone's VS Code window what is selected, through the mailbox `openPicked` writes to.
 *
 * The extension answers with `answer-<id>.json`; nothing else can tell the tmux side what VS Code
 * has selected. No window, or no answer within two seconds, is "not connected" -- the same answer,
 * because either way there is no selection to act on.
 */
const askIdeSelection = (clone: Clone): IdeSelection | undefined => {
  if (!ideWindowOpen(clone)) return undefined;
  const id = `${String(process.pid)}-${String(Date.now())}`;
  postIdeMessage(clone, { kind: 'selection', id, at: Date.now() });
  const answer = join(clone.path, 'tmp', IDE_MAILBOX, `answer-${id}.json`);
  for (let waited = 0; waited < 2000; waited += 50) {
    sleepSync(50);
    try {
      const parsed = JSON.parse(readFileSync(answer, 'utf8')) as {
        editor?: unknown;
        explorer?: unknown;
      };
      rmSync(answer, { force: true });
      return {
        editor: typeof parsed.editor === 'string' ? parsed.editor : undefined,
        explorer: Array.isArray(parsed.explorer)
          ? parsed.explorer.filter((p): p is string => typeof p === 'string')
          : [],
      };
    } catch {
      // not written yet, or half-written: the extension renames it into place
    }
  }
  return undefined;
};

/** Where a background entry's run writes, per clone: a dotfile, which `tmp merge` never shares. */
export const BACKGROUND_LOGS = '.hangar-bg';

/**
 * Start the detached `key reply-watch` that opens the reply a just-pasted session entry produces.
 * Detached with stdin ignored, like a background entry, so closing the popup or the VS Code window
 * does not end it.
 */
const startReplyWatch = (hangar: Hangar, clone: Clone, name: string, sinceMs: number): void => {
  const dir = join(clone.path, 'tmp', BACKGROUND_LOGS);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date(sinceMs).toISOString().replaceAll(':', '').slice(0, 15);
  const fd = openSync(join(dir, `${stamp}-${name}-reply.log`), 'a');
  try {
    const child = spawn(
      hangar.paths.bin,
      ['--hangar', hangar.root, 'key', 'reply-watch', clone.name, String(sinceMs)],
      { cwd: clone.path, env: childEnv(), detached: true, stdio: ['ignore', fd, fd] },
    );
    child.unref();
  } finally {
    closeSync(fd);
  }
};

/** Run one `keys.palette` entry: into the live Claude Code, or as a detached headless run. */
const runPaletteEntry = (
  hangar: Hangar,
  clone: Clone,
  entry: PaletteEntry,
  selectionJson: string | undefined,
): void => {
  if (entry.run === 'server') {
    const said = runServerVerb(hangar, clone, entry.role, entry.action);
    say(hangar, clone, said.line);
    if (said.failed) process.exitCode = 1;
    return;
  }
  if (entry.run === 'runner') {
    const row = hangar.config.runner.find((r) => r.name === entry.row);
    if (row === undefined) throw new CliError(`${clone.name}: no runner row "${entry.row}"`);
    runEntry(hangar, clone, row, []);
    return;
  }
  let selection: IdeSelection = { explorer: [] };
  if (paletteNeeds(entry.prompt) !== 'nothing') {
    const given =
      selectionJson === undefined ? askIdeSelection(clone) : parseSelection(selectionJson);
    if (given === undefined) {
      throw new CliError(`${clone.name}: VS Code is not open on this clone, or did not answer`);
    }
    selection = given;
  }
  const prompt = promptFor(entry.prompt, selection);
  if ('refuse' in prompt) throw new CliError(`${clone.name}: ${prompt.refuse}`);
  if (entry.run === 'session') {
    if (entry.releaseGate === true) {
      const said = releaseGateIfActive(hangar, clone);
      if (said !== undefined) say(hangar, clone, said);
    }
    const pastedAt = Date.now();
    keyPaste(hangar, clone.name, prompt.text, { submit: true, raw: true });
    if (entry.openReply === true) startReplyWatch(hangar, clone, entry.name, pastedAt);
    return;
  }
  const dir = join(clone.path, 'tmp', BACKGROUND_LOGS);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(':', '').slice(0, 15);
  const log = join(dir, `${stamp}-${entry.name}.log`);
  const fd = openSync(log, 'a');
  try {
    // Detached with stdin ignored, so closing the popup -- or the VS Code window -- does not end
    // the run, and its own bar line says when it has.
    const child = spawn(
      hangar.paths.bin,
      ['--hangar', hangar.root, 'key', 'bg', clone.name, entry.name, prompt.text],
      { cwd: clone.path, env: childEnv(), detached: true, stdio: ['ignore', fd, fd] },
    );
    child.unref();
  } finally {
    closeSync(fd);
  }
  say(
    hangar,
    clone,
    `${clone.name}: ${entry.name} started -- tmp/${BACKGROUND_LOGS}/${basename(log)}`,
  );
};

const parseSelection = (json: string): IdeSelection => {
  const parsed = JSON.parse(json) as { editor?: unknown; explorer?: unknown };
  return {
    editor: typeof parsed.editor === 'string' ? parsed.editor : undefined,
    explorer: Array.isArray(parsed.explorer)
      ? parsed.explorer.filter((p): p is string => typeof p === 'string')
      : [],
  };
};

/**
 * `hangar key bg <clone> <entry> <prompt>`: a `background` entry's headless run, which the palette
 * starts detached with its output in `tmp/.hangar-bg/`. Ends by saying so on the clone's bar.
 *
 * `claude` is resolved to a path rather than left to PATH: this runs under the tmux SERVER's
 * environment, which may lack direnv's PATH -- `boundHangar`'s reason, met for the first time
 * here, since `sync` and `pr` only ever start a headless run from a shell.
 */
export const keyBg = async (
  hangar: Hangar,
  ref: string,
  name: string,
  prompt: string,
): Promise<void> => {
  const clone = requireClone(hangar, ref);
  const entry = hangar.config.keys.palette.find((e) => e.name === name);
  if (entry?.run !== 'background') throw new CliError(`no background palette entry "${name}"`);
  const binary = claudeBinary();
  if (binary === undefined) {
    say(
      hangar,
      clone,
      `${clone.name}: ${name} failed -- claude is not installed where hangar looks`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`${new Date().toISOString()} ${name}: ${prompt}`);
  const outcome = await runHeadlessClaude({
    binary,
    repo: clone.path,
    prompt,
    allowedTools: entry.allowedTools ?? DEFAULT_BACKGROUND_TOOLS,
    permissionMode: 'acceptEdits',
    timeoutMs: (entry.timeoutMinutes ?? 15) * 60 * 1000,
  });
  if (outcome.finalText !== '') console.log(outcome.finalText);
  if (outcome.ok) say(hangar, clone, `${clone.name}: ${name} finished`);
  else {
    say(hangar, clone, `${clone.name}: ${name} failed -- ${outcome.reason ?? 'see its log'}`);
    process.exitCode = 1;
  }
};

/**
 * What `update-pr` does about the branch's description before it touches the pull request. PURE.
 *
 * `pr create` and `pr update` already have a missing or stale description written -- by a
 * headless run, which they refuse while the clone has a live Claude Code session, because two
 * agents in one tree is this fleet's worst failure. From the palette there nearly always IS one,
 * and it is the better author anyway: it has the conversation that produced the branch. So when
 * a `forge.prDescriptionPrompt` exists and the session is in the clone's tmux window, the prompt
 * goes to that session and `update-pr` waits for the description to turn fresh. Anything else
 * proceeds, and the two commands' own path decides (use it, write it headless, or refuse).
 */
export type DescriptionPlan =
  | { readonly do: 'proceed' }
  | { readonly do: 'paste-and-wait'; readonly prompt: string; readonly state: MissingOrStale };

export const descriptionPlan = (
  state: DescriptionState,
  opts: { readonly prompt: string | undefined; readonly sessionInTmux: boolean },
): DescriptionPlan =>
  state.kind === 'fresh' || opts.prompt === undefined || !opts.sessionInTmux
    ? { do: 'proceed' }
    : { do: 'paste-and-wait', prompt: opts.prompt, state };

/** How long `update-pr` waits for the live session's description before giving up. */
export const DESCRIPTION_WAIT_MS = 30 * 60_000;

/** The pane of the clone's tmux session that runs Claude Code, as `keyPaste` finds it. */
const claudePaneOf = (hangar: Hangar, clone: Clone): string | undefined => {
  const server = tmuxServer(hangar);
  return server.hasSession(clone)
    ? server.panes(clone).find((p) => p.command === 'claude')?.id
    : undefined;
};

/** The branch's description state, read where `pr create` reads it: the clone's own `tmp/`. */
const branchDescriptionState = (clone: Clone, branch: string): DescriptionState => {
  const key = ticketKeyOf(inferTicket(clone, branch));
  const found = pickDescription(descriptionsIn(join(clone.path, 'tmp'), key));
  return descriptionState(found, tipCommitMs(clone));
};

/** Start the detached `key pr --wait-description` that does the waiting and then the rest. */
const startDescriptionWait = (hangar: Hangar, clone: Clone, ready: boolean): string => {
  const dir = join(clone.path, 'tmp', BACKGROUND_LOGS);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(':', '').slice(0, 15);
  const log = join(dir, `${stamp}-${ready ? 'update-pr-ready' : 'update-pr'}.log`);
  const fd = openSync(log, 'a');
  try {
    const child = spawn(
      hangar.paths.bin,
      [
        '--hangar',
        hangar.root,
        'key',
        'pr',
        clone.name,
        '--wait-description',
        ...(ready ? ['--ready'] : []),
      ],
      { cwd: clone.path, env: childEnv(), detached: true, stdio: ['ignore', fd, fd] },
    );
    child.unref();
  } finally {
    closeSync(fd);
  }
  return log;
};

/**
 * `update-pr`: `pr update` when the branch has an open pull request, `pr create` when it has none,
 * each with `-y`. With `ready` (`update-pr-ready`) that runs first, then a second `pr update` marks
 * it ready, adds the reviewers and moves the ticket. Every refusal is the two commands' own, and lands in the popup.
 *
 * The lookup is the one `pr create` makes, and a failed one is an abort: "could not ask" is not
 * "there is none", and creating on it is how a timeout becomes a duplicate pull request.
 */
export const keyPr = async (
  hangar: Hangar,
  ref: string,
  opts: {
    readonly dryRun?: boolean | undefined;
    readonly ready?: boolean | undefined;
    /** The detached half: paste the description prompt, wait for it, then do the rest. */
    readonly waitDescription?: boolean | undefined;
  } = {},
): Promise<void> => {
  const clone = requireClone(hangar, ref);
  const branch = currentBranch(clone.path);
  const what = opts.ready === true ? 'update-pr-ready' : 'update-pr';
  const plan = descriptionPlan(branchDescriptionState(clone, branch), {
    prompt: hangar.config.forge.prDescriptionPrompt,
    sessionInTmux: claudePaneOf(hangar, clone) !== undefined,
  });
  if (plan.do === 'paste-and-wait' && opts.waitDescription !== true) {
    const lookedIn = tildify(join(clone.path, 'tmp'));
    note(`${clone.name}: ${describeDescriptionState(plan.state, lookedIn).line}`);
    if (opts.dryRun === true) {
      note(
        `would paste ${plan.prompt} into ${clone.name}'s Claude Code, wait for the description, then ${what}`,
      );
      note('(dry run — nothing was pasted and nothing was changed)');
      return;
    }
    const log = startDescriptionWait(hangar, clone, opts.ready === true);
    const line = `${clone.name}: ${what} waits for the description its Claude Code is writing -- ${tildify(log)}`;
    ok(line);
    say(hangar, clone, line);
    return;
  }
  if (opts.waitDescription === true) {
    // The detached half: nobody watches this terminal, so the bar hears the outcome either way.
    let outcome = `${clone.name}: ${what} failed -- see tmp/${BACKGROUND_LOGS}/`;
    try {
      if (plan.do === 'paste-and-wait') {
        keyPaste(hangar, clone.name, plan.prompt, { submit: true, raw: true });
        note(`${clone.name}: pasted ${plan.prompt}; waiting for a fresh description`);
        const deadline = Date.now() + DESCRIPTION_WAIT_MS;
        while (branchDescriptionState(clone, branch).kind !== 'fresh') {
          if (Date.now() > deadline) {
            throw new CliError(
              `${clone.name}: no fresh description after ${String(DESCRIPTION_WAIT_MS / 60_000)} minutes -- ${what} gave up`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 5_000));
        }
        note(`${clone.name}: the description is fresh`);
      }
      await keyPr(hangar, clone.name, { ready: opts.ready });
      outcome = `${clone.name}: ${what} done`;
    } catch (error) {
      if (error instanceof CliError) outcome = error.message;
      throw error;
    } finally {
      say(hangar, clone, outcome);
    }
    return;
  }
  const lookup = await openPullRequests(hangar, repoRef(hangar, clone.path), branch);
  if (!lookup.ok) {
    throw new CliError(
      `${clone.name}: could not find out whether ${branch} has a pull request: ${lookup.reason}`,
      'Nothing was created or changed.',
    );
  }
  const asked = { yes: true, dryRun: opts.dryRun };
  const existed = lookup.pullRequests.length > 0;
  if (existed) await prUpdate(hangar, clone.name, asked);
  else await prCreate(hangar, clone.name, asked);
  if (opts.ready !== true) return;
  if (opts.dryRun === true && !existed) {
    note(
      '(dry run — the pull request would be opened, then marked ready, given reviewers and its ticket moved)',
    );
    return;
  }
  // Each step on its own and each allowed to fail, so a reviewer the forge refuses cannot keep the
  // ticket from moving. The text is held back: the description is written once, above.
  const failed: string[] = [];
  const step = async (name: string, run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      failed.push(name);
      warn(error instanceof Error ? error.message : String(error));
    }
  };
  await step('mark ready', () =>
    prUpdate(hangar, clone.name, { ...asked, keepTitle: true, keepBody: true, ready: true }),
  );
  await step('add reviewers', () => keyReviewers(hangar, clone.name, opts));
  await step('shift ticket', () => keyTicketReview(hangar, clone.name, opts));
  if (failed.length > 0) throw new CliError(`${clone.name}: did not finish: ${failed.join(', ')}`);
};

/** `add-pr-reviewers`: `forge.readyReviewers` onto the open pull request, the text held back. */
export const keyReviewers = async (
  hangar: Hangar,
  ref: string,
  opts: { readonly dryRun?: boolean | undefined } = {},
): Promise<void> => {
  const clone = requireClone(hangar, ref);
  await prUpdate(hangar, clone.name, {
    yes: true,
    dryRun: opts.dryRun,
    keepTitle: true,
    keepBody: true,
    addReviewers: true,
  });
};

/** `shift-ticket-review`: the branch's ticket to `tracker.reviewStatus`. A ticket-less branch refuses. */
export const keyTicketReview = async (
  hangar: Hangar,
  ref: string,
  opts: { readonly dryRun?: boolean | undefined } = {},
): Promise<void> => {
  const clone = requireClone(hangar, ref);
  const branch = currentBranch(clone.path);
  const ticket = ticketKeyOf(inferTicket(clone, branch));
  if (ticket === undefined) {
    throw new CliError(`${clone.name}: ${branch} names no ticket, so there is none to move`);
  }
  const status = hangar.config.tracker.reviewStatus;
  if (opts.dryRun === true) {
    note(`${clone.name}: would move ${ticket} to ${status}`);
    return;
  }
  const moved = await moveTicket(hangar, ticket, status);
  if (moved.kind === 'failed') {
    throw new CliError(`${clone.name}: ${ticket} was not moved to ${status}: ${moved.reason}`);
  }
  ok(`${clone.name}: ${ticket} ${moved.kind === 'moved' ? 'moved to' : 'is already'} ${status}`);
};

// ---- the pickers: C-b C-e, C-b C-t, C-b C-p -------------------------------------------------

/** The first row of `C-b C-e`'s picker: the clone itself, opened as `hangar edit` would. */
export const WORKSPACE_ROW = '(workspace)';

/**
 * `C-b C-e`'s rows: the workspace, then every directory and file of the clone. PURE.
 *
 * The files are git's (`ls-files -co --exclude-standard`: tracked and untracked, ignored left
 * out), which keeps `node_modules` and a multi-GB `tmp/` out of a list a person scrolls. The
 * directories are their parents, each once, with a trailing `/` -- that slash is how a row says
 * which of the two it is, both to the person and to `openPicked`.
 */
export const editRows = (files: readonly string[]): string[] => {
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  return [WORKSPACE_ROW, ...[...dirs].sort(), ...files];
};

/**
 * `C-b C-e`'s rows while the tree has changes: the workspace, then the changed files. PURE.
 *
 * No directory rows: the press is about the work in flight, and a folder is not part of a diff.
 */
export const changedRows = (files: readonly string[]): string[] => [WORKSPACE_ROW, ...files];

const allFiles = (clone: Clone): string[] => {
  const listed = git(clone.path, ['ls-files', '-co', '--exclude-standard']);
  if (!listed.ok) throw new CliError(`could not list ${clone.name}'s files`, listed.stderr.trim());
  return listed.stdout.split('\n').filter((line) => line !== '');
};

/**
 * `C-b C-t`'s rows: the ticket's directory first, then every file under it. PURE.
 *
 * The directory first, so Enter with nothing typed reveals the whole folder -- the press asked
 * about the ticket, and the folder is the ticket.
 */
export const ticketRows = (key: string, files: readonly string[]): string[] => [
  `tmp/${key}/`,
  ...files.map((file) => `tmp/${key}/${file}`),
];

/**
 * `C-b C-p`'s rows: the clone's own plans, newest first, then the ticket's `plan_<KEY>.md`. PURE.
 *
 * `<clone>/.claude/plans/` holds only unfinished plans -- a plan is `git rm`'d by the last commit
 * of its work -- so the newest file there is the plan being worked on, however long ago it was
 * last written. A transcript scan would miss a session
 * that has been quiet for half an hour.
 */
export const planRows = (
  plans: readonly { readonly path: string; readonly mtimeMs: number }[],
  ticketPlan: string | undefined,
  active?: string,
): string[] => {
  const rows = [
    ...[...plans].sort((a, b) => b.mtimeMs - a.mtimeMs).map((p) => p.path),
    ...(ticketPlan === undefined ? [] : [ticketPlan]),
  ];
  // The plan the session is working on leads, whatever its file's age.
  return active !== undefined && rows.includes(active)
    ? [active, ...rows.filter((row) => row !== active)]
    : rows;
};

/** What the plan picker shows beside the active plan; `unmarkPlan` takes it off a choice. */
export const ACTIVE_PLAN_MARK = '   ◀ the session’s active plan';

/** A plan row as the picker shows it. PURE. */
export const markPlan = (row: string, active: string | undefined): string =>
  row === active ? `${row}${ACTIVE_PLAN_MARK}` : row;

/** The row back out of what the picker returned. PURE. */
export const unmarkPlan = (choice: string): string =>
  choice.endsWith(ACTIVE_PLAN_MARK) ? choice.slice(0, -ACTIVE_PLAN_MARK.length) : choice;

/** Every file under `dir`, relative to it: links followed, dotfiles left out, `depth` levels. */
const filesUnder = (dir: string, depth = 4): string[] => {
  const out: string[] = [];
  const walk = (at: string, left: number): void => {
    for (const name of readdirSync(at).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(at, name);
      let isDir: boolean;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue; // a dangling link
      }
      if (!isDir) out.push(relative(dir, full));
      else if (left > 0) walk(full, left - 1);
    }
  };
  walk(dir, depth);
  return out;
};

/**
 * A VS Code window with the hangar extension open on the clone, or undefined.
 *
 * The extension writes `<clone>/tmp/.hangar-ide/window.json` with its pid when it activates and
 * removes it when it goes. A pid that is gone means a window that crashed without cleaning up,
 * which is the same answer as no window.
 */
const ideWindowOpen = (clone: Clone): boolean => {
  try {
    const { pid } = JSON.parse(
      readFileSync(join(clone.path, 'tmp', IDE_MAILBOX, 'window.json'), 'utf8'),
    ) as { pid?: unknown };
    if (typeof pid !== 'number') return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Where the extension reads requests: per clone, and a dotfile, which `tmp merge` never shares. */
export const IDE_MAILBOX = '.hangar-ide';

/**
 * Hand a path to the clone's VS Code window through its mailbox.
 *
 * Written under another name and renamed, so the watcher never reads half a request. `at` lets
 * the extension drop a request nobody was there to read: one written while VS Code never came up
 * must not reveal a stale path the next time somebody opens the window.
 */
const postIdeRequest = (clone: Clone, path: string): void => {
  postIdeMessage(clone, { path, at: Date.now() });
};

/** Write one request into the clone's mailbox, under another name and renamed into place. */
const postIdeMessage = (clone: Clone, message: Record<string, unknown>): void => {
  const mailbox = join(clone.path, 'tmp', IDE_MAILBOX);
  mkdirSync(mailbox, { recursive: true });
  const pending = join(mailbox, `request.${String(process.pid)}.json`);
  writeFileSync(pending, `${JSON.stringify(message)}\n`);
  renameSync(pending, join(mailbox, 'request.json'));
};

/**
 * Open what a picker chose in the clone's VS Code window: a file as an editor tab, a directory
 * revealed in its Explorer. Never in the file manager -- `C-b C-f` is the key for Finder.
 *
 * **Through the mailbox, never `code -r` or a `vscode://` URI.** Both of those reach whichever
 * VS Code window was active last -- possibly another clone's. A request written into THIS clone's
 * `tmp/.hangar-ide/` is read only by a window open on this clone, and it is the only way to reveal
 * a directory in the Explorer from outside. **The request goes in whether or not a window is
 * open**, and then the window is raised or started the way `hangar edit` does it: a window that
 * is starting reads the pending request the moment the extension activates.
 *
 * Without the extension installed, a file still opens through the editor's launcher (`code -r -g`
 * needs nothing installed), and a directory opens the workspace only and says what reveals it. A
 * directory is never handed to the launcher itself: a folder there means "open this as a
 * workspace" and would replace the clone's window.
 */
const openPicked = (hangar: Hangar, clone: Clone, path: string): string => {
  const driver = editorsToOpen(hangar).find((d) => d.openFile !== undefined);
  if (driver?.openFile === undefined) {
    throw new CliError(`no configured editor can open a single file of ${clone.name}`);
  }
  const isDir = path.endsWith('/');
  const withExtension = keysExtensionState(hangar, defaultExtensionsDir(home)).installed.length > 0;

  if (withExtension) {
    const open = ideWindowOpen(clone);
    postIdeRequest(clone, path);
    const raised = driver.launch(clone);
    if (raised?.note !== undefined) throw new CliError(raised.note);
    // A window that was not open has no Claude Code connected to it yet; connect it once it is up.
    if (!open) startIdeConnect(hangar, clone);
    const did = isDir ? 'revealed' : 'opened';
    return open
      ? `${clone.name}: ${did} ${path} in ${driver.label}`
      : `${clone.name}: starting ${driver.label} -- it ${isDir ? 'reveals' : 'opens'} ${path} once it is up`;
  }

  if (isDir) {
    const raised = driver.launch(clone);
    if (raised?.note !== undefined) throw new CliError(raised.note);
    return `${clone.name}: opened the workspace -- \`hangar doctor --fix\` installs the extension that reveals ${path}`;
  }
  const result = driver.openFile(clone, join(clone.path, path));
  if (result?.note !== undefined) throw new CliError(result.note);
  return `${clone.name}: opened ${path} in ${driver.label}`;
};

/**
 * `key ide-connect`, detached: it waits for the window, which a picker must not sit through. Its
 * output goes to the clone's background log, and it says how it ended on the bar.
 */
const startIdeConnect = (hangar: Hangar, clone: Clone): void => {
  const dir = join(clone.path, 'tmp', BACKGROUND_LOGS);
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, 'ide-connect.log'), 'a');
  try {
    spawn(hangar.paths.bin, ['--hangar', hangar.root, 'key', 'ide-connect', clone.name], {
      cwd: clone.path,
      env: childEnv(),
      detached: true,
      stdio: ['ignore', fd, fd],
    }).unref();
  } finally {
    closeSync(fd);
  }
};

/**
 * One waypoint's changes, as rows: `n`, short sha, age and text, newest first -- what
 * `hangar-waypoint list` prints, but one string per row for a picker. PURE.
 */
export const waypointRows = (reflog: string): string[] =>
  reflog
    .split('\n')
    .filter((row) => row !== '')
    .map((row, n) => {
      const [sha, age, text] = row.split('\t');
      return `${String(n).padEnd(3)} ${sha ?? ''}  ${(age ?? '').padEnd(14)} ${text ?? ''}`;
    });

/** `M\tpath` lines of `git diff --name-status` as the request's file list. PURE. */
export const changedPaths = (
  nameStatus: string,
): { readonly status: string; readonly path: string }[] =>
  nameStatus
    .split('\n')
    .filter((line) => line.includes('\t'))
    .map((line) => {
      const [status, ...path] = line.split('\t');
      return { status: (status ?? 'M').charAt(0), path: path.join('\t') };
    });

/**
 * `C-b P`, hangar-waypoint-show and -diff: pick a waypoint, then open what it changed in the
 * clone's VS Code multi-file diff viewer.
 *
 * `show` is the waypoint against the commit it was taken on, `diff` against the tree as it is now
 * -- `hangar-waypoint scratch` snapshots that tree the way the script's own `diff` does, so
 * untracked files are in it. **Both sides are commits**, so the extension reads them through the
 * built-in git extension's `git:` URIs and the working tree is never touched. Without the keys
 * extension there is no viewer to open, so the script's own text output is shown instead.
 */
export const keyWaypoint = (
  hangar: Hangar,
  ref: string,
  mode: string,
  opts: { readonly list?: boolean | undefined; readonly choose?: string | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  if (mode !== 'show' && mode !== 'diff') throw new CliError(`waypoint mode: show or diff`);
  const tool = join(dirname(hangar.paths.bin), 'hangar-waypoint');
  const branch = gitTry(clone.path, ['branch', '--show-current']);
  const wpRef = `refs/hangar-waypoints/${
    branch === undefined || branch === ''
      ? `detached-${gitTry(clone.path, ['rev-parse', '--short', 'HEAD']) ?? ''}`
      : branch
  }`;
  const reflog = gitTry(clone.path, ['reflog', 'show', '--format=%h%x09%cr%x09%gs', wpRef]);
  if (reflog === undefined || reflog === '') {
    throw new CliError(`${clone.name}: no waypoints on ${branch ?? 'this branch'} yet`);
  }
  if (opts.list === true) {
    console.log(JSON.stringify(waypointRows(reflog)));
    return;
  }
  const chosen =
    opts.choose ??
    pick(waypointRows(reflog), {
      prompt: `${clone.name} waypoint ${mode} > `,
      header: 'Enter opens it · the newest is first · Esc cancels',
    })
      ?.trim()
      .split(/\s+/)[0];
  const n = chosen;
  if (n === undefined) return;
  if (!/^\d+$/.test(n)) throw new CliError(`waypoint number, not "${n}"`);
  const withExtension = keysExtensionState(hangar, defaultExtensionsDir(home)).installed.length > 0;
  if (!withExtension) {
    run(tool, [mode, n], { inherit: true, cwd: clone.path, env: childEnv() });
    waitForKey();
    return;
  }
  const driver = editorsToOpen(hangar).find((d) => d.openFile !== undefined);
  if (driver === undefined) throw new CliError(`no configured editor can open ${clone.name}`);
  const snapshot = gitTry(clone.path, ['rev-parse', `${wpRef}@{${n}}`]);
  if (snapshot === undefined) throw new CliError(`${clone.name}: no waypoint ${n}`);
  let from = snapshot;
  let to: string | undefined;
  if (mode === 'show') {
    to = snapshot;
    from = gitTry(clone.path, ['rev-parse', `${snapshot}^`]) ?? snapshot;
  } else {
    const scratch = run(tool, ['scratch'], { cwd: clone.path, env: childEnv() });
    if (!scratch.ok) throw new CliError(`${clone.name}: ${scratch.stderr.trim()}`);
    to = scratch.stdout.trim();
  }
  const files = changedPaths(
    gitTry(clone.path, ['diff', '--no-renames', '--name-status', from, to]) ?? '',
  );
  if (files.length === 0) {
    say(
      hangar,
      clone,
      `${clone.name}: waypoint ${n} has no changes ${mode === 'show' ? 'of its own' : 'against the tree'}`,
    );
    return;
  }
  const open = ideWindowOpen(clone);
  postIdeMessage(clone, {
    kind: 'changes',
    title: `waypoint ${n} ${mode === 'show' ? '(its own changes)' : 'against the tree'}`,
    from,
    to,
    files,
    at: Date.now(),
  });
  const raised = driver.launch(clone);
  if (raised?.note !== undefined) throw new CliError(raised.note);
  say(
    hangar,
    clone,
    open
      ? `${clone.name}: waypoint ${n} opened in ${driver.label}`
      : `${clone.name}: starting ${driver.label} -- it opens waypoint ${n} once it is up`,
  );
};

/** The rows a picker offers, or the sentence that says why there are none. */
type Rows = { readonly rows: string[] } | { readonly none: string };

/**
 * `--list`: the rows as JSON on stdout, for the VS Code extension's QuickPick, or the refusal as
 * an error. The extension shows the rows and opens the choice in its own window; nothing here
 * runs fzf.
 */
const listOrPick = (
  hangar: Hangar,
  clone: Clone,
  found: Rows,
  opts: { readonly list?: boolean | undefined },
  choose: (rows: string[]) => string | undefined,
): void => {
  if ('none' in found) {
    if (opts.list === true) throw new CliError(found.none);
    say(hangar, clone, found.none);
    return;
  }
  if (opts.list === true) {
    console.log(JSON.stringify(found.rows));
    return;
  }
  const chosen = choose(found.rows);
  if (chosen !== undefined) say(hangar, clone, openPicked(hangar, clone, chosen));
};

/**
 * `C-b C-e`: pick one of the clone's changed files, or -- with nothing changed, or `all` -- any
 * file or directory of the clone, or the clone itself.
 */
export const keyEdit = (hangar: Hangar, ref: string, opts: { all?: boolean } = {}): void => {
  const clone = requireClone(hangar, ref);
  const changed = opts.all === true ? [] : changedFiles(clone.path);
  const chosen =
    changed.length > 0
      ? pick(changedRows(changed), {
          prompt: `${clone.name} changed > `,
          header: 'Enter opens it in VS Code · Esc cancels · every file: palette, pick-any-file',
        })
      : pick(editRows(allFiles(clone)), {
          prompt: `${clone.name} > `,
          header: 'Enter opens it in VS Code · a directory shows in its Explorer · Esc cancels',
        });
  if (chosen === undefined) return;
  if (chosen === WORKSPACE_ROW) {
    openEditors(clone, editorsToOpen(hangar), false);
    say(hangar, clone, `${clone.name}: opened in its editor`);
    return;
  }
  say(hangar, clone, openPicked(hangar, clone, chosen));
};

const ticketRowsOf = (clone: Clone): Rows => {
  const key = ticketKeyOf(inferTicket(clone));
  if (key === undefined) return { none: `${clone.name}: this branch names no ticket` };
  const dir = join(clone.path, 'tmp', key);
  if (!existsSync(dir)) {
    return { none: `${clone.name}: there is no tmp/${key} -- the ticket has not been fetched` };
  }
  return { rows: ticketRows(key, filesUnder(dir)) };
};

/** `C-b C-t`: pick a file of the ticket's `tmp/<KEY>/`, or the folder itself. */
export const keyTicket = (
  hangar: Hangar,
  ref: string,
  opts: { readonly list?: boolean | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  listOrPick(hangar, clone, ticketRowsOf(clone), opts, (rows) =>
    pick(rows, {
      prompt: `${clone.name} ticket > `,
      header: 'Enter opens it in VS Code · the first row shows the folder · Esc cancels',
    }),
  );
};

const planRowsOf = (clone: Clone): Rows => {
  const plansDir = join(clone.path, '.claude', 'plans');
  const plans = existsSync(plansDir)
    ? readdirSync(plansDir)
        .filter((name) => name.endsWith('.md'))
        .map((name) => ({
          path: `.claude/plans/${name}`,
          mtimeMs: statSync(join(plansDir, name)).mtimeMs,
        }))
    : [];
  const key = ticketKeyOf(inferTicket(clone));
  const ticketPlan =
    key !== undefined && existsSync(join(clone.path, 'tmp', key, `plan_${key}.md`))
      ? `tmp/${key}/plan_${key}.md`
      : undefined;
  const rows = planRows(plans, ticketPlan, activePlanOf(clone));
  return rows.length === 0
    ? { none: `${clone.name}: no plan here -- none in .claude/plans, none for the ticket` }
    : { rows };
};

/** `C-b C-p`: open the plan, or pick one when there are several. */
export const keyPlan = (
  hangar: Hangar,
  ref: string,
  opts: { readonly list?: boolean | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  const active = activePlanOf(clone);
  listOrPick(hangar, clone, planRowsOf(clone), opts, (rows) => {
    if (rows.length === 1) return rows[0];
    const chosen = pick(
      rows.map((row) => markPlan(row, active)),
      { prompt: `${clone.name} plan > `, header: 'Enter opens it · Esc cancels' },
    );
    return chosen === undefined ? undefined : unmarkPlan(chosen);
  });
};

/**
 * `open-active-plan`: open the plan the clone's newest session works on, with no picker -- the
 * same `activePlanOf` answer `keyPlan` marks, taken directly.
 */
export const keyActivePlan = (hangar: Hangar, ref: string): void => {
  const clone = requireClone(hangar, ref);
  const active = activePlanOf(clone);
  if (active === undefined) {
    say(hangar, clone, `${clone.name}: no active plan -- its newest session has named none`);
    return;
  }
  if (!existsSync(join(clone.path, active))) {
    say(hangar, clone, `${clone.name}: the active plan ${active} is gone from disk`);
    return;
  }
  say(hangar, clone, openPicked(hangar, clone, active));
};

// ---- the runner: C-b C-n --------------------------------------------------------------------

/** The panes of the windows a runner row owns: the role window for a server, `run:<name>` otherwise. */
const runnerPanes = (server: TmuxServer, clone: Clone, entry: RunnerEntry) =>
  rolePanes(server, clone, isServerRow(entry) ? entry.role : runnerRole(entry.name));

/** The files a row's `pick` matches, relative to its `dir`: git's list, so nothing ignored. */
const pickableFiles = (dir: string, glob: string): string[] => {
  const listed = git(dir, ['ls-files', '-co', '--exclude-standard', '--', `:(glob)${glob}`]);
  return listed.ok ? listed.stdout.split('\n').filter((line) => line !== '') : [];
};

/** Do what one press of `entry` means now, with these files picked. */
const runEntry = (hangar: Hangar, clone: Clone, entry: RunnerEntry, files: string[]): void => {
  const server = tmuxServer(hangar);
  const serving = isServerRow(entry)
    ? scanFleet([clone]).records.find((r) => r.role === entry.role)?.port
    : undefined;
  const action = runnerAction(entry, runnerPanes(server, clone, entry), serving, files);
  switch (action.do) {
    case 'refuse':
      say(hangar, clone, `${clone.name}: ${action.why}`);
      return;
    case 'stop-server':
      say(hangar, clone, stopRoleServer(server, clone, action.role, action.paneId, entry.name));
      return;
    case 'replace-idle-window':
      server.killWindow(action.windowId);
      say(hangar, clone, startRoleServer(server, clone, action.role));
      return;
    case 'start-server':
      say(hangar, clone, startRoleServer(server, clone, action.role));
      return;
    case 'type-in':
      server.typeInPane(action.paneId, action.line);
      say(hangar, clone, `${clone.name}: ${entry.name} running again in its window`);
      return;
    case 'new-window': {
      const dir = isServerRow(entry) ? clone.path : join(clone.path, entry.dir);
      const added = server.addWindow(clone, {
        cwd: dir,
        command: action.line,
        clone: clone.name,
        role: runnerRole(entry.name),
      });
      say(
        hangar,
        clone,
        added
          ? `${clone.name}: ${entry.name} running in its own window`
          : `${clone.name}: could not add a window for ${entry.name}`,
      );
    }
  }
};

export type KeyRunOptions = {
  /** Print the row names as JSON, for the VS Code QuickPick. */
  readonly list?: boolean | undefined;
  /** Print `(all)` and the row's pickable files as JSON -- `[]` when it picks none. */
  readonly listFiles?: string | undefined;
  /** Run this row, with `file` as the picked files, and ask nothing. */
  readonly entry?: string | undefined;
  readonly file?: string[] | undefined;
};

/**
 * `C-b C-n`: pick a runner row, maybe files for it, and do what a press of it means now.
 *
 * In tmux it asks with fzf. The VS Code extension asks with its QuickPick instead, through
 * `--list`, `--list-files <name>` and then `--entry <name> --file …`, so both ends run the same
 * `runEntry`.
 */
export const keyRun = (hangar: Hangar, ref: string, opts: KeyRunOptions = {}): void => {
  const clone = requireClone(hangar, ref);
  const entries = hangar.config.runner;
  if (entries.length === 0) {
    const none = `${clone.name}: nothing to run -- \`runner\` in hangar.config.yaml is empty`;
    if (opts.list === true) throw new CliError(none);
    say(hangar, clone, none);
    return;
  }
  const byName = (name: string | undefined): RunnerEntry | undefined =>
    entries.find((e) => e.name === name);
  const filesOf = (entry: RunnerEntry): string[] =>
    isServerRow(entry) || entry.pick === undefined
      ? []
      : [ALL_ROW, ...pickableFiles(join(clone.path, entry.dir), entry.pick.glob)];

  if (opts.list === true) {
    console.log(JSON.stringify(entries.map((e) => e.name)));
    return;
  }
  if (opts.listFiles !== undefined) {
    const entry = byName(opts.listFiles);
    if (entry === undefined) throw new CliError(`no runner row "${opts.listFiles}"`);
    console.log(JSON.stringify(filesOf(entry)));
    return;
  }
  if (opts.entry !== undefined) {
    const entry = byName(opts.entry);
    if (entry === undefined) throw new CliError(`no runner row "${opts.entry}"`);
    runEntry(hangar, clone, entry, opts.file ?? []);
    return;
  }

  const entry = byName(
    pick(
      entries.map((e) => e.name),
      { prompt: `${clone.name} run > `, header: 'Enter runs it · a server toggles · Esc cancels' },
    ),
  );
  if (entry === undefined) return;
  const pickable = filesOf(entry);
  let files: string[] = [];
  if (pickable.length > 0) {
    const chosen = pickMany(pickable, {
      prompt: `${entry.name} > `,
      header: 'Tab marks files · Enter runs them · (all) runs everything · Esc cancels',
      multi: true,
    });
    if (chosen.length === 0) return;
    files = chosen.includes(ALL_ROW) ? [] : chosen;
  }
  runEntry(hangar, clone, entry, files);
};

// ---- handing a reference to the clone's Claude Code -------------------------------------------

/**
 * What `key paste --command` types: `keys.selectionCommand` with `{ref}` filled in. PURE.
 *
 * The template is config with no default, because it names a skill, and a skill's name is one
 * repo's business (the same rule as `tracker.planPrompt`).
 */
export const selectionCommandText = (template: string | undefined, refs: string): string => {
  if (template === undefined) {
    throw new CliError(
      'this hangar has no `keys.selectionCommand`',
      'Set it in hangar.config.yaml, e.g. `selectionCommand: /some-skill {ref}`.',
    );
  }
  return template.replaceAll('{ref}', refs);
};

/**
 * `C-k C-k` and `C-b C-s` in VS Code: put text into the prompt of the Claude Code running in the
 * clone's tmux session, and NEVER press Enter.
 *
 * **A bracketed paste rather than typed keys.** Claude Code may be showing a permission dialog when
 * the text arrives, and a dialog answers to single keys -- a `1` or `2` inside a line reference
 * would choose an option. `paste-buffer -p` hands the whole text over as one paste, which is not
 * a keystroke. Enter is left to the person, who can see what state the session is in.
 *
 * **Only into a pane running Claude Code** -- its foreground process is `claude` -- so a bare
 * shell never receives a line it would run.
 */
export const keyPaste = (
  hangar: Hangar,
  ref: string,
  text: string,
  opts: {
    readonly command?: boolean | undefined;
    /** Press Enter after the paste: a palette entry the person chose to run, not to edit. */
    readonly submit?: boolean | undefined;
    /** The text is a whole prompt: no trailing space to type on after. */
    readonly raw?: boolean | undefined;
  } = {},
): void => {
  const clone = requireClone(hangar, ref);
  const typed =
    opts.command === true ? selectionCommandText(hangar.config.keys.selectionCommand, text) : text;
  const server = tmuxServer(hangar);
  const pane = server.hasSession(clone)
    ? server.panes(clone).find((p) => p.command === 'claude')
    : undefined;
  if (pane === undefined) {
    throw new CliError(`no Claude Code is running in ${clone.name}'s tmux session`);
  }
  if (!server.pasteInto(pane.id, opts.raw === true ? typed : `${typed} `)) {
    throw new CliError(`could not paste into ${clone.name}'s Claude Code`);
  }
  if (opts.submit !== true) {
    say(hangar, clone, `${clone.name}: handed to Claude Code -- Enter is yours`);
    return;
  }
  // A pause first: an Enter that lands while Claude Code is still taking the paste is lost.
  sleepSync(150);
  if (!server.sendKey(pane.id, 'Enter')) {
    throw new CliError(`pasted into ${clone.name}'s Claude Code, but could not press Enter`);
  }
  say(hangar, clone, `${clone.name}: handed to Claude Code and submitted`);
};

// ---- finder-any-dir ---------------------------------------------------------------------------

/** How a directory row names the hangar's shared `tmp/`, which is not inside the clone. */
export const HANGAR_TMP_ROW = '@tmp/';

/**
 * `finder-any-dir`'s rows: every directory of the clone (git's, so no `node_modules`), then every
 * directory under the hangar's shared `tmp/`, which holds the ticket records. PURE.
 *
 * A clone row is the clone-relative path with a trailing `/`; a hangar-tmp row starts `@tmp/`, so
 * one list carries both without a second picker.
 */
export const dirRows = (files: readonly string[], tmpDirs: readonly string[]): string[] => {
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  return [...[...dirs].sort(), ...tmpDirs.map((dir) => `${HANGAR_TMP_ROW}${dir}`)];
};

/** The absolute directory a `dirRows` row names. PURE. */
export const dirOfRow = (row: string, cloneRoot: string, hangarTmp: string): string =>
  row.startsWith(HANGAR_TMP_ROW)
    ? join(hangarTmp, row.slice(HANGAR_TMP_ROW.length))
    : join(cloneRoot, row);

/** Every directory under `dir`, relative with a trailing `/`: links followed, dotfiles left out. */
const dirsUnder = (dir: string, depth = 3): string[] => {
  const out: string[] = [];
  const walk = (at: string, left: number): void => {
    let names: string[];
    try {
      names = readdirSync(at).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(at, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue; // a dangling link
      }
      out.push(`${relative(dir, full)}/`);
      if (left > 0) walk(full, left - 1);
    }
  };
  walk(dir, depth);
  return out;
};

/**
 * `finder-any-dir`: pick any directory of the clone or of the hangar's `tmp/` and show it in the
 * file manager. `--list` prints the rows for VS Code's QuickPick and `--choose` takes one back.
 */
export const keyFinderDir = (
  hangar: Hangar,
  ref: string,
  opts: { readonly list?: boolean | undefined; readonly choose?: string | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  const hangarTmp = join(hangar.root, 'tmp');
  const rows = dirRows(allFiles(clone), dirsUnder(hangarTmp));
  if (opts.list === true) {
    console.log(JSON.stringify(rows));
    return;
  }
  const chosen =
    opts.choose ??
    pick(rows, {
      prompt: `${clone.name} directory > `,
      header: 'Enter shows it in the file manager · @tmp/ is the hangar’s tmp · Esc cancels',
    });
  if (chosen === undefined) return;
  const dir = dirOfRow(chosen, clone.path, hangarTmp);
  if (!isDir(dir)) throw new CliError(`${clone.name}: ${chosen} is not a directory`);
  if (!platform().capabilities.openExternally || !platform().openExternally(dir)) {
    throw new CliError(`${clone.name}: could not show ${dir}`);
  }
  say(hangar, clone, `${clone.name}: showing ${chosen}`);
};

// ---- target-pr-master / target-pr-to ---------------------------------------------------------

/**
 * `target-pr-to`'s rows: the default branch first, so Enter with nothing typed takes it, then
 * every other branch origin has. The branch itself is left out: it cannot target itself. PURE.
 */
export const targetRows = (
  branches: readonly string[],
  defaultBranch: string,
  current: string,
): string[] => [
  defaultBranch,
  ...[...new Set(branches)]
    .filter((b) => b !== defaultBranch && b !== current && b !== 'HEAD')
    .sort(),
];

/**
 * `key target default` stores the default branch as this branch's PR target; `key target pick`
 * asks which branch, with the default first. Local only, as `pr target --set` is.
 */
export const keyTarget = (
  hangar: Hangar,
  ref: string,
  mode: 'default' | 'pick',
  opts: { readonly list?: boolean | undefined; readonly choose?: string | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  const defaultBranch = requireDefaultBranch(hangar, { persist: true });
  const listed = git(clone.path, [
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/remotes/origin',
  ]);
  const branches = listed.ok
    ? listed.stdout
        .split('\n')
        .filter((line) => line.startsWith('origin/'))
        .map((line) => line.slice('origin/'.length))
    : [];
  const rows = targetRows(branches, defaultBranch, currentBranch(clone.path));
  if (opts.list === true) {
    console.log(JSON.stringify(rows));
    return;
  }
  const chosen =
    mode === 'default'
      ? defaultBranch
      : (opts.choose ??
        pick(rows, {
          prompt: `${clone.name} PR target > `,
          header: `Enter sets the target (${defaultBranch} is preselected) · Esc cancels`,
        }));
  if (chosen === undefined) return;
  prTarget(hangar, clone.name, { set: chosen });
  say(hangar, clone, `${clone.name}: PR target is ${chosen}`);
};

/**
 * `checkout`: pick the branch to check out in this clone, the default branch first and so
 * preselected, and put the clone on it as `open --branch` would -- fetched, up to date,
 * with modified files stashed and applied again. The pick is the person's say-so, so the clone's
 * own live session is not asked about again. Local branches count as well as origin's.
 */
export const keyCheckout = (
  hangar: Hangar,
  ref: string,
  opts: { readonly list?: boolean | undefined; readonly choose?: string | undefined } = {},
): void => {
  const clone = requireClone(hangar, ref);
  const defaultBranch = requireDefaultBranch(hangar, { persist: true });
  const listed = git(clone.path, [
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes/origin',
  ]);
  const branches = listed.ok
    ? listed.stdout
        .split('\n')
        .map((line) => line.replace(/^refs\/(heads|remotes\/origin)\//, ''))
        .filter((line) => line !== '')
    : [];
  const rows = targetRows(branches, defaultBranch, currentBranch(clone.path));
  if (opts.list === true) {
    console.log(JSON.stringify(rows));
    return;
  }
  const chosen =
    opts.choose ??
    pick(rows, {
      prompt: `${clone.name} checkout > `,
      header: `Enter checks it out (${defaultBranch} is preselected) · Esc cancels`,
    });
  if (chosen === undefined) return;
  const outcome = landOnBranch(
    hangar,
    clone,
    { branch: chosen, includeBusy: true, stash: true },
    false,
  );
  if (outcome === 'done') say(hangar, clone, `${clone.name}: on ${chosen}`);
  else process.exitCode = 1;
};

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

// ---- agent-response-term / agent-response-ide ------------------------------------------------

/** How many of the newest transcripts, and how many replies, the history reads. */
const RESPONSE_FILES = 25;
const RESPONSE_LIMIT = 400;
/** Replies opened in VS Code are files under the mailbox, which `tmp merge` never touches. */
const RESPONSE_DIR = join(IDE_MAILBOX, 'responses');
const RESPONSE_KEEP_MS = 7 * 24 * 3600_000;

/** The markdown file a reply is written to for VS Code, relative to the clone. PURE. */
export const responseFile = (r: AgentResponse): string =>
  join(
    'tmp',
    RESPONSE_DIR,
    `${new Date(r.atMs).toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${r.id.slice(0, 8)}.md`,
  );

/** Read `text` in a pager when there is a terminal, else print it (VS Code's output channel). */
const readHere = (text: string): void => {
  if (!process.stdout.isTTY) {
    console.log(text);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'hangar-response-'));
  const file = join(dir, 'response.md');
  try {
    writeFileSync(file, text);
    // `less` takes the popup's tty; -R keeps any colour, and q returns to the palette's end.
    const paged = spawnSync('less', ['-R', file], { stdio: 'inherit' });
    if (paged.error !== undefined) console.log(text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const chooseResponse = (
  clone: Clone,
  rows: readonly AgentResponse[],
): AgentResponse | undefined => {
  // The previews are files in a scratch directory, so moving the cursor costs a `cat`, not a node
  // start.
  const dir = mkdtempSync(join(tmpdir(), 'hangar-responses-'));
  try {
    rows.forEach((r, i) => {
      writeFileSync(join(dir, `${String(i)}.md`), responseMarkdown(r, clone.name));
    });
    const chosen = pick(
      rows.map((r, i) => `${String(i)}\t${responseLabel(r)}`),
      {
        prompt: `${clone.name} reply > `,
        header: 'Enter reads it in full · newest first · the right side previews · Esc cancels',
        keyed: true,
        preview: `cat ${dir}/{1}.md`,
      },
    );
    const at = chosen === undefined ? undefined : Number(chosen.split('\t')[0]);
    return at === undefined ? undefined : rows[at];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * `agent-response-term` and `agent-response-ide`: recall one of the clone's Claude Code replies.
 *
 * `term` previews while you search and then pages the whole reply; `ide` writes it as markdown
 * under the mailbox and opens it in the clone's VS Code window like any picked file. `--list`
 * and `--choose` are the VS Code extension's halves: its QuickPick shows the labels, and the
 * choice comes back as an id.
 */
export const keyResponse = (
  hangar: Hangar,
  ref: string,
  mode: string,
  opts: { readonly list?: boolean | undefined; readonly choose?: string | undefined } = {},
): void => {
  if (mode !== 'term' && mode !== 'ide') {
    throw new CliError(`unknown way to show a reply "${mode}"`, 'Try term or ide.');
  }
  const clone = requireClone(hangar, ref);
  const rows = agentResponsesOf(newestTranscriptFiles(clone, RESPONSE_FILES), RESPONSE_LIMIT);
  if (rows.length === 0) {
    throw new CliError(`${clone.name}: no long Claude Code reply in its recent sessions`);
  }
  if (opts.list === true) {
    console.log(JSON.stringify(rows.map((r) => ({ id: r.id, label: responseLabel(r) }))));
    return;
  }
  const chosen =
    opts.choose === undefined
      ? chooseResponse(clone, rows)
      : rows.find((r) => r.id === opts.choose);
  if (opts.choose !== undefined && chosen === undefined) {
    throw new CliError(`${clone.name}: no reply with id ${opts.choose}`);
  }
  if (chosen === undefined) return;
  if (mode === 'term') {
    readHere(responseMarkdown(chosen, clone.name));
    return;
  }
  openResponseInIde(hangar, clone, chosen);
};

/** Write a reply as markdown under the mailbox and open it in the clone's VS Code window. */
const openResponseInIde = (hangar: Hangar, clone: Clone, response: AgentResponse): void => {
  const file = responseFile(response);
  const abs = join(clone.path, file);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, responseMarkdown(response, clone.name));
  for (const old of readdirSync(dirname(abs))) {
    const at = join(dirname(abs), old);
    if (Date.now() - statSync(at).mtimeMs > RESPONSE_KEEP_MS) rmSync(at, { force: true });
  }
  say(hangar, clone, openPicked(hangar, clone, file));
};

/** How long the session's transcript must stay unwritten before its reply counts as finished. */
const REPLY_QUIET_MS = 15_000;
/** How long `reply-watch` waits for a reply at all. */
const REPLY_WAIT_MS = 30 * 60_000;

/**
 * The reply a watched session entry produced, or undefined while it is still going. PURE.
 *
 * A skill that runs a subagent emits short narration first and its report last, so the first long
 * reply newer than `sinceMs` is not the answer: the transcript has to go quiet first, and then the
 * latest long reply is. `rows` are `agentResponsesOf`'s, newest first.
 */
export const pickWatchedReply = (
  rows: readonly AgentResponse[],
  sinceMs: number,
  lastWriteMs: number,
  nowMs: number,
  quietMs: number = REPLY_QUIET_MS,
): AgentResponse | undefined => {
  const fresh = rows.filter((r) => r.atMs > sinceMs);
  if (fresh.length === 0 || nowMs - lastWriteMs < quietMs) return undefined;
  return fresh.reduce((latest, r) => (r.atMs > latest.atMs ? r : latest));
};

/**
 * `key reply-watch <clone> <sinceMs>`: started detached by a palette entry with `openReply`; waits
 * for the live session's reply to that entry and opens it as markdown in VS Code. It only reads
 * the transcript -- it never types into the session.
 */
export const keyReplyWatch = (hangar: Hangar, ref: string, sinceMs: number): void => {
  const clone = requireClone(hangar, ref);
  for (let waited = 0; waited < REPLY_WAIT_MS; waited += 2000) {
    const files = newestTranscriptFiles(clone, RESPONSE_FILES);
    const lastWrite = Math.max(0, ...files.map((f) => statSync(f).mtimeMs));
    const reply = pickWatchedReply(
      agentResponsesOf(files, RESPONSE_LIMIT),
      sinceMs,
      lastWrite,
      Date.now(),
    );
    if (reply !== undefined) {
      openResponseInIde(hangar, clone, reply);
      return;
    }
    sleepSync(2000);
  }
  say(hangar, clone, `${clone.name}: no reply to open -- gave up waiting`);
};

// ---- dev-browser-default / dev-browser-chrome -----------------------------------------------

/** How long a server this command started gets to bind before the browser is opened anyway. */
const DEV_SERVER_WAIT_MS = 120_000;

/** The browser a `key dev-browser` row opens: the system default, or Google Chrome by name. */
const DEV_BROWSERS: Readonly<Record<string, { label: string; app: string | undefined }>> = {
  default: { label: 'the default browser', app: undefined },
  chrome: { label: 'Google Chrome', app: 'Google Chrome' },
};

/**
 * The port role whose server a `dev-browser` row shows: the first one that declares both a
 * `start` command and a URL. PURE.
 */
export const devServerEntry = (clone: Clone): ClonePort | undefined =>
  clone.ports.find((entry) => entry.role.start !== undefined && entry.role.url !== null);

/**
 * `dev-browser-default` and `dev-browser-chrome`: show the clone's dev server in a browser.
 *
 * A server already listening on the clone's port is left alone; otherwise it is started the way
 * the runner's server row starts it (`startRoleServer`, so the port is fixed in front of the command),
 * and the browser is opened once the port answers.
 */
export const keyDevBrowser = (hangar: Hangar, ref: string, browser: string): void => {
  const target = DEV_BROWSERS[browser];
  if (target === undefined) {
    throw new CliError(`unknown browser "${browser}"`, 'Try default or chrome.');
  }
  const clone = requireClone(hangar, ref);
  const entry = devServerEntry(clone);
  const url = entry === undefined ? undefined : roleUrl(entry);
  if (entry === undefined || url === undefined) {
    throw new CliError(`${clone.name}: no port role has both a \`start\` command and a URL`);
  }
  const listening = (): boolean => listenersOn([entry.port])?.has(entry.port) === true;
  if (!listening()) {
    const server = tmuxServer(hangar);
    if (!server.hasSession(clone)) {
      throw new CliError(
        `${clone.name}: no tmux session to start ${entry.role.label} in`,
        `\`hangar open ${String(clone.index)}\` builds it first.`,
      );
    }
    // A second press while the first start still compiles waits for it rather than starting again.
    if (rolePanes(server, clone, entry.role.id).some((p) => !p.idle)) {
      say(
        hangar,
        clone,
        `${clone.name}: ${entry.role.label} is still starting in its window -- the browser opens when it answers`,
      );
    } else {
      const started = startRoleServer(server, clone, entry.role.id);
      if (!started.includes('starting')) throw new CliError(started);
      say(hangar, clone, `${started} -- the browser opens when it answers`);
    }
    for (let waited = 0; waited < DEV_SERVER_WAIT_MS && !listening(); waited += 500) {
      sleepSync(500);
    }
    if (!listening()) {
      throw new CliError(
        `${clone.name}: ${entry.role.label} did not answer on ${String(entry.port)} within ${String(DEV_SERVER_WAIT_MS / 1000)}s`,
        'Its window shows why; the browser was not opened.',
      );
    }
  }
  if (!platform().openExternally(url, target.app)) {
    throw new CliError(`${clone.name}: could not open ${url} in ${target.label}`);
  }
  say(hangar, clone, `${clone.name}: opened ${url} in ${target.label}`);
};

// ---- compare-default --------------------------------------------------------------------------

/**
 * `compare-default`: fetch the default branch from origin, then have the clone's VS Code window
 * open GitLens's compared references with the working tree against it.
 *
 * The comparison is GitLens's own `gitlens.compareWith` run with both references given, which it
 * takes without asking anything (an empty `ref1` is the working tree); the window's mailbox
 * watcher runs it, because only code inside VS Code can call a command there. Fetching first is
 * what makes `origin/<default>` the branch as it is now rather than as it was at the last sync.
 */
export const keyCompare = (hangar: Hangar, ref: string): void => {
  const clone = requireClone(hangar, ref);
  const branch = requireDefaultBranch(hangar, { persist: true });
  const base = `origin/${branch}`;
  const driver = editorsToOpen(hangar).find((d) => d.openFile !== undefined);
  if (driver === undefined) throw new CliError(`no configured editor can open ${clone.name}`);
  const fetched = git(clone.path, ['fetch', '--prune', 'origin', branch]);
  if (!fetched.ok)
    throw new CliError(`${clone.name}: could not fetch ${base}`, fetched.stderr.trim());
  const open = ideWindowOpen(clone);
  postIdeMessage(clone, { kind: 'compare', ref1: '', ref2: base, at: Date.now() });
  const raised = driver.launch(clone);
  if (raised?.note !== undefined) throw new CliError(raised.note);
  say(
    hangar,
    clone,
    open
      ? `${clone.name}: comparing the working tree with ${base} in ${driver.label}`
      : `${clone.name}: starting ${driver.label} -- it opens the comparison with ${base} once it is up`,
  );
};
