import { sharedEnvValue, type ForgeResult } from './bitbucket.ts';
import type { Hangar } from './hangar.ts';

const TIMEOUT_MS = 15_000;

/** A variable out of the environment, then the shared secrets file. */
const secret = (hangar: Hangar, key: string): string | undefined => {
  const fromEnv = process.env[key];
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : sharedEnvValue(hangar, key);
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/** One Jira call, never throwing: a caller that has already published reports what happened. */
const call = async (
  hangar: Hangar,
  path: string,
  init: { readonly method: string; readonly body?: unknown } = { method: 'GET' },
): Promise<ForgeResult<unknown>> => {
  const baseUrl = hangar.config.tracker.baseUrl;
  const email = secret(hangar, 'ATLASSIAN_USER_EMAIL');
  const token = secret(hangar, 'ATLASSIAN_API_TOKEN');
  if (hangar.config.tracker.kind !== 'jira' || baseUrl === undefined) {
    return { ok: false, reason: 'tracker.kind is not jira, or tracker.baseUrl is not set' };
  }
  if (email === undefined || token === undefined) {
    return { ok: false, reason: 'ATLASSIAN_USER_EMAIL and ATLASSIAN_API_TOKEN are not both set' };
  }
  try {
    const res = await fetch(new URL(path, baseUrl), {
      method: init.method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
        Accept: 'application/json',
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      return { ok: false, reason: `Jira answered ${String(res.status)} ${res.statusText}` };
    }
    return { ok: true, value: body };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

/** The transition leading to `status`, by the status it ends in (then by its own name). PURE. */
export const transitionTo = (
  transitions: unknown,
  status: string,
): { readonly id: string } | undefined => {
  const wanted = status.trim().toLowerCase();
  const list = asRecord(transitions)?.['transitions'];
  if (!Array.isArray(list)) return undefined;
  const named = (pick: (t: Record<string, unknown>) => unknown): { id: string } | undefined => {
    for (const entry of list) {
      const t = asRecord(entry);
      const id = t?.['id'];
      const label = t === undefined ? undefined : pick(t);
      if (typeof id === 'string' && typeof label === 'string' && label.toLowerCase() === wanted) {
        return { id };
      }
    }
    return undefined;
  };
  return named((t) => asRecord(t['to'])?.['name']) ?? named((t) => t['name']);
};

export type TicketMove =
  | { readonly kind: 'moved' }
  | { readonly kind: 'already' }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * Move one ticket to `status`: a ticket already there is left alone, and one with no transition
 * to it is a failure that names the statuses it can go to.
 */
export const moveTicket = async (
  hangar: Hangar,
  key: string,
  status: string,
): Promise<TicketMove> => {
  const issue = `/rest/api/3/issue/${encodeURIComponent(key)}`;
  const current = await call(hangar, `${issue}?fields=status`);
  if (!current.ok) return { kind: 'failed', reason: current.reason };
  const now = asRecord(asRecord(asRecord(current.value)?.['fields'])?.['status'])?.['name'];
  if (typeof now === 'string' && now.toLowerCase() === status.trim().toLowerCase()) {
    return { kind: 'already' };
  }
  const options = await call(hangar, `${issue}/transitions`);
  if (!options.ok) return { kind: 'failed', reason: options.reason };
  const transition = transitionTo(options.value, status);
  if (transition === undefined) {
    const list = asRecord(options.value)?.['transitions'];
    const names = Array.isArray(list)
      ? list.flatMap((t: unknown) => {
          const name = asRecord(asRecord(t)?.['to'])?.['name'];
          return typeof name === 'string' ? [name] : [];
        })
      : [];
    return {
      kind: 'failed',
      reason: `${key} (${typeof now === 'string' ? now : 'unknown status'}) has no transition to "${status}"${names.length > 0 ? `; it can go to ${names.join(', ')}` : ''}`,
    };
  }
  const done = await call(hangar, `${issue}/transitions`, {
    method: 'POST',
    body: { transition: { id: transition.id } },
  });
  return done.ok ? { kind: 'moved' } : { kind: 'failed', reason: done.reason };
};
