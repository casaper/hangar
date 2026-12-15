import type { Hangar } from '../hangar.ts';
import { NO_TICKET } from '../jira.ts';
import { CI_COLOURS } from '../palette.ts';
import { BASE_FETCH_LOCK_STALE_SECONDS, baseFetchTtlSeconds } from '../base-fetch.ts';
import { PR_LOCK_STALE_SECONDS, prCacheTtlSeconds } from '../pr-cache.ts';
import { PR_TARGET_KEY } from '../pr-target.ts';
import { type Artifact, artifactHeader } from './index.ts';
import { singleQuoted } from '../shell-quote.ts';

/**
 * `clone-tmux-status.sh` -- the facts the clone bar shows that tmux cannot answer itself.
 *
 * `generate/tmux-conf.ts`'s `barOptions` puts three `#(…)` jobs on the bar: the ticket key and
 * the pull request number in `status-right`, and the whole footer on the pane border. Each one is
 * a call to this script with a field name and the clone's name, and the clone comes from the
 * session's `@hangar_clone` tag rather than from a pane's working directory -- see `barOptions`
 * for why that is a correctness property and not a preference.
 *
 * ## Why a generated shell script and not the CLI
 *
 * tmux re-runs every job on the bar at `status-interval`, per attached client -- the pane border
 * included, at exactly the same cadence as the status line (measured on 3.7c: 19 border
 * expansions against 19 status expansions over 25 seconds with one attached client, which is
 * what makes a git-status glyph on the border worth drawing at all). Measured on this machine:
 * `bin/hangar --version` costs 0.24-0.28s, and shell plus git costs 0.02-0.14s. A CLI in that
 * loop would be a quarter of a second of Node startup several times a minute for every open
 * clone, to print a dozen characters. So the refresh is shell, and the one thing that DOES call
 * `hangar` is the click (`hangar browse`), which happens when a human decides it does.
 *
 * Generated rather than tracked, for the same reason `clone-colours.sh` is: it carries this
 * hangar's root, its tracker's key shapes and its default branch. Self-contained in the same
 * spirit as `~/.claude/<id>-clone-statusline.sh` -- every failure is `exit 0` with nothing
 * printed, because the alternative on a status bar is an error message redrawn every ten seconds
 * in a place nothing can be dismissed from.
 *
 * ## `--no-optional-locks`, and what the footer costs
 *
 * The footer's whole git half is ONE `git status --porcelain=v1 -b`: the branch, the ahead and
 * behind counts and every file state come out of the same walk, so four facts cost one process.
 * Measured in a real clone of this fleet's repo: 0.14s, against 0.045s for the `symbolic-ref`
 * the ticket and pull request fields still use.
 *
 * `--no-optional-locks` is not a micro-optimisation. Plain `git status` refreshes the index and
 * takes `index.lock` to write it back, so a status line firing every ten seconds in every
 * attached pane would contend with whatever the developer -- or an agent -- is running in that
 * same clone. The flag exists for exactly this caller and turns the walk read-only.
 *
 * ## The base mark, and the one fetch the bar starts
 *
 * First of the counts the footer says how many commits of its TARGET the branch lacks -- the
 * stored PR target (`pr-target.ts`), else the default branch: `↓12` when `origin/master` carries
 * twelve it does not have, `↓0` when it has them all, `↓?` when the ref is missing. The branch
 * section names the target (`● feat → master`, `◐` when stacked), so the count does not. A
 * stacked branch gets one more ` │ ` section per hop, `↓a ↑b` between each target and ITS stored
 * target (or the default branch), on origin refs alone so every clone agrees -- `↓0 ↑2 | ↓3 ↑1`
 * is a branch on top of feat-a, which is three behind master and one ahead. Four hops at most.
 *
 * A local count is only as fresh as the remote-tracking ref, so past `forge.baseFetchTtlSeconds`
 * the footer spawns ONE detached `git fetch origin <default>` (then each target in the chain),
 * under the same `mkdir` lock and stale-lock sweep the `pr` field uses, and draws the old count
 * now. It is safe to run in a clone somebody is working in because of what it leaves alone:
 *
 * - `--no-write-fetch-head`: a developer's own `git pull` or `FETCH_HEAD` is not overwritten.
 * - `--no-tags`, `--no-auto-maintenance`: no tag refs and no `gc` started behind anybody's back.
 * - Only `refs/remotes/origin/<base>` moves; the working tree, the index and HEAD are untouched.
 * - Not while a rebase or merge is half-applied, the one state where a moving base confuses.
 * - SSH in batch mode, unless the developer set their own ssh command: a key that needs a prompt
 *   fails silently instead of waiting on a terminal the job does not have.
 *
 * One fetch per ref rather than one for all, because a stacked branch's target vanishes from
 * origin when its pull request merges, and `git fetch origin master gone` fails as a WHOLE --
 * leaving `origin/master` stale for as long as the target stays stored. The one race left is a
 * fetch the developer, or `hangar sync`, starts at the same moment in the same clone: git refuses
 * one of the two with "cannot lock ref", and `sync` unwinds that by restoring its stash.
 *
 * ## The state is GLYPHS, never colour
 *
 * The footer is drawn as `colour.ink` on the clone's hue, and ink is pure black or pure white,
 * so `palette.ts`'s floor -- APCA Lc 54 on any hue -- covers every character on the line.
 * Colouring the git state would throw that away: a red mark on the red clone is invisible, and
 * nothing in a review catches it because it is only wrong for one clone out of twenty. So each
 * state gets a glyph instead, and the whole footer inherits the contrast proof.
 *
 * ## The key pattern is DERIVED from `tracker.keyPrefixes`, and is an approximation
 *
 * `jira.ts` is the authority on what an issue key is, and this is a second reader of the same
 * config rather than a second definition: the prefixes come from `keyPrefixes`, so adding one to
 * the config reaches both. What shell cannot reproduce is `KEY_IN_TEXT_RE`'s lookarounds -- there
 * is no lookahead in `grep -E` -- so the tokenising `tr` plus a `^`-anchored match stands in for
 * them. It agrees with `jira.ts` on every branch name this fleet produces and differs only where
 * a digit run is followed immediately by a letter (`ABC-13231x`), which no branch here is.
 *
 * **With no configured prefixes the branch name gives no ticket field**, and that is deliberate
 * rather than unfinished. A ticket binding still does: its value is checked whole against the key
 * shape, not found in free text, so it needs no denylist. `jira.ts`'s untargeted matcher leans on a sixteen-entry denylist of key-shaped
 * things that are not keys (`UTF-8`, `SHA-256`), and its own comment says why: a confident link
 * to a ticket that does not exist is worse than saying nothing. Reimplementing that list in shell
 * is exactly the duplicate this file exists to avoid, so the bar stays quiet instead.
 */

/**
 * `^(DN|UI)-[0-9]+`, or `''` when this hangar has no tracker to link to.
 *
 * Anchored, because the match runs against tokens rather than against the whole branch: without
 * the `^`, `XABC-1323` would report `ABC-1323`.
 */
export const issueKeyPattern = (hangar: Hangar): string => {
  const tracker = hangar.config.tracker;
  const prefixes = tracker.kind === 'none' ? [] : (tracker.keyPrefixes ?? []);
  if (prefixes.length === 0) return '';
  return `^(${prefixes.join('|')})-[0-9]+`;
};

/**
 * The issue key the bar's `key` field draws for `branch`, or `''`.
 *
 * The same steps as the shell's `tr | tr | grep -o | head -1`, in the same order, so
 * `hangar list` and the bar cannot name different tickets for one branch: split on everything
 * but word characters and `-`, upper-case, and take the first token the anchored pattern matches.
 * The upper-casing is safe here because the pattern only ever names declared prefixes, the same
 * condition under which `jira.ts`'s `trackedKeyIn` accepts a lower-case key.
 */
export const issueKeyInBranch = (hangar: Hangar, branch: string): string => {
  const pattern = issueKeyPattern(hangar);
  if (pattern === '') return '';
  const re = new RegExp(pattern);
  for (const token of branch.split(/[^A-Za-z0-9-]+/)) {
    const match = re.exec(token.toUpperCase());
    if (match !== null) return match[0];
  }
  return '';
};

/**
 * The git config variable the bar reads a branch's ticket binding from, or `''` when it reads
 * none: no `tracker.branchConfigKey`, or no tracker to link to at all.
 */
export const ticketBindingName = (hangar: Hangar): string => {
  const tracker = hangar.config.tracker;
  return tracker.kind === 'none' ? '' : (tracker.branchConfigKey ?? '');
};

/**
 * The key the bar and `hangar list` show for a branch, given its binding as `jira.ts`'s
 * `ticketBinding` read it: the bound key, nothing for a branch bound to no ticket, and otherwise
 * the key in the branch name. The same order as the shell's `ticket)` field and as
 * `inferTicket`, so the field and a click on it cannot name different tickets.
 */
export const issueKeyFor = (hangar: Hangar, branch: string, bound: string | undefined): string => {
  if (ticketBindingName(hangar) === '' || bound === undefined)
    return issueKeyInBranch(hangar, branch);
  return bound === NO_TICKET ? '' : bound;
};

/**
 * How much of the working directory the footer will carry.
 *
 * The branch is the fact worth the width, so the path yields to it: a deep path is shown from its
 * END, since the leaf directory is what says where you are and the first segments are the ones
 * the clone name has already implied.
 */
const PATH_MAX = 36;

/**
 * The glyphs, and what each one means. Ink on the hue, never colour -- see the header.
 *
 * The git state is ONE ` │ ` section, space-separated, in a fixed order: `⚑` `‼` when present,
 * then the two counts that are always drawn -- `↓n` behind the target, `↑n` unpushed -- then `⇣n`
 * behind its upstream when it is, and `+` `~` `?` for staged, unstaged and untracked, present or
 * absent and never counted. Always-drawn counts keep a clean tree from reading as an empty gap.
 *
 * The gate is two columns in both states: `◇` and a no-break space while commits are allowed,
 * `◆B` while the gate blocks them. The branch section leads with `●` when the pull request
 * targets the default branch and `◐` when it is stacked, so there is always exactly one.
 * Single-width BMP symbols only, because tmux and the emulator disagree on an emoji's width and
 * the rest of the line then lands a column off.
 */
const GLYPHS = {
  staged: '+',
  modified: '~',
  untracked: '?',
  conflict: '‼',
  inProgress: '⚑',
  unpushed: '↑',
  behind: '⇣',
  baseBehind: '↓',
  gateOpen: '◇\u00a0',
  gateBlocked: '◆B',
  targetsDefault: '●',
  stacked: '◐',
  cloneEdge: '▌',
  section: '│',
} as const;

/**
 * The pull request's three axes, one glyph each. Kept beside `GLYPHS` and separate from it,
 * because the two live on different lines of the bar under opposite rules -- see below.
 *
 * A merged, declined or superseded pull request shows its glyph and its number and NOTHING else:
 * the build and the reviews are settled, and a green tick beside a merged PR is a fact nobody is
 * deciding anything on. `open` is the only state where the other two axes are still live.
 *
 * `·` for "nobody was asked to review" is drawn rather than omitted, so the field has a fixed
 * shape and a missing review reads as a missing review instead of as a script that stopped early.
 * `◷` is "reviewers are assigned and none has decided" -- the moment a pull request is handed to
 * its reviewers, which `·` alone could not tell apart from nobody being asked. An approval carries
 * its count, `+1/2`, because one approval of two is not the same answer as two of two.
 */
const PR_GLYPHS = {
  draft: '✎',
  merged: '✔',
  declined: '✖',
  superseded: '⊘',
  ciPass: '✓',
  ciFail: '✗',
  ciRunning: '◌',
  approved: '+',
  changes: '≈',
  pending: '◷',
  noReview: '·',
} as const;

export const tmuxStatusArtifact = (hangar: Hangar): Artifact => ({
  path: hangar.paths.tmuxStatusScript,
  mode: 0o755,
  what: "the footer, ticket and pull request on each clone's tmux bar",
  content: `${[
    '#!/bin/sh',
    artifactHeader(
      hangar,
      'one field of the clone status bar: clone-tmux-status.sh <footer|ticket|pr> <clone> [path]',
      [
        'Called by the `#()` jobs in clone-tmux.conf, once per field per status refresh.',
        'Every failure is a silent exit 0: a status bar is no place for an error message.',
      ],
    ),
    '',
    'set -u',
    '',
    `ROOT=${sq(hangar.root)}`,
    `PR_DIR=${sq(hangar.paths.prCache)}`,
    `KEY_PATTERN=${sq(issueKeyPattern(hangar))}`,
    `BIND_KEY=${sq(ticketBindingName(hangar))}`,
    `DEFAULT_BRANCH=${sq(hangar.config.forge.defaultBranch ?? '')}`,
    `HANGAR=${sq(hangar.paths.bin)}`,
    `GATE_DIR=${sq(hangar.paths.commitGateState)}`,
    `PR_TTL=${String(prCacheTtlSeconds(hangar))}`,
    `PR_LOCK_STALE=${String(PR_LOCK_STALE_SECONDS)}`,
    `FETCH_DIR=${sq(hangar.paths.baseFetch)}`,
    `FETCH_TTL=${String(baseFetchTtlSeconds(hangar))}`,
    `FETCH_LOCK_STALE=${String(BASE_FETCH_LOCK_STALE_SECONDS)}`,
    `CLONE_PREFIX=${sq(hangar.config.clones.prefix)}`,
    `PATH_MAX=${String(PATH_MAX)}`,
    '',
    'field=${1:-}',
    'clone=${2:-}',
    'pane_path=${3:-}',
    '',
    '# No clone means the session carries no @hangar_clone -- one somebody made by hand on this',
    '# socket. It is on the same bar, and it is not a clone, so there is nothing to say about it.',
    '[ -n "$field" ] || exit 0',
    '[ -n "$clone" ] || exit 0',
    'dir="$ROOT/$clone"',
    '[ -d "$dir" ] || exit 0',
    '',
    '# How many commits of origin/<base> <from> lacks, or nothing when either ref is missing.',
    'behind_of() {',
    '  n=$(git -C "$dir" rev-list --count "$1..refs/remotes/origin/$2" 2>/dev/null) || return 0',
    '  case "$n" in "" | *[!0-9]*) return 0 ;; esac',
    '  printf %s "$n"',
    '}',
    '',
    '# One stacked hop, on origin refs alone so every clone agrees: `↓a ↑b`, the commits of',
    '# origin/<base> that origin/<target> lacks and the other way round; `↓?` when a ref is',
    '# missing.',
    'hop_of() {',
    '  lr=$(git -C "$dir" rev-list --left-right --count \\',
    '    "refs/remotes/origin/$2...refs/remotes/origin/$1" 2>/dev/null) || lr=""',
    '  a=${lr%%[!0-9]*} b=${lr##*[!0-9]}',
    `  case "$a" in "" | *[!0-9]*) printf '${GLYPHS.baseBehind}?'; return 0 ;; esac`,
    `  case "$b" in "" | *[!0-9]*) printf '${GLYPHS.baseBehind}?'; return 0 ;; esac`,
    `  printf '${GLYPHS.baseBehind}%s ${GLYPHS.unpushed}%s' "$a" "$b"`,
    '}',
    '',
    '# One base fetch, moving refs/remotes/origin/<base> and nothing else -- see the header.',
    'base_fetch() {',
    '  if [ -z "${GIT_SSH_COMMAND:-}" ] &&',
    '    ! git -C "$dir" config --get core.sshCommand >/dev/null 2>&1; then',
    "    GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15'",
    '    export GIT_SSH_COMMAND',
    '  fi',
    '  GIT_TERMINAL_PROMPT=0 git -C "$dir" fetch --quiet --no-tags --no-write-fetch-head \\',
    '    --no-auto-maintenance origin "$1"',
    '}',
    '',
    '# `symbolic-ref` and not `branch --show-current`: one ref read rather than a branch walk,',
    '# and it exits non-zero on a detached HEAD, which is the answer "no branch" anyway. Not for',
    '# the footer, which runs most often of all: its one `status -b` names the branch already.',
    'branch=""',
    'if [ "$field" != footer ]; then',
    '  branch=$(git -C "$dir" symbolic-ref --quiet --short HEAD 2>/dev/null) || branch=""',
    'fi',
    '',
    'case "$field" in',
    'footer)',
    '  # Where in the clone this pane is standing. tmux knows the path and hands it over, so',
    '  # nothing here has to guess -- and a pane that has wandered outside the clone says so',
    '  # rather than pretending, because a footer naming the wrong tree is worse than a long one.',
    '  rel=""',
    '  case "$pane_path" in',
    '  "$dir") ;;',
    '  "$dir"/*) rel=${pane_path#"$dir"/} ;;',
    '  "$HOME"/*) rel="~/${pane_path#"$HOME"/}" ;;',
    '  ?*) rel=$pane_path ;;',
    '  esac',
    '  # From the END: the leaf directory is what says where you are, and the segments in front',
    '  # of it are the ones the clone name has already implied.',
    '  if [ ${#rel} -gt "$PATH_MAX" ]; then',
    `    rel="…$(printf '%s' "$rel" | cut -c$((\${#rel} - PATH_MAX + 2))-)"`,
    '  fi',
    '',
    '  # One walk for the branch, the behind count and every file state. See the header for why',
    '  # --no-optional-locks is load-bearing rather than tidy.',
    '  staged="" modified="" untracked="" conflict="" behind="" head=""',
    '  status=$(git -C "$dir" --no-optional-locks status --porcelain=v1 -b 2>/dev/null) || status=""',
    '  # A here-document, not a pipe: a `while read` on the right of a pipe runs in a subshell in',
    '  # every POSIX shell, and each variable set below would be discarded at the `done`.',
    '  while IFS= read -r line; do',
    '    case "$line" in',
    '    "## "*)',
    '      head=${line#"## "}',
    '      head=${head%%...*}',
    "      case \"$line\" in *'behind '*) n=${line#*'behind '}; behind=${n%%]*} ;; esac",
    '      ;;',
    '    "??"*) untracked=1 ;;',
    '    # A `U` on either side, and the two both-added/both-deleted spellings that carry none.',
    '    U?*|?U*|AA*|DD*) conflict=1 ;;',
    '    # A leading space is an empty index column: changed in the tree and not staged.',
    '    " "*) modified=1 ;;',
    '    ?*)',
    '      staged=1',
    '      case "$line" in ?M*|?D*) modified=1 ;; esac',
    '      ;;',
    '    esac',
    `  done <<EOF\n$status\nEOF`,
    '',
    '  # The branch, off the same `## ` line: empty on a detached HEAD, as `symbolic-ref` would',
    '  # answer, and the name itself on an unborn branch.',
    '  case "$head" in',
    '  \'HEAD (no branch)\'*) branch="" ;;',
    "  'No commits yet on '*) branch=${head#'No commits yet on '} ;;",
    '  *) branch=$head ;;',
    '  esac',
    '',
    '  # A branch called `something_behind_x` would otherwise be read as a count: it comes from',
    '  # the same line as the branch name, so it is checked rather than trusted.',
    '  case "$behind" in "" | *[!0-9]*) behind="" ;; esac',
    '',
    '  # Unpushed: commits HEAD has that no origin ref has, so a branch with no upstream yet',
    '  # counts everything it would push. An unborn branch answers nothing, which is 0.',
    '  unpushed=$(git -C "$dir" rev-list --count HEAD --not --remotes=origin 2>/dev/null) ||',
    '    unpushed=0',
    '  case "$unpushed" in "" | *[!0-9]*) unpushed=0 ;; esac',
    '',
    '  # A rebase or a merge is the state worth interrupting a glance for, so it leads.',
    '  git_dir=$(git -C "$dir" rev-parse --git-dir 2>/dev/null) || git_dir=""',
    '  in_progress=""',
    '  if [ -n "$git_dir" ]; then',
    '    case "$git_dir" in /*) ;; *) git_dir="$dir/$git_dir" ;; esac',
    '    if [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ] ||',
    '      [ -f "$git_dir/MERGE_HEAD" ]; then',
    '      in_progress=1',
    '    fi',
    '  fi',
    '',
    '  # The commit gate, from the state file `hangar-commit-gate` writes one key per line: two',
    '  # states, two columns each. Blocked is a lock on THIS branch -- the same rule as the',
    "  # gate's own activeLock, so a lock left on another branch blocks nothing here. An armed",
    '  # gate still lets commits through (it locks the next branch naming its ticket), so it',
    '  # reads as allowed. The no-break space keeps both states the same width.',
    `  gate=${sq(GLYPHS.gateOpen)}`,
    '  g_locked="" g_branch=""',
    '  if [ -f "$GATE_DIR/$clone.json" ]; then',
    '    while IFS= read -r line; do',
    '      case "$line" in',
    `      *'"locked": true'*) g_locked=1 ;;`,
    `      *'"branch": "'*) g_branch=\${line#*'"branch": "'}; g_branch=\${g_branch%'"'*} ;;`,
    '      esac',
    '    done <"$GATE_DIR/$clone.json"',
    '    if [ -n "$g_locked" ] && [ -n "$branch" ] && [ "$g_branch" = "$branch" ]; then',
    `      gate=${sq(GLYPHS.gateBlocked)}`,
    '    fi',
    '  fi',
    '',
    '  # `status -b` names the branch too, and answers on a detached HEAD where `symbolic-ref`',
    '  # cannot -- there it prints `HEAD (no branch)`, which is the honest thing to show. The',
    '  # base mark below is only for a real branch, so which one this is is kept.',
    '  on_branch=$branch',
    '  [ -n "$branch" ] || branch=$head',
    "  # The branch's stored PR target (`pr-target.ts`); empty for the default branch itself.",
    `  target=$(git -C "$dir" config --get "branch.$branch.${PR_TARGET_KEY}" 2>/dev/null) || target=""`,
    '  [ "$target" = "$DEFAULT_BRANCH" ] && target=""',
    '',
    '  # How far behind its target -- the stored one, else the default branch -- the branch is.',
    '  # Off local refs only, so it costs no network; the fetch below keeps them worth reading.',
    '  sync="" stack="" chain=""',
    '  if [ -n "$on_branch" ] && [ -n "$DEFAULT_BRANCH" ] &&',
    '    [ "$on_branch" != "$DEFAULT_BRANCH" ]; then',
    '    n=$(behind_of HEAD "${target:-$DEFAULT_BRANCH}")',
    `    sync="${GLYPHS.baseBehind}\${n:-?}"`,
    '    # A stacked branch: one more section per hop, each target against ITS stored target or',
    '    # the default branch, until the default branch is reached. Four hops at most, so a',
    '    # target pointing back into its own chain cannot loop.',
    '    t=$target hops=0',
    '    while [ -n "$t" ] && [ "$t" != "$DEFAULT_BRANCH" ] && [ "$hops" -lt 4 ]; do',
    `      next=$(git -C "$dir" config --get "branch.$t.${PR_TARGET_KEY}" 2>/dev/null) || next=""`,
    '      [ -n "$next" ] || next=$DEFAULT_BRANCH',
    `      stack="$stack ${GLYPHS.section} $(hop_of "$t" "$next")"`,
    '      chain="$chain $t"',
    '      t=$next hops=$((hops + 1))',
    '    done',
    '  fi',
    '',
    "  # Keep those refs fresh: past the TTL, one detached fetch per clone -- the `pr` field's",
    '  # lock, sweep and stamp, in plain git. The stamp is written when the fetch STARTS, so a',
    '  # fetch that fails (offline) is retried a TTL later, not at every redraw.',
    '  if [ -n "$DEFAULT_BRANCH" ] && [ -z "$in_progress" ]; then',
    '    now=$(date +%s 2>/dev/null) || now=0',
    '    last=$(cat "$FETCH_DIR/$clone" 2>/dev/null) || last=0',
    '    case "$last" in "" | *[!0-9]*) last=0 ;; esac',
    '    if [ "$now" -gt 0 ] && [ "$((now - last))" -ge "$FETCH_TTL" ]; then',
    '      lock="$FETCH_DIR/.lock-$clone"',
    '      if [ -d "$lock" ]; then',
    '        lock_at=$(cat "$lock/at" 2>/dev/null) || lock_at=0',
    '        case "$lock_at" in "" | *[!0-9]*) lock_at=0 ;; esac',
    '        [ "$((now - lock_at))" -ge "$FETCH_LOCK_STALE" ] && rm -rf "$lock"',
    '      fi',
    '      mkdir -p "$FETCH_DIR" 2>/dev/null',
    '      if mkdir "$lock" 2>/dev/null; then',
    '        printf \'%s\' "$now" >"$lock/at" 2>/dev/null',
    '        printf \'%s\' "$now" >"$FETCH_DIR/$clone" 2>/dev/null',
    '        # Every descriptor closed, as for the `pr` refresh: tmux waits for EOF on a job.',
    '        (',
    '          base_fetch "$DEFAULT_BRANCH"',
    '          for t in $chain; do base_fetch "$t"; done',
    '          rm -rf "$lock"',
    '        ) </dev/null >/dev/null 2>&1 &',
    '      fi',
    '    fi',
    '  fi',
    '',
    '  # The clone by its bare index, `1` rather than its directory name: the prefix is the same',
    '  # on every clone, the padding is a directory-listing concern, and the index is what every',
    '  # `hangar` command takes. A name that is not prefix-and-digits is shown as it is.',
    '  label=$clone',
    '  case "$clone" in',
    '  "$CLONE_PREFIX"[0-9]*)',
    '    label=${clone#"$CLONE_PREFIX"}',
    '    while case "$label" in 0?*) true ;; *) false ;; esac; do label=${label#0}; done',
    '    ;;',
    '  esac',
    '  # Padded to two cells, so the half block stands in one column for clones 1 to 99.',
    '  [ ${#label} -lt 2 ] && label=" $label"',
    '  # The clone number, bold -- the one bold thing on the footer, see `paneBorderFormat` -- and',
    '  # set off by a half block rather than a line: it labels the line, it is not a section of it.',
    '  # Then sections, each behind a thin `│`: where in the clone the pane stands, the git state, one',
    '  # per stacked hop, the commit gate, and the branch with what it targets.',
    `  out="#[bold]$label#[nobold] ${GLYPHS.cloneEdge} "`,
    `  [ -n "$rel" ] && out="$out$rel ${GLYPHS.section} "`,
    '  # The git state, one section in a fixed order -- see `GLYPHS`.',
    '  state=""',
    '  add() { state="${state:+$state }$1"; }',
    `  [ -n "$in_progress" ] && add ${sq(GLYPHS.inProgress)}`,
    `  [ -n "$conflict" ] && add ${sq(GLYPHS.conflict)}`,
    '  [ -n "$sync" ] && add "$sync"',
    `  add "${GLYPHS.unpushed}$unpushed"`,
    `  [ -n "$behind" ] && [ "$behind" -gt 0 ] && add "${GLYPHS.behind}$behind"`,
    `  [ -n "$staged" ] && add ${sq(GLYPHS.staged)}`,
    `  [ -n "$modified" ] && add ${sq(GLYPHS.modified)}`,
    `  [ -n "$untracked" ] && add ${sq(GLYPHS.untracked)}`,
    `  out="$out$state$stack ${GLYPHS.section} $gate"`,
    '  # The branch: whether it targets the default branch or is stacked, its name, and its',
    '  # target, in italics, always -- the default branch included, and on itself. Never',
    '  # shortened, and LAST for that reason: a name wider than the pane runs off its right edge,',
    '  # where tmux clips the border, and costs nothing else.',
    `  mark=${sq(GLYPHS.targetsDefault)}`,
    `  [ -n "$target" ] && mark=${sq(GLYPHS.stacked)}`,
    '  if [ -n "$on_branch" ] && [ -n "$DEFAULT_BRANCH" ]; then',
    `    out="$out ${GLYPHS.section} $mark $branch → #[italics]\${target:-$DEFAULT_BRANCH}#[noitalics]"`,
    '  elif [ -n "$branch" ]; then',
    `    out="$out ${GLYPHS.section} $mark $branch"`,
    '  fi',
    '  printf \'%s \' "$out"',
    '  ;;',
    'ticket)',
    '  [ -n "$branch" ] || exit 0',
    '  key=""',
    "  # The branch's ticket binding outranks its name, and `none` means no ticket on purpose. A",
    '  # value that is not a key is ignored, so a typo falls through to the name.',
    '  if [ -n "$BIND_KEY" ]; then',
    '    bound=$(git -C "$dir" config --get "branch.$branch.$BIND_KEY" 2>/dev/null) || bound=""',
    `    [ "$bound" = ${NO_TICKET} ] && exit 0`,
    "    printf '%s' \"$bound\" | grep -qE '^[A-Z][A-Z0-9]+-[0-9]+$' && key=$bound",
    '  fi',
    '  if [ -z "$key" ]; then',
    '    [ -n "$KEY_PATTERN" ] || exit 0',
    '    # `tr` first, so the match runs on words: `_` and `/` are separators in a branch name but',
    '    # word characters to grep, and `-` has to survive because it is inside the key. Upper-cased',
    '    # before the match, as `jira.ts` reads a lower-case key under a declared prefix.',
    "    key=$(printf '%s' \"$branch\" | tr -cs 'A-Za-z0-9-' '\\n' | tr 'a-z' 'A-Z' |",
    '      grep -oE "$KEY_PATTERN" | head -1) || key=""',
    '  fi',
    '  [ -n "$key" ] || exit 0',
    '  printf \' %s \' "$key"',
    '  ;;',
    'pr)',
    '  [ -n "$branch" ] || exit 0',
    '  # Nothing to say about the default branch: it has no pull request of its own, and a link',
    '  # to "the pull requests for master" is a link to everything.',
    '  [ "$branch" != "$DEFAULT_BRANCH" ] || exit 0',
    '',
    '  # Everything below comes off DISK. Asking Bitbucket costs two round trips and about a',
    '  # second, and this runs per attached client per interval -- see `pr-cache.ts`. A line',
    "  # naming another branch is not this branch's pull request, so it is dropped rather than",
    '  # shown: that is what keying the record on the branch is for.',
    '  c_branch="" c_id="" c_at="" c_state="" c_draft="" c_ci="" c_review=""',
    '  c_reviewers="" c_approvals=""',
    '  if [ -f "$PR_DIR/$clone" ]; then',
    '    read -r c_branch c_id _c_url c_at c_state c_draft c_ci c_review c_reviewers c_approvals \\',
    '      _rest \\',
    '      <"$PR_DIR/$clone" || c_branch=""',
    '  fi',
    '  if [ "$c_branch" != "$branch" ]; then',
    '    c_branch="" c_id="" c_at="" c_state="" c_draft="" c_ci="" c_review=""',
    '    c_reviewers="" c_approvals=""',
    '  fi',
    '  case "$c_at" in "" | *[!0-9]*) c_at=0 ;; esac',
    '  # A record without the two counts reads as 0 of 0.',
    '  case "$c_reviewers" in "" | *[!0-9]*) c_reviewers=0 ;; esac',
    '  case "$c_approvals" in "" | *[!0-9]*) c_approvals=0 ;; esac',
    '',
    '  # Past the TTL, hand the question to a detached `hangar pr refresh` and draw the OLD value',
    '  # now. Nothing here ever waits for the network: the fresh answer lands at the next redraw.',
    '  # This is also why a hangar nobody is looking at makes no requests -- a refresh starts only',
    '  # when a pane is drawn or somebody runs `hangar list`.',
    '  now=$(date +%s 2>/dev/null) || now=0',
    '  if [ "$now" -gt 0 ] && [ "$((now - c_at))" -ge "$PR_TTL" ]; then',
    '    # The same name and the same epoch file `takePrRefreshLock` in pr-cache.ts uses, so a',
    '    # redraw and `hangar list` never both ask about one clone.',
    '    lock="$PR_DIR/.lock-$clone"',
    "    # A refresher that was killed leaves its lock behind, which would wedge this clone's",
    '    # field for good. The epoch inside the lock is what lets the next redraw tell a run in',
    '    # progress from a corpse.',
    '    if [ -d "$lock" ]; then',
    '      lock_at=$(cat "$lock/at" 2>/dev/null) || lock_at=0',
    '      case "$lock_at" in "" | *[!0-9]*) lock_at=0 ;; esac',
    '      [ "$((now - lock_at))" -ge "$PR_LOCK_STALE" ] && rm -rf "$lock"',
    '    fi',
    '    # `mkdir` is the atomic primitive: of every pane in every window drawing this field at',
    '    # once, exactly one creates the directory, so exactly one refresher is spawned.',
    '    mkdir -p "$PR_DIR" 2>/dev/null',
    '    if mkdir "$lock" 2>/dev/null; then',
    '      printf \'%s\' "$now" >"$lock/at" 2>/dev/null',
    "      # Every descriptor is closed: tmux waits for a job's stdout to reach EOF, so a child",
    '      # holding it open would hang the bar rather than the other way round.',
    "      # `--hangar`, like every command tmux starts: a status job runs in the CLIENT's",
    '      # directory, and the CLI otherwise finds its hangar by walking up from there.',
    '      ("$HANGAR" --hangar "$ROOT" pr refresh "$clone" >/dev/null 2>&1; rm -rf "$lock") \\',
    '        </dev/null >/dev/null 2>&1 &',
    '    fi',
    '  fi',
    '',
    '  # Nothing known, or known to be nothing. Both draw the bare label: the click opens this',
    "  # branch's pull requests, which is true either way, and a cold cache with nothing on the",
    '  # bar would leave nothing to click.',
    '  if [ -z "$c_branch" ] || [ "$c_id" = "0" ]; then',
    "    printf ' PR '",
    '    exit 0',
    '  fi',
    '',
    '  case "$c_state" in',
    `  merged) printf ' ${PR_GLYPHS.merged}#%s ' "$c_id" ;;`,
    `  declined) printf ' ${PR_GLYPHS.declined}#%s ' "$c_id" ;;`,
    `  superseded) printf ' ${PR_GLYPHS.superseded}#%s ' "$c_id" ;;`,
    '  *)',
    '    mark=""',
    `    [ "$c_draft" = "1" ] && mark=${sq(PR_GLYPHS.draft)}`,
    '    out=" $mark#$c_id"',
    '    # Colour, which the FOOTER may never use -- the two lines of this bar sit on different',
    "    # backgrounds. Down there it is the clone's hue with ink on it, where a red mark on the",
    '    # red clone would be invisible; up here it is the one neutral the whole fleet shares, so',
    "    # `palette.ts` can prove a floor against it. tmux expands `#[...]` out of a job's output",
    '    # -- measured, not assumed -- which is what makes this reachable from a shell script.',
    '    case "$c_ci" in',
    `    pass) out="$out #[fg=${CI_COLOURS.pass}]${PR_GLYPHS.ciPass}#[default]" ;;`,
    `    fail) out="$out #[fg=${CI_COLOURS.fail}]${PR_GLYPHS.ciFail}#[default]" ;;`,
    `    running) out="$out #[fg=${CI_COLOURS.running}]${PR_GLYPHS.ciRunning}#[default]" ;;`,
    '    esac',
    '    case "$c_review" in',
    '    approved)',
    '      if [ "$c_reviewers" -gt 0 ]; then',
    `        out="$out ${PR_GLYPHS.approved}$c_approvals/$c_reviewers"`,
    '      else',
    `        out="$out ${PR_GLYPHS.approved}"`,
    '      fi',
    '      ;;',
    `    changes) out="$out ${PR_GLYPHS.changes}" ;;`,
    `    pending) out="$out ${PR_GLYPHS.pending}" ;;`,
    `    *) out="$out ${PR_GLYPHS.noReview}" ;;`,
    '    esac',
    `    printf '%s ' "$out"`,
    '    ;;',
    '  esac',
    '  ;;',
    'esac',
  ].join('\n')}\n`,
});

/** Single-quote for `sh`. A hangar root with a quote in it is not a case, but a silent one. */
const sq = singleQuoted;
