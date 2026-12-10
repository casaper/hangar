import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/**
 * A reply of Claude Code's that is worth recalling: a text answer in a transcript, long enough
 * to be a report rather than a line of commentary between two tool calls.
 *
 * They are in the transcript for good; what goes is the screen. A skill's report (a readiness
 * check, a review) scrolls away the moment the session carries on with something else, and this
 * is how it is found again.
 */
export type AgentResponse = {
  /** The transcript entry's uuid: stable, so a picker row can be turned back into the text. */
  readonly id: string;
  /** The session's id, first 8 characters. */
  readonly session: string;
  readonly atMs: number;
  readonly text: string;
};

/**
 * Below this a reply is narration ("Now running the tests."), not something to look up later.
 * A bare number, tuned by reading real transcripts: the readiness reports are well over 1000.
 */
export const MIN_RESPONSE_CHARS = 300;

/**
 * The responses in one transcript's JSONL, oldest first. PURE.
 *
 * A sidechain entry is a subagent's own conversation: its report reaches the main session as a
 * tool result, and the main session's text about it is what the person saw, so only the main
 * chain counts. Lines that do not parse are skipped, as `claude-sessions.ts` does for the
 * half-written last line of a live transcript.
 */
export const responsesIn = (jsonl: string, session: string): AgentResponse[] => {
  const found: AgentResponse[] = [];
  for (const line of jsonl.split('\n')) {
    if (!line.includes('"type":"assistant"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const record = entry as {
      type?: unknown;
      isSidechain?: unknown;
      uuid?: unknown;
      timestamp?: unknown;
      message?: { content?: unknown };
    };
    if (record.type !== 'assistant' || record.isSidechain === true) continue;
    const content = record.message?.content;
    if (!Array.isArray(content) || typeof record.uuid !== 'string') continue;
    const text = content
      .flatMap((block: { type?: unknown; text?: unknown }) =>
        block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
      )
      .join('\n\n')
      .trim();
    if (text.length < MIN_RESPONSE_CHARS) continue;
    const atMs = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    found.push({ id: record.uuid, session: session.slice(0, 8), atMs: atMs || 0, text });
  }
  return found.sort((a, b) => a.atMs - b.atMs);
};

/** The first line that says something, stripped of markdown marks and cut to `max`. PURE. */
export const headlineOf = (text: string, max = 100): string => {
  const first =
    text
      .split('\n')
      .map((line) =>
        line
          .replace(/^[\s#>*\-|]+/, '')
          .replace(/[*_`]+/g, '')
          .trim(),
      )
      .find((line) => line !== '') ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
};

const two = (n: number): string => String(n).padStart(2, '0');

/** `12-10 13:52`, local time. PURE given the zone. */
export const whenOf = (atMs: number): string => {
  const d = new Date(atMs);
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** What a picker row says about a response: when, which session, and its headline. PURE. */
export const responseLabel = (r: AgentResponse): string =>
  `${whenOf(r.atMs)}  ${r.session}  ${headlineOf(r.text)}  (${String(r.text.length)} chars)`;

/** The response as a markdown document, for a VS Code tab or a pager. PURE. */
export const responseMarkdown = (r: AgentResponse, clone: string): string =>
  [
    `# ${headlineOf(r.text)}`,
    '',
    `_${clone} · session ${r.session} · ${whenOf(r.atMs)}_`,
    '',
    '---',
    '',
    r.text,
    '',
  ].join('\n');

/** Every response of `files` (transcript paths), newest first, at most `limit`. */
export const agentResponsesOf = (files: readonly string[], limit: number): AgentResponse[] =>
  files
    .flatMap((file) => {
      try {
        return responsesIn(readFileSync(file, 'utf8'), basename(file, '.jsonl'));
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, limit);
