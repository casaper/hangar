import { join } from 'node:path';

import { CliError, run } from '../exec.ts';
import { askLine, pick } from '../fuzzy.ts';
import { changedFiles, git } from '../git.ts';
import type { Hangar } from '../hangar.ts';
import { VSCODE_FAMILY } from '../editor/kinds.ts';
import { paletteRows, type PaletteArgs, type PaletteCommand } from '../keys.ts';
import { confirm } from '../ui.ts';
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
 * A row that asks for its arguments after it is chosen, which is what lets it act.
 *
 * The line is read before it runs: the palette prints `hangar close 3 5` and then either the
 * command's own confirmation names what it would end (`asks`), or the palette asks once itself.
 * Never `-y`, so no question is skipped. Whatever is typed is the person's own line, appended to
 * `argv`, and Esc at the prompt runs nothing.
 */
const takes = (
  name: string,
  does: string,
  argv: readonly string[],
  args: PaletteArgs,
  acts = true,
): PaletteCommand => ({
  name,
  does,
  argv,
  clone: false,
  waits: true,
  acts,
  vscode: 'none',
  takes: args,
});

const CLONES = 'clones, e.g. 3 5 or --all';

/**
 * Reports that need no clone, and the commands that take their arguments at a prompt.
 */
export const ROOT_PALETTE: readonly PaletteCommand[] = [
  report('list', 'every clone: branch, ticket, pull request, session', ['list']),
  report('status', 'the status of every clone', ['status', '--all']),
  report('ports', 'the port map of every clone', ['ports']),
  report('servers', 'dev servers of every clone', ['servers', 'list']),
  takes(
    'doctor',
    'check the hangar and every clone; add a clone, or --fix to repair',
    ['doctor'],
    {
      hint: 'optional: a clone, --all or --fix · Enter alone checks every clone',
      required: false,
      asks: true,
    },
    false,
  ),
  report('colours', "this hangar's palette and who holds each hue", ['colours', 'list']),
  report('tmp-merge', "merge the clones' shared tmp/ entries", ['tmp', 'merge']),
  report('pr-refresh', "refresh every clone's pull-request record", ['pr', 'refresh', '--all']),
  takes('open', 'open clones in their tmux session: ' + 'branch, editor, window', ['open'], {
    hint: `${CLONES} · -c checkout default · -b <branch> · -e editor`,
    required: true,
    asks: true,
  }),
  takes('close', 'close clones: tmux session, editor window and Claude Code', ['close'], {
    hint: CLONES,
    required: true,
    asks: true,
  }),
  takes('jira-plan', "start a ticket's agent in a clone on the default branch", ['jira-plan'], {
    hint: 'ticket key, e.g. ABC-123',
    required: true,
    asks: true,
  }),
  takes('sync', 'bring clones up to date with their pull-request target', ['sync'], {
    hint: `${CLONES} · -n dry run · --strategy merge|rebase · --onto <ref>`,
    required: true,
    asks: false,
  }),
  takes('catch-up', "rebase a clone's unpublished branch onto its target", ['catch-up'], {
    hint: 'a clone, e.g. 3 · -n dry run · --onto <ref>',
    required: true,
    asks: false,
  }),
  takes('checkout', "check clones out onto the repo's default branch", ['checkout'], {
    hint: `${CLONES} · -n dry run`,
    required: true,
    asks: true,
  }),
  takes(
    'resume',
    "list a clone's recent Claude Code sessions",
    ['resume'],
    { hint: 'a clone, e.g. 3 · -n <count>', required: true, asks: true },
    false,
  ),
  takes('exec', 'run a shell snippet in clones', ['exec'], {
    hint: 'clones, then -- and the snippet: 1 3 -- git status -sb · -n dry run',
    required: true,
    asks: false,
  }),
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
 * A typed line as argv: words, with single or double quotes grouping one. PURE.
 *
 * A bare `--` ends the words, and everything after it stays ONE raw token, so `exec`'s snippet
 * reaches it as typed with its own quotes intact. Undefined for an unterminated quote, so a
 * mistyped line runs nothing.
 */
export const splitArgs = (line: string): string[] | undefined => {
  const out: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord && word === '--') {
        const rest = line.slice(i).trim();
        return rest === '' ? [...out, '--'] : [...out, '--', rest];
      }
      if (inWord) out.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote !== undefined) return undefined;
  if (inWord) out.push(word);
  return out;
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
  if (row.takes !== undefined) {
    const answer = askLine(
      `${row.name ?? 'hangar'} > `,
      `${row.takes.hint} · Enter runs it · Esc cancels`,
    );
    if (answer === undefined || (answer === '' && row.takes.required)) return;
    const typed = splitArgs(answer);
    if (typed === undefined) throw new CliError(`unterminated quote: ${answer}`);
    argv = [...argv, ...typed];
    if (typed.length > 0) {
      console.log(`\nhangar ${argv.join(' ')}\n`);
      if (!row.takes.asks && !confirm('Run it?')) return;
    }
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
