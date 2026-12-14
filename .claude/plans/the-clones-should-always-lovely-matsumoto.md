# Plan items

- [x] [Server verbs](#server-verbs) - idempotent start/stop of one clone's role server in its tmux window, shared by agents and the palette
- [ ] [Palette entries for servers and runner rows](#palette-entries-for-servers-and-runner-rows) - the six requested rows, as config
- [ ] [Server guard](#server-guard) - clone agents cannot start a dev server in their own shell
- [ ] [Clone agents may run their own servers](#clone-agents-may-run-their-own-servers) - per-clone allows and the rule change in the docs
- [ ] [PR description through the live session](#pr-description-through-the-live-session) - update-pr and update-pr-ready never refuse for a busy clone
- [ ] [Docs and gates](#docs-and-gates) - skills, CLAUDE files, schema, golden

# Context

Clone agents start `ng serve` / Storybook in their own Bash shell (often `run_in_background`), where
the user cannot read the logs. `hangar servers start <n> --role <id>` already starts a role's
server in a window of the clone's tmux session, and `C-b C-n` toggles the same thing — but
nothing steers an agent there, the root `CLAUDE.md` reserves `servers start` for the user, and the
only palette access is a toggle (pressing "start" on a running server stops it).

Separately: `update-pr` / `update-pr-ready` (`keyPr` in `src/commands/key.ts`) go through
`prUpdate`/`prCreate` → `resolveBody` (`src/commands/pr.ts`), which already regenerates a missing
or stale description — except `bodyDecision` refuses with `busy` whenever the clone has a live
Claude Code session, which is nearly always the case when the palette is used.

User decisions: paste the description prompt into the live session and wait; enforce with a
PreToolUse guard plus docs; names `ng-start`, `ng-stop`, `storybook-start`, `storybook-stop`,
`test-unit`, `test-storybook`.

## Server verbs

- Move `startServer` / `stopServer` / `runnerPanes`'s role-window lookup out of `key.ts` into
  `src/commands/servers.ts` (pure decision builder + effect), so `key run`'s toggle and the new
  verbs share one implementation.
- New `hangar servers stop <clone> [--role <id...>] [-n]`: `C-c` in the role window, wait for the
  shell, close the window (today's `stopServer`). A server serving outside its window is a refusal
  naming `servers kill`, as `runnerAction` already says.
- `servers start` and `stop` become idempotent per role: already serving → note, exit 0; not
  running → note, exit 0. `servers start` keeps refusing without a tmux session, with a hint that
  names `hangar open <n>` (the agent must tell the user, not open it).
- Pure `serverStopPlan` beside `startPlan`, exported and tested in `test/`.
- Register in `cli.ts`; MCP exposure `servers_stop` + `servers_stop_preview` in
  `src/mcp/tools.ts`, rules in `.claude/modes/hangar.settings.json` mirroring `servers_start`'s;
  `Bash(hangar servers stop)` + `:*` pair.

## Palette entries for servers and runner rows

- `keys.palette` entry gains two `run` kinds in `config/schema.ts` (`paletteEntrySchema` becomes a
  discriminated union on `run`):
  - `run: server`, `role: <port role id>`, `action: start | stop` → `servers start|stop <clone>
    --role <id>`. superRefine: the role exists and declares `start`.
  - `run: runner`, `row: <runner name>` → `key run <clone> --entry <row>` with no files, i.e.
    `(all)`. superRefine: the row exists.
- `PaletteEntry` in `src/keys.ts` becomes the same union; `paletteRows`' `does` default, the
  `runPaletteEntry` dispatch in `key.ts`, `keyBg`'s check and `editor/keys-extension.ts`'s title
  and `needs` handle the new kinds (`needs: 'nothing'`, `show: 'line'`).
- `hangar.config.yaml` and `hangar.config.example.yaml` (the example with fictional
  wording): six entries and their names in `keys.paletteOrder` of both, next to `servers`:
  ```yaml
  - { name: ng-start, run: server, role: ng, action: start }
  - { name: ng-stop, run: server, role: ng, action: stop }
  - { name: storybook-start, run: server, role: storybook, action: start }
  - { name: storybook-stop, run: server, role: storybook, action: stop }
  - { name: test-unit, run: runner, row: test }            # pnpm run test --watch=false, new window
  - { name: test-storybook, run: runner, row: storybook:test }
  ```
- `hangar config schema` rewrites `hangar.schema.json`.

## Server guard

- New `bin/hangar-server-guard` (CommonJS, self-contained like `hangar-exec-guard`; edit a
  scratch copy, `mv` into place). Args from the generated hook line, one per role with `start`:
  `--role <id> <command> [<extra spelling>...]`, plus `--prefix <clones.prefix>`.
- Denies a Bash call when any `&&`/`;`/`|`/`||` segment, after stripping `cd …`, env assignments,
  `npx`, `pnpm exec`, `pnpm --dir X`/`-C X`, starts a role's server: the configured
  `start.command` with `pnpm run X` ≡ `pnpm X` ≡ `npm run X` equivalence, plus a new optional
  `ports.roles[].start.alsoMatches: string[]` (here: `ng serve`, `pnpm run start:ng`,
  `storybook dev`). Token-boundary match, so `storybook:test` and `build-storybook` pass.
  `run_in_background` does not change the verdict.
- Deny reason: "start it in the clone's tmux window: `hangar servers start <n> --role <id>`
  (`servers stop` to stop); if it says there is no tmux session, ask the user to `hangar open
  <n>`". `<n>` derived from `payload.cwd` against the guard's own hangar root and the prefix.
- Fails open on an unparseable payload, as the exec guard does.
- Wired by `clone-config.ts` like `withExecGuardHook` (`serverGuardHook`, `has…`, `with…`),
  omitted when no role declares `start`; `doctor` reports and `--fix` writes it. The hook line is
  hangar-level, so settings stay byte-identical across clones apart from the allows below.

## Clone agents may run their own servers

- Per-clone allows in each clone's generated `.claude/settings.local.json`, written beside the
  health-check allows and reconciled the same way (`healthCheckAllows` pattern in
  `clone-config.ts`): `Bash(hangar servers start <n> --role:*)` and `Bash(hangar servers stop
  <n> --role:*)`. Index embedded, because `servers start` with no clone means every clone.
- `claudeLocalMdContent` (`clone-config.ts`): a short paragraph — dev servers run in the tmux
  window, never in your shell; the two exact lines with this clone's index; `servers list <n>` to
  see them.
- Root `CLAUDE.md`: `servers start`/`servers stop` for the session's OWN clone move out of the
  "user's" list; another clone's stays the user's.

## PR description through the live session

- In `keyPr`, before `prUpdate`/`prCreate`: read `descriptionState` (`src/pr-description.ts`:
  `descriptionsIn`, `pickDescription`, `descriptionState`; tip from `pr.ts`'s `tipCommitMs`,
  exported). Fresh → proceed as today.
- Missing/stale with a live session in the clone and `forge.prDescriptionPrompt` set: paste the
  prompt with `keyPaste(..., { submit: true, raw: true })`, then poll the state every few seconds
  until fresh (timeout ~15 min), then run the existing update/create path (which now finds it
  fresh). Pure decision builder `descriptionPlan(state, {busy, prompt})` → `use | paste-and-wait |
  headless | refuse`, exported and tested.
- The wait runs detached: the palette row spawns `bin/hangar key pr …` `detached` with output to
  `tmp/.hangar-bg/<stamp>-update-pr.log` (the `runPaletteEntry` background pattern), reports
  start/finish/timeout on the clone's bar via `say`, outcome from a `finally`. No live session →
  unchanged headless path.
- `-n`: says it would paste the prompt and wait; pastes nothing.

## Docs and gates

- `hangar-ops/reference/commands.md` (+ `command-notes.md`): `servers stop`, idempotent start,
  the new palette kinds and `start.alsoMatches`.
- `hangar-internals/reference/root-tools.md` (server guard: why args, what it matches);
  `terminal-and-sessions.md` or the servers note (shared start/stop); `modes.md` if tool
  counts are mentioned; the pr reference for paste-and-wait.
- `.claude/modes/hangar.md` unchanged except if it lists servers commands.
- `test/keys-palette.test.ts`, `test/mcp-tools.test.ts` updated; new tests for the guard
  (`personal-tools.test.ts`-style, payloads on stdin), `serverStopPlan`, `descriptionPlan`, the
  schema refinements.
- `pnpm golden`: expected delta written down first — clone `settings.local.json` (new hook,
  two allows), `CLAUDE.local.md` paragraph, extension manifest rows.
- One commit per item (`feat(servers)`, `feat(keys)`/`feat(config)`, `feat(servers)` guard,
  `feat(pr)`, `docs(...)`), plan staged with `git add -f` each time; final `git rm` commit.

# Verification

- `cd app && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`, `pnpm golden &&
  git diff --exit-code dev/golden/gated` (after accepting the enumerated delta), `pnpm scan`,
  `hangar config schema --check`, `hangar config validate`, MCP probe (tool count +2).
- Guard: pipe payloads into `bin/hangar-server-guard` with the generated args — `cd angular &&
  pnpm start`, `pnpm run storybook`, `npx ng serve --port 4202` (deny); `pnpm run storybook:test`,
  `pnpm run build-storybook`, `hangar servers start 2 --role ng` (allow).
- `hangar servers start 5 --role ng -n` / `servers stop 5 --role ng -n` on an idle clone; then for
  real on a free clone the user names, checking the window appears and `servers list 5`.
- `hangar doctor -n`-style check, then `hangar doctor --fix` (user OK) to write hooks/allows;
  `hangar ide vscode sync -n`, `hangar colours sync -n | grep -v unchanged` for the palette.
- `hangar key pr <n> -n` on a clone with a stale description and a live session: says it would
  paste and wait. A live run only on a branch the user picks.
- Palette: `hangar key palette <n> --list` shows the six names.
