# Hangar's Node follows the managed repo's default branch

## Context

The managed repo moved to Node 26.13.1. Its pin is `repo.install[].nodeVersionFile`, resolved from
that step's `dir`, and the value on `origin/<forge.defaultBranch>` is `26.13.1`. Hangar still
runs Node 24: the root `.nvmrc` says `24.21.0`, `app/.nvmrc` says `24`, and `@types/node` is 24.x.

The user wants two things. First, the same version now. Second, hangar should keep following the
default branch on its own. An earlier hard link from the root `.nvmrc` into a clone did not
survive, because a checkout replaces the file. A tracked file that hangar rewrites would conflict
on every pull. So the followed version goes in a **generated, untracked** file, and the tracked
pins become the CLI's own floor.

Facts already probed:

- Node 26.13.1 is installed through fnm.
- Its corepack is 0.36.0, so `hangar_use_pnpm` keeps working.
- `@types/node` 26.6.6 is past the 14-day floor.

## Decisions (from the user)

- **Mechanism:** an untracked `.hangar/node-version` holds the followed version, and the tracked
  `.nvmrc` becomes the fallback and floor. A doctor row reports drift, and `--fix` writes the file.
- **Refreshed by:** `doctor --fix`, `sync`, `checkout-default`, `catch-up`, and the `SessionEnd`
  `tmp merge` hook.
- **Tracked pins move to 26:**
  - the `.nvmrc` pair goes to `26.13.1` (root) and `26` (app);
  - `@types/node` goes to 26.6.6;
  - `engines.node` goes to `>=26.0.0`.

## Tasks

- [x] **1. Tracked pins to Node 26.** This is a `chore(deps)` commit, made through the
      `hangar-updates` skill for `@types/node`.
      Done. Deviation: `@types/node` 26 tightened `assert.equal`'s message type, so one
      `test/ticket-binding.test.ts` message got `?? 'unset'`. Golden gated had no diff.
  - Change root `.nvmrc` → `26.13.1`, `app/.nvmrc` → `26`, `app/package.json` `engines.node` →
    `>=26.0.0`, `@types/node` → `26.6.6`.
  - Update the prose that names 24: `app/CLAUDE.md` (the `.nvmrc` pair line, which already
    misstates the root as `24`), `README.md` (~L139–142), and anything `git grep -n 'Node 24\|\b24\b.*nvmrc'` finds in the skills.
  - Run every gate under Node 26: `pnpm golden` (diff only the manifest's platform rows), the MCP
    probe (nothing on stderr), and `pnpm deps:survey` (the `@types/node` row now tracks 26).

- [x] **2. The resolver and the generated file.** This is `feat(doctor)`.
  - Add a new module `src/node-version.ts`.
    - **A pure part:** `followedNodeVersion(raw: string | undefined, floorMajor: number)`
      returns either `{ version }` or `{ skip: reason }`. The skip reasons are: no step declares
      `nodeVersionFile`, the file is missing on the default branch, the content is unparseable,
      or the major is below the floor.
    - **`nodeVersionSource(config)`** finds the first `repo.install[]` step with a
      `nodeVersionFile`. It resolves `dir`/`nodeVersionFile` with `posix.join` and reuses
      `install.ts`'s reading of that field. Nothing names the app directory literally, so
      `generic-text.test.ts` and `scan:literals` stay green.
    - **The reader** takes the fleet's clones. In each one it reads `origin/<defaultBranch>`'s
      committer time with `git for-each-ref`, picks the newest, and runs one
      `git show <ref>:<path>`. It goes through `gitTry` in `git.ts`, and it is read-only.
    - **`nodeVersionPath(paths)`** is `.hangar/node-version`.
    - **`refreshNodeVersion(hangar, { dryRun })`** writes through `generate/index.ts`'s writer.
      The write is atomic (temp file plus rename), because the `SessionEnd` twins race. When the
      version is unchanged it writes nothing. On a skip it leaves any existing file alone and
      reports why. It never throws: a hook must not fail.
    - **The floor major** is read from the tracked `.nvmrc` (now 26), and it is a required
      parameter.
  - In `.envrc`, `hangar_use_node` takes `.hangar/node-version` when that file exists and
    otherwise `.nvmrc`. It always runs `watch_file .hangar/node-version`, so that creating or
    changing the file reloads every shell at the root. The selection lives in `.envrc`, and
    `.envrc.hangar` stays functions-only.
  - In `src/environment.ts`, rename `nodeMatchesNvmrc` → `nodeMatchesPin`.
    - It reads the effective file: the generated one first, then `.nvmrc`.
    - It compares the full version when the pin is exact (`x.y.z`), and the major otherwise.
    - Update the row's name and `install` text to match.
  - Add a doctor row, "Node follows the default branch".
    - It is green when `.hangar/node-version` equals the resolved version.
    - It is red when the file is stale or missing, and it names both versions.
    - When there is a skip it shows an info line with the reason.
    - `--fix` calls `refreshNodeVersion`.
  - Add tests in `test/node-version.test.ts`. They are properties of the pure part only: a below-floor major is skipped, `v`-prefixed
    and whitespace input is parsed, a missing source is skipped, and the path is under `.hangar/`. Also add one case to
    `two-hangars.test.ts` if the reader caches anything; it should not.

- [x] **3. Refresh after fetches and at `SessionEnd`.** This is `feat(sync)`.
  - Call `refreshNodeVersion` after the fetch in `commands/sync.ts`, `commands/checkout-default.ts`
    and `commands/catch-up.ts`, and at the end of `tmp merge` (`commands/tmp.ts`, or wherever
    `tmp merge` lives). Each call honours `-n`/`--quiet`.
  - Print one line, and only when the version changed: "hangar Node → 26.x.y; open shells
    reload it, `hangar colours sync` moves the tmux server, `hangar up --restart` the mode
    sessions". Keep that text in a pure builder.
  - When `tmp merge` runs with `--quiet` it prints nothing.

- [x] **4. Docs.** This is `docs(...)`, folded into the commits above where they belong.
  - `app/CLAUDE.md`: in the untracked inventory, add `.hangar/node-version` and name its writers.
    Also update the `hangar_use_node` line (~L84) and the `.nvmrc` pair paragraph.
  - Also update:
    - `bin/hangar:46`;
    - `hangar-internals/reference/root-tools.md`, giving the why: the hard link did not
      survive, and a tracked rewrite would conflict;
    - `modes.md:670`;
    - `doctor.md` (the new row);
    - `hangar-ops/reference/commands.md` / `command-notes.md` (sync, checkout-default, catch-up,
      tmp merge and doctor now refresh it).
  - Grep `nvmrc` across both `CLAUDE.md`s, `.claude/modes/*.md` and both skills before
    committing.

### Deviations in 2–4

- Tasks 2–4 are one `feat(doctor)` commit, because the shared `refreshNodeVersionQuietly` ties
  the code for 2 and 3 together.
- Every trigger resolves across all clones (~0.4s for 16), never just the one that fetched. A
  fetch of a sibling's ref would leave the fetching clone's `origin/<default>` stale.
- The environment row is renamed to `node (pinned)`. The golden delta is exactly the three
  `setup-dry-*.txt` rows.
- `tryDefaultBranch` supplies the branch, so a config without one skips rather than throwing.

## Verification

- `cd app && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`, plus `pnpm golden &&
  git diff --exit-code dev/golden/gated`, `pnpm scan` and the MCP probe, all under Node 26.
- **Expected golden delta, written down before the change:** none in `gated/`, apart from the
  platform rows if the Node version is recorded. Any other diff is a finding.
- The smoke tests are all read-only, against the real fleet:
  - `hangar doctor` shows the new row red before `--fix` (the file is missing).
  - `hangar tmp merge -n` and `hangar checkout-default -n <idx>` show the planned refresh.
- The user then runs `hangar doctor --fix`, which writes `.hangar/node-version` = `26.13.1`. After
  that, `direnv reload` at the root makes `node --version` print `v26.13.1`.
- Live steps that are the user's:
  - `hangar colours sync`, so the tmux server's PATH moves to the new Node;
  - `hangar up --restart dev` / `ops`, so the mode sessions and their MCP servers move;
  - `direnv allow`, if the `.envrc` edit asks for it.

## Standing tasks — keep this plan current
- [ ] After every finished task: tick its box, note deviations or deferrals, and **stage this
      file in the same commit** as the work it records. Never batch plan updates afterwards.
- [ ] Last commit: `git rm` this plan.
