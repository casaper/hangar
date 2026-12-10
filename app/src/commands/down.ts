import { CliError } from '../exec.ts';
import type { Hangar } from '../hangar.ts';
import { tmuxServer } from '../tmux.ts';
import { confirm, note, ok, step, warn } from '../ui.ts';
import {
  clonesBeingKilled,
  closeWarnings,
  executeCloses,
  planCloses,
  editorClosingClones,
  reportCloses,
} from './close.ts';
import { server, uptimeOf, type WindowRow } from './up.ts';
import { syncVscodeBookmarks } from '../editor/vscode-bookmarks-sync.ts';

/**
 * `hangar down` -- the other end of `hangar up`: the hangar session, and with `-k` every clone.
 *
 * ## The clones stay up unless asked
 *
 * The hangar session is a window onto the fleet, not the fleet: ending it says nothing about the
 * clones' work, which carries on in their own tmux sessions. So the default ends only the hangar
 * session, and `-k` (`--kill-clones`) closes every clone first, through `close`'s own planner
 * and executor -- which already stop dev servers before their pane goes, close editor windows,
 * and run the `tmp merge` that a killed session's `SessionEnd` hook never gets to.
 *
 * ## The hangar server is killed LAST, and that ordering is not cosmetic
 *
 * The shell window is where this is normally typed, and it is a window on the server being
 * killed: `kill-server` ends this very process. Everything else has to be done -- and reported --
 * first. It is a `kill-server` rather than a `kill-session` because the socket holds one session
 * and nothing else (`claudeSocketName` is its own socket for exactly that reason), so the two are
 * the same act; the server form also leaves no doubt the socket is gone.
 *
 * ## One confirmation for everything
 *
 * `close --all` and the hangar teardown would each ask on their own; that is two questions for
 * one decision, and declining the second after accepting the first leaves half a hangar. So the
 * plans are made first, every warning is printed, ONE `confirm` covers the lot, and the clones
 * are executed with no further question.
 *
 * ## Two refusals
 *
 * From a Claude Code session (`$CLAUDECODE`): a session ending every session, its own included,
 * is not something a tool call should do, whatever the permission list says. And, with `-k`
 * only, from inside a clone's own tmux session: the clone pass would kill this terminal half way
 * through, before the hangar session was reached.
 */

export type DownOptions = {
  /** `-k`: close every clone first. */
  killClones?: boolean | undefined;
  /** `--no-editor`, matching `close`. */
  editor?: boolean | undefined;
  yes?: boolean | undefined;
  dryRun?: boolean | undefined;
};

/** The hangar session's windows as `down` reports them. */
export type RootTab = { readonly name: string; readonly claudeUp: string | undefined };

/** One line per tab, plus the act itself. Pure, so every shape prints without a server. */
export const downRootLines = (running: boolean, tabs: readonly RootTab[]): string[] => {
  if (!running) return ['hangar: the hangar session is not running — nothing to stop'];
  return [
    ...tabs.map((t) =>
      t.claudeUp === undefined
        ? `hangar: ${t.name}`
        : `hangar: ${t.name} — Claude Code, up ${t.claudeUp}`,
    ),
    'hangar: kill its tmux server — last, because the shell window is on it',
  ];
};

const tabOf = (row: WindowRow): RootTab =>
  row.mode !== undefined
    ? { name: `window ${String(row.index)}`, claudeUp: uptimeOf(row.pid) }
    : { name: `window ${String(row.index)}${row.shell ? ', the shell' : ''}`, claudeUp: undefined };

const refuse = (hangar: Hangar, killClones: boolean): void => {
  if ((process.env['CLAUDECODE'] ?? '') !== '') {
    throw new CliError(
      'hangar down cannot run from inside a Claude Code session',
      'it ends every session in the hangar, this one included -- run it from a terminal.',
    );
  }
  // Only with `-k`: without it, the clone this terminal is in is not touched.
  const inside = killClones ? tmuxServer(hangar).currentSession() : undefined;
  if (inside !== undefined) {
    throw new CliError(
      `this terminal is inside ${inside}'s tmux session, which hangar down would kill half way through`,
      'run it from the shell window of `hangar up`, or any terminal outside the clones -- or drop -k.',
    );
  }
};

export const down = (hangar: Hangar, opts: DownOptions): void => {
  const dryRun = opts.dryRun === true;
  if (!dryRun) refuse(hangar, opts.killClones === true);

  const root = server(hangar);
  const running = root.running();
  const tabs = running ? root.windows().map(tabOf) : [];
  const plans =
    opts.killClones === true
      ? planCloses(hangar, [], { all: true, editor: opts.editor, dryRun })
      : [];

  reportCloses(plans);
  step('stop the hangar session');
  for (const line of downRootLines(running, tabs)) note(line);

  if (dryRun) {
    syncVscodeBookmarks(hangar, { dryRun: true, write: editorClosingClones(plans) });
    note('(dry run — nothing was stopped)');
    return;
  }

  const live = tabs.filter((t) => t.claudeUp !== undefined);
  const warned = live.length > 0 || plans.some(({ facts }) => closeWarnings(facts).length > 0);
  const killing = clonesBeingKilled(plans);
  // Any action at all, not just a kill: a clone with nothing but an editor window open still has
  // something for `executeCloses` to close, exactly as `close --all` would.
  const anything = plans.some(({ actions }) => actions.some((a) => a.kind !== 'nothing-open'));
  if (!running && !anything) {
    note('nothing is running');
    return;
  }
  if (warned && opts.yes !== true) {
    const what = [
      ...killing.map(({ facts }) => facts.clone.name),
      ...(running ? ['the hangar session'] : []),
    ];
    if (!confirm(`Take down ${what.join(', ')}?`)) {
      note('nothing was stopped');
      return;
    }
  }

  syncVscodeBookmarks(hangar, { write: executeCloses(hangar, plans).windowsGone });

  if (!running) return;
  ok('stopping the hangar session — `hangar up` brings it back');
  if (!root.tmux(['kill-server']).ok) warn(`could not kill the ${root.socket} tmux server`);
};
