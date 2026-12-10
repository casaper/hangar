import { readSync } from 'node:fs';

import { askLine } from './fuzzy.ts';
import type { PaletteArgs } from './keys.ts';

/**
 * The argument stage of a palette row, shared by the hangar session's palette and a clone's: what
 * is typed after a row is chosen, as argv. Nothing here runs a command or knows a clone.
 */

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

/** A suggestion being edited: its text, and whether the first key still replaces all of it. */
export type LineState = { readonly text: string; readonly suggested: boolean };

export type LineOutcome =
  | { readonly state: LineState; readonly done?: undefined }
  | { readonly state: LineState; readonly done: 'accept' | 'cancel' };

/**
 * One read of the keyboard applied to a line that starts as a suggestion. PURE.
 *
 * Enter accepts the line as it stands, so Enter at once takes the suggestion. **Any other key
 * clears the whole suggestion first and is then taken as text**: the person who types does not
 * want to edit the default, and deleting it a character at a time is the chore this avoids.
 * Esc and C-c cancel; an arrow key or another escape sequence is ignored and leaves the suggestion
 * alone; Backspace on a suggestion clears it all, and on typed text removes one character.
 */
export const applyKeys = (state: LineState, keys: string): LineOutcome => {
  let { text, suggested } = state;
  for (let i = 0; i < keys.length; i += 1) {
    const ch = keys.charAt(i);
    if (ch === '\x1b') {
      // Alone it is Esc; followed by anything it opens a sequence (an arrow key), which is skipped.
      return i === keys.length - 1
        ? { state: { text, suggested }, done: 'cancel' }
        : { state: { text, suggested } };
    }
    if (ch === '\x03') return { state: { text, suggested }, done: 'cancel' };
    if (ch === '\r' || ch === '\n') return { state: { text, suggested }, done: 'accept' };
    if (ch === '\x7f' || ch === '\b') {
      text = suggested ? '' : text.slice(0, -1);
      suggested = false;
    } else if (ch === '\x15') {
      text = '';
      suggested = false;
    } else if (ch >= ' ') {
      text = suggested ? ch : text + ch;
      suggested = false;
    }
  }
  return { state: { text, suggested } };
};

const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/**
 * Ask for one line on the terminal, starting from `suggestion`, which Enter accepts and any other
 * key replaces (`applyKeys`). Undefined when it was cancelled or there is no terminal to ask on.
 */
export const askWithSuggestion = (prompt: string, suggestion: string): string | undefined => {
  if (!process.stdin.isTTY) return undefined;
  let state: LineState = { text: suggestion, suggested: true };
  const draw = (): void => {
    const shown = state.suggested ? `${DIM}${state.text}${RESET}` : state.text;
    process.stdout.write(`\r\x1b[K${prompt}${shown}`);
  };
  process.stdin.setRawMode(true);
  try {
    draw();
    for (;;) {
      const chunk = Buffer.alloc(256);
      let read = 0;
      try {
        read = readSync(0, chunk);
      } catch (error) {
        // A raw stdin can be non-blocking, and then a read with nothing typed is EAGAIN.
        if ((error as NodeJS.ErrnoException).code === 'EAGAIN') continue;
        throw error;
      }
      if (read === 0) return undefined;
      const outcome = applyKeys(state, chunk.subarray(0, read).toString('utf8'));
      state = outcome.state;
      if (outcome.done === 'cancel') return undefined;
      if (outcome.done === 'accept') return state.text.trim();
      draw();
    }
  } finally {
    process.stdin.setRawMode(false);
    process.stdout.write('\n');
  }
};

/** A typed answer as argv, by the row's rules: one argument, or words. PURE. */
export const argsFromTyped = (
  takes: PaletteArgs,
  answer: string,
  suggested: boolean,
): string[] | undefined => {
  const text = answer.trim();
  if (text === '') return takes.required ? undefined : [];
  return suggested || takes.text === true ? [text] : splitArgs(text);
};

/**
 * What the person typed for a row that takes arguments, as argv: undefined when they cancelled or
 * left a required answer empty, an empty list when an optional answer was.
 *
 * `suggestion` is the row's default text, which turns the prompt into the editable-suggestion one
 * and the answer into one argument; `text` makes a plain prompt's answer one argument as well,
 * where otherwise it is split into words (`splitArgs`).
 */
export const askRowArgs = (
  name: string,
  takes: PaletteArgs,
  suggestion: string | undefined,
): string[] | undefined => {
  const answer =
    suggestion === undefined
      ? askLine(`${name} > `, `${takes.hint} · Enter runs it · Esc cancels`)
      : askWithSuggestion(`${name} > `, suggestion);
  return answer === undefined ? undefined : argsFromTyped(takes, answer, suggestion !== undefined);
};
