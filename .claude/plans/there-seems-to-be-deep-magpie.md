# Plan items

- [x] [Open a palette entry's reply in VS Code](#open-a-palette-entrys-reply-in-vs-code) - `openReply` on a session palette entry, reusing the agent-response-ide code
- [x] [Turn it on for pr-ready and pr-readiness](#turn-it-on-for-pr-ready-and-pr-readiness) - live config, no clone or skill change

## Context

`pr-ready` and `pr-readiness` (deliberate aliases; the second exists because of an old typo) paste
"Invoke the pr-readiness skill in a subagent." into the clone's live Claude Code. The skill's
report only appears in the conversation. The user wants it opened as markdown in VS Code
automatically, **without changing the skill in the clones**: so reuse `agent-response-ide`, which
already recalls a long reply from the transcript and opens it via `openPicked`.

The missing piece is *when*: a `session` entry only pastes and presses Enter, then returns. Nothing
waits for the reply.

## Open a palette entry's reply in VS Code

- `config/schema.ts` `paletteEntrySchema`: add `openReply: z.boolean().optional()`, valid only with
  `run: 'session'` (superRefine error otherwise). Add it, commented, to `hangar.config.example.yaml`
  and run `hangar config schema` (+ `--check`) to regenerate `hangar.schema.json`.
- `commands/key.ts`, `runPaletteEntry`: after `keyPaste(...)` in the `session` branch, when
  `entry.openReply === true`, spawn a detached `bin/hangar key reply-watch <clone> <sinceMs>`
  (same detach/log pattern as the `background` branch: log in `tmp/.hangar-bg/`, stdin ignored).
- New `keyReplyWatch(hangar, ref, sinceMs)` (hidden `key reply-watch` in `cli.ts` + `'key reply-watch'`
  in `NOT_EXPOSED` in `mcp/tools.ts`): poll `newestTranscriptFiles(clone, ...)` + `agentResponsesOf`
  (`agent-responses.ts`) every 2s for a response with `atMs > sinceMs`; once one exists, wait until
  the transcript is quiet for ~15s (a subagent run emits short narration first, and the report is
  the LAST long main-chain reply), then take the latest long response newer than `sinceMs`. Give up
  after ~30 min with a bar line via `say`. Never presses a key or types into the session.
- Factor the `ide` tail of `keyResponse` (write `responseFile`, prune old files, `openPicked`, `say`)
  into `openResponseInIde(hangar, clone, response)` and call it from both.
- Pure helper `pickWatchedReply(rows, sinceMs, quietForMs)` exported and unit-tested in
  `test/` (waits while no row is newer than `sinceMs`; picks the latest long one once quiet).
- Docs: `hangar-internals/reference/terminal-and-sessions.md` (why a watcher and why quiet-time,
  next to the `agent-response` paragraph) and `hangar-ops/reference/commands.md` if the key table lists hidden keys.

## Turn it on for pr-ready and pr-readiness

In `hangar.config.yaml` (untracked, live) add `openReply: true` to both entries; prompts unchanged.
No change to any clone or to the skill.

## Verification

- `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`, `pnpm golden` + `git diff --exit-code dev/golden/gated`, `pnpm scan`.
- `hangar config schema --check`, `hangar config validate`, `hangar colours sync -n`.
- MCP probe (touches `cli.ts`/`mcp/tools.ts`): `hangar mcp` prints `0` then the tool count.
- Live: in one clone's VS Code run `pr-ready`; after the report prints and ~15s of quiet, the
  markdown opens in that clone's window; `tmp/.hangar-bg/` log shows the watcher. Not run through
  the MCP tools (no tty).
- Known limit: if a long reply is still being produced after 15s of silence (a very slow
  subagent), the watcher opens the earlier one; the quiet window is a constant to tune.
