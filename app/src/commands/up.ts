import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve, sep } from 'node:path';

import { claudeTranscriptsIn, headline } from '../claude-sessions.ts';
import { CliError, run } from '../exec.ts';
import { discoverClones } from '../fleet.ts';
import {
  BAR_OPTIONS,
  CLAUDE_WINDOW_NAME,
  SHELL_WINDOW_NAME,
  claudeTmuxConfArtifact,
  keyBindings,
  shimPath,
} from '../generate/claude-tmux-conf.ts';
import { applyArtifact } from '../generate/index.ts';
import type { Hangar } from '../hangar.ts';
import { terminalKindFromEnv } from '../terminal/index.ts';
import { tildify } from '../user-paths.ts';
import { claudeSocketName, tmuxBinary, tmuxSocketOf } from '../tmux.ts';
import { note, ok, step, warn } from '../ui.ts';
import { resumeChoice, type ResumeChoice } from './open.ts';
import { syncVscodeBookmarks } from '../editor/vscode-bookmarks-sync.ts';
import { shellQuote } from '../shell-quote.ts';

export { shimPath } from '../generate/claude-tmux-conf.ts';

/**
 * `hangar up` -- the hangar's own tmux session: create it if there is none, attach to it.
 *
 * ONE session on its own socket, and that is the singleton: a second `hangar up` attaches to the
 * session the first one made, from any terminal. Inside it there is no limit on Claude Code:
 * window 1 is a Claude session in the hangar mode, window 2 a plain shell at the hangar root, and
 * `C-b C` opens another Claude window whenever one is wanted.
 *
 * ## The mode is the shim's, and this command only places it
 *
 * The hangar mode is four flags plus the hangar root as the working directory, and
 * `.local/bin/claude` is the one place the four are written. Each Claude window runs that shim by
 * absolute path from the root, so a window and a `claude` typed by hand are the same launch and
 * cannot drift apart. This command takes none of claude's arguments; it has options of its own.
 *
 * ## The shell is a window and not a mode
 *
 * Its `HANGAR_MODE` is explicitly EMPTY, which is the one that would bite: a window created
 * without that flag inherits the SESSION's value, so leaving it off would badge a `claude -p`
 * typed there HANGAR without any of the mode's rules.
 *
 * ## The root `CLAUDE.md` loads in the mode and cannot be suppressed
 *
 * Two flags would skip it and neither is usable. `--bare` skips `CLAUDE.md` discovery but makes
 * Anthropic auth strictly `ANTHROPIC_API_KEY` or `apiKeyHelper`, with OAuth and the keychain
 * never read -- this machine logs in with a subscription, so a `--bare` session cannot start.
 * `--safe-mode` disables it too, along with the skills, hooks and plugins the mode exists to
 * use. So the mode file CORRECTS the fleet map rather than replacing it, starting with "you are
 * not in a clone", which that file does not say and a hangar-root session has no other way to
 * learn.
 */

/** Where a fresh session puts each window. The conf's `base-index 1` makes the first one 1. */
export const CLAUDE_WINDOW = 1;
export const SHELL_WINDOW = 2;

// ---------------------------------------------------------------------------------------------
// The pure half: each callable without a tmux server or a filesystem.
// ---------------------------------------------------------------------------------------------

/**
 * The command a Claude window runs: the shim, by ABSOLUTE path, never a bare `claude`.
 *
 * Absolute because the tmux server inherits whatever PATH started it, and a bare name could reach
 * the real binary -- a session in no mode at all, wearing the window's badge. The shim puts the
 * mode's four flags ahead of `--resume`, which is what makes a resumed window come back INTO the
 * mode.
 */
export const claudeWindowCommand = (hangar: Hangar, resumeId: string | undefined): string =>
  [shimPath(hangar), ...(resumeId === undefined ? [] : ['--resume', resumeId])]
    .map(shellQuote)
    .join(' ');

/** One line for what `--resume-last` does. Pure; `warn` picks the channel. */
export const describeResume = (
  choice: ResumeChoice,
  done: boolean,
): { readonly text: string; readonly warn: boolean } => {
  const fresh = done ? 'started a fresh session' : 'would start a fresh session';
  switch (choice.kind) {
    case 'resume':
      return {
        text: `claude: ${done ? 'resuming' : 'would resume'} ${headline(choice.session)} (${choice.session.id.slice(0, 8)})`,
        warn: false,
      };
    case 'live':
      return {
        text: `claude: a claude is running in ${tildify(choice.session.cwd)} and may be its last session — ${fresh} instead`,
        warn: true,
      };
    case 'gone':
      return {
        text: `claude: its last session was in ${tildify(choice.session.cwd)}, which no longer exists — ${fresh} instead`,
        warn: true,
      };
    case 'none':
      return { text: `claude: no resumable session — ${fresh}`, warn: true };
    case 'window-exists':
    case 'no-window':
      return {
        text: 'claude: the hangar session is running, so nothing is resumed — `C-b C` opens another Claude window',
        warn: false,
      };
  }
};

// ---------------------------------------------------------------------------------------------
// The half that touches a live server.
// ---------------------------------------------------------------------------------------------

export const SESSION = 'claude';
export const TARGET = `=${SESSION}:`;
/** U+001F, for the same reason `tmux.ts` uses it: no window name or mode can contain it. */
const SEP = '\u001f';

const trimmed = (out: string): string[] =>
  out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

export type WindowRow = {
  readonly index: number;
  readonly mode: string | undefined;
  readonly shell: boolean;
  readonly pid: string;
};

export type Server = {
  readonly socket: string;
  readonly tmux: (args: readonly string[], withConf?: boolean) => ReturnType<typeof run>;
  readonly running: () => boolean;
  readonly windows: () => WindowRow[];
  readonly clientTtys: () => string[];
};

export const server = (hangar: Hangar): Server => {
  const socket = claudeSocketName(hangar.id);
  const tmux = (args: readonly string[], withConf = false): ReturnType<typeof run> =>
    run(tmuxBinary(), [
      ...(withConf ? ['-f', hangar.paths.claudeTmuxConf] : []),
      '-L',
      socket,
      ...args,
    ]);

  return {
    socket,
    tmux,
    running: () => tmux(['has-session', '-t', TARGET]).ok,
    /**
     * Every window, keyed on its TAG -- never on the index or the name, both of which a developer
     * can change from inside tmux without meaning anything by it. `@hangar_mode` marks a Claude
     * window, `@hangar_shell` the shell.
     */
    windows: () => {
      const res = tmux([
        'list-windows',
        '-t',
        TARGET,
        '-F',
        ['#{window_index}', '#{@hangar_mode}', '#{@hangar_shell}', '#{pane_pid}'].join(SEP),
      ]);
      if (!res.ok) return [];
      return trimmed(res.stdout).flatMap((line) => {
        const [index, mode, shell, pid] = line.split(SEP);
        if (index === undefined) return [];
        return [
          {
            index: Number(index),
            mode: mode === undefined || mode === '' ? undefined : mode,
            shell: shell === 'yes',
            pid: pid ?? '',
          },
        ];
      });
    },
    /** The ttys of every attached client, so taking one over can say what it took. */
    clientTtys: () => {
      const res = tmux(['list-clients', '-t', TARGET, '-F', '#{client_tty}']);
      return res.ok ? trimmed(res.stdout) : [];
    },
  };
};

/** How long a window's claude has been up -- what `down` reports before it ends one. */
export const uptimeOf = (pid: string): string => {
  if (pid === '') return 'an unknown time';
  const res = run('ps', ['-p', pid, '-o', 'etime=']);
  const out = res.stdout.trim();
  return res.ok && out !== '' ? out : 'an unknown time';
};

/**
 * The real `claude`, found on PATH with this hangar's own shim directory skipped.
 *
 * Nothing here runs it: every Claude window runs the shim. It is looked for so that a machine
 * with no Claude Code is told so up front -- the shim would exit 127 inside a window, and tmux
 * closes a window whose command exits, so the window would simply never appear. Skipping the shim's own
 * directory is what keeps that check honest: the shim is always on the hangar's PATH, and finding
 * it would answer "installed" on a machine where it is not.
 */
export const resolveClaudeBinary = (
  pathEnv: string | undefined,
  hangarRoot: string,
  // The name is a parameter so the positive case can be asserted against a binary that exists
  // on every machine this suite runs on. Nothing but a test passes it.
  name = 'claude',
): string | undefined => {
  const shim = join(hangarRoot, '.local', 'bin');
  for (const dir of (pathEnv ?? '').split(delimiter)) {
    if (dir === '') continue;
    if (resolve(dir) === resolve(shim)) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
};

/**
 * A fresh session: window 1 Claude in the hangar mode, window 2 the shell, both at the root.
 *
 * `-e HANGAR_MODE` on BOTH, never by inheritance: measured on tmux 3.7c, a window created
 * without it silently picks up the SESSION's value. The shim exports the same value itself, so
 * on the Claude window this is belt and braces -- but not on the shell, which runs no shim and is
 * where the inheritance would actually land. Empty there rather than omitted, so `statusline.sh`
 * reads it as unset: the honest red NO MODE for a `claude -p` typed in the shell.
 *
 * The shell window has no command, so tmux starts `default-shell` as a login shell -- the
 * developer's own, rather than one this CLI picked for them.
 */
const createSession = (hangar: Hangar, srv: Server, resumeId: string | undefined): void => {
  const claude = srv.tmux(
    [
      'new-session',
      '-d',
      '-s',
      SESSION,
      '-n',
      CLAUDE_WINDOW_NAME,
      '-c',
      hangar.root,
      '-e',
      'HANGAR_MODE=hangar',
      claudeWindowCommand(hangar, resumeId),
    ],
    true,
  );
  if (!claude.ok) {
    throw new CliError(
      'tmux would not create the hangar session',
      (claude.stderr || claude.stdout).trim(),
    );
  }
  srv.tmux(['set', '-w', '-t', `${TARGET}${String(CLAUDE_WINDOW)}`, '@hangar_mode', 'hangar']);
  ok(
    `${CLAUDE_WINDOW_NAME.padEnd(6)} window ${String(CLAUDE_WINDOW)}   Claude Code in the hangar mode`,
  );

  const shell = srv.tmux([
    'new-window',
    '-d',
    '-t',
    `${TARGET}${String(SHELL_WINDOW)}`,
    '-n',
    SHELL_WINDOW_NAME,
    '-c',
    hangar.root,
    '-e',
    'HANGAR_MODE=',
  ]);
  if (!shell.ok) {
    throw new CliError(
      'tmux would not create the shell window',
      (shell.stderr || shell.stdout).trim(),
    );
  }
  srv.tmux(['set', '-w', '-t', `${TARGET}${String(SHELL_WINDOW)}`, '@hangar_shell', 'yes']);
  ok(`${SHELL_WINDOW_NAME.padEnd(6)} window ${String(SHELL_WINDOW)}   a shell at the hangar root`);
};

/**
 * The bar, written onto whatever server is there.
 *
 * The conf carries every one of these and is read once, when the server starts -- so this is
 * what reaches a session that was already up when the table changed. Same table, so the two
 * cannot disagree; this is the split `clone-tmux.conf` and `TmuxServer.restyle` already live on.
 */
const applyBar = (hangar: Hangar, srv: Server): void => {
  for (const option of BAR_OPTIONS) srv.tmux(['set', '-g', option.name, option.value]);
  /*
   * And the key, for the same reason and with the same table -- but it has to be ISSUED rather
   * than written, because a binding is a command and there is nothing for `set` to carry it.
   * Without this line the click reaches only servers that start after the conf changed, which is
   * the half of the split that is easy to forget: the options here already close that gap and a
   * binding left out of it works for whoever last restarted and nobody else.
   */
  for (const binding of keyBindings(hangar)) srv.tmux(binding);
};

/**
 * iTerm2's "tab colour back to default", for the terminal `up` is about to attach. Pure.
 *
 * The hangar tab carries no clone's colour, and nothing else would clear one: the attach takes
 * over the shell `up` was typed into, and an iTerm2 tab keeps the last OSC 6 it was sent until
 * something resets it. So a tab whose shell once stood in a clone came up wearing that clone's
 * hue. These are the shell hook's own reset bytes, sent once, BEFORE tmux owns the tty.
 *
 * Only to a terminal, only outside tmux (which would swallow them), only to iTerm2 -- the one
 * emulator whose tab this sequence colours -- and only with the chrome layer on, the switch the
 * shell hook obeys.
 */
export const tabResetFor = (
  env: NodeJS.ProcessEnv,
  isTty: boolean,
  chrome: boolean,
): string | undefined =>
  isTty && chrome && (env['TMUX'] ?? '') === '' && terminalKindFromEnv(env) === 'iterm2'
    ? '\x1b]6;1;bg;*;default\x07'
    : undefined;

/**
 * Attach this terminal, taking the session over from any other client.
 *
 * `-d` because two clients on one session mirror each other's window selection, so switching
 * tabs in one moves the other and the bar appears to change on its own. Detaching is recoverable
 * in a keystroke and every window keeps running, so this needs no confirmation.
 *
 * `TMUX`/`TMUX_PANE` are unset so this works from inside another tmux, and stdio is inherited
 * because from here on the client IS this terminal.
 */
const attach = (hangar: Hangar, srv: Server): void => {
  const others = srv.clientTtys();
  if (others.length > 0) warn(`detaching ${others.join(', ')} -- one client at a time`);
  const reset = tabResetFor(
    process.env,
    process.stdout.isTTY,
    hangar.config.terminal.colour.chrome,
  );
  if (reset !== undefined) process.stdout.write(reset);
  const res = run(
    '/usr/bin/env',
    ['-u', 'TMUX', '-u', 'TMUX_PANE', tmuxBinary(), '-L', srv.socket, 'attach', '-d', '-t', TARGET],
    { inherit: true },
  );
  if (!res.ok) note(`reattach with: ${tmuxBinary()} -L ${srv.socket} attach -t '${TARGET}'`);
};

/**
 * A clone shell is not where this belongs, and the reason is not tidiness.
 *
 * `hangar` itself is on a clone's PATH by design -- so `hangar up` typed in a clone would reach
 * here and start a session with fleet-wide reach from a directory that owns exactly one clone.
 */
const refuseFromInsideAClone = (hangar: Hangar): void => {
  const cwd = resolve(process.cwd());
  for (const clone of discoverClones(hangar)) {
    const root = resolve(clone.path);
    if (cwd !== root && !cwd.startsWith(root + sep)) continue;
    throw new CliError(
      `\`hangar up\` belongs at the hangar root, and you are in ${clone.name}`,
      `cd ${hangar.root} && hangar up`,
    );
  }
};

/**
 * No `hangar up` from inside a Claude Code session, whatever the permission list says.
 *
 * `CLAUDECODE` is set in every tool subprocess, measured alongside `CLAUDE_CODE_ENTRYPOINT` and
 * `CLAUDE_CODE_SESSION_ID` -- and unlike `CLAUDE_PROJECT_DIR`, which is injected per hook. There
 * is no legitimate call from inside a session: attaching a tmux client needs a terminal, and a
 * session that could start sessions of its own choosing would be a way around its own rules.
 * The shim carries the same test for a bare `claude`.
 */
const refuseFromInsideASession = (): void => {
  if ((process.env['CLAUDECODE'] ?? '') === '') return;
  throw new CliError(
    'the hangar session cannot be opened from inside a Claude Code session',
    'run `hangar up` from a terminal.',
  );
};

/**
 * Already inside this session? Then all the work still applies and only the attach must not.
 *
 * The shell window stands at the hangar root with direnv loaded, so `hangar` is on its PATH --
 * which makes a run from inside the session the normal case rather than a mistake. Re-applying
 * the bar and the keys works from there and is wanted. Only `attach` breaks, and it breaks
 * badly -- it unsets `TMUX` so tmux cannot see the nesting, and `-d` then detaches this terminal
 * from inside its own pane. So this skips one call and refuses nothing.
 *
 * `refuseFromInsideASession` reads `CLAUDECODE`, which is independent of `TMUX` and still fires
 * for a Bash tool call from a Claude window. Exact equality on the socket name, the comparison
 * `currentSession` in `tmux.ts` already uses, so it never prefix-matches the clone socket.
 */
const alreadyInSession = (hangar: Hangar): boolean =>
  tmuxSocketOf(process.env['TMUX']) === claudeSocketName(hangar.id);

export type UpOptions = {
  readonly resumeLast?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
};

export const up = (hangar: Hangar, opts: UpOptions): void => {
  const dryRun = opts.dryRun === true;

  if (resolveClaudeBinary(process.env['PATH'], hangar.root) === undefined) {
    throw new CliError(
      'claude is not on PATH',
      'install Claude Code, or check that `command -v claude` answers outside this hangar.',
    );
  }

  syncVscodeBookmarks(hangar, { dryRun });

  const srv = server(hangar);
  const running = srv.running();
  // Decided before anything is created: `-r` resumes the newest session at the root unless it
  // may be live -- `open --resume-last`'s rule, since a bare `claude` there in another terminal
  // is a live session of the same mode.
  const resume: ResumeChoice | undefined =
    opts.resumeLast !== true
      ? undefined
      : running
        ? { kind: 'window-exists' }
        : resumeChoice(claudeTranscriptsIn(hangar.root), existsSync);

  // A dry run reports and returns, ahead of both refusals below, because it creates nothing and
  // attaches nothing -- so neither refusal has anything to protect, and answering "what would
  // this do" is useful from exactly the places that may not do it.
  if (dryRun) {
    step(`socket       ${srv.socket}`);
    step(`conf         ${hangar.paths.claudeTmuxConf}`);
    if (running) {
      step(`session      running, with ${String(srv.windows().length)} window(s) -- would attach`);
    } else {
      step(
        `session      would be created: claude in window ${String(CLAUDE_WINDOW)}, shell in window ${String(SHELL_WINDOW)}`,
      );
    }
    if (resume !== undefined) {
      const line = describeResume(resume, false);
      (line.warn ? warn : step)(line.text);
    }
    note('nothing was created, and no client was attached');
    return;
  }

  refuseFromInsideAClone(hangar);
  refuseFromInsideASession();

  if (resume !== undefined) {
    const line = describeResume(resume, true);
    (line.warn ? warn : step)(line.text);
  }

  if (!running) {
    mkdirSync(dirname(hangar.paths.claudeTmuxConf), { recursive: true });
    applyArtifact(claudeTmuxConfArtifact(hangar), false);
    createSession(hangar, srv, resume?.kind === 'resume' ? resume.session.id : undefined);
  }
  applyBar(hangar, srv);
  if (!running) srv.tmux(['select-window', '-t', `${TARGET}${String(SHELL_WINDOW)}`]);

  if (alreadyInSession(hangar)) {
    note('this terminal is already in the hangar session -- C-b d to leave');
    return;
  }
  attach(hangar, srv);
};
