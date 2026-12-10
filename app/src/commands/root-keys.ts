import { join } from 'node:path';

import { CliError, run } from '../exec.ts';
import { askLine, pick } from '../fuzzy.ts';
import { changedFiles, git } from '../git.ts';
import type { Hangar } from '../hangar.ts';
import { VSCODE_FAMILY } from '../editor/kinds.ts';
import { paletteRows, type PaletteCommand } from '../keys.ts';
import { waitForKey, WORKSPACE_ROW } from './key.ts';

/**
 * The hangar session's two keys: `C-b P`, a palette of fleet-wide reports, and `C-b C-e`, a VS
 * Code picker over the hangar repo itself, changed files first.
 *
 * Root-only on purpose, beside the clone keys rather than inside them: every clone key acts on
 * the clone its session belongs to, and the hangar session belongs to none. So the palette holds
 * only commands that need no clone, and the picker opens the hangar root rather than a clone's
 * workspace.
 */

const report = (name: string, does: string, argv: readonly string[]): PaletteCommand => ({
  name,
  does,
  argv,
  clone: false,
  waits: true,
  acts: false,
  vscode: 'output',
});

/**
 * Reports that need no clone, and `close`, which asks for the clones after it is chosen.
 *
 * `close` is the one row that acts, and it is allowed because the line is read before it runs:
 * the palette prints `hangar close 3 5` and the command's own confirmation then names every live
 * Claude session and dev server it would end. No `-y`, deliberately. Anything else that acts stays
 * typed in the shell window or asked of a Claude window.
 */
export const ROOT_PALETTE: readonly PaletteCommand[] = [
  report('list', 'every clone: branch, ticket, pull request, session', ['list']),
  report('status', 'the status of every clone', ['status', '--all']),
  report('ports', 'the port map of every clone', ['ports']),
  report('servers', 'dev servers of every clone', ['servers', 'list']),
  report('doctor', 'check the hangar and every clone, changing nothing', ['doctor']),
  report('colours', "this hangar's palette and who holds each hue", ['colours', 'list']),
  report('tmp-merge', "merge the clones' shared tmp/ entries", ['tmp', 'merge']),
  report('pr-refresh', "refresh every clone's pull-request record", ['pr', 'refresh', '--all']),
  {
    name: 'close',
    does: 'close clones: their tmux session, editor window and Claude Code (asks which)',
    argv: ['close'],
    clone: false,
    waits: true,
    acts: true,
    vscode: 'none',
    takes: 'clones',
  },
  {
    name: 'open-any-file',
    does: 'pick any file of the hangar repo to open in VS Code, even while it has changes',
    argv: ['key', 'root-edit', '--all'],
    clone: false,
    waits: false,
    acts: false,
    vscode: 'none',
  },
];

/** The palette's rows: no key table and no config entries, which are a clone's. PURE. */
export const rootPaletteRows = (): ReturnType<typeof paletteRows> =>
  paletteRows([], ROOT_PALETTE, []);

/**
 * The clones a person typed: numbers, `clone_NN` names or `all`, as `--all`. PURE.
 * Undefined when nothing usable was typed, so a typo runs nothing.
 */
export const parseCloneWords = (answer: string): string[] | undefined => {
  const words = answer.split(/[\s,]+/).filter((w) => w !== '');
  if (words.length === 0 || !words.every((w) => /^(all|\d+|clone_\d+)$/.test(w))) return undefined;
  return words.includes('all') ? ['--all'] : words;
};

/** `C-b P` in the hangar session: one report, chosen from a list, run at the hangar root. */
export const keyRootPalette = (hangar: Hangar): void => {
  const rows = rootPaletteRows();
  const chosen = pick(
    rows.map((r) => r.label),
    {
      prompt: 'hangar > ',
      header: 'Enter runs it · Esc cancels · Cmd+P: map it in iTerm2 to send hex 0x02 0x50',
    },
  );
  const row = rows.find((r) => r.label === chosen);
  if (row?.kind !== 'command') return;
  let argv = row.argv;
  if (row.takes === 'clones') {
    const answer = askLine(
      'close clones > ',
      'numbers or "all", e.g. 3 5 · Enter runs it · Esc cancels',
    );
    if (answer === undefined) return;
    const clones = parseCloneWords(answer);
    if (clones === undefined) throw new CliError(`not clone numbers: ${answer}`);
    argv = [...argv, ...clones];
    console.log(`\nhangar ${argv.join(' ')}\n`);
  }
  const result = run(hangar.paths.bin, ['--hangar', hangar.root, ...argv], {
    inherit: true,
    cwd: hangar.root,
  });
  if (!result.ok) process.exitCode = result.code > 0 ? result.code : 1;
  if (row.waits || !result.ok) waitForKey();
};

/**
 * `C-b C-e`'s rows in the hangar session: the root itself, then the changed files -- or every
 * file of the repo when nothing has changed, or with `all`. PURE.
 *
 * Files only, no directory rows: revealing a folder in the Explorer needs the hangar keys
 * extension's mailbox, which lives in a clone's `tmp/`, and the root has none.
 */
export const rootEditRows = (changed: readonly string[], all: readonly string[]): string[] => [
  WORKSPACE_ROW,
  ...(changed.length > 0 ? changed : all),
];

const repoFiles = (hangar: Hangar): string[] => {
  const listed = git(hangar.root, ['ls-files', '-co', '--exclude-standard']);
  if (!listed.ok) throw new CliError('could not list the hangar repo files', listed.stderr.trim());
  return listed.stdout.split('\n').filter((line) => line !== '');
};

/**
 * Open the hangar root in VS Code, and a picked file in that same window.
 *
 * The root folder first, which raises the window already open on it or starts one; then
 * `code -r -g <file>`, which opens the file in the window that was just raised. The same two
 * steps the clone picker's driver takes with a clone's workspace file.
 */
const openInRoot = (hangar: Hangar, file: string | undefined): string => {
  const { binary, label } = VSCODE_FAMILY.vscode;
  const raised = run(binary, [hangar.root]);
  if (!raised.ok) {
    throw new CliError(
      `could not launch ${label}`,
      raised.stderr.trim() || `is the \`${binary}\` command installed?`,
    );
  }
  if (file === undefined) return `opened the hangar in ${label}`;
  const opened = run(binary, ['-r', '-g', join(hangar.root, file)]);
  if (!opened.ok) throw new CliError(`could not open ${file}`, opened.stderr.trim());
  return `opened ${file} in ${label}`;
};

/** `C-b C-e` in the hangar session: changed files first, or every file with `all`. */
export const keyRootEdit = (hangar: Hangar, opts: { readonly all?: boolean } = {}): void => {
  const changed = opts.all === true ? [] : changedFiles(hangar.root);
  const chosen = pick(rootEditRows(changed, changed.length > 0 ? [] : repoFiles(hangar)), {
    prompt: changed.length > 0 ? 'hangar changed > ' : 'hangar > ',
    header:
      changed.length > 0
        ? 'Enter opens it in VS Code · Esc cancels · every file: C-b P, open-any-file'
        : 'Enter opens it in VS Code · Esc cancels',
  });
  if (chosen === undefined) return;
  console.log(openInRoot(hangar, chosen === WORKSPACE_ROW ? undefined : chosen));
};
