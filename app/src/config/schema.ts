import { posix } from 'node:path';

import { z } from 'zod';
import { PALETTE_ONLY } from '../keys.ts';
import { TOKENS, unknownTokens } from '../template.ts';

import {
  DEFAULT_EDITOR_KIND,
  EDITOR_KINDS,
  JETBRAINS_PRODUCT_NAMES,
  KINDS_USING_ROOT_PATHS,
} from '../editor/kinds.ts';

/**
 * The `hangar.config.yaml` schema, and the single authority on it.
 *
 * `hangar.schema.json` is GENERATED from this file (`hangar config schema`), so editors get
 * completion and validation from the same rules the loader enforces. Two hand-maintained
 * definitions of one shape would drift; one generated from the other cannot.
 *
 * Every object is STRICT. An unknown key is an error, not something to ignore, because the
 * failure mode of a silently dropped key is a setting that appears configured and is not --
 * `orgin_url` would leave the hangar cloning nothing and say why nowhere. This is a
 * deliberate departure from `colour-assignments.ts`, whose lenient parsing is right *there*
 * only because a safe fallback exists (the index formula). Here there is none: a typo'd
 * origin clones the wrong repo, a wrong offset silently shares a port with another hangar,
 * and a mistyped envKey writes a dotenv the app ignores.
 */

/** A path inside a clone or the hangar: relative, and not allowed to escape upward. */
const containedPath = (what: string) =>
  z
    .string()
    .min(1)
    .refine((p) => !p.startsWith('/'), { error: `${what} must be relative, not absolute` })
    .refine((p) => !p.split('/').includes('..'), { error: `${what} must not contain ".."` });

/**
 * The hangar id. Tighter than it looks, and every constraint is load-bearing.
 *
 * It becomes a path segment (`~/.claude/hangar/<id>`), a filename fragment
 * (`hangar-<id>-01-cyan.json`) and a SHELL FUNCTION NAME (`<id>_clone_rgb`) -- so no dashes,
 * because `-` is the separator inside the generated names, and a leading digit is not a legal
 * identifier. It is required and never derived from the directory basename: `~/work/dvb_gn`
 * and `~/code/dvb_gn` would collide, and the collision lands in shared mutable state where
 * the symptom is "the other hangar's clones changed colour".
 */
const hangarId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,23}$/, 'must be 2-24 chars, lowercase, start with a letter, [a-z0-9_]');

export const clonesSchema = z.strictObject({
  /** Directory prefix. Must not end in a digit, or the generated index regex is ambiguous. */
  prefix: z
    .string()
    .min(1)
    .regex(/[^0-9]$/, 'must not end in a digit')
    .default('clone_'),
  /**
   * Zero-padding width for the index. The generated discovery regex is `\d{pad,}` -- open at
   * the top on purpose: the old `clone_0[0-9]` globs stopped matching at clone_10.
   */
  pad: z.int().min(1).max(6).default(2),
});

const forgeSchema = z.strictObject({
  /** Selects a built-in adapter. `none` means no PR lookup and no web links. */
  kind: z.enum(['bitbucketCloud', 'none']).optional(),
  /** What `add-clone` clones from. The one field with no sensible default. */
  originUrl: z.string().min(1),
  /** Web base for repo/PR links. Derived from `originUrl` by the adapter when absent. */
  webBaseUrl: z.url().optional(),
  /**
   * The branch the repo treats as its default. REQUIRED IN EFFECT, optional in the schema.
   *
   * Nobody has to write it: the first command that needs it detects it (a clone's
   * `origin/HEAD`, then `git remote set-head --auto`, then `git ls-remote --symref` on
   * `originUrl`) and records it here, after which no command asks git again. It is optional
   * HERE because a hard requirement would make `config validate` and `doctor` fail on the
   * very file they exist to diagnose, before the autofill could run -- and because detection
   * needs a clone or a network, neither of which a schema can promise.
   *
   * Undetectable means ABORT, never `master`. Guessing a branch name for an unknown repo is
   * confidently wrong, and it contradicts sync's own rule that a destination missing from
   * origin aborts -- a rebase onto the wrong base is the expensive thing to undo.
   */
  defaultBranch: z.string().min(1).optional(),
  tokenEnvKey: z.string().min(1).optional(),
  /**
   * How many seconds the clone bar may go on showing a pull request's last known state.
   *
   * The bar never blocks on the network: it draws what is on disk and, past this age, spawns one
   * detached refresh whose answer lands at the next redraw. So this is a ceiling on how WRONG the
   * bar may be, not a poll interval -- a hangar nobody is looking at makes no requests at all,
   * because a refresh starts only when a pane is drawn or somebody runs `hangar list`.
   *
   * The default of 90 is set by the fastest-moving field. The id and the branch never go stale;
   * a build does, and a red mark that stays red for five minutes after the rerun went green is
   * the version of this nobody trusts again.
   *
   * The floor is 10 rather than 0 for the same reason: two API calls per clone per redraw is a
   * rate limit somebody discovers by being throttled. Turning it OFF is `kind: 'none'`, which
   * disables the lookup rather than making it constant.
   */
  prCacheTtlSeconds: z.int().min(10).optional(),
  /**
   * How many seconds may pass between two fetches of the base the clone bar compares a branch
   * against -- the default branch, and a stacked branch's stored PR target.
   *
   * Like `prCacheTtlSeconds`, a ceiling on how stale the footer's `↓N master` may be rather than
   * a poll: the fetch is spawned detached from a redraw, so a hangar nobody looks at fetches
   * nothing. The default is 120. The floor is 30 because each one is an SSH round trip per clone.
   */
  baseFetchTtlSeconds: z.int().min(30).optional(),
  /**
   * What to hand a headless Claude Code run in a clone when a pull-request description is
   * missing or out of date. A slash command of the repo's own is the normal value.
   *
   * **Optional with no default, and that is the whole point.** A reviewer-facing description is
   * not something this CLI can write, so `pr create` delegates -- but WHICH prompt writes one is
   * a property of the repo being managed, not of Hangar. Defaulting it to any particular slash
   * command would put one repository's skill name in a published tool, and every other hangar
   * would silently spawn a run that has nothing to do.
   *
   * So absent means the delegation is OFF: a description that is missing or older than the
   * branch's last commit is then a refusal naming the path it looked for, which is a fine place
   * for a hangar whose agent writes descriptions some other way to stop.
   */
  prDescriptionPrompt: z.string().min(1).optional(),
  /**
   * The Bitbucket account UUIDs (`{...}`, braces included) that the pull-request update command's
   * `--add-reviewers` adds as reviewers; they are listed at
   * `https://api.bitbucket.org/2.0/workspaces/<workspace>/members`. Empty means the flag refuses
   * and names this key.
   */
  readyReviewers: z
    .array(
      z.string().regex(/^\{[0-9a-fA-F-]+\}$/, 'must be a Bitbucket UUID like {…}, braces included'),
    )
    .default([]),
});

const envKey = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be a legal environment variable name');

/**
 * The CI server `hangar ci` reads build logs from. Optional with NO default, on the
 * `prDescriptionPrompt` precedent: where a repo's CI runs is a property of that repo, and a
 * default would put one organisation's build server into every hangar. Absent means `hangar ci`
 * refuses and names this key, and no clone's identity file mentions CI at all.
 *
 * The credentials are NAMED here, never held: both are read from the environment and then from
 * the shared secrets file, exactly as `forge.tokenEnvKey` is.
 */
const ciSchema = z.strictObject({
  /** The one kind there is. An enum so a second CI system is a new kind, not a rename. */
  kind: z.enum(['jenkins']),
  /**
   * The server's root, e.g. `https://ci.example.com`. Credentials are only ever sent to a URL
   * under it, so a build status linking anywhere else is shown and never fetched.
   */
  baseUrl: z.url(),
  /** The variable holding the CI user name. */
  userEnvKey: envKey,
  /** The variable holding that user's API token. */
  tokenEnvKey: envKey,
});

const trackerSchema = z.strictObject({
  kind: z.enum(['jira', 'none']).default('none'),
  baseUrl: z.url().optional(),
  issueUrlTemplate: z.string().min(1).default('{baseUrl}/browse/{key}'),
  /**
   * Issue-key prefixes, e.g. `["DN"]`. Absent means any key-shaped token, minus a denylist.
   * Present turns the open pattern into a whitelist, which is the better fix.
   */
  keyPrefixes: z.array(z.string().regex(/^[A-Z][A-Z0-9]+$/)).optional(),
  /**
   * The git config variable that binds a branch to its ticket, read as
   * `git config branch.<branch>.<this>`: a key, or `none` for work that belongs to no ticket. It
   * outranks the branch name everywhere a ticket is inferred, which is what a branch whose name
   * carries no key needs.
   *
   * **Optional with no default, for `forge.prDescriptionPrompt`'s reason.** The convention and
   * its variable name are the managed repo's, which sets the binding without knowing any hangar
   * reads it; a default would put one repository's name into every other hangar. Absent means no
   * binding is read.
   */
  branchConfigKey: z
    .string()
    .regex(
      /^[A-Za-z][A-Za-z0-9-]*$/,
      'must be a git config variable name: a letter, then letters, digits or -',
    )
    .optional(),
  /** The Jira status the pull-request update command's `--move-ticket` moves a ticket to. */
  reviewStatus: z.string().min(1).default('In Review'),
  cache: z
    .strictObject({
      ttlMinutes: z.int().min(0).default(60),
      bypassEnvKey: z.string().min(1).default('HANGAR_TRACKER_NO_CACHE'),
    })
    .default({ ttlMinutes: 60, bypassEnvKey: 'HANGAR_TRACKER_NO_CACHE' }),
  /** Repo-relative. The command the PreToolUse hook recognises as a fetch. */
  syncScript: containedPath('tracker.syncScript').optional(),
  /**
   * Repo-relative. The repo's own authority on cache filenames -- Hangar ASKS it and never
   * reimplements it, because an untracked copy drifts the first time a branch changes a
   * relation slug.
   */
  namerScript: containedPath('tracker.namerScript').optional(),
  /**
   * The first prompt `hangar jira-plan <KEY>` starts Claude Code with in a free clone, `{key}`
   * standing for the ticket. A slash command of the repo's own is the normal value.
   *
   * **Optional with no default, for `forge.prDescriptionPrompt`'s reason.** Which skill plans a
   * ticket is a property of the repo being managed, not of Hangar, and a default would put one
   * repository's skill name into every other hangar. Absent means `jira-plan` refuses and says
   * this key is what it needs.
   */
  planPrompt: z
    .string()
    .min(1)
    .refine((value) => value.includes('{key}'), {
      error: 'must contain {key}, where the ticket key goes',
    })
    .optional(),
});

/**
 * Whether `nodeVersionFile`, resolved against the step's `dir`, lands outside the clone.
 *
 * Judged against `dir` alone. When `dir` is absent the step runs in `repo.appDir`, which this
 * schema cannot see from inside one step, so the check is made as if from the clone root: it
 * may refuse a climb that `appDir` would have absorbed, and never accepts one that escapes.
 */
export const nodeVersionFileEscapes = (
  dir: string | undefined,
  file: string | undefined,
): boolean => {
  if (file === undefined) return false;
  const resolved = posix.normalize(posix.join(dir ?? '.', file));
  return resolved === '..' || resolved.startsWith('../');
};

/**
 * One install step. Generic on purpose: any package manager, Node or not.
 *
 * Give either a known `manager` (whose canonical install command is built in) or an explicit
 * `command`. Exactly one -- a step that names both would have two answers to "what runs".
 */
const installStepSchema = z
  .strictObject({
    /** Clone-relative directory to run in. Defaults to `repo.appDir`. */
    dir: containedPath('repo.install[].dir').optional(),
    manager: z
      .enum([
        'npm',
        'pnpm',
        'yarn',
        'bun',
        'deno',
        'maven',
        'gradle',
        'bundler',
        'pip',
        'poetry',
        'uv',
        'cargo',
        'go',
        'composer',
      ])
      .optional(),
    /** Overrides `manager`'s canonical command. argv form, never a shell string. */
    command: z.array(z.string().min(1)).min(1).optional(),
    /**
     * When present, the step runs under the Node version this file names.
     *
     * Relative to the step's `dir`, and the one path here allowed to climb out of it: a package
     * nested beside the app (`dir: tools`, `nodeVersionFile: ../web/.nvmrc`) shares the app's
     * pin rather than keeping a second copy of it. It may never climb out of the CLONE -- see
     * `nodeVersionFileEscapes`.
     */
    nodeVersionFile: z
      .string()
      .min(1)
      .refine((p) => !p.startsWith('/'), {
        error: 'repo.install[].nodeVersionFile must be relative, not absolute',
      })
      .optional(),
    /** A failure is reported and the run continues. */
    optional: z.boolean().default(false),
    /**
     * REQUIRED, for the same reason `repo.symlinks[].why` is.
     *
     * An install step is the one thing Hangar runs inside a clone that can delete work --
     * `npm ci` removes `node_modules` outright -- and a bare `manager: npm` says nothing about
     * why a clone needs it. This string is what `add-clone`, `hangar install` and `doctor`
     * print beside the step, and it is the only place a reader learns whether a step is
     * load-bearing or a leftover.
     */
    why: z.string().min(1),
  })
  .refine((s) => (s.manager === undefined) !== (s.command === undefined), {
    error: 'give exactly one of `manager` or `command`',
  })
  .refine((s) => !nodeVersionFileEscapes(s.dir, s.nodeVersionFile), {
    error: 'repo.install[].nodeVersionFile must not climb out of the clone (resolved from `dir`)',
    path: ['nodeVersionFile'],
  });

/** The canonical install command per known manager. `command` overrides these. */
export const MANAGER_COMMANDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  npm: ['npm', 'ci'],
  pnpm: ['pnpm', 'install', '--frozen-lockfile'],
  yarn: ['yarn', 'install', '--immutable'],
  bun: ['bun', 'install', '--frozen-lockfile'],
  deno: ['deno', 'install', '--frozen'],
  maven: ['mvn', '-q', '-B', 'dependency:go-offline'],
  gradle: ['gradle', '--quiet', 'dependencies'],
  bundler: ['bundle', 'install'],
  pip: ['pip', 'install', '-r', 'requirements.txt'],
  poetry: ['poetry', 'install'],
  uv: ['uv', 'sync', '--frozen'],
  cargo: ['cargo', 'fetch', '--locked'],
  go: ['go', 'mod', 'download'],
  composer: ['composer', 'install'],
});

/**
 * The clone-relative path whose existence means a manager's install has actually run.
 *
 * Deliberately PARTIAL, and the gaps are the honest part. Only some managers leave their
 * result inside the checkout: the four JavaScript ones write `node_modules`, `uv` writes
 * `.venv`, `composer` writes `vendor`. Maven puts it in `~/.m2`, Go in the module cache,
 * cargo in `~/.cargo`, pip and poetry wherever the active environment is -- all outside the
 * clone, and all of them shared between clones, so no per-clone path could answer for them.
 *
 * A manager with no marker makes `doctor` report **cannot verify** rather than a red row. A
 * red row nobody can clear is a row nobody reads, and inventing a marker for maven would make
 * `doctor` red on a correctly installed clone forever. It lives here so the fourteen managers
 * and their markers cannot drift into two files.
 *
 * npm and pnpm name a file their own install writes INSIDE `node_modules`, not the directory:
 * after a repo switches between the two, every clone still has a `node_modules` -- the OTHER
 * manager's -- and a bare directory marker reported that as installed. yarn stays coarse
 * because classic and berry leave different files.
 */
export const INSTALL_MARKERS: Readonly<Record<string, string>> = Object.freeze({
  npm: 'node_modules/.package-lock.json',
  pnpm: 'node_modules/.modules.yaml',
  yarn: 'node_modules',
  bun: 'node_modules',
  uv: '.venv',
  composer: 'vendor',
});

/**
 * The lockfile each manager commits, in the order `detectManager` asks for them.
 *
 * Two readers: `setup` derives a manager from whichever is present, and `install` refuses a
 * step whose manager's lockfile is absent while ANOTHER manager's is there -- a branch cut
 * before the repo switched managers, which the declared command would fail on with nothing
 * but the manager's own error. Managers that commit no lockfile have no entry.
 */
export const MANAGER_LOCKFILES: Readonly<Record<string, string>> = Object.freeze({
  pnpm: 'pnpm-lock.yaml',
  npm: 'package-lock.json',
  yarn: 'yarn.lock',
  bun: 'bun.lockb',
  poetry: 'poetry.lock',
  uv: 'uv.lock',
  bundler: 'Gemfile.lock',
  cargo: 'Cargo.lock',
  go: 'go.sum',
  composer: 'composer.lock',
});

/**
 * A file inside the clone that ANOTHER manager's install leaves behind, and which a correct
 * install by this one does not remove.
 *
 * Measured, not assumed: pnpm installing over an npm-built `node_modules` keeps npm's
 * `.package-lock.json` and every flat package directory npm wrote beside its own symlinks.
 * That mixed tree resolves imports a clean pnpm install would refuse (phantom dependencies),
 * so it passes locally and fails in a fresh clone. The marker alone cannot see it -- pnpm's own
 * is present too.
 */
export const FOREIGN_MARKERS: Readonly<Record<string, string>> = Object.freeze({
  pnpm: 'node_modules/.package-lock.json',
});

const symlinkSchema = z.strictObject({
  path: containedPath('repo.symlinks[].path'),
  /** Templated. `{secretsFile}` is the usual target. */
  target: z.string().min(1),
  skipIfDirMissing: z.boolean().default(true),
  /**
   * REQUIRED, and not pedantry: every symlink here exists for a reason nobody can
   * reconstruct from the filesystem, and this string is what `add-clone` and `doctor` print.
   */
  why: z.string().min(1),
});

const repoSchema = z.strictObject({
  /** Where the app package lives. `""` means the repo root. */
  appDir: z.union([z.literal(''), containedPath('repo.appDir')]).default(''),
  /** Fallback union for direnv discovery; `git ls-files -- *.envrc` is tried first. */
  envrcDirs: z.array(z.string().min(1)).default(['.']),
  cloneEnv: z
    .strictObject({
      file: z.string().min(1).default('.env.local'),
      /** Omit to write no root-path line at all. */
      rootPathEnvKey: z.string().min(1).optional(),
      /**
       * Per-clone values beyond the ports, as templated `KEY: value` pairs.
       *
       * Ports are not the only thing a clone needs to itself. A repo whose clones each want
       * their own database or container set expresses that here --
       * `PGDATABASE: myrepo_{index2}`, `COMPOSE_PROJECT_NAME: myrepo_{index2}` -- and every
       * clone gets its own, derived from the index like everything else, with no bookkeeping.
       *
       * It goes through the same builder the ports do, so `doctor` byte-compares it and `--fix`
       * repairs it without a new check. A value landing in a LIVE dotenv means a running server
       * and a new shell disagree until the server restarts, which is the same caveat the ports
       * have always had.
       */
      vars: z
        .record(
          z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be an UPPER_SNAKE env var name'),
          z.string().min(1),
        )
        .default({}),
    })
    .default({ file: '.env.local', vars: {} }),
  symlinks: z.array(symlinkSchema).default([]),
  install: z.array(installStepSchema).default([]),
  /**
   * The repo's own port resolver, run INSIDE a clone so direnv has loaded its dotenv, and
   * compared against this config. Turns the by-convention agreement between Hangar and a
   * repo's own port table into a checked one.
   */
  portCheckCommand: z.array(z.string().min(1)).min(1).optional(),
});

const healthCheckSchema = z.strictObject({
  kind: z.literal('httpCurl'),
  timeoutSeconds: z.int().min(1).max(60).default(3),
  path: z.string().default(''),
});

/**
 * How to START the server that listens on a port role, for `hangar servers start`.
 *
 * A shell line rather than an argv list, because that is what `terminal.tabs[].command` already
 * is and what tmux is handed: the window runs the developer's own shell and the line is typed
 * into it, so direnv has loaded and `npm run …` resolves the way it does by hand.
 *
 * Hangar never learns what a dev server IS. It runs this line in this directory, and whether that
 * line goes through a repo's own pid-file wrapper -- which is what makes the server stoppable by
 * name afterwards -- is the repo's business and not something to encode here.
 */
const portStartSchema = z.strictObject({
  /** A shell line, run in the clone's own tmux window. */
  command: z.string().min(1),
  /** Where to run it, relative to the clone root. Empty means the clone root itself. */
  dir: z.string().default(''),
  /**
   * Other spellings that start this server, which `bin/hangar-server-guard` refuses in a clone
   * agent's shell beside `command` itself -- `ng serve`, a script's sub-scripts. Words, matched at
   * the start of each part of a command line; a `*` matches within one word (`start:*`).
   * `<pm> run X` and `<pm> X` are the same spelling.
   */
  alsoMatches: z.array(z.string().min(1)).default([]),
});

/**
 * Where `hangar bookmarks sync` lists a role's URL: one folder on the browser's Bookmarks bar,
 * one link per clone named `clone <index> - <label>`. A role without it is not bookmarked.
 */
const portBookmarkSchema = z.strictObject({
  /** The folder's name on the Bookmarks bar. */
  folder: z.string().min(1),
  /** The word after the clone: `clone 2 - <label>`. */
  label: z.string().min(1),
});

const portRoleSchema = z.strictObject({
  id: z.string().regex(/^[a-z][A-Za-z0-9]*$/, 'must be a lowerCamelCase identifier'),
  envKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be an UPPER_SNAKE env var name'),
  base: z.int().min(1024).max(65535),
  label: z.string().min(1),
  /** `null` for a role with no URL. */
  url: z.string().min(1).nullable().default('http://localhost:{port}'),
  healthCheck: healthCheckSchema.optional(),
  start: portStartSchema.optional(),
  bookmark: portBookmarkSchema.optional(),
});

/**
 * How many clones a single port layout is proved collision-free for. Two roles closer than this
 * many steps apart are rejected by the schema; a fleet that ever outgrows it is still covered by
 * `doctor`'s check over the clones that exist.
 */
export const PORT_CAPACITY = 100;

const portsSchema = z.strictObject({
  /** Spacing between clones. Must match across hangars for the offset guarantee to hold. */
  step: z.int().min(1).max(10000).default(100),
  /**
   * This hangar's residue class, `0 <= offset < step` -- or, at `step: 1`, how far above its base
   * clone 1 sits.
   *
   * Two hangars with the same step and different offsets produce ports in different classes
   * mod step, so their clones can never collide for ANY clone counts -- unlike a reserved
   * block, which fails silently once a hangar outgrows it. At `step: 1` there is one class and
   * no such guarantee, and `offset: 1` puts clone N on `base + N`, leaving the base itself -- a
   * repo's own default port -- to no clone at all. Changing either value moves a running dev
   * server out from under a live session, which is what `hangar ports pin` is for.
   */
  offset: z.int().min(0).default(0),
  /**
   * How many of the first clones' port sets are SLOTS any clone can borrow with `hangar ports
   * take` -- the ports something outside the hangar allows by name, such as an identity
   * provider's redirect hosts. Slot k is clone k's formula ports. Absent means no slots, and no
   * default: the number is whatever that outside allow-list holds, which no schema can know.
   */
  slots: z.int().min(1).optional(),
  /** Ordered; the order is the display order. Empty means this hangar assigns no ports. */
  roles: z.array(portRoleSchema),
});

export const terminalSchema = z.strictObject({
  /**
   * Which emulator hosts a clone's window. `auto` detects it from the environment, then from what
   * is running.
   *
   * Set it explicitly when detection has no correct answer available -- a machine with both
   * iTerm2 and Terminal.app installed, or both Konsole and GNOME Terminal. The emulator is asked
   * for two things: open one tab or window running one command, and bring one it opened to the
   * front. Everything inside that window is tmux.
   *
   * `none` means Hangar opens no window: it still builds the clone's tmux session, with its
   * roles and its hue, and prints the `tmux attach` line. So a hangar driven from a terminal
   * nobody wrote a driver for keeps its sessions, its colours and its `SYNC PAUSE`.
   */
  kind: z
    .enum(['auto', 'iterm2', 'apple-terminal', 'konsole', 'gnome-terminal', 'none'])
    .default('auto'),
  /**
   * Where a clone's window goes: a `tab` beside the terminal the command was run from (the
   * emulator's current window where that cannot be told), or a `window` of its own. `--tab` and
   * `--window` override it for one run.
   *
   * A tab by default because every emulator here can open one from a command or a script, so it
   * is a real default rather than a nicety on one platform -- and because a clone per tab is how
   * a developer with four of them keeps one window. Terminal.app is the one place it costs
   * something: its `tab` element is read-only in AppleScript, so a tab needs Accessibility
   * permission and a refusal falls back to a window with a note saying what to allow.
   */
  placement: z.enum(['tab', 'window']).default('tab'),
  /**
   * What the generated shell hook paints when a shell moves into a clone.
   *
   * Three independent layers, because the emulators support wildly different amounts and the
   * bottom one always works:
   *
   * - `chrome` -- the window colour. Inside tmux, which is where every window `hangar open`
   *   creates lives, these are tmux window options at full hue on the window-status entry and
   *   both pane borders. In a shell outside tmux it is iTerm2's tab colour or everyone else's
   *   background tint; Terminal.app understands neither sequence, so a plain shell there gets
   *   the two layers below and a Hangar window there gets its chrome from the tmux inside it.
   * - `title` -- the window/tab title, which every terminal since the 1980s supports.
   * - `env` -- `HANGAR_CLONE*` variables, which need no terminal support at all and are the
   *   floor under everything else: a prompt, a starship config or a hand-written tmux status
   *   line can colour itself from `HANGAR_CLONE_SGR` with no co-operation from anything.
   */
  colour: z
    .strictObject({
      chrome: z.boolean().default(true),
      title: z.boolean().default(true),
      env: z.boolean().default(true),
      /**
       * How much of the hue reaches a background tint, 0-1.
       *
       * A saturated hue behind text is unreadable, so the background gets a dark fraction of it
       * -- enough to tell four windows apart at a glance, not enough to fight the theme. iTerm2
       * and tmux are unaffected: they colour a tab and a window-status entry, where the full hue
       * is exactly right.
       */
      tint: z.number().min(0).max(1).default(0.16),
    })
    .prefault({}),
  /**
   * One tmux window per entry, in this order, in each clone's session -- each named for the clone
   * and the role.
   *
   * The key is `tabs` because that is what they are on screen: tmux's window list IS the tab bar,
   * and a key named after the implementation would need a sentence of explanation on every read.
   */
  tabs: z
    .array(
      z.strictObject({
        role: z.string().min(1),
        dir: containedPath('terminal.tabs[].dir').default('.'),
        /** Omit for a plain shell. */
        command: z.string().min(1).optional(),
      }),
    )
    .default([{ role: 'claude', dir: '.', command: 'claude' }]),
});

export const editorSchema = z.strictObject({
  /**
   * Which editors `hangar open` opens a clone in, and which ones `<kind> sync` keeps in step.
   *
   * A LIST, not one choice: a developer may well keep a clone open in VS Code and in a JetBrains
   * IDE at once, and the two do not conflict -- their project files are different files. An
   * empty list is legal and means Hangar opens no editor at all.
   *
   * VS Code is the default, and it is also the only kind that is exercised: it is the editor
   * this fleet is set up for and the one whose per-clone workspace files `doctor` already
   * maintains. `DEFAULT_EDITOR_KIND` is the single place that says so, and this default is the
   * only route to it: `editor/index.ts` falls back by parsing an empty object through this
   * schema, so a config that omits the key and a config too broken to parse cannot end up
   * disagreeing about which editor comes up.
   */
  kinds: z.array(z.enum(EDITOR_KINDS)).default([DEFAULT_EDITOR_KIND]),
  jetbrains: z
    .strictObject({
      product: z.enum(JETBRAINS_PRODUCT_NAMES).default('idea'),
      /**
       * An explicit launcher path, for a Toolbox install that generated no shell scripts.
       * Empty means "find `<product>` on PATH", with a macOS `open -a` fallback.
       */
      launcher: z.string().default(''),
    })
    .prefault({}),
  vim: z
    .strictObject({
      /**
       * Which vim. Empty prefers a GUI one (`mvim`, `gvim`) and falls back to `nvim`/`vim` in a
       * terminal tab -- a GUI window is the better answer whenever there is one.
       */
      command: z.string().default(''),
    })
    .prefault({}),
  eclipse: z
    .strictObject({
      /** Eclipse ships no launcher script, so this is usually the one inside the app bundle. */
      launcher: z.string().default(''),
    })
    .prefault({}),
  workspaceFileName: z.string().min(1).default('{id}_{index2}.code-workspace'),
  workspaceFolderLabel: z.string().min(1).default('{index}: {id}'),
  workspaceDirs: z.array(z.string().min(1)).min(1).default(['.']),
  /** Settings keys whose value is a clone-relative path needing per-clone rewriting. */
  rootPathKeys: z.record(z.string(), z.string()).default({}),
});

const secretVariableSchema = z.strictObject({
  /** The environment variable name, as it appears in the secrets file. */
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be a legal environment variable name'),
  /**
   * REQUIRED, for the same reason `repo.symlinks[].why` is: nothing in the filesystem explains
   * what breaks without this variable, and this string is what `setup` writes into the scaffold
   * and `doctor` prints when it is unset.
   */
  why: z.string().min(1),
  /**
   * `false` means "this hangar cannot work without it" -- an unset one is a `doctor` warning.
   * `true` downgrades that to a dim row, for a credential only some of the fleet's work needs.
   *
   * The default is required, because a variable nobody had to declare is one nobody had to
   * justify, and the `why` above is the price of the row.
   */
  optional: z.boolean().default(false),
});

const secretsSchema = z.strictObject({
  /** Hangar-root-relative. Lives outside every clone so no clone can commit it. */
  file: containedPath('secrets.file').default('.env.shared'),
  mode: z
    .string()
    .regex(/^[0-7]{3,4}$/, 'must be an octal file mode like "600"')
    .default('600'),
  /**
   * What the REPO's own tooling needs out of that file -- the half no hangar can derive.
   *
   * `forge.tokenEnvKey` and the tracker credentials are Hangar's own, so `setup` already
   * scaffolds those. Everything else a checkout needs is invisible from here: this fleet's
   * Playwright suite reads `USER_READWRITE_PASSWORD`, and the tracked
   * `tests/playwright-regression-tests/.env` sets it EMPTY and is loaded after the shared
   * secrets -- which is why a symlink reloads them, and the symlink's `why` says so. But
   * nothing told a new hangar to put the variable in the file at all, so the symlink was
   * created, `doctor` was green, and Playwright logged in with an empty password: exactly the
   * failure the symlink exists to prevent, reproduced by omission.
   *
   * Named `variables` and not `vars` on purpose -- `repo.cloneEnv.vars` is a MAP of values to
   * write, and this is a LIST of names to check. Two keys spelled the same with different
   * shapes is how a config gets edited into the wrong one.
   */
  variables: z.array(secretVariableSchema).default([]),
});

const paletteSchema = z.strictObject({
  /**
   * REPLACES the built-in 20 rather than extending them. Order is load-bearing and append-only.
   * Names and hexes are unique: `colours change` finds a hue by name and a tmux window's tag
   * finds it by hex, so a duplicate makes either lookup pick one of two silently.
   */
  hues: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z0-9]*$/),
        hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      }),
    )
    .min(1)
    .refine((hues) => new Set(hues.map((hue) => hue.name)).size === hues.length, {
      error: 'two hues share a name',
    })
    .refine((hues) => new Set(hues.map((hue) => hue.hex.toLowerCase())).size === hues.length, {
      error: 'two hues share a hex',
    })
    .optional(),
  /**
   * Index rotation, so a second hangar's clones start on different hues.
   * Applied on READ, which is what preserves the append-only property of the hue list.
   */
  rotate: z.int().min(0).default(0),
});

/**
 * One row of `C-b C-n`'s picker: a dev server to toggle, or a command to run in its own window.
 *
 * Every name and every line is config, because they are the managed repo's scripts: the runner
 * knows how to run a line, never which lines a repo has.
 *
 * - `role` names a port role whose `start` is the server. The row toggles it -- `hangar servers
 *   start` when it is not running, `C-c` and the window closed when it is -- so the port, the pid
 *   file and `servers list` keep agreeing about what runs.
 * - `command` is a shell line run in `dir` (relative to the clone root) in a window of its own.
 *   `window: reuse` keeps one window and runs one at a time; `new` opens another each time, and
 *   still refuses while the previous one is running. `closeOnSuccess` closes the window when the
 *   line exits 0, and leaves it open on a failure to be read.
 * - `pick` asks for files first, matched by `glob` under `dir`, and adds `arg` once per file
 *   picked with `{file}` filled in. Picking the first row, `(all)`, adds nothing.
 */
const runnerEntrySchema = z.union([
  z.strictObject({
    name: z.string().min(1),
    role: z.string().min(1),
  }),
  z.strictObject({
    name: z.string().min(1),
    command: z.string().min(1),
    dir: z.string().default(''),
    window: z.enum(['new', 'reuse']).default('reuse'),
    closeOnSuccess: z.boolean().default(false),
    pick: z
      .strictObject({
        glob: z.string().min(1),
        arg: z.string().includes('{file}').default('{file}'),
      })
      .optional(),
  }),
]);

/**
 * One `keys.palette` entry: a prompt for Claude Code that `C-b P` and VS Code's Cmd+Shift+P offer.
 *
 * `session` pastes the prompt into the clone's running Claude Code and presses Enter; `background`
 * runs it as a headless `claude -p` in the clone that ends by itself, with the entry's
 * `allowedTools` (default `DEFAULT_BACKGROUND_TOOLS`) granted unasked. The tokens say what the
 * entry needs from VS Code: `{ref}` the selected lines as `@<abs>#<a>-<b>`, `{file}` the selected
 * files as `@<abs>` each. A session prompt takes neither -- its Claude Code has the IDE itself.
 *
 * Two more kinds run no prompt, and exist so the palette can name a repo's own servers and scripts
 * without the CLI knowing them: `server` starts or stops one port role's server in its tmux window
 * (`hangar servers start|stop --role`, never a toggle), and `runner` runs one `runner` row as
 * `C-b C-n` would with `(all)` picked.
 */
const paletteName = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'a palette name is kebab-case, e.g. sync-branch')
  .superRefine((name, ctx) => {
    if (PALETTE_ONLY.some((c) => c.name === name)) {
      ctx.addIssue({ code: 'custom', message: `"${name}" is a built-in palette command` });
    }
  });

const serverPaletteEntrySchema = z.strictObject({
  name: paletteName,
  does: z.string().min(1).optional(),
  run: z.literal('server'),
  /** A port role id that declares `start`. */
  role: z.string().min(1),
  action: z.enum(['start', 'stop']),
});

const runnerPaletteEntrySchema = z.strictObject({
  name: paletteName,
  does: z.string().min(1).optional(),
  run: z.literal('runner'),
  /** A `runner` row's name. */
  row: z.string().min(1),
});

const promptPaletteEntrySchema = z
  .strictObject({
    name: paletteName,
    does: z.string().min(1).optional(),
    run: z.enum(['session', 'background']),
    prompt: z.string().min(1),
    allowedTools: z.array(z.string().min(1)).optional(),
    timeoutMinutes: z.number().int().positive().optional(),
    releaseGate: z.boolean().optional(),
    openReply: z.boolean().optional(),
  })
  .superRefine((entry, ctx) => {
    const tokens = ['{ref}', '{file}'].filter((t) => entry.prompt.includes(t));
    if (tokens.length > 1) {
      ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'use {ref} or {file}, not both' });
    }
    if (entry.run === 'session' && tokens.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['prompt'],
        message: `a session prompt takes no ${tokens.join(' or ')} -- only a background one does`,
      });
    }
    if (entry.run === 'session' && (entry.allowedTools ?? entry.timeoutMinutes) !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['run'],
        message: 'allowedTools and timeoutMinutes are for a background entry only',
      });
    }
    if (entry.run !== 'session' && entry.releaseGate !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['releaseGate'],
        message: 'releaseGate is for a session entry only: a background run has its own session',
      });
    }
    if (entry.run !== 'session' && entry.openReply !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['openReply'],
        message: 'openReply is for a session entry only: it watches the live session for its reply',
      });
    }
  });

const paletteEntrySchema = z.discriminatedUnion('run', [
  promptPaletteEntrySchema,
  serverPaletteEntrySchema,
  runnerPaletteEntrySchema,
]);

/**
 * The hangar keys' own settings.
 *
 * `selectionCommand` is what `C-b C-s` in VS Code hands the clone's Claude Code: a line with
 * `{ref}` where the selection's `@path#lines` goes. Optional with NO default, because the line
 * names a skill and a skill's name is one repo's business -- absent, the key says which key to set.
 */
const keysSchema = z.strictObject({
  selectionCommand: z.string().includes('{ref}').optional(),
  palette: z.array(paletteEntrySchema).default([]),
  /**
   * The order of the palette's rows, by slug: the listed ones first, in this order, and every
   * other row after them as it comes. A slug no row has is ignored, so a renamed row costs its
   * place and nothing else.
   */
  paletteOrder: z.array(z.string().min(1)).default([]),
});

/**
 * The repo's own skills that put the commit gate on when a clone's agent runs them, as bare
 * names (`combined-review`). The identity file turns the list into a rule; nothing else reads it.
 *
 * **A rule in the identity file, because the skill cannot carry it.** A repo's skills are
 * tracked in that repo and must not name hangar or its gate, which a plain checkout has neither
 * of. **Empty by default, for `forge.prDescriptionPrompt`'s reason**: a skill's name is one
 * repo's business, and an empty list adds no text to any identity file.
 */
const commitGateSchema = z.strictObject({
  lockingSkills: z
    .array(
      z
        .string()
        .regex(
          /^[A-Za-z0-9][A-Za-z0-9:_-]*$/,
          'must be a bare skill name, e.g. code-review or plugin:skill, with no leading /',
        ),
    )
    .default([]),
});

export const hangarConfigSchema = z
  .strictObject({
    /** Editor completion only; never read at runtime. */
    $schema: z.string().optional(),
    /** A free-text note. JSON/YAML have no comments the schema can carry. */
    _: z.string().optional(),

    id: hangarId,
    displayName: z.string().min(1).optional(),
    profile: z.string().min(1).default('generic'),

    clones: clonesSchema.prefault({}),
    forge: forgeSchema,
    tracker: trackerSchema.prefault({}),
    ci: ciSchema.optional(),
    repo: repoSchema.prefault({}),
    ports: portsSchema,
    terminal: terminalSchema.prefault({}),
    editor: editorSchema.prefault({}),
    secrets: secretsSchema.prefault({}),
    palette: paletteSchema.prefault({}),
    /** What `C-b C-n` offers. Empty means the key says there is nothing configured. */
    runner: z.array(runnerEntrySchema).default([]),
    keys: keysSchema.prefault({}),
    commitGate: commitGateSchema.prefault({}),
  })
  .superRefine((cfg, ctx) => {
    const { ports, tracker, editor } = cfg;

    const paletteNames = new Set<string>();
    cfg.keys.palette.forEach((entry, i) => {
      if (paletteNames.has(entry.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['keys', 'palette', i, 'name'],
          message: `duplicate palette name "${entry.name}"`,
        });
      }
      paletteNames.add(entry.name);
      if (entry.run === 'server') {
        const role = ports.roles.find((r) => r.id === entry.role);
        if (role?.start === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['keys', 'palette', i, 'role'],
            message:
              role === undefined
                ? `no port role "${entry.role}"`
                : `port role "${entry.role}" has no \`start\`, so there is nothing to ${entry.action}`,
          });
        }
      }
      if (entry.run === 'runner' && !cfg.runner.some((r) => r.name === entry.row)) {
        ctx.addIssue({
          code: 'custom',
          path: ['keys', 'palette', i, 'row'],
          message: `no runner row "${entry.row}"`,
        });
      }
    });

    // A runner row is found by its name, and a role row toggles a server only `start` can begin.
    const runnerNames = new Set<string>();
    cfg.runner.forEach((entry, i) => {
      if (runnerNames.has(entry.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['runner', i, 'name'],
          message: `duplicate runner name "${entry.name}"`,
        });
      }
      runnerNames.add(entry.name);
      if (!('role' in entry)) return;
      const role = ports.roles.find((r) => r.id === entry.role);
      if (role?.start === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['runner', i, 'role'],
          message:
            role === undefined
              ? `no port role "${entry.role}"`
              : `port role "${entry.role}" has no \`start\`, so there is nothing to toggle`,
        });
      }
    });

    /*
     * Every templated value, checked for tokens the renderer does not know.
     *
     * At LOAD time rather than at render time, and that is the point: most of these are written
     * into a live clone, so `PGDATABASE=myrepo_{indx2}` would otherwise reach a dotenv verbatim
     * and aim a running server at a database nobody meant. One list, so a new templated field is
     * one line here and cannot be forgotten.
     */
    const templated: (readonly [(string | number)[], string])[] = [
      [['tracker', 'issueUrlTemplate'], tracker.issueUrlTemplate],
      [['editor', 'workspaceFileName'], editor.workspaceFileName],
      [['editor', 'workspaceFolderLabel'], editor.workspaceFolderLabel],
      ...ports.roles.flatMap((role, i) =>
        role.url === null
          ? []
          : [[['ports', 'roles', i, 'url'], role.url] as readonly [(string | number)[], string]],
      ),
      ...cfg.repo.symlinks.map(
        (link, i) =>
          [['repo', 'symlinks', i, 'target'], link.target] as readonly [
            (string | number)[],
            string,
          ],
      ),
      ...Object.entries(cfg.repo.cloneEnv.vars).map(
        ([key, value]) =>
          [['repo', 'cloneEnv', 'vars', key], value] as readonly [(string | number)[], string],
      ),
    ];
    for (const [path, value] of templated) {
      const unknown = unknownTokens(value);
      if (unknown.length === 0) continue;
      ctx.addIssue({
        code: 'custom',
        path: [...path],
        message: `unknown template token(s) ${unknown.map((t) => `{${t}}`).join(', ')} — known: ${TOKENS.map((t) => `{${t}}`).join(' ')}`,
      });
    }

    // Two hangars can only be guaranteed apart if the offset is inside one step. At step 1 there
    // is one residue class and no such guarantee to keep, so the offset is simply how far above
    // its base clone 1 sits -- `offset: 1` is what leaves every base itself to no clone.
    if (ports.step > 1 && ports.offset >= ports.step) {
      ctx.addIssue({
        code: 'custom',
        path: ['ports', 'offset'],
        message: `must be less than ports.step (${String(ports.step)}); ${String(ports.offset)} would overlap the next clone`,
      });
    }

    const seenId = new Map<string, number>();
    const seenEnv = new Map<string, number>();
    ports.roles.forEach((role, i) => {
      const priorId = seenId.get(role.id);
      if (priorId !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['ports', 'roles', i, 'id'],
          message: `duplicate role id "${role.id}" (already used at roles[${String(priorId)}])`,
        });
      }
      seenId.set(role.id, i);

      const priorEnv = seenEnv.get(role.envKey);
      if (priorEnv !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['ports', 'roles', i, 'envKey'],
          message: `duplicate envKey "${role.envKey}" (already used at roles[${String(priorEnv)}])`,
        });
      }
      seenEnv.set(role.envKey, i);
    });

    /*
     * Two roles whose bases differ by k steps collide ACROSS clones: role A of clone N + k lands
     * on role B of clone N. Statically checkable, and silent at runtime -- a dev server answering
     * on another role's port is the kind of thing that verifies the wrong code.
     *
     * Rejected up to a fleet of PORT_CAPACITY clones rather than for every k, because at step 1
     * every pair of bases is some whole number of steps apart and "never collide" is not a
     * property any config could have. Past that ceiling -- and across two layouts while clones
     * are pinned -- `doctor` checks the clones that actually exist instead.
     */
    for (let i = 0; i < ports.roles.length; i += 1) {
      for (let j = i + 1; j < ports.roles.length; j += 1) {
        const a = ports.roles[i];
        const b = ports.roles[j];
        if (a === undefined || b === undefined) continue;
        const delta = Math.abs(a.base - b.base);
        if (delta % ports.step === 0 && delta / ports.step < PORT_CAPACITY) {
          ctx.addIssue({
            code: 'custom',
            path: ['ports', 'roles', j, 'base'],
            message: `${a.id} (${String(a.base)}) and ${b.id} (${String(b.base)}) are ${String(delta / ports.step)} step(s) of ${String(ports.step)} apart, so clone N + ${String(delta / ports.step)} would share a port with clone N (bases must be at least ${String(PORT_CAPACITY)} steps apart, or not a whole number of steps)`,
          });
        }
      }
    }

    if (tracker.kind !== 'none' && tracker.baseUrl === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracker', 'baseUrl'],
        message: `required when tracker.kind is "${tracker.kind}"`,
      });
    }

    // "No kind that CONSUMES these keys", not "no editor configured": `$PROJECT_DIR$` makes
    // JetBrains project files clone-portable, so `rootPathKeys` is exactly as inert in a
    // JetBrains-only hangar as in one with no editor -- and silently ignoring them is the same
    // bug either way.
    if (
      Object.keys(editor.rootPathKeys).length > 0 &&
      !editor.kinds.some((kind) => KINDS_USING_ROOT_PATHS.includes(kind))
    ) {
      const listed =
        editor.kinds.length === 0 ? 'no editor is configured' : editor.kinds.join(', ');
      ctx.addIssue({
        code: 'custom',
        path: ['editor', 'rootPathKeys'],
        message: `set, but nothing would ever read them (${listed}); only ${KINDS_USING_ROOT_PATHS.join(', ')} rewrites absolute paths`,
      });
    }
  });

export type HangarConfig = z.infer<typeof hangarConfigSchema>;
export type PortRole = HangarConfig['ports']['roles'][number];
export type InstallStep = HangarConfig['repo']['install'][number];

/** The argv an install step runs, resolving `manager` to its canonical command. */
export const installCommandFor = (step: InstallStep): readonly string[] => {
  if (step.command !== undefined) return step.command;
  const canonical = step.manager === undefined ? undefined : MANAGER_COMMANDS[step.manager];
  // The schema guarantees exactly one of the two is set, so this is unreachable.
  if (canonical === undefined) throw new Error(`install step has neither manager nor command`);
  return canonical;
};
export type SecretVariable = HangarConfig['secrets']['variables'][number];
export type CiConfig = NonNullable<HangarConfig['ci']>;
