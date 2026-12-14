# The config: two files, the no-config gate, and the one key that writes itself

`app/src/config/schema.ts`, `load.ts`, `derive.ts`, `default-branch.ts`, plus the `preAction`
gate in `cli.ts`.

## The config file is split in two, and one of them is not in git

`hangar.config.yaml` is **gitignored**. It names one machine's paths, ports and token variable
names, and it is written by `hangar setup` per machine, so tracking it would mean every hangar
sharing one machine's answers. What is committed is **`hangar.config.example.yaml`**: every key,
its default, and every alternative that the cross-field checks will not let stand beside it.

Three properties hold that pair together, and each is a decision:

- **The example is a faithful SUPERSET of the live file, and `hangar config validate` checks
  it.** `hangar config show` on each must differ only in the free-text `_` note **and in five
  site-identity keys** — `displayName`, `profile`, `forge.originUrl`, `forge.webBaseUrl` and
  `tracker.baseUrl`. It is the only committed record of how this hangar is configured, so a
  drifting example is a lost config.

  Those five are excluded by `SITE_LOCAL_PATHS` in `config/drift.ts`, and the exclusion is not a
  weakening but the condition for the check surviving publication. The example is public; the live
  values name one organisation's repository and issue tracker. Holding them equal would mean
  either committing a real origin and a real Jira host, or a check that is red in the very hangar
  that ships the example — the failure this file names three times over. Two of the five are
  free-text labels no code reads, three are addresses, and none of them changes behaviour.
  `forge.defaultBranch` is still compared, which is the point: it is the line the check was
  written for.

  The check exists because the pair drifted while nothing ran it — `forge.defaultBranch` read
  `main` in the example and `master` live, and the example is what a colleague copies to join a
  fleet, so the copy aimed `checkout`, `open -c` and `sync`'s no-forge fallback at a
  branch the repo does not have. `doctor` notices only after the first `add-clone`.

  `config/drift.ts` compares the two as PARSED configs rather than as file text, which is what
  makes it a real check instead of a formatting one: both sides have every default applied, so a
  key written out on one side and left to its default on the other is correctly reported as
  agreement. That is exactly why the invariant was phrased over `config show` and not over the
  files.

  **The `id` gate is the load-bearing part.** Comparing unconditionally would make the check red
  in every hangar except the one that shipped the example — the failure this skill names three
  times over. `exampleIsOwnRecord` compares the two ids, and the gate has a property worth
  keeping: a peer who copies the example inherits its `id`, so the check stays live through
  exactly the window where it is useful, and goes quiet by itself the moment they run `setup` and
  name their own hangar. No flag to remember, and nothing to turn off.
- **It is not a second marker.** `isHangarRoot` tests `CONFIG_FILENAME` exactly, so the example
  can sit in a hangar root without being mistaken for one — and `hangar --hangar <dir>` on a
  copy is how you validate it (nothing loads the example's own filename).
- **You cannot uncomment two alternatives.** The config's `superRefine` rejects two port roles
  whose bases are fewer than `PORT_CAPACITY` whole steps apart, `rootPathKeys` with no VS
  Code-family kind to read them, and a tracker with no `baseUrl`; the install step's own `.refine`
  rejects one naming both `manager` and `command`. So the example carries alternatives as
  COMMENTS beside one live choice.

**The rule for what a live config keeps:** a value that pins state already on disk or already
running stays written down even when it equals the default — `clones.prefix` and `clones.pad`
name directories that exist, `ports.step`/`ports.offset` place dev servers that are serving, and
a future change to a default must not move either. A value that only configures a feature this
hangar does not use goes — `editor.jetbrains` in a hangar listing only `vscode` configures
nothing.

## `hangar.schema.json` is generated, tracked, and stale without a sound

**`hangar config schema --check` fails instead of writing**, which makes it the thing to run after
touching `config/schema.ts`. Both YAML files open with
`# yaml-language-server: $schema=./hangar.schema.json`, so a stale committed schema silently
validates every editor against last week's shape — invisible until someone opens the file.
**Run it when `zod` moves, too.** The generator's other input is the library, so a `toJSONSchema`
change across a version leaves exactly the same stale schema with `config/schema.ts` untouched
and a rule read by the letter — "after touching `config/schema.ts`" — never firing.

It is the one generated hangar-root file that is tracked, because nothing but
`hangar config schema` writes it and its content is the same in every hangar.

## Absence is a gate; invalidity is a report

A `preAction` hook in `cli.ts` refuses **every** command when `hangar.config.yaml` is missing:
the marker file IS the hangar, and running without one means running on schema defaults while
looking like a configured run. Two exemptions, both load-bearing rather than convenient —
`setup`, which writes the file, and **`jira hook`, whose `PreToolUse` contract is fail-open**,
because a non-zero exit from a PreToolUse hook can block the tool call it exists to accelerate.
The two `SessionEnd` hooks (`tmp merge`, `scrub`) are deliberately NOT exempt: a missing
config there is worth surfacing, and a session ending is the safe moment to surface it.

**An existing file that will not parse is refused too, except by the three commands that exist to
report it.** `resolveForCommand` in `cli.ts` runs `loadHangar` — which throws on an invalid
config — for every command but `TOLERATES_INVALID_CONFIG`: `doctor`, `config show` and
`config validate`. Those three go through `loadHangarTolerant`, which falls back to the schema's
defaults and records it ONCE, as `Hangar.configFellBack` (with `configError` for the message to
print). Every reader below them — `currentHangarId`, `terminalColourSettings`, `terminal`,
`editorConfig` — takes the flag rather than catching on its own: four independent fallbacks were
indistinguishable from a wired reader whenever a config equalled the defaults, so nothing could
tell one from a swallowed error. `EditorSelection.fellBack` is that flag, and means exactly one
thing: the config would not parse.

## One gate sits below that one, in `bin/hangar`

The config gate can only refuse once the CLI has loaded, and there is a failure that happens
first: the CLI has real dependencies (`commander`, `zod`, `yaml`, `dotenv`, `picocolors`) while
`app/node_modules` is gitignored, and `node` itself reaches PATH only through direnv. So a fresh
clone of this repository runs `hangar` and gets Node's `ERR_MODULE_NOT_FOUND` with a stack trace —
which reads as a broken tool rather than as a missing step, and it is the very first thing a new
hangar hits, before `setup` has had any chance to check the machine.

`bin/hangar` therefore checks for `node` and for `app/node_modules` before it `exec`s anything,
and names which of the two is missing along with the command that fixes it. **It cannot live in
`app/`**: the condition it reports is the CLI being unable to load.

It repeats the config gate's exemption for the same reason and no other: **`jira hook` exits 0
silently even on an unbootstrapped hangar**, because a non-zero exit from a `PreToolUse` hook
blocks the tool call. Two gates, one exemption, one rationale — if a third gate is ever added
above these, it inherits the exemption too.

The same file resolves its own directory with `${0%/*}` and two shell builtins rather than
`dirname`. That is not style: with a degraded PATH `dirname` is not found, the command
substitution came back empty, the hangar root resolved to `/`, and the bootstrap advice printed a
path to somewhere nobody asked about — a wrong answer produced by the very check meant to explain
a degraded environment.

## `forge.prCacheTtlSeconds` — a ceiling on wrongness, not a poll interval

How long the clone bar may go on showing a pull request's last known state. Optional, 90 when
absent, floor 10, and there is deliberately **no zero**.

The name would suggest a polling loop and there is none. Nothing ever waits for the network to
draw a bar: `clone-tmux-status.sh` prints what is on disk and, past this age, spawns one detached
`hangar pr refresh` whose answer lands at the next redraw. So the value bounds how WRONG the bar
may be, and a hangar nobody is looking at makes no requests at all — a refresh starts only when a
pane is drawn or somebody runs `hangar list`, which waits for it for at most three seconds.

**The default is set by the fastest-moving field.** The number and the branch never go stale; a
build does, and a red mark that stays red for five minutes after the rerun went green is the
version of this nobody trusts again.

The floor exists because two API calls per clone per redraw is a rate limit discovered by being
throttled. Turning the lookup off is `forge.kind: 'none'`, which is a different statement from
asking constantly, and the schema is shaped so the two cannot be confused.

`dev/fixture-vscode.config.yaml` carries a non-default `45`, which is the only capture in which
this key is shown to be READ — a fixture agreeing with the default proves only that a default
exists. `terminal-and-sessions.md` has the refresh architecture, the lock and the negative cache.

## `forge.baseFetchTtlSeconds` — how stale the footer's `↓N master` may be

How many seconds may pass between two fetches of the base the clone footer counts a branch behind:
the default branch, and a stacked branch's stored PR target. Optional, 120 when absent, floor 30.
The same shape as `prCacheTtlSeconds` above -- a ceiling rather than a poll: the footer draws its
count off local `refs/remotes/origin/*` and, past this age, spawns one detached `git fetch` whose
answer lands at the next redraw, so a hangar nobody is looking at fetches nothing. The floor is an
SSH round trip per clone. `dev/fixture-vscode.config.yaml` carries a non-default `300` for the
same reason it carries `45` above; `terminal-and-sessions.md` has what the fetch leaves alone.

## `forge.defaultBranch` — asked once per hangar, not once per command

Every clone in a hangar is a clone of ONE repo, so which branch that repo treats as its default
is a property of the **hangar**, not of a clone. Re-deriving it per clone per command from
`origin/HEAD`, with a fallback to the literal `master`, is wrong for every repo that uses `main`,
and wrong SILENTLY, which is the failure this fleet is built against.
`config/default-branch.ts` is the only place that answers the question.

**Required in effect, optional in the schema.** Nobody types the value: the first command that
needs it detects it and writes it into `hangar.config.yaml`, and every command afterwards reads
it from there. It stays `optional()` in the zod schema because a hard requirement would make
`config validate` and `doctor` fail on the very file they exist to diagnose — before the autofill
could run — and because detection needs a clone or a network, neither of which a schema can
promise. Undetectable is a `CliError`, never a guess.

Five properties, each of which is a decision:

- **Two entry points, because two kinds of caller have incompatible needs.**
  `requireDefaultBranch({ persist })` is for commands that ACT on the answer and throws when
  nothing can tell it. `tryDefaultBranch()` never throws, never writes and never touches the
  network — it is what `status` and `inferTicket` use, the latter because it is reachable from
  paths whose whole contract is that "no answer" is a normal answer.
- **`persist` is not optional.** Every call site states whether it may write, so no report-only
  command or `-n` run can mutate the hangar's config as a side effect of asking a question —
  byte-identical dry-run output is this CLI's regression record. `sync` passes
  `persist: opts.dryRun !== true`; `landOnBranch` passes `true`, but only past the dry-run
  return, and the pre-fetch half of that function deliberately uses the `try` form so an instant
  refusal stays instant.
- **Detection is cheapest-question-first:** every clone's local `origin/HEAD` (free, and
  disagreement between clones is reported rather than silently resolved by whichever sorts
  first), then `git remote set-head origin --auto`, then `git ls-remote --symref` on
  `forge.originUrl` — which needs no clone at all, and is the only path a hangar with no clones
  yet can take. `origin/HEAD` is a local symref: git 2.45 and later fill it in during a fetch
  that finds it absent (verified on 2.55), but nothing updates it once it exists.
- **The write is a three-line text insertion, not `doc.setIn` + `doc.toString()`.**
  Re-serialising this document rewrites it: with the `yaml` library's own defaults it reflows
  every block scalar, respaces `[DN]` into `[ DN ]` and moves the comments inside a sequence onto
  the wrong item — an unreviewable diff to a hand-maintained, four-hundred-line, gitignored file
  that is the only record of this machine's ports and paths. `parseDocument` is used only to
  LOCATE the `forge:` line and read the block's indentation off its first entry; the lines go in
  immediately after that line, never before the first entry, because a comment block above an
  entry documents THAT entry. Then two proofs before the rename: the new text must differ from
  the old by exactly the lines being added, and the result must parse back as a valid config
  naming this branch. Anything else and it writes nothing and says what to add by hand — the
  caller already has the value, so a failure costs one re-detection and nothing else. The rename
  is atomic because four clone sessions and their `SessionEnd` hooks share this file.
- **It keys on the threaded hangar's root, and the `Map` is load-bearing rather than
  aspirational.** Two hangars resolved in one process must stay disjoint, and since the root comes
  from real discovery (`--hangar`, then the walk, then `HANGAR_ROOT`) there can genuinely be more
  than one key. `test/two-hangars.test.ts` is what holds that; `pnpm golden` cannot, because
  `dev/golden.sh` runs the binary once per hangar.
- **`doctor` compares the stored value with each clone's `origin/HEAD`, and only warns.** (How to
  relay that row to a user is `hangar-ops/reference/reading-output.md`, which states the same
  rule — change one and change both.) Storing
  the answer is what makes a repo that RENAMES its default branch a hazard, so this is the row
  that notices; it uses local refs only, because a check that sometimes hangs for twenty seconds
  is a check people stop running. A warning with no `--fix`, because which of the two is right is
  genuinely unknown: git writes `origin/HEAD` at clone time and never updates it, so a clone
  predating the rename keeps the old answer for good and the config may well be the newer one.


## `setup` emits only what it observed

The rule, and it was broken in a way only a foreign repo could reach: **a value `setup` cannot
observe is asked for, offered by a preset, or left out with a comment saying what it would do.**

A `setup` that writes literals writes the fleet it was built in into every config: the
Playwright symlink, the eight VS Code path keys under `angular/`,
`portCheckCommand: [node, dev/ports.mjs, --json]`, this organisation's Jira host as the tracker
default, and
`envrcDirs: ['.', '<appDir>', 'tests/playwright-regression-tests']`. That last one shows none of
it is exercised against another repo: `detectAppDir` returns `''` for a repo with no
`package.json`, so the rendered list is `['.', '', 'tests/...']`, `envrcDirs` is
`z.array(z.string().min(1))`, and **`setup` writes a config to disk and then throws validating it.**

Three things hold it to the rule:

- **`envrcDirs` and `editor.rootPathKeys` are DERIVED**, from `git ls-files -- '*.envrc'` and from
  a clone's own `.vscode/settings.json` (any value starting with the clone's path is a per-clone
  path, whatever extension put it there). Both reproduce this hangar's hand-maintained config
  exactly, which is the identity substitution that proves the derivation rather than the literal.
- **`setup -n` validates the render**, through `parseConfigText` — the parse/validate half of
  `loadConfigFile`, split out to work over text. A dry run that `return`s before the only parse in
  the command skips the check in the one invocation that could catch a config setup cannot load,
  and that gap is where the `envrcDirs` bug lived.
- **The golden net captures `setup -n` per preset in an EMPTY temp directory**, not against this
  hangar. With no clones there is nothing to derive from, which is exactly a colleague's first run.
  Pointing it here would need `--force`, which would leave the live gitignored config one `-n`
  regression away from being destroyed by the net meant to protect it.

### `envrcDirs` has a consumer, and the shell function that reaches it cannot be shell

`hangar allow` runs `direnv allow` in every directory of a clone that has an `.envrc` — the same
union `add-clone` prints as paste-able lines, made something to run. A repo having more
than one is the normal case (this one has three) and all of them are tracked, so any pull changes
their content and direnv blocks the lot at once.

**The entry point a developer actually types is `hangar_<id>_allow`, generated into
`clone-terminal.sh`, and the reason it is there rather than in `bin/` is measured.** direnv
considers exactly ONE `.envrc` — the nearest — and when that one is blocked it does not fall back
to a parent's: it reverts the environment outright. Probed in a scratch directory and then in a
live clone, a blocked `.envrc` leaves `PATH` without the clone's own
`PATH_add "<hangar>/bin"`, so `hangar` is not callable by name in exactly the shell that needs
this command. `clone-terminal.sh` is sourced from the developer's shell rc instead, which direnv
has no say in — and `bin/hangar` resolves the hangar from `$PWD` under `env -i`, so naming it
absolutely is enough.

**That function delegates and does not reimplement, for a reason beyond drift.** A self-contained
shell version would have to bake `repo.envrcDirs` into generated text — `angular`,
`tests/playwright-regression-tests` — which is one hangar's layout written into an artifact
`scan:literals` reads. Delegating keeps every repo-specific string on the config side, where the
derivation above already put it.

The command prints one line per file rather than a single success, and `add-clone` still only
PRINTS the instruction: allowing an `.envrc` is approving the shell in it, which belongs to
whoever's shell will run it.

### Presets are templates, not code

A preset supplies the two answers no checkout can produce — `ports.roles[]` and
`repo.cloneEnv.vars` — and writes them out as plain config. **It is never read again at runtime**,
which is the whole design constraint: a runtime `if (profile === 'sql-postgrest')` would
re-introduce exactly the hardcoding this track spent five items deleting. `profile:` in a written
config is a label; no code consults it, and there is no `app/src/profiles/`. Two hangars needing
zero profile code was the evidence the config boundary had been drawn in the right place.

Every preset's port bases sit in different residue classes mod the default step of 100, because the
schema rejects two roles whose clones would collide — correctly: `api: 3000` beside `admin: 3100`
puts clone 1's admin on clone 2's api. A preset shipping that would be a config nobody can load,
found by whoever ran setup rather than whoever wrote it, which is why each preset is rendered and
parsed in the gated capture.

**The rule is a distance, not a congruence, because of `step: 1`.** Two bases `k` whole steps
apart put role A of clone `N + k` on role B of clone `N`; the schema refuses any `k` below
`PORT_CAPACITY` (100) clones. At step 100 that refuses every congruent pair that could occur,
since one 100 steps apart is 10,000 ports apart. At step 1 it is the only rule there can be: every
pair of integers is congruent mod 1, so congruence alone would refuse every step-1 config. `offset < step` is likewise enforced only above step 1: at step 1
there is one residue class and nothing for the rule to protect, and `offset: 1` is what puts clone
`N` on `base + N`, leaving the base — a repo's own default port, which is where a server started
without the clone's environment lands — to no clone at all. What the schema cannot see is two
LAYOUTS: while `hangar ports pin` holds some clones on an earlier one, or `ports take` has swapped
some into slots, `doctor` and `hangar ports` check the clones that exist for any port claimed twice
(`portCollisions` in `ports.ts`).

### The secrets file is created, and every line is commented out

A `setup` that only NAMES a secrets file leaves a fresh hangar with `doctor` red and `sync` with
no token to read — both of which get diagnosed as bugs rather than as "nobody has filled this in
yet". So it is created at `secrets.mode` (0600) with the variable names the config implies, all
commented out. Not `BITBUCKET_TOKEN=`: a set-but-empty variable is indistinguishable from a real
one to everything downstream, so an empty token makes `sync` report a 401 instead of "no token
configured". An existing file is never overwritten — it holds live credentials.
