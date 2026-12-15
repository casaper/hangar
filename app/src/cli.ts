import { readFileSync } from 'node:fs';

import { Command, Option, type CommandUnknownOpts } from '@commander-js/extra-typings';
import pc from 'picocolors';

import { addClone } from './commands/add-clone.ts';
import { allow } from './commands/allow.ts';
import { exec, splitExecArgv } from './commands/exec.ts';
import { install } from './commands/install.ts';
import { browse } from './commands/browse.ts';
import { checkoutDefault } from './commands/checkout-default.ts';
import { up, type UpOptions } from './commands/up.ts';
import { down, type DownOptions } from './commands/down.ts';
import { coloursChange, coloursList, coloursSync } from './commands/colours.ts';
import { configSchema, configShow, configValidate } from './commands/config.ts';
import { doctor } from './commands/doctor.ts';
import { edit, type EditOptions } from './commands/edit.ts';
import { jiraHook } from './commands/jira.ts';
import {
  keyEdit,
  keyFetch,
  keyGate,
  keyHelp,
  holdOnFailure,
  keyBg,
  keyPalette,
  type KeyPaletteOptions,
  keyPr,
  keyPaste,
  keyPlan,
  keyActivePlan,
  keyFinderDir,
  keyCompare,
  keyDevBrowser,
  keyReplyWatch,
  keyResponse,
  keyCheckout,
  keyReviewers,
  keyTicketReview,
  keyTarget,
  keyWaypoint,
  keyRun,
  keyTicket,
  type KeyRunOptions,
} from './commands/key.ts';
import { keyRootEdit, keyRootPalette } from './commands/root-keys.ts';
import { jiraPlan } from './commands/jira-plan.ts';
import { golden } from './commands/dev.ts';
import { list } from './commands/list.ts';
import { mcp } from './commands/mcp.ts';
import { closeClones, type CloseOptions } from './commands/close.ts';
import { open, opensOnNewBranch, type OpenOptions } from './commands/open.ts';
import { reloadClones, type ReloadOptions } from './commands/reload.ts';
import { scrub } from './commands/scrub.ts';
import { skillsList, skillsSync } from './commands/skills.ts';
import { bookmarksSync } from './commands/bookmarks.ts';
import { prCreate, prRefresh, prUpdate } from './commands/pr.ts';
import { push } from './commands/push.ts';
import { prTarget } from './commands/pr-target.ts';
import { ports, portsPin, portsTake, portsUnpin } from './commands/ports.ts';
import { removeClone } from './commands/remove-clone.ts';
import { resume } from './commands/resume.ts';
import { setup } from './commands/setup.ts';
import {
  serversKill,
  serversList,
  serversPrune,
  serversStart,
  serversStop,
  type KillOptions,
  type PruneOptions,
  type ServersListOptions,
  type StartOptions,
  type StopOptions,
} from './commands/servers.ts';
import { status } from './commands/status.ts';
import { teachRg } from './commands/teach-rg.ts';
import { keyIdeConnect } from './commands/ide-connect.ts';
import { sync } from './commands/sync.ts';
import { catchUp } from './commands/catch-up.ts';
import { rebranch } from './commands/rebranch.ts';
import { tmpMerge } from './commands/tmp.ts';
import { syncEditor } from './commands/vscode.ts';
import { ciJobs, ciLog, ciStatus, ciTests } from './commands/ci.ts';
import type { EditorKind } from './editor/index.ts';
import {
  CONFIG_FILENAME,
  EXAMPLE_CONFIG_FILENAME,
  findHangar,
  loadHangar,
  loadHangarTolerant,
  ROOT_ENV_KEY,
  tryLoadHangar,
} from './config/load.ts';
import type { Hangar } from './hangar.ts';
import { CliError } from './exec.ts';

/**
 * `hangar` -- fleet-level orchestration for a hangar's clones.
 *
 * This is the ONLY place allowed to end the process; every command signals failure by
 * throwing a CliError, which is rendered here as a message rather than a stack trace.
 */
/**
 * The CLI's version, read from `app/package.json` rather than repeated here.
 *
 * A literal here would be a second copy of the version that nothing keeps in step with
 * `app/package.json`. Reading it is the only way the two cannot disagree.
 *
 * The cast is not decoration -- `JSON.parse` returns `any`, which `strictTypeChecked` rejects.
 * The cost is one small synchronous read per invocation, `jira hook` included.
 */
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const program = new Command()
  .name('hangar')
  .description(
    'Orchestration for one hangar: a directory holding a fleet of full clones of one repo.\n\n' +
      'Clones are discovered from the filesystem; their colour and their ports are pure\n' +
      'functions of the clone index, so adding or removing one needs no bookkeeping.',
  )
  .version(version)
  /*
   * The hangar to act on. Precedence is --hangar > the upward walk from cwd > HANGAR_ROOT,
   * and NOT commander's `.env()`, which would collapse the flag and the variable onto one
   * level and lose that ordering. The walk outranks the variable deliberately: a shell
   * carrying HANGAR_ROOT for one hangar while sitting in another would act on the wrong
   * repo's clones.
   */
  .option('--hangar <path>', 'the hangar root to operate on (default: nearest above cwd)')
  .hook('preAction', (thisCommand, actionCommand) => {
    resolveForCommand(commandPath(actionCommand), thisCommand.opts().hangar);
  })
  /*
   * Commander prints only the FIRST alias, in both the command listing and the usage line
   * (`ide|editor`), which would leave any further alias documented nowhere a reader looks,
   * including in the help for the very command they typed. Both are rebuilt here with every
   * alias in them. The argument suffix in
   * the term is reproduced by hand because commander's `humanReadableArgName` is internal.
   */
  .configureHelp({
    subcommandTerm: (cmd) => {
      const args = cmd.registeredArguments
        .map((arg) => {
          const name = arg.variadic ? `${arg.name()}...` : arg.name();
          return arg.required ? `<${name}>` : `[${name}]`;
        })
        .join(' ');
      return [
        allNames(cmd),
        ...(cmd.options.length > 0 ? ['[options]'] : []),
        ...(args === '' ? [] : [args]),
      ].join(' ');
    },
    commandUsage: (cmd) => {
      const ancestors: string[] = [];
      for (let parent = cmd.parent; parent !== null; parent = parent.parent) {
        ancestors.unshift(parent.name());
      }
      return [...ancestors, allNames(cmd), cmd.usage()].join(' ');
    },
  });

/** `ide|editor` -- every name a command answers to, in declared order. */
const allNames = (cmd: CommandUnknownOpts): string => [cmd.name(), ...cmd.aliases()].join('|');

/**
 * A command's full path, e.g. `ide vscode sync`. Commander gives the leaf; the parents carry
 * the rest, and the root program's own name is not part of it.
 */
const commandPath = (leaf: CommandUnknownOpts): string => {
  const parts: string[] = [];
  let cmd: CommandUnknownOpts = leaf;
  while (cmd.parent !== null) {
    parts.unshift(cmd.name());
    cmd = cmd.parent;
  }
  return parts.join(' ');
};

/**
 * Commands that must run where no `hangar.config.yaml` exists yet.
 *
 * `setup` writes the file, so requiring it would be circular. `jira hook` is a Claude Code
 * `PreToolUse` hook with a FAIL-OPEN contract -- it exits 0 and stays silent when it cannot
 * help -- and a non-zero exit from a PreToolUse hook can block the tool call it was meant to
 * accelerate. Neither exemption is a convenience; both are the difference between a clear
 * error and a broken clone session.
 */
const NEEDS_NO_CONFIG: readonly string[] = ['setup', 'jira hook'];

/**
 * Refuse to do anything in a directory that is not a hangar.
 *
 * The marker file IS the hangar -- ports, colours, the forge, the tracker and the editors all
 * come from it -- so acting without one would mean acting on schema defaults while looking like
 * a configured run. `hangar.config.yaml` is also untracked by design (it names one machine's
 * paths and token variables), so a fresh checkout of a hangar repo has none, and this is the
 * message that says what to do about it.
 *
 * EXISTENCE only, deliberately, not validity: `hangar config validate` and `hangar doctor` exist
 * to report an invalid config, and a gate that parsed it would stop them before they could.
 */
const TOLERATES_INVALID_CONFIG: readonly string[] = [
  'doctor',
  'config show',
  'config validate',
  'config schema',
  // Not a reporting command, and the one entry here that is not. It needs the root and the id
  // and nothing else, so a config too broken to parse should not also cost the hangar session
  // that is where a person would go to fix it.
  'up',
];

/**
 * The hangar for this invocation, resolved ONCE in `preAction` and handed to the action.
 *
 * This module-level slot is the handoff between commander's hook and its action -- two separate
 * callbacks, so there is nowhere else to put it. It is deliberately the only one: no library
 * module reads it, every command takes the value as an argument and passes it down, and `Clone`
 * carries a back-reference. That is what lets two hangars be rendered in one process, which
 * `pnpm golden` does on every run.
 */
let resolved: Hangar | undefined;

const requireHangar = (): Hangar => {
  if (resolved === undefined) {
    // Unreachable through the CLI: `preAction` runs before every action, so this would mean a
    // command was registered on some other program than the one carrying the hook.
    throw new CliError('internal: the hangar was never resolved for this command');
  }
  return resolved;
};

/**
 * Resolve the hangar, or refuse in a directory that is not one.
 *
 * The marker file IS the hangar -- ports, colours, the forge, the tracker and the editors all
 * come from it -- so acting without one would mean acting on schema defaults while looking like
 * a configured run. `hangar.config.yaml` is also untracked by design (it names one machine's
 * paths and token variables), so a fresh checkout of a hangar repo has none, and this is the
 * message that says what to do about it.
 *
 * Three commands exist to REPORT on the config and so must survive one that will not parse;
 * they are resolved tolerantly, with `Hangar.configFellBack` recording that the values are the
 * schema's rather than the developer's. `hangar-internals/reference/config.md` states the rule
 * this preserves: absence is a gate, invalidity is a report.
 */
const resolveForCommand = (path: string, flag: string | undefined): void => {
  const opts = { cwd: process.cwd(), flag, env: process.env[ROOT_ENV_KEY] };

  if (NEEDS_NO_CONFIG.includes(path)) {
    // `setup` writes the file, so requiring it would be circular; `jira hook` must fail open.
    // Neither may throw on an absent hangar, so both get whatever is actually there.
    resolved = tryLoadHangar(opts);
    return;
  }

  if (findHangar(opts) === undefined) {
    throw new CliError(
      `no ${CONFIG_FILENAME} here or in any parent directory, so this is not a hangar`,
      `Run \`hangar setup\` to write one, or start from the committed example:\n` +
        `         cp ${EXAMPLE_CONFIG_FILENAME} ${CONFIG_FILENAME}`,
    );
  }
  resolved = TOLERATES_INVALID_CONFIG.includes(path) ? loadHangarTolerant(opts) : loadHangar(opts);
};

program
  .command('list')
  .description('List every clone with its branch, issue key, pull request and last commit')
  .option('--no-refresh', 'draw the cached pull-request state; ask Bitbucket for nothing')
  .action(async (options: { refresh?: boolean }) => {
    await list(requireHangar(), options);
  });

const portsCommand = program
  .command('ports')
  .description('Show the port map of every clone')
  .option('--json', 'machine-readable output')
  .action((options) => {
    ports(requireHangar(), options);
  });

portsCommand
  .command('pin')
  .description('Hold clones on the ports their .env.local names now, whatever the formula says')
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'every clone')
  .option('-n, --dry-run', 'print what would be pinned, and pin nothing')
  .action((clones: string[], options) => {
    portsPin(requireHangar(), clones, options);
  });

portsCommand
  .command('unpin')
  .description(
    'Release one clone to the current port formula; `doctor <clone> --fix` then moves it',
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('-n, --dry-run', 'print the ports it would move to, and change nothing')
  .action((clone, options) => {
    portsUnpin(requireHangar(), clone, options);
  });

portsCommand
  .command('take')
  .summary("Move a clone onto an idle slot's ports, swapping the clone that held them")
  .description(
    [
      "Slots are the first `ports.slots` clones' port sets -- the ports something outside the hangar allows by name, such as an identity provider's redirect hosts. This moves every port of the clone onto a slot whose holder is serving nothing, and moves the holder onto the ports the clone left (or home, when nothing else claims them). Its own home slot is tried first, then the lowest.",
      "Both clones' .env.local, health-check allows and CLAUDE.local.md are rewritten. The same command on the other clone swaps them back, and a clone back on its own formula keeps no pin.",
    ].join('\n\n'),
  )
  .argument('<clone>', 'clone name, e.g. clone_10 (or just 10)')
  .option('--slot <n>', 'take this slot rather than the first free one')
  .option('-n, --dry-run', 'print the swap, and change nothing')
  .action((clone: string, options) => {
    portsTake(requireHangar(), clone, options);
  });

program
  .command('scrub')
  .description(
    'Report text under tmp/ that names this fleet: drafts, issue text, reproduction cases',
  )
  .addHelpText(
    'after',
    "\nReports and changes nothing. A clone session can see the whole fleet and almost none of it is the managed repo's subject -- a draft that says \"this clone's own node_modules\", or reproduction steps naming one clone's dev-server port, cannot be followed by a reader who has one checkout. Scans the shared store and every clone's own tmp/, deduplicated, since that is where issue text is drafted and where it goes out verbatim.",
  )
  .option('-q, --quiet', 'say nothing unless something was found (for the SessionEnd hook)')
  // No default value: commander would then set `recent` on EVERY run, limiting a hand-run
  // scrub -- whose interesting answer is the whole store -- to a day, with no way to lift it.
  // The SessionEnd hook passes a bare `--recent`, which is the 24 hours below.
  .option(
    '--recent [hours]',
    'only files changed in the last N hours (24 when no N), so a backlog is not re-reported every session',
  )
  .action((options: { quiet?: boolean; recent?: string | boolean }) => {
    const recentHours =
      options.recent === undefined
        ? undefined
        : Number(options.recent === true ? 24 : options.recent);
    scrub(requireHangar(), {
      quiet: options.quiet,
      recentHours:
        recentHours !== undefined && Number.isFinite(recentHours) ? recentHours : undefined,
    });
  });

program
  .command('status')
  .description(
    'Show the status and setup of a clone, or of every clone: branch, sync, Jira, PR, ports, servers',
  )
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2); defaults to every clone')
  .option('-a, --all', 'show every clone')
  .option('-f, --fetch', 'fetch first, so the sync answer is authoritative')
  .action((clone, options) => {
    status(requireHangar(), clone, options);
  });

const servers = program
  .command('servers')
  .description('The long-running servers the clones are running: what is up, and what escaped');

servers
  .command('list')
  .summary('Show every dev server the fleet is running, and every one nothing recorded')
  .description(
    [
      "What each clone is serving, from two independent facts: the pid files its repo's own tooling writes, and what is actually listening on the ports this hangar assigned that clone.",
      "The two disagreeing is the point. A port with a listener that no pid file names is a server the tracking lost; one listening on a port no clone was assigned is reported with the process that started it, because an editor starting its own language server or test runner inside a clone is normal and is not something to go killing; and one listening on ANOTHER clone's port is the failure worth catching, since every clone falls back to the same port when its environment is missing, and a test run then quietly verifies the wrong checkout.",
      'It reads and changes nothing. With no clone named it reports the whole fleet.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2); defaults to every clone')
  .option('-a, --all', 'report every clone')
  .option('--stale', 'show only what wants a look: untracked, stray, crossed and stale')
  .option('--roles', 'add the port role each server is on, which its own name rarely matches')
  .action((clones: string[], options: ServersListOptions) => {
    serversList(requireHangar(), clones, options);
  });

servers
  .command('start')
  .summary("Start a clone's dev servers in its own tmux windows")
  .description(
    [
      "Starts the servers a port role declares a `start` command for, each in a window of that clone's own tmux session, so the output is somewhere you can go and look and the server outlives the command that started it.",
      "The port is set in front of the command rather than left to the clone's environment. Every clone falls back to the same port when that environment is missing, so a clone whose direnv did not load would otherwise serve on clone 1's port and quietly answer for the wrong checkout — which is exactly what `hangar servers list` reports as crossed.",
      'It needs the clone to have a session already, because building one here would give it a server window and none of the roles `hangar open` creates. A role already serving, or one whose window has something running, is left alone and said so; a role window left idle by a stopped server is closed and replaced.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'every clone')
  .option('--role <id...>', 'only these port roles; the default is every role that declares one')
  .option('-n, --dry-run', 'print what would start, and start nothing')
  .action((clones: string[], options: StartOptions) => {
    serversStart(requireHangar(), clones, options);
  });

servers
  .command('stop')
  .summary('Stop the dev servers running in a clone’s own tmux windows')
  .description(
    [
      'The counterpart of `hangar servers start`: for each port role that declares a `start` command, C-c in that role’s window, a wait for the shell to come back, then the window closed -- what a person stopping it by hand would do, and what lets the next start open a fresh one.',
      'A role that is not running is said so and is not an error. A server listening on the role’s port with no window is refused and left alone: it was started somewhere a window cannot stop, which is `hangar servers kill`’s.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'every clone')
  .option('--role <id...>', 'only these port roles; the default is every role that declares one')
  .option('-n, --dry-run', 'print what would stop, and stop nothing')
  .action((clones: string[], options: StopOptions) => {
    serversStop(requireHangar(), clones, options);
  });

servers
  .command('kill')
  .summary('Stop dev servers a clone is running')
  .description(
    [
      'Stops what `hangar servers list` found, by clone, by role, by pid-file name, or by pid.',
      "A stray -- something listening inside a clone on a port no clone was assigned -- is stopped only when its pid is named, because the commonest stray is the editor's own helper and stopping those is not what anyone means by stopping their dev servers.",
      'It refuses rather than guess: a process whose working directory cannot be read, or is outside this hangar, is never signalled, because a pid is a number the system reuses and the wrong one belongs to somebody else. It sends SIGTERM, waits, then re-checks whether the port actually came free, since a server often has children of its own that may keep hold of it.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'every clone')
  .option(
    '--role <id...>',
    'only servers on these port roles (not a silent or stale record, which has no port)',
  )
  .option('--name <stem...>', 'only servers recorded under these pid-file names, e.g. ng_serve')
  .option('--pid <pid...>', 'only these processes — the only way to stop a stray')
  .option('--force', 'send SIGKILL instead of SIGTERM, which a process cannot decline')
  .option('-n, --dry-run', 'print what would be stopped, and stop nothing')
  .option('-y, --yes', 'do not ask first')
  .action((clones: string[], options: KillOptions) => {
    serversKill(requireHangar(), clones, options);
  });

servers
  .command('prune')
  .summary('Remove pid files whose process is gone')
  .description(
    [
      'A wrapper killed with a signal it cannot handle leaves its pid file behind, and the next start is then refused by a record of a server that is not there.',
      'Only a file that still names the same dead process is removed: one rewritten by a server that restarted while this was scanning is left exactly where it is.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2); defaults to every clone')
  .option('-a, --all', 'every clone')
  .option('-n, --dry-run', 'print what would be removed, and remove nothing')
  .action((clones: string[], options: PruneOptions) => {
    serversPrune(requireHangar(), clones, options);
  });

program
  .command('browse')
  .summary("Open a clone's ticket or pull request in the browser, or its ticket folder")
  .description(
    [
      "Opens what a clone's branch says it is working on: the tracker issue whose key is in the branch name, or the pull request for that branch. `hangar status` prints both as text; this one hands them to the browser.",
      "It is also what a click on the clone's tmux bar runs. tmux cannot put a real hyperlink in a status line, so the bar marks the ticket and the pull request as clickable regions and binds a click to this command — which is why the clone is an argument rather than the one you are standing in.",
      'The pull request is asked of Bitbucket only when it is not already known, and the answer is remembered per branch. That is what lets the bar name the number without ever making the network call itself, and it means the first `browse pr` on a new branch is the slow one.',
      "`tmp` opens the ticket's own directory under the clone's `tmp/` — the cached records and attachments — in the file manager (Finder, on macOS). `C-b C-f` inside a clone's tmux window runs it. A ticket with no directory there yet is refused rather than opening `tmp/` itself.",
      'Nothing to open is an error, not a warning, so the keys and the click that run this can tell a press that opened something from one that did not.',
    ].join('\n\n'),
  )
  .argument('<what>', 'ticket, pr or tmp')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('-n, --dry-run', 'print the URL and open nothing')
  .action(async (what, clone, options) => {
    await browse(requireHangar(), what, clone, options);
  });

program
  .command('sync')
  .summary('Bring a clone up to date with what its pull request targets')
  .description(
    [
      'Bring a clone up to date with whatever its pull request targets, stashing and restoring your work around the integration.',
      '`sync` decides the strategy for itself: it rebases only your own branch with a linear history since it forked, and merges anything else, because rebasing a branch someone else started rewrites their commits. `--strategy` forces one, and forcing a rebase over that rule says so in the output.',
      "The TARGET is whatever the branch's open pull request points at, which is not always the default branch. `--onto <ref>` overrides it.",
    ].join('\n\n'),
  )
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'sync every clone (skips clones with a live Claude session)')
  .option('-n, --dry-run', 'show the resolved target and chosen strategy, and change nothing')
  .option('--no-session-notify', 'do not type pause/closing messages into live Claude sessions')
  .option('--include-busy', 'with --all, also sync clones that have a live Claude session')
  .option('--onto <ref>', 'integrate onto this ref instead, skipping the pull-request lookup')
  .addOption(
    new Option(
      '--strategy <how>',
      'force the integration strategy (the default is decided from the branch)',
    ).choices(['rebase', 'merge']),
  )
  .action(async (clone, options) => {
    await sync(requireHangar(), clone, options);
  });

program
  .command('catch-up')
  .summary(
    'Rebase the unpublished branch you are on onto its target, keeping your uncommitted diff',
  )
  .description(
    [
      'Stash the uncommitted diff, fetch, rebase onto what the branch will be merged into, and put the diff back -- staged as it was wherever that still applies. Meant to be run by the clone session itself: every other session in the clone is paused, the caller is not.',
      'Every conflict comes back to the caller rather than to a headless resolver: exit 4 lists the files, and `--continue` carries on once they are resolved. Exit 3 means the branch is already on origin or has a pull request, and nothing was changed; exit 5 means a test run is still writing into the clone. `--abort` puts everything back.',
    ].join('\n\n'),
  )
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2); defaults to the clone you are in')
  .option('--continue', 'carry on after resolving the conflicts the last run stopped on')
  .option('--abort', 'abandon the catch-up and put the branch and the diff back as they were')
  .option('--onto <ref>', 'rebase onto this ref instead of the pull-request target')
  .option('-n, --dry-run', 'show the target and what would be stashed, and change nothing')
  .action(async (clone, options) => {
    process.exitCode = await catchUp(requireHangar(), clone, options);
  });

program
  .command('checkout')
  .summary("Fetch, check out the repo's default branch and bring it up to date")
  .description(
    [
      "Fetch everything, then check out the repo's default branch and bring it up to date.",
      'Which branch that is comes from `forge.defaultBranch` in `hangar.config.yaml` — detected from git the first time anything needs it and recorded there, so the question is asked once per hangar and no command falls back to `master`.',
      'It refuses rather than carry uncommitted changes onto the default branch. A branch that is merely behind is fast-forwarded; one that has diverged — commits of its own and origin’s — is rebased, which is `git pull --rebase` with the fetch already paid for. A rebase that conflicts is left for you, with `--continue` and `--abort` named.',
    ].join('\n\n'),
  )
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2)')
  .option('-a, --all', 'every clone (skips clones with a live Claude session)')
  .option('-n, --dry-run', 'show what would happen, and fetch and change nothing')
  .option('--include-busy', 'do not ask about, or skip, clones with a live Claude session')
  .option('--stash', 'stash modified files first and apply them again once it is up to date')
  .action((clone, options) => {
    checkoutDefault(requireHangar(), clone, options);
  });

program
  .command('jira-plan')
  .summary('Start a ticket in a free clone: default branch, commit gate armed, agent planning')
  .description(
    [
      'Finds a free clone, puts it on its repo’s default branch, fetched and up to date, arms the commit gate for the ticket, and starts Claude Code there with `tracker.planPrompt` as its first prompt — the repo’s own planning skill, which cuts the ticket’s branch later and finds the gate waiting: the gate locks the first branch naming the ticket that is checked out.',
      'Free means on the default branch, on a branch whose pull request is merged, or untouched for 3 weekdays (Saturday and Sunday do not count; a `hangar` sync does not count as a touch). A clone with any uncommitted or untracked file, a commit no remote has, a half-applied rebase, a gate armed for another ticket, or a Claude Code session outside its Claude Code window is never free. A clone whose Claude Code window is idle is taken before one where a session would have to end, and ending one is asked about first.',
      'An open clone keeps its windows: only what runs in its Claude Code window is ended, and the new `claude` is started in the shell left there. A clone that is not open is opened, with that command in its Claude Code window.',
    ].join('\n\n'),
  )
  .argument('<key>', 'the ticket key, e.g. ABC-123')
  .option('-y, --yes', 'do not ask before ending a Claude Code session in the chosen clone')
  .option('-n, --dry-run', 'print every clone’s verdict and the steps, and change nothing')
  .action(async (key: string, options: { yes?: boolean; dryRun?: boolean }) => {
    await jiraPlan(requireHangar(), key, options);
  });

program
  .command('open')
  .summary('Open clones in their own tmux sessions, on the branch each one has')
  .description(
    [
      "Open each clone in one terminal tab of its own, attached to that clone's tmux session — one tmux window per `terminal.tabs[]` role. A clone that is already open is brought forward rather than opened twice, and a clone whose tab was closed reattaches to the session it still has, with whatever was running in it. `-e` also opens every editor `editor.kinds` lists; `hangar edit` is the same thing on its own.",
      "Each clone opens on the branch it already has — reopening a clone is usually going back to what it was doing. `-c` first fetches each clone and puts it on its repo's default branch, up to date, for starting something new; `--branch <name>` puts it on that branch instead. Either way a clone whose tree cannot be moved (uncommitted work, a half-applied rebase, a live Claude session) is opened as it is with a warning.",
      "`--resume-last` starts the Claude Code window as `claude --resume` of the clone's most recently active session, in the directory that session was started in. Only a window this run creates is affected; a clone whose last session is gone, or may still be running somewhere, gets a fresh one with a warning.",
      "The sessions live on this hangar's own tmux socket, so nothing here touches the tmux you run for your own work. `hangar doctor` prints the socket name.",
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2) — opened in ascending order')
  .option('--all', 'open every clone in the fleet')
  .option('--no-claude', 'do not start Claude Code in any of the clone’s windows')
  .option('-r, --resume-last', "resume the clone's last Claude Code session instead of a fresh one")
  .option('-e, --editor', 'also open the clone in every configured editor')
  .option('--tab', 'a tab beside the terminal it was run from (the default)')
  .option('--window', 'a window of its own instead of a tab')
  .option('-c, --checkout', "fetch and check out the repo's default branch, up to date, first")
  .option('-b, --branch <name>', 'fetch and check out this branch first')
  .option('--include-busy', 'check the branch out even in a clone with a live Claude session')
  .option('-n, --dry-run', 'print every decision — branch, windows, editors — and change nothing')
  .action((clones: string[], options: { tab?: boolean; window?: boolean } & OpenOptions) => {
    if (options.tab === true && options.window === true) {
      throw new CliError('--tab and --window are the two answers to one question, so pick one');
    }
    if (options.resumeLast === true && options.claude === false) {
      throw new CliError('--resume-last resumes Claude Code, and --no-claude starts none');
    }
    if (options.includeBusy === true && !opensOnNewBranch(options)) {
      throw new CliError(
        '--include-busy governs a checkout, and nothing is checked out here',
        'Add -c for the default branch, or --branch <name>.',
      );
    }
    const placement = options.window === true ? 'window' : options.tab === true ? 'tab' : undefined;
    open(requireHangar(), clones, {
      ...options,
      ...(placement === undefined ? {} : { placement }),
    });
  });

program
  .command('edit')
  .summary('Open clones in their configured editors, and nothing else')
  .description(
    [
      'Open each clone in every editor `editor.kinds` lists. It is the editor half of `hangar open` on its own: no branch is fetched or checked out, no tmux session is created and no terminal window is opened.',
      "That is also what makes it safe to bind to a key: `C-b C-e` inside a clone's tmux window opens a picker over the clone's files whose first row, `(workspace)`, is this command for that clone, without naming an index. `C-b C-k` lists every hangar key.",
      'An editor that lives inside a terminal — `vim` with no GUI build — is the one kind this cannot open, because it needs a tmux window to live in. It is named and skipped; `hangar open <clone> -e` is what puts it there.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2) — opened in ascending order')
  .option('--all', 'open every clone in the fleet')
  .option('-n, --dry-run', 'print every editor that would be opened, and open none of them')
  .action((clones: string[], options: EditOptions) => {
    edit(requireHangar(), clones, options);
  });

program
  .command('close')
  .summary('Close a clone: its editor window, its Claude session and its tmux session')
  .description(
    [
      "The other end of `hangar open`. The editor window is closed, the clone's tmux session is killed — every window in it, and the Claude Code session running in one of them — and the plans that session cannot collect for itself are collected.",
      'There is **one tmux server per hangar, not one per clone**, so this kills the clone SESSION and never the server: `kill-server` would end every other clone in the fleet. The server goes away on its own once its last session closes, which is also what makes the next `hangar open` read a freshly generated conf.',
      'It refuses to close the clone whose own session you typed this in — that would kill the terminal mid-command — and `--force` is the way past that. Anything else worth knowing (a live Claude session, a dev server that dies with it) is named in one confirmation, which `-y` skips.',
      'Closing an editor window needs macOS and Accessibility permission for the terminal `hangar` runs from. Without either, the window stays open and the command says so, in one line, and does everything else.',
      'Once the confirmation is answered the command returns, and a detached `hangar close` does the work: its log is in `.hangar/logs/`, and it says when it is done with a desktop notification and a tmux message. `--wait` does the work in the foreground instead.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2) — closed in ascending order')
  .option('--all', 'close every clone in the fleet')
  .option('--no-editor', 'leave every editor window open')
  .option('-y, --yes', 'do not ask, even when a live session or a dev server dies with it')
  .option('--force', "close it even when this command is running inside that clone's session")
  .option('-n, --dry-run', 'print every decision and close nothing')
  .option('--wait', 'do the work in the foreground instead of in a detached child')
  .addOption(new Option('--background-child', 'this run is that detached child').hideHelp())
  .action((clones: string[], options: CloseOptions) => {
    closeClones(requireHangar(), clones, options);
  });

program
  .command('reload')
  .summary('Put an open clone back on current config, without closing it')
  .description(
    [
      'Re-executes `clone-tmux.conf` on the live tmux server, restarts each idle shell so it re-runs direnv and picks up the current PATH and prompt, and restarts Claude Code in the same conversation it was already in — so a config change reaches a clone you are working in.',
      '**This is the path `kill-server` used to be the only answer for.** `colours sync` writes the bar onto a running server but cannot reach a SERVER option, and two of the four settings Claude Code needs inside tmux are server options. `source-file` re-executes the whole conf, `set -s` included, with nothing interrupted. `extended-keys` and `focus-events` are negotiated when a client attaches, so those two still want the tab reopened.',
      "A pane running anything other than a shell — a dev server, a test run — is left alone and named. Claude Code's pane is the exception: it is what holds the settings and `CLAUDE.md` read once at start-up, so it is restarted with `--resume <session-id>` and the conversation continues. `--no-claude` leaves it running and `--no-shells` leaves the shells alone.",
      '`--close-claude` ends Claude Code instead of restarting it, and leaves a fresh shell in its window — a clean slate for a new session. Nothing comes back to run its `SessionEnd` hook, so the plans and `tmp/` collection `close` does runs here too.',
    ].join('\n\n'),
  )
  .argument('[clones...]', 'clone names, e.g. clone_02 (or just 2) — reloaded in ascending order')
  .option('--all', 'reload every open clone in the fleet')
  .option('--no-shells', 'leave every idle shell pane as it is')
  .option('--no-claude', 'leave Claude Code running, on the settings it started with')
  .option(
    '--close-claude',
    'end Claude Code and leave a shell in its window, instead of restarting it',
  )
  .option('--no-editor', "do not rewrite the editors' per-clone artifacts")
  .option('-y, --yes', 'do not ask before restarting or ending Claude Code')
  .option('-n, --dry-run', 'print every decision and reload nothing')
  .action((clones: string[], options: ReloadOptions) => {
    if (options.closeClaude === true && options.claude === false) {
      throw new CliError(
        '--close-claude and --no-claude ask for opposite things',
        'Pick one: --close-claude ends Claude Code, --no-claude leaves it running.',
      );
    }
    reloadClones(requireHangar(), clones, options);
  });

program
  .command('up')
  .summary(
    'Open the hangar session: Claude Code in the hangar mode and a shell, in one tmux window',
  )
  .description(
    [
      'Create the hangar’s own tmux session if there is none, and attach this terminal to it. A fresh session has Claude Code in the hangar mode in window 1 and a plain shell at the hangar root in window 2, and lands on the shell. When the session is already running, `hangar up` only attaches to it, from any terminal.',
      'The session is a singleton, on a tmux socket of its own so a bare `tmux -L hangar-<id> ls` still lists exactly the clones. Inside it there is no limit on Claude Code: `C-b C` opens another Claude window in the hangar mode. Each runs the same `claude` you would type yourself at the hangar root. `-r` starts window 1 of a fresh session as the root’s last session, resumed into the mode; a session that may still be running elsewhere, or none at all, gets a fresh one with a warning.',
      'Run from the shell window it does everything but re-attach — the client is already here, so it says so. It opens no clone — `hangar open` does that, one decision per clone. `hangar down` is the other end.',
    ].join('\n\n'),
  )
  .option(
    '-r, --resume-last',
    'start window 1 of a fresh session as the root’s last session, resumed',
  )
  .option(
    '-n, --dry-run',
    'report whether the session would be created or attached, and change nothing',
  )
  .action((options: UpOptions) => {
    up(requireHangar(), options);
  });

program
  .command('down')
  .summary('Take the hangar session down, and with -k every clone too')
  .description(
    [
      'The other end of `hangar up`: the hangar session’s tmux server is killed, every Claude window and the shell together, whether this is typed inside that session or in any other terminal. The terminal you started `hangar up` from is left where it was before. The clones are left running.',
      '`-k` (`--kill-clones`) first closes every clone exactly as `hangar close --all` closes it — dev servers stopped, editor windows closed, its tmux session killed and its tmp merged.',
      'The hangar session goes LAST, because the shell window is on it: typed there, this command ends its own terminal, after everything else is done. Every live Claude Code session and dev server is named in ONE confirmation, which `-y` skips.',
      "It refuses inside a Claude Code session, and with `-k` inside a clone's own tmux session, where the clone pass would kill the terminal before the hangar session was reached.",
    ].join('\n\n'),
  )
  .option('-k, --kill-clones', 'close every clone too, before the hangar session')
  .option('--no-editor', 'with -k, leave every editor window open')
  .option('-y, --yes', 'do not ask, even when live sessions or dev servers end with it')
  .option('-n, --dry-run', 'print every decision and stop nothing')
  .action((options: DownOptions) => {
    down(requireHangar(), options);
  });

program
  .command('resume')
  .description("Pick one of a clone's past Claude Code sessions from a list and resume it")
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2); defaults to the clone you are in')
  .option('-n, --limit <count>', 'how many of the most recent sessions to list (0 = all)', '20')
  .action(async (clone, options) => {
    await resume(requireHangar(), clone, options);
  });

program
  .command('add-clone')
  .description('Create the next clone and wire it into the fleet completely')
  .option(
    '--no-install',
    'skip repo.install[] (the clone is not usable until you run `hangar install`)',
  )
  .addOption(new Option('--remote <url>', 'clone from a different URL').hideHelp())
  .action((options) => {
    addClone(requireHangar(), options);
  });

program
  .command('allow')
  .description('Let direnv load a clone: `direnv allow` in every directory of it with an .envrc')
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2); default: the clone you are in')
  .option('--all', 'every clone')
  .option('-n, --dry-run', 'print the directories without allowing any of them')
  .action((clone, options) => {
    allow(requireHangar(), clone, options);
  });

program
  .command('install')
  .description("Run the repo's declared install steps in a clone (repo.install[])")
  .argument('[clone]', 'clone name, e.g. clone_02 (or just 2)')
  .option('--all', 'every clone')
  .option('-n, --dry-run', 'print the steps without running any of them')
  .action((clone, options) => {
    install(requireHangar(), clone, options);
  });

/*
 * Registered with a variadic positional it deliberately does NOT read for the snippet.
 *
 * Commander swallows `--` and merges everything after it into `[clones...]`, so
 * `exec 1 3 -- git status -sb` reaches the action as `["1","3","git","status","-sb"]` -- a clone
 * ref and a snippet word are the same thing to it. `splitExecArgv` re-reads `process.argv` and
 * splits at the `--` itself, which is the house route for pass-through argv (`claude`, `up`).
 *
 * No `.allowUnknownOption()`: measured, commander already treats `--oneline` and `--watch` AFTER
 * a `--` as operands rather than unknown options, so the ordinary registration is enough.
 */
program
  .command('exec')
  .description("Run a shell snippet in selected or all clones, in each clone's root")
  .argument(
    '[clones...]',
    'clone names or indexes, e.g. 1 3 (everything after `--` is the snippet)',
  )
  .option('-a, --all', 'every clone')
  .option('-n, --dry-run', 'print what would run, and where, without running it')
  .option('--no-direnv', "do not load each clone's own direnv environment first")
  .option('--serial', 'one clone at a time, streaming live, in index order')
  .option('-j, --jobs <n>', 'how many clones to run at once (default: all of them)')
  .addHelpText(
    'after',
    [
      '',
      'Everything after `--` is the snippet, joined with single spaces and handed to your',
      'own $SHELL with -i, so your shell functions and aliases are available.',
      '',
      '  hangar exec --all -- git status -sb',
      '  hangar exec 1 3 -- git fetch --prune',
      '',
      'Quote the whole snippet as one argument when spacing matters -- your shell splits argv',
      'before hangar sees it:',
      '',
      '  hangar exec --all -- \'grep "two words" .\'',
      '',
      'An interactive shell costs several seconds to start, so clones run in parallel and each',
      "clone's output is printed as a block when it finishes. --serial streams instead.",
      'Snippets that prompt for input are not supported: stdin is closed, in parallel and serial alike.',
    ].join('\n'),
  )
  .action(async (_clones: string[], options) => {
    // Not `slice(3)`: the global `--hangar <path>` may precede the command, which would shift
    // it. The command token is the first bare `exec` in argv, and any `exec` inside the snippet
    // necessarily comes after it.
    const { refs, snippet } = splitExecArgv(process.argv.slice(process.argv.indexOf('exec') + 1));
    await exec(requireHangar(), refs, snippet, options);
  });

program
  .command('remove-clone')
  .description('Detach a clone from the fleet, and optionally delete it')
  .argument('<clone>', 'clone name, e.g. clone_04')
  .option('--delete', 'also delete the directory (guarded: uncommitted work, servers, sessions)')
  .option('--force', 'delete despite the guards — uncommitted work is NOT recoverable')
  .action((clone, options) => {
    removeClone(requireHangar(), clone, options);
  });

program
  .command('doctor')
  .description('Verify (and optionally repair) every untracked per-clone artifact')
  .argument('[clone]', 'clone to check; defaults to every clone')
  .option('-a, --all', 'check every clone')
  .option('--fix', 'repair the checks that are derivable from the clone index')
  .action((clone, options) => {
    doctor(requireHangar(), clone, options);
  });

program
  .command('setup')
  .description('Guided first-run: check the machine, then write hangar.config.yaml')
  .option('-y, --yes', 'accept every derived default without asking')
  .option('--origin <url>', 'the git origin URL — the one answer nothing can derive')
  .option('--id <name>', 'the hangar id, instead of deriving it from the directory name')
  .option('--preset <name>', 'port roles and per-clone variables: generic, node-web, sql-postgrest')
  .option('--force', 'rewrite an existing config')
  .option('-n, --dry-run', 'print what would be written and stop')
  .action(async (options) => {
    /*
     * `--hangar` names the directory to set UP, when it is given.
     *
     * Every other command resolves it through `preAction`, which cannot help here: `setup` is
     * in `NEEDS_NO_CONFIG` precisely because the marker file does not exist yet, so there is
     * no hangar to resolve. Reading the flag directly is what makes `setup` scriptable --
     * without it, `--hangar /somewhere` was accepted and silently ignored, and setup wrote its
     * config into the working directory instead. `pnpm golden` needs exactly that, and would
     * otherwise have written a config into `app/`.
     */
    const flag: unknown = program.opts().hangar;
    const root = typeof flag === 'string' ? flag : (resolved?.root ?? process.cwd());
    await setup(root, options);
  });

const config = program
  .command('config')
  .description("Inspect and validate this hangar's configuration");

config
  .command('show')
  .description('Print the configuration as the CLI sees it, every default applied')
  .action(() => {
    configShow(program.opts().hangar);
  });

config
  .command('validate')
  .description('Validate hangar.config.yaml and report every problem at once')
  .action(() => {
    configValidate(program.opts().hangar);
  });

config
  .command('schema')
  .description('Regenerate hangar.schema.json from the zod schema')
  .option('--check', 'fail if the committed schema is out of date instead of writing it')
  .option('--out <path>', 'write somewhere other than the hangar root')
  .action((options) => {
    configSchema(requireHangar(), options);
  });

program
  .command('teach-rg')
  .description("Have Claude Code make ripgrep the default search tool in a clone's instructions")
  .argument('<clone>', 'clone index, e.g. 2')
  .option('-n, --dry-run', 'print the prompt and stop')
  .option('-y, --yes', 'skip the confirmation')
  .action((clone, options) => {
    teachRg(requireHangar(), clone, options);
  });

const jira = program
  .command('jira')
  .description(
    'The shared ticket record store: one file per ticket, every cached name a link to it',
  );

jira
  .command('hook')
  .description('PreToolUse hook: serve a cached ticket from the record store instead of fetching')
  // No commander default: an unset flag has to fall through to `tracker.cache.ttlMinutes`, and
  // a default here made `opts.ttl` permanently set, so the config value was unreachable.
  .option('--ttl <minutes>', 'how old a stored record may be and still be served')
  .option('-n, --dry-run', 'decide without making any link')
  .option(
    '--explain',
    'say on stderr why nothing was served — a fail-open hook is otherwise silent',
  )
  .action((options) => {
    jiraHook(resolved, options);
  });

/*
 * A retired command, kept as a silent no-op. A clone still wired with the retired plans hook
 * runs `plans collect --quiet` at every session end until `doctor --fix` takes it out, and a
 * session started with the hook keeps it until it ends -- an unknown command would print an
 * error at every one of those exits. Hidden, so nothing promises it.
 */
program
  .command('plans', { hidden: true })
  .command('collect')
  .allowUnknownOption()
  .allowExcessArguments()
  .action(() => {
    // Nothing to collect: plans are committed with their work.
  });

const skills = program
  .command('skills')
  .description('Personal Claude Code skills this hangar keeps, and whether they have gone stale');

skills
  .command('list')
  .description('Each declared personal skill, whether it is linked, and whether it has drifted')
  .action(() => {
    skillsList(requireHangar());
  });

skills
  .command('sync')
  .description('Link ~/.claude/skills/<name> at this hangar’s tracked copy of each personal skill')
  .option('-n, --dry-run', 'print what would be linked, change nothing')
  .option('--adopt', 'replace a real directory with a link, only when its content already matches')
  .action((options) => {
    skillsSync(requireHangar(), options);
  });

const bookmarks = program
  .command('bookmarks')
  .description('Browser bookmarks for the fleet’s servers');

bookmarks
  .command('sync')
  .description(
    [
      'Make each bookmarked port role’s folder on the Bookmarks bar of Brave, Chrome and Firefox hold one link per clone',
      'Folders and labels come from ports.roles[].bookmark. A folder that exists is adopted: its links are matched by clone index, renamed and re-pointed in place, and anything else in it is removed. A browser that is not installed is skipped. Each browser must be closed to be written, because it holds its bookmarks in memory; when any of them is running nothing is written to any.',
    ].join('\n\n'),
  )
  .option('-n, --dry-run', 'print what would change, change nothing (works while a browser runs)')
  .option(
    '--profile <dir>',
    'the profile directory name, in every browser (default: Default for Brave and Chrome, the installation’s own for Firefox)',
  )
  .addOption(
    new Option('--browser <name>', 'which browser to update')
      .choices(['all', 'brave', 'chrome', 'firefox'])
      .default('all'),
  )
  .action(async (options) => {
    await bookmarksSync(requireHangar(), options);
  });

const ci = program
  .command('ci')
  .description(
    "What CI says about a clone's branch, read from Jenkins: which builds failed, the failed stage's log, and the failed tests. Read only -- every request is a GET, and nothing here rebuilds, replays or aborts.\n\nThe builds are found through the forge's build statuses on the branch's open pull request (or, with none, on the commit origin has for it), so they are the builds of the commit under review rather than whatever ran last. Needs the `ci` config block; the credentials come from its two env keys, in the environment or the shared secrets file. A server behind a VPN answers 'unreachable' while the VPN is off.",
  );

const CI_TARGET = 'clone name or index, or a Jenkins build URL — defaults to the clone you are in';

ci.command('status')
  .summary("Every CI build of a clone's branch, failures and their failed stage first")
  .argument('[target]', CI_TARGET)
  .option('-b, --branch <branch>', "another branch of that clone's repo instead of its current one")
  .option('--json', 'print the builds as JSON')
  .action(async (target: string | undefined, options) => {
    await ciStatus(requireHangar(), target, options);
  });

ci.command('log')
  .summary("The failed stage's log of a clone's failed build")
  .description(
    'Prints the log of the failed step(s) of the failed stage(s), the last 200 lines of each; --full prints the whole console log instead. With several failed builds and no --job it lists them and exits 2.',
  )
  .argument('[target]', CI_TARGET)
  .option('-b, --branch <branch>', "another branch of that clone's repo instead of its current one")
  .option('-j, --job <name>', 'the build whose job name, key or path contains this (any state)')
  .option('--full', 'the whole console log, not just the failed stage')
  .option('-t, --tail <lines>', 'keep the last N lines (default 200; 0 keeps all)')
  .option('-g, --grep <regex>', 'keep matching lines, with 3 lines of context (case-insensitive)')
  .action(async (target: string | undefined, options) => {
    process.exitCode = await ciLog(requireHangar(), target, options);
  });

ci.command('tests')
  .summary("The failed tests of a clone's failed build, from its Jenkins test report")
  .description(
    'Prints each failed case with its error and the head of its stack trace. With several failed builds and no --job it lists them and exits 2.',
  )
  .argument('[target]', CI_TARGET)
  .option('-b, --branch <branch>', "another branch of that clone's repo instead of its current one")
  .option('-j, --job <name>', 'the build whose job name, key or path contains this (any state)')
  .option('-l, --limit <count>', 'print at most this many failed cases (default 30)')
  .option('--stack <lines>', 'stack-trace lines per case (default 8)')
  .action(async (target: string | undefined, options) => {
    process.exitCode = await ciTests(requireHangar(), target, options);
  });

ci.command('jobs')
  .summary('The Jenkins jobs, and their multibranch branches')
  .argument('[filter]', 'show only jobs or branches whose name contains this')
  .action(async (filter: string | undefined) => {
    await ciJobs(requireHangar(), filter);
  });

const pr = program
  .command('pr')
  .description(
    "A clone branch's pull request: open one, rewrite your own, or refresh what is known",
  );

pr.command('refresh')
  .summary("Ask the forge about a clone's pull request and cache the answer")
  .description(
    "Asks Bitbucket what the clone's current branch has open -- the number, whether it is a draft, its build status and where its reviews stand -- and writes it where the clone bar reads it.\n\nThe bar spawns this itself, detached, whenever what it has is older than `forge.prCacheTtlSeconds`, so it is rarely typed. Run it by hand when the bar is saying something surprising and you want to see the answer come back.",
  )
  .argument('[clones...]', 'clone names or indices')
  .option('-a, --all', 'every clone')
  .option('--force', 'ask even when the cached answer is still fresh')
  .option('-n, --dry-run', 'show which clones would be asked, change nothing')
  .option('-q, --quiet', "say nothing but warnings (for the status bar's own spawn)")
  .action(async (clones: string[], options) => {
    await prRefresh(requireHangar(), clones, options);
  });

pr.command('target')
  .summary("Show, set or clear where a clone branch's pull request goes")
  .description(
    "Shows the PR target stored for the clone's current branch -- git config branch.<branch>.hangarPrTarget -- which `sync` and `pr create` use when the branch has no open pull request, and `sync` when Bitbucket cannot be asked.\n\nEvery `pr refresh` (and so the clone bar), `sync`, `pr create` and `pr update` records the open pull request's destination there. When the stored target's own pull request has been merged and its branch deleted from origin, the target moves on to where that one went, as Bitbucket retargets.\n\n--set stores one by hand, for a stacked branch with no pull request yet; it must name a branch origin has. Local only: nothing is written to the forge.",
  )
  .argument('[clone]', 'clone name or index — defaults to the clone you are in')
  .option('--set <branch>', 'store this branch as the target')
  .option('--clear', 'forget the stored target')
  .action((clone: string | undefined, options) => {
    prTarget(requireHangar(), clone, options);
  });

/*
 * `create` and `update` take ONE clone and default to the clone you are standing in, unlike
 * `refresh` above, which takes a list and an `--all`. That is not an inconsistency: refreshing a
 * cache six times is six harmless reads, and opening six pull requests is not something anybody
 * means by one command. `src/commands/pr.ts` has the rest of the reasoning.
 */
pr.command('create')
  .summary('Open the pull request this branch does not have yet')
  .description(
    "Opens a pull request on Bitbucket from the clone's current branch, unless the branch already has one open -- in which case it says which and changes nothing, so it is safe to run twice.\n\nThe title and description come from the description file the repo's own agent writes into the shared tmp/ store; when there is none, or it was written before the branch's last commit, `forge.prDescriptionPrompt` is run as a headless Claude Code session in that clone to write one. IT OPENS A DRAFT: pass --ready to open it ready for review, which notifies its reviewers.\n\nA branch origin lacks, or has without its latest commits, is pushed first, as `hangar push` would -- after the confirmation, never forced; a diverged one is refused.\n\nThe clone comes from where the command is run: inside a clone the argument may be left out, and naming a DIFFERENT clone is refused.",
  )
  .argument('[clone]', 'clone name or index — defaults to the clone you are in')
  .option('--onto <branch>', 'target branch (default: the repo default branch)')
  .option('--title <text>', "use this title instead of the description file's heading")
  .option('--file <path>', 'take the title and body from this file instead')
  .option('--ready', 'open it ready for review instead of as a draft')
  .option('--no-describe', 'refuse instead of writing a missing or out-of-date description')
  .option('--include-busy', 'write a description in a clone that has a live session')
  .option('-y, --yes', 'do not ask before opening it')
  .option('-n, --dry-run', 'say what would be opened, create nothing')
  .action(async (clone: string | undefined, options) => {
    await prCreate(requireHangar(), clone, options);
  });

pr.command('update')
  .summary('Rewrite the title, description or draft state of your OWN pull request')
  .description(
    "Replaces the title and description of the pull request open for this clone's branch, from the same description file `pr create` uses.\n\nONLY ON PULL REQUESTS YOU OPENED. Bitbucket lets anyone with write access rewrite anyone's; this refuses unless the token owner is the author, and refuses too when it cannot tell whose it is.\n\nThe draft state is left exactly as it is unless --draft or --ready says otherwise. --keep-title and --keep-body each hold one half back.\n\nUnpushed commits on the branch are pushed first, as `hangar push` would -- after the confirmation, never forced; a branch behind or diverged from origin is said and left alone.",
  )
  .argument('[clone]', 'clone name or index — defaults to the clone you are in')
  .option('--title <text>', 'use this title; without --file the description is left as it is')
  .option('--file <path>', 'take the title and body from this file instead')
  .option('--keep-title', 'leave the title as it is')
  .option('--keep-body', 'leave the description as it is')
  .option('--draft', 'mark it a draft')
  .option('--ready', 'mark it ready for review')
  .option('--add-reviewers', 'add forge.readyReviewers to its reviewers')
  .option('--no-describe', 'refuse instead of writing a missing or out-of-date description')
  .option('--include-busy', 'write a description in a clone that has a live session')
  .option('-y, --yes', 'do not ask before rewriting it')
  .option('-n, --dry-run', 'say what would change, change nothing')
  .action(async (clone: string | undefined, options) => {
    await prUpdate(requireHangar(), clone, options);
  });

pr.command('rebranch')
  .summary('Decline the pull request, delete the branch on origin and rename it locally')
  .description(
    "For rewriting a branch that is already published where force-pushes are restricted: declines the branch's open pull request, deletes the branch on origin, and renames the local branch to --to <name>, carrying its ticket binding, its stored PR target and a commit-gate lock with it. A new name is needed because the forge would revive the deleted branch, pull request included, under the old one.\n\nThe new name must keep the prefix and the ticket key, and must not add words that say what was done (`new`, `v2`, `recreate`, a trailing number).\n\nIt publishes nothing: pushing the new name and opening a pull request are left to you.",
  )
  .argument('[clone]', 'clone name or index — defaults to the clone you are in')
  .requiredOption('--to <name>', 'the new branch name')
  .option('-y, --yes', 'do not ask before declining, deleting and renaming')
  .option('-n, --dry-run', 'check the name and say what would happen, change nothing')
  .action(async (clone: string | undefined, options) => {
    await rebranch(requireHangar(), clone, options);
  });

program
  .command('push')
  .summary("Push a clone's branch when origin lacks it or its latest commits")
  .description(
    "Pushes the clone's current branch to origin, setting it as the upstream, when origin does not have the branch yet or has it without the latest commits. A fast-forward only: a branch that is behind origin has nothing to push, and one that has diverged is refused, never forced. Not the default branch.\n\n`pr create` and `pr update` do the same push themselves before they write to the forge.\n\nThe clone comes from where the command is run: inside a clone the argument may be left out, and naming a DIFFERENT clone is refused.",
  )
  .argument('[clone]', 'clone name or index — defaults to the clone you are in')
  .option('-y, --yes', 'do not ask before pushing')
  .option('-n, --dry-run', 'say what would be pushed, push nothing (it still fetches the branch)')
  .action((clone: string | undefined, options) => {
    push(requireHangar(), clone, options);
  });

const tmp = program
  .command('tmp')
  .description("The shared tmp/ cache: one store, a symlink per entry in every clone's own tmp/");

tmp
  .command('merge')
  .description("Move every clone's shareable tmp/ content into <fleet>/tmp and link it back")
  .option('-n, --dry-run', 'show what would move, change nothing')
  .option('-q, --quiet', 'say nothing unless something needs a human (for the SessionEnd hook)')
  .action((options) => {
    tmpMerge(requireHangar(), options);
  });

/*
 * One `<editor> sync` subcommand per editor that has files worth keeping in step, registered in
 * a loop rather than written out four times.
 *
 * Deliberately NOT one unified `editor sync`. The editors keep different files in step, only the
 * VS Code family's path can be exercised on the machine this was built on, and folding them
 * together would rename the command that works to make room for three that are unverified.
 * `editor.kinds` is already the single place that says which editors this hangar has, and each
 * command refuses when its editor is not in that list.
 *
 * The VS Code forks share `ide vscode sync`: Cursor, Windsurf and the rest all read `.vscode/`, so
 * there is one set of files for the family rather than one per fork.
 */
const SYNCABLE: readonly { kind: EditorKind; command: string; what: string; syncs: string }[] = [
  {
    kind: 'vscode',
    command: 'vscode',
    what: 'The VS Code setup: settings, MCP servers, launchers and the workspace files',
    syncs: 'Give every clone the same VS Code setup, keeping its per-clone paths its own',
  },
  {
    kind: 'jetbrains',
    command: 'jetbrains',
    what: "The JetBrains setup: the shareable half of each clone's .idea/ directory",
    syncs: 'Give every clone the same JetBrains project settings (never workspace.xml)',
  },
  {
    kind: 'zed',
    command: 'zed',
    what: "The Zed setup: each clone's .zed/ settings and tasks",
    syncs: 'Give every clone the same Zed settings and tasks',
  },
  {
    kind: 'emacs',
    command: 'emacs',
    what: "The Emacs setup: each clone's .dir-locals.el",
    syncs: 'Give every clone the same .dir-locals.el',
  },
];

/*
 * They live under one `ide` command (aliased `editor`), so `hangar --help` shows one entry for
 * the editors instead of one per editor -- and adding a fifth does not make the top level
 * longer. `ide` is the primary name because `editor.kinds` is already the config key: two
 * spellings of the same idea at the top level would read as two different things.
 */
const ide = program
  .command('ide')
  .alias('editor')
  .description("The editors' shared project files: one setup per editor across the fleet");

for (const editor of SYNCABLE) {
  ide
    .command(editor.command)
    .description(editor.what)
    .command('sync')
    .description(editor.syncs)
    .option('--from <clone>', 'sync from this clone instead of the most recently edited file')
    .option('-n, --dry-run', 'show what would change, write nothing')
    .action((options) => {
      syncEditor(requireHangar(), editor.kind, options);
    });
}

const colours = program
  .command('colours')
  // `colors` too: the code spells it the British way throughout and the flag names follow, but
  // nobody should have to remember which spelling a CLI chose.
  .alias('colors')
  .description("The clones' colour identity: the palette, the themes and the shell artifacts");

colours
  .command('sync')
  .description('Regenerate the shell, theme and tmux artifacts this hangar generates')
  .option('-n, --dry-run', 'show what would change, write nothing')
  .option('--check', 'exit non-zero if any artifact is out of date (writes nothing)')
  .action((options) => {
    coloursSync(requireHangar(), options);
  });

colours
  .command('change')
  .description('Give one clone a colour of your choosing, and rebuild everything that names it')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  // A free string, not `.choices()`: the names are the HANGAR's palette (`palette.hues` can
  // replace the built-in set), which is not known until the config loads. `coloursChange`
  // refuses an unknown name and lists the real ones.
  .argument('<colour>', 'palette colour (`hangar colours list` names them)')
  .option('--force', 'allow a colour a sibling clone already has')
  .action((clone, colour, options) => {
    coloursChange(requireHangar(), clone, colour, options);
  });

colours
  .command('list')
  .description('Show the palette, painted, and which clone holds each hue')
  .action(() => {
    coloursList(requireHangar());
  });

program
  .command('mcp')
  .summary("Serve this hangar's commands to a Claude Code session as MCP tools")
  .description(
    [
      'Speaks the Model Context Protocol on stdin and stdout, offering one tool per hangar command. `.claude/modes/mcp.json` names it and `hangar up` hands that file to Claude Code as `--mcp-config`, so a mode session starts one of these itself.',
      'There is nothing to read here at a terminal: with no client speaking to it, it waits. What it is useful for by hand is a probe -- pipe it an `initialize` and a `tools/list` line and read the replies.',
      'A tool is not a second way to do anything. Each one runs `bin/hangar` exactly as a person would type it, which is why the two can never disagree; what a tool adds is a name of its own, so a permission rule can separate a report from the command that writes.',
    ].join('\n\n'),
  )
  .action(async () => {
    await mcp(requireHangar(), program);
  });

/**
 * `dev` is HIDDEN, and that is the whole of its interface contract: it exists for work on this
 * repository itself and nothing about it is promised to an operator -- which is why neither
 * subcommand has a row in `hangar-ops/reference/commands.md`. It is not in `NEEDS_NO_CONFIG`:
 * a capture of a hangar with no config would be a capture of the schema defaults, the one
 * output the regression net must never be able to mistake for a real one.
 */
const dev = program
  .command('dev', { hidden: true })
  .description('Maintainer tools for this repository itself');

dev
  .command('golden')
  .description('Capture every artifact this hangar would write, with its destination')
  .requiredOption('-o, --out <dir>', 'directory to write the capture into')
  .option(
    '-i, --indices <list>',
    'synthesize these clone indices (e.g. 1,2,3) instead of discovering directories',
  )
  .action((options: { out: string; indices?: string }) => {
    golden(requireHangar(), options);
  });

/**
 * `key` is HIDDEN for the reason `dev` is: it is the far end of the hangar's tmux keys
 * (`KEY_TABLE` in `src/keys.ts`), and a key is how it is meant to be reached. Nothing about it is
 * promised to an operator, and it has no row in `hangar-ops/reference/commands.md`.
 */
const key = program
  .command('key', { hidden: true })
  .description("What the hangar's keys in a clone's tmux session run");

key
  .command('fetch')
  .description('git fetch origin in a clone, and say how it went on its bar (C-b a)')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--all', 'fetch origin and every sibling clone, each by name (C-b C-a)')
  .action((clone: string, options: { all?: boolean }) => {
    keyFetch(requireHangar(), clone, options);
  });

key
  .command('gate')
  .description("Toggle a clone's commit gate, and say what it did on its bar (C-b C-g)")
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .action((clone: string) => {
    keyGate(requireHangar(), clone);
  });

key
  .command('edit')
  .description(
    "Pick one of a clone's changed files and open it -- or, with none changed, any file or directory, or the clone itself (C-b C-e)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--all', 'offer every file even when the tree has changes')
  .action(async (clone: string, opts: { all?: boolean }) => {
    await holdOnFailure(() => {
      keyEdit(requireHangar(), clone, { all: opts.all === true });
    });
  });

key
  .command('finder-dir')
  .description(
    "Pick any directory of a clone or of the hangar's tmp/ and show it in the file manager (palette: finder-any-dir)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', "print the directories as JSON, for VS Code's QuickPick")
  .option('--choose <row>', 'show this row without asking')
  .action(async (clone: string, options: { list?: boolean; choose?: string }) => {
    await holdOnFailure(() => {
      keyFinderDir(requireHangar(), clone, options);
    });
  });

key
  .command('target')
  .description(
    "Store the default branch (default) or a picked branch (pick) as this branch's PR target (palette: target-pr-master, target-pr-to)",
  )
  .argument('<mode>', 'default or pick')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', "print the candidate branches as JSON, for VS Code's QuickPick")
  .option('--choose <branch>', 'use this branch without asking')
  .action(async (mode: string, clone: string, options: { list?: boolean; choose?: string }) => {
    await holdOnFailure(() => {
      if (mode !== 'default' && mode !== 'pick') {
        throw new CliError('mode must be default or pick');
      }
      keyTarget(requireHangar(), clone, mode, options);
    });
  });

key
  .command('checkout')
  .description(
    'Pick a branch and check it out in this clone, fetched and up to date (palette: checkout)',
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', "print the candidate branches as JSON, for VS Code's QuickPick")
  .option('--choose <branch>', 'check this branch out without asking')
  .action(async (clone: string, options: { list?: boolean; choose?: string }) => {
    await holdOnFailure(() => {
      keyCheckout(requireHangar(), clone, options);
    });
  });

key
  .command('reviewers')
  .description(
    "Add forge.readyReviewers to the branch's pull request, leaving its text alone -- no confirmation (palette: add-pr-reviewers)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('-n, --dry-run', 'say what would change, change nothing')
  .action(async (clone: string, options: { dryRun?: boolean }) => {
    await holdOnFailure(() => keyReviewers(requireHangar(), clone, options));
  });

key
  .command('ticket-review')
  .description(
    "Move the branch's ticket to tracker.reviewStatus -- no confirmation (palette: shift-ticket-review)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('-n, --dry-run', 'say what would change, change nothing')
  .action(async (clone: string, options: { dryRun?: boolean }) => {
    await holdOnFailure(() => keyTicketReview(requireHangar(), clone, options));
  });

key
  .command('compare')
  .description(
    "Fetch origin's default branch, then open GitLens's compared references in the clone's VS Code with the working tree against it (palette: compare-default)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .action(async (clone: string) => {
    await holdOnFailure(() => {
      keyCompare(requireHangar(), clone);
    });
  });

key
  .command('dev-browser')
  .description(
    "Show the clone's dev server in a browser, starting it first when nothing listens on its port (palette: dev-browser-default, dev-browser-chrome)",
  )
  .argument('<browser>', 'default or chrome')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .action(async (browser: string, clone: string) => {
    await holdOnFailure(() => {
      keyDevBrowser(requireHangar(), clone, browser);
    });
  });

key
  .command('reply-watch', { hidden: true })
  .description(
    "Wait for the live session's reply to a palette entry with openReply and open it in VS Code",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .argument('<since>', 'epoch milliseconds the entry was pasted at')
  .action(async (clone: string, since: string) => {
    await holdOnFailure(() => {
      keyReplyWatch(requireHangar(), clone, Number(since));
    });
  });

key
  .command('response')
  .description(
    "Recall one of Claude Code's earlier long replies: `term` previews and reads it in a pager, `ide` opens it as markdown in VS Code (palette: agent-response-term, agent-response-ide)",
  )
  .argument('<mode>', 'term or ide')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', "print the replies as JSON, for VS Code's QuickPick")
  .option('--choose <id>', 'take this reply (an id from --list) without asking')
  .action(async (mode: string, clone: string, options: { list?: boolean; choose?: string }) => {
    await holdOnFailure(() => {
      keyResponse(requireHangar(), clone, mode, options);
    });
  });

key
  .command('root-edit')
  .description(
    'Pick one of the hangar repo’s changed files and open it in VS Code -- or, with none changed, any file, or the hangar root itself (C-b C-e in the hangar session)',
  )
  .option('--all', 'offer every file even when the tree has changes')
  .action(async (opts: { all?: boolean }) => {
    await holdOnFailure(() => {
      keyRootEdit(requireHangar(), { all: opts.all === true });
    });
  });

key
  .command('root-palette')
  .description('Pick a fleet-wide report and run it (C-b P in the hangar session)')
  .action(async () => {
    await holdOnFailure(() => {
      keyRootPalette(requireHangar());
    });
  });

key
  .command('ticket')
  .description("Pick a file of a clone's ticket folder and open it, or the folder (C-b C-t)")
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', 'print the rows as JSON instead of asking (for the VS Code extension)')
  .action(async (clone: string, options: { list?: boolean }) => {
    await holdOnFailure(() => {
      keyTicket(requireHangar(), clone, options);
    });
  });

key
  .command('plan')
  .description("Open a clone's plan, or pick one when there are several (C-b C-p)")
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', 'print the rows as JSON instead of asking (for the VS Code extension)')
  .action(async (clone: string, options: { list?: boolean }) => {
    await holdOnFailure(() => {
      keyPlan(requireHangar(), clone, options);
    });
  });

key
  .command('active-plan')
  .description(
    "Open the plan a clone's newest Claude Code session works on, without a picker (palette: open-active-plan)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .action(async (clone: string) => {
    await holdOnFailure(() => {
      keyActivePlan(requireHangar(), clone);
    });
  });

key
  .command('run')
  .description("Run one of the config's `runner` rows in a clone, or toggle its server (C-b C-n)")
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', 'print the row names as JSON instead of asking')
  .option('--list-files <name>', "print (all) and that row's pickable files as JSON")
  .option('--entry <name>', 'run this row without asking')
  .option('--file <path...>', 'with --entry: the picked files, relative to the row’s dir')
  .action(async (clone: string, options: KeyRunOptions) => {
    await holdOnFailure(() => {
      keyRun(requireHangar(), clone, options);
    });
  });

key
  .command('paste')
  .description(
    "Paste text into a clone's tmux Claude Code prompt, never pressing Enter (VS Code C-k C-k)",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .argument('<text>', 'what to paste, e.g. @/abs/path/file.ts#36-44')
  .option('--command', 'wrap it in `keys.selectionCommand` first (VS Code C-b C-s)')
  .action((clone: string, text: string, options: { command?: boolean }) => {
    keyPaste(requireHangar(), clone, text, options);
  });

key
  .command('palette')
  .description(
    'Pick any hangar key, command or palette entry from one fuzzy list, and run it (C-b P)',
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--entry <name>', 'run this command or `keys.palette` entry without asking')
  .option('--selection <json>', "with --entry: VS Code's selection, {editor, explorer}")
  .option('--list', 'print the names --entry takes, as JSON')
  .option('--typed <text>', 'with --entry: the text a row that takes one was given, in VS Code')
  .option('--suggest', 'with --entry: print the text a row would suggest, and run nothing')
  .action(async (clone: string, options: KeyPaletteOptions) => {
    await holdOnFailure(() => {
      keyPalette(requireHangar(), clone, options);
    });
  });

key
  .command('pr')
  .description("Rewrite the branch's pull request, or open one when it has none -- no confirmation")
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option(
    '--ready',
    'after that, mark the pull request ready, add forge.readyReviewers and move its ticket',
  )
  .option('-n, --dry-run', 'say what would be opened or changed, change nothing')
  .addOption(
    new Option(
      '--wait-description',
      "the detached half: paste the description prompt into the clone's Claude Code and wait for it",
    ).hideHelp(),
  )
  .action(
    async (
      clone: string,
      options: { dryRun?: boolean; ready?: boolean; waitDescription?: boolean },
    ) => {
      await holdOnFailure(() => keyPr(requireHangar(), clone, options));
    },
  );

key
  .command('bg')
  .description(
    "A background `keys.palette` entry's headless Claude Code run, started by the palette",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .argument('<entry>', 'the entry name')
  .argument('<prompt>', 'the prompt, its tokens already filled in')
  .action(async (clone: string, entry: string, prompt: string) => {
    await keyBg(requireHangar(), clone, entry, prompt);
  });

key
  .command('waypoint')
  .description(
    "Pick one of the clone's waypoints and open its changes in VS Code's diff viewer, from the palette",
  )
  .argument('<mode>', 'show (against its own commit) or diff (against the tree as it is now)')
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .option('--list', "print the waypoints' rows as JSON, for VS Code's QuickPick")
  .option('--choose <n>', 'open waypoint <n> without asking')
  .action(async (mode: string, clone: string, options: { list?: boolean; choose?: string }) => {
    await holdOnFailure(() => {
      keyWaypoint(requireHangar(), clone, mode, options);
    });
  });

key
  .command('ide-connect')
  .description(
    "Connect the clone's Claude Code to the VS Code window the file picker just started, started by the picker",
  )
  .argument('<clone>', 'clone name, e.g. clone_02 (or just 2)')
  .action((clone: string) => {
    keyIdeConnect(requireHangar(), clone);
  });

key
  .command('help')
  .description("Print the hangar's keys, and wait for a key when on a terminal (C-b C-k)")
  .argument('[clone]', 'accepted so every key runs the same way, and unused')
  .action(() => {
    keyHelp();
  });

/**
 * `parseAsync`, not `parse`: `sync` awaits a streaming `claude -p` run. A synchronous
 * `try/catch` around `parseAsync()` would NOT catch a CliError thrown inside an async action
 * -- it would surface as an unhandled rejection with a stack trace, which is the exact
 * failure mode CliError exists to prevent. So both paths funnel through one handler.
 */
const report = (error: unknown): never => {
  if (error instanceof CliError) {
    console.error(`${pc.red('error')}: ${error.message}`);
    // Every LINE indented, not just the first. Several hints in this CLI run to several lines
    // (`config/load`'s discovery failure among them) and each of them printed
    // its first line under the `error:` gutter and the rest hard against the left margin, which
    // reads as two messages rather than one.
    if (error.hint !== undefined) {
      for (const line of error.hint.split('\n')) console.error(`       ${line}`);
    }
    process.exit(1);
  }
  throw error;
};

try {
  await program.parseAsync();
} catch (error) {
  report(error);
}
