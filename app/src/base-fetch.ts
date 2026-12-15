import type { Hangar } from './hangar.ts';

/**
 * How fresh the clone bar keeps `origin/<base>`, the ref its footer counts a branch behind.
 *
 * The footer's base mark (`↓12 master`, `↓0 master`) is a local `rev-list` and costs nothing; what
 * goes stale is the remote-tracking ref it counts against, which only a fetch moves. So the bar's
 * generated script spawns one detached `git fetch origin <base>` per clone once this many seconds
 * have passed, and draws what the refs say now -- the fresher count lands at the next redraw.
 * `generate/tmux-status-sh.ts` holds the shell side and the reasons it is safe to fetch there.
 */
export const DEFAULT_BASE_FETCH_TTL_SECONDS = 120;

export const baseFetchTtlSeconds = (hangar: Hangar): number =>
  hangar.config.forge.baseFetchTtlSeconds ?? DEFAULT_BASE_FETCH_TTL_SECONDS;

/**
 * How long a fetch may hold the lock before the next redraw assumes it died. Bounds a crash, not
 * a cadence -- the same reasoning, and the same value, as `PR_LOCK_STALE_SECONDS`.
 */
export const BASE_FETCH_LOCK_STALE_SECONDS = 300;
