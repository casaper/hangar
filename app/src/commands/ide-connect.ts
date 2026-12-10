import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CliError, sleepSync } from '../exec.ts';
import { requireClone, type Clone } from '../fleet.ts';
import type { Hangar } from '../hangar.ts';
import { tmuxServer } from '../tmux.ts';
import { claudeDir } from '../user-paths.ts';
import { say } from './key.ts';

/**
 * Connect the clone's running Claude Code to the VS Code window that was just opened on it: what
 * typing `/ide` and choosing the window does, without the person doing it.
 *
 * **Why it types at all.** Claude Code connects an external-terminal session to an IDE only at
 * startup or when `/ide` is run, and a window the file picker starts comes up long after the
 * session did. The docs name no argument for `/ide`, so the only way in is the command itself.
 *
 * **Why it is careful about when.** The Enter that chooses the window would also answer a
 * permission dialog, whose default is "yes". So nothing is typed unless the pane shows an empty
 * prompt and no dialog and no running turn (`claudeAtPrompt`); a busy session is told so on the
 * bar and left alone.
 */

/** The window is up when Claude Code's extension has written a lock for a folder of the clone. */
export const lockServes = (
  lock: unknown,
  clonePath: string,
  alive: (pid: number) => boolean,
): boolean => {
  if (typeof lock !== 'object' || lock === null) return false;
  const { pid, workspaceFolders } = lock as { pid?: unknown; workspaceFolders?: unknown };
  if (typeof pid !== 'number' || !alive(pid) || !Array.isArray(workspaceFolders)) return false;
  return workspaceFolders.some(
    (folder) =>
      typeof folder === 'string' && (folder === clonePath || folder.startsWith(`${clonePath}/`)),
  );
};

/**
 * Whether a pane's text is Claude Code waiting at an empty prompt. PURE.
 *
 * The prompt is a `❯` line between two rules, empty or holding only the `[⧉ …]` marker of an IDE
 * the session is already connected to. A turn in progress says so under `esc to interrupt`, and a
 * dialog puts its cursor on a numbered option (`❯ 1. Yes`) or asks `Do you want`; either one makes
 * an Enter mean something else, so either one is "not at the prompt". A plain `1.` in the reply
 * above is not a dialog, which is why only the cursor line counts.
 */
export const claudeAtPrompt = (text: string): boolean => {
  const tail = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(-14);
  if (tail.some((line) => /esc to interrupt|Do you want|^\s*❯\s*\d\.\s/i.test(line))) return false;
  return tail.some((line) => /^❯\s*(\[⧉[^\]]*\])?$/.test(line.trim()));
};

const ideLockDir = (): string => join(process.env['CLAUDE_CONFIG_DIR'] ?? claudeDir, 'ide');

const windowIsUp = (clone: Clone): boolean => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    return readdirSync(ideLockDir())
      .filter((name) => name.endsWith('.lock'))
      .some((name) => {
        try {
          const lock: unknown = JSON.parse(readFileSync(join(ideLockDir(), name), 'utf8'));
          return lockServes(lock, clone.path, alive);
        } catch {
          return false;
        }
      });
  } catch {
    return false;
  }
};

/** How long to wait for the window to come up: a cold VS Code start is slow. */
const WAIT_MS = 90_000;

/** `hangar key ide-connect <clone>`: started detached by the file picker. */
export const keyIdeConnect = (hangar: Hangar, ref: string): void => {
  const clone = requireClone(hangar, ref);
  const server = tmuxServer(hangar);
  const pane = server.hasSession(clone)
    ? server.panes(clone).find((p) => p.command === 'claude')
    : undefined;
  if (pane === undefined) return;
  let waited = 0;
  while (!windowIsUp(clone)) {
    if (waited >= WAIT_MS) {
      say(hangar, clone, `${clone.name}: VS Code did not come up -- run /ide in Claude Code`);
      return;
    }
    sleepSync(500);
    waited += 500;
  }
  sleepSync(1000);
  const text = server.capturePane(pane.id);
  if (text === undefined) throw new CliError(`could not read ${clone.name}'s Claude Code pane`);
  if (!claudeAtPrompt(text)) {
    say(hangar, clone, `${clone.name}: Claude Code is busy -- run /ide to connect it to VS Code`);
    return;
  }
  if (!server.pasteInto(pane.id, '/ide')) return;
  // A pause first: an Enter that lands while Claude Code is still taking the paste is lost.
  sleepSync(150);
  server.sendKey(pane.id, 'Enter');
  // The window is the one entry the menu offers for this clone, and it is highlighted already.
  sleepSync(800);
  server.sendKey(pane.id, 'Enter');
  say(hangar, clone, `${clone.name}: Claude Code connected to VS Code`);
};
