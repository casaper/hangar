import { spawnSync } from 'node:child_process';

import pc from 'picocolors';

import type { Clone } from './fleet.ts';
import { paint } from './palette.ts';

/**
 * Terminal output helpers. Everything user-facing goes through here so the fleet's own
 * colour vocabulary stays consistent: a clone is always printed in its own hue, and
 * severity uses picocolors, which already no-ops when stdout is not a TTY.
 */
/**
 * `--quiet` capture, for a command a `SessionEnd` hook runs in every clone.
 *
 * Everything user-facing already goes through this module, so holding the lines here is the
 * whole mechanism: the command narrates exactly as it always does, and `releaseCapture`
 * decides afterwards whether any of it is printed. `capturedProblems` is what that decision is
 * made on -- a hook must say nothing about routine work and must never swallow a warning.
 */
let held: string[] | undefined;
let problems = 0;

const emit = (line: string): void => {
  if (held === undefined) console.log(line);
  else held.push(line);
};

export const captureOutput = (): void => {
  held = [];
  problems = 0;
};

/** How many `warn`/`fail` lines have been emitted since `captureOutput`. */
export const capturedProblems = (): number => problems;

/** Stop holding lines back, printing what was held only if `print`. */
export const releaseCapture = (print: boolean): void => {
  const lines = held ?? [];
  held = undefined;
  if (!print) return;
  for (const line of lines) console.log(line);
};

export const ok = (msg: string): void => {
  emit(`${pc.green('ok')}  ${msg}`);
};

export const warn = (msg: string): void => {
  problems += 1;
  emit(`${pc.yellow('!')}   ${msg}`);
};

/**
 * A warning that does NOT break `--quiet` silence, because the next run resolves it by itself.
 *
 * The store pass's two-minute busy guard is the case this exists for: a session ending moments
 * after a ticket was fetched leaves a copy the pass must not touch, and the `SessionEnd` hook
 * that reported it would be announcing work its own next run finishes. Interactively it is
 * still worth seeing -- somebody typed the command and is waiting for its result.
 */
export const warnTransient = (msg: string): void => {
  emit(`${pc.yellow('!')}   ${msg}`);
};

export const fail = (msg: string): void => {
  problems += 1;
  emit(`${pc.red('x')}   ${msg}`);
};

export const note = (msg: string): void => {
  emit(`    ${pc.dim(msg)}`);
};

/**
 * A subprocess's own output, verbatim and ungarnished.
 *
 * Every other helper here owns its formatting; this one owns none, because the text is another
 * program's and reformatting it would be a lie about what ran. It still goes through `emit`
 * rather than `console.log` so that `--quiet` capture keeps working -- that is the whole reason
 * it lives here instead of the caller.
 */
export const raw = (text: string): void => {
  for (const line of text.split('\n')) emit(line);
};

export const heading = (msg: string): void => {
  emit(`\n${pc.bold(msg)}`);
};

export const step = (msg: string): void => {
  emit(`${pc.cyan('>')}   ${msg}`);
};

/** A blank separator line -- routed through `emit` so `--quiet` holds it back too. */
export const blank = (): void => {
  emit('');
};

const BULLET = '●';
const ELLIPSIS = '…';

/**
 * A clone's identity, always in its own hue -- the fleet's core visual convention.
 *
 * It prints the INDEX, not the directory name. A clone is addressed as `1`
 * (`hangar status 1`), so that is how it is shown. Anything naming a DIRECTORY keeps the
 * padded `clone_NN` form -- `status`'s `dir` row, the git remote names, the generated
 * per-clone files, and the messages `sync` types into another clone's live session -- because
 * those are paths you can act on rather than an identity you type.
 */
export const cloneLabel = (clone: Clone): string => paint(clone.colour, `${BULLET} ${clone.index}`);

const HOLLOW_BULLET = '○';

/**
 * `cloneLabel` that also says whether the clone is open: `●` when it has a session on the
 * hangar's tmux server, `○` when it has none. A glyph rather than a colour, so `NO_COLOR` and the
 * MCP tool's stripped output still tell the two apart. PURE.
 */
export const cloneMark = (clone: Clone, open: boolean): string =>
  paint(clone.colour, `${open ? BULLET : HOLLOW_BULLET} ${clone.index}`);

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m|${ESC}\\]8;[^${ESC}\\x07]*(?:${ESC}\\\\|\\x07)`, 'g');

/** Column widths must ignore colour and hyperlink escapes, or every such cell misaligns. */
export const visibleWidth = (s: string): number => s.replace(ANSI, '').length;

/** `text` as an OSC 8 hyperlink to `url`. Pure: whether to emit one is `link`'s decision. */
export const hyperlink = (text: string, url: string): string =>
  `${ESC}]8;;${url}${ESC}\\${text}${ESC}]8;;${ESC}\\`;

/**
 * `text`, clickable when stdout is a terminal. A pipe gets the bare text -- which is also what
 * keeps the escapes out of an MCP tool's answer, since its child's stdout is a pipe.
 */
export const link = (text: string, url: string | undefined): string =>
  url === undefined || !process.stdout.isTTY ? text : hyperlink(text, url);

/** Render a table with left-aligned, padded columns. */
export const table = (rows: readonly (readonly string[])[], gap = 2): void => {
  if (rows.length === 0) return;
  const columns = Math.max(...rows.map((r) => r.length));
  const widths: number[] = [];
  for (let i = 0; i < columns; i += 1) {
    widths.push(Math.max(...rows.map((r) => visibleWidth(r[i] ?? ''))));
  }
  for (const row of rows) {
    const line = row
      .map((cell, i) => cell + ' '.repeat(Math.max(0, (widths[i] ?? 0) - visibleWidth(cell))))
      .join(' '.repeat(gap));
    emit(line.trimEnd());
  }
};

export const truncate = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max - 1)}${ELLIPSIS}`;

/**
 * Ask a yes/no question on the controlling terminal.
 *
 * Reads from /dev/tty rather than stdin so a piped invocation still prompts the human, and
 * fails CLOSED (returns false) when there is no terminal at all -- an unattended `hangar sync`
 * must never take a destructive branch by default.
 */
export const confirm = (question: string): boolean => {
  const res = spawnSync(
    'bash',
    ['-c', 'exec </dev/tty; read -r -p "$1 [y/N] " answer; printf %s "$answer"', 'bash', question],
    { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
  );
  if (res.status !== 0 || typeof res.stdout !== 'string') return false;
  return /^y(es)?$/i.test(res.stdout.trim());
};

/**
 * Ask for one line on the controlling terminal, or undefined when there is none or it is empty.
 *
 * `confirm`'s way of reading, for a value rather than a yes: /dev/tty so a popup's pipes do not
 * matter, and nothing at all when there is no terminal.
 */
export const ask = (question: string): string | undefined => {
  const res = spawnSync(
    'bash',
    ['-c', 'exec </dev/tty; read -r -p "$1" answer; printf %s "$answer"', 'bash', question],
    {
      encoding: 'utf8',
      stdio: ['inherit', 'pipe', 'inherit'],
    },
  );
  if (res.status !== 0 || typeof res.stdout !== 'string') return undefined;
  const answer = res.stdout.trim();
  return answer === '' ? undefined : answer;
};
