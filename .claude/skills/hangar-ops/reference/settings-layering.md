# Claude Code settings layering across the fleet

Which value belongs in which of the three settings files, and the one timing rule that catches
everyone. The hangar's `CLAUDE.md` carries the short version; this is the enumeration.

Only two things differ per clone: **`theme`** and the **health-check port(s)** in
`permissions.allow`, one per port role that declares a health check. Everything else in `.claude/settings.local.json` is byte-identical across
every clone (verify with `jq -S 'del(.theme)|del(.permissions.allow)' … | shasum`).

- `~/.claude/settings.json` (user) holds the genuinely global preferences and
  permissions, the ones true of every project on the machine. Do **not** move fleet-scoped keys up here: this machine has
  other projects, and `autoMemoryDirectory`, `plansDirectory`, `statusLine` and
  `enabledMcpjsonServers` would leak the fleet onto them.
- `<clone>/.claude/settings.local.json` (untracked) holds the fleet-scoped keys, identical in
  every clone: the shared memory directory, the hangar's `tmp/` in
  `permissions.additionalDirectories` (so a write through a `tmp/` link does not prompt), the two
  `SessionEnd` hooks (`tmp merge --quiet`, so this clone's new `tmp/` entries reach the store —
  every entry, not only tickets; and `scrub --quiet --recent`), the `PreToolUse` hook that serves a cached Jira ticket from the record
  store (additive — Claude Code merges it with the repo's own tracked `PreToolUse` guard rather
  than replacing it), the shared statusline, the application's own MCP servers and plugin switches, the
  deny on the shared secrets file. Three more keys sit there in every clone and no hangar
  builder writes them — the two iTerm2 keys (`terminal.explorerKind`,
  `terminal.external.osxExec`) and `skillOverrides` — so they are the developer's, not
  something `doctor --fix` restores.
- `.claude/settings.json` is **tracked and shared** — never put a per-clone or personal value there.

## The hangar root's own settings

`.claude/settings.json` at the hangar root is **generated and gitignored** — its status line is
an absolute path on one machine, and Claude Code fails silently on it, so a tracked copy would give
a colleague no mode badge with nothing said. `hangar setup` writes it and `hangar doctor --fix`
repairs it. The two keys are `plansDirectory: ".claude/plans"` (the hangar root *is* the project
root for a session started there, so its plans land in the hangar repo's own ignored
`.claude/plans/`, force-added while their work runs and `git rm`'d when it is done —
`.claude/modes/hangar.md`) and `statusLine` (the mode badge). No `autoMemoryDirectory`: a
hangar-root session keeps the hangar repo's own memory.

**Only a session started at the root gets it.** Claude Code reads project settings from the
session's own directory and does not walk up, so a session started in `app/` has none of it.

**It carries no `permissions` block, deliberately.** It pre-approves no `hangar` command typed at
a shell, not even `hangar list` — whatever runs unprompted does so because the user's own
`~/.claude/settings.json` allows it. That is the fleet's choice, and the reason is a limit of the
mechanism: `hangar doctor` and `hangar doctor --fix` differ by one flag, and Claude Code's Bash
patterns match by prefix, so there is no way to pre-approve the report without also pre-approving
the writer.

**The `mcp__hangar__*` tools are the exception, and only inside a mode session.** An MCP rule has
no arguments to widen across, so `doctor` and `doctor_fix` are two names with two rules — which is
why `.claude/modes/hangar.settings.json` can pre-approve every report and every preview, and
every act but the ten that end a session, delete, reinstall, rewrite the setup or reach the
forge. That file, and `.claude/modes/mcp.json` which the mode shim passes as
`--mcp-config`, are the only place any of it lives; this file's three settings files carry none of
it, and a session started in no mode gets neither. The shell rule above is unchanged for
everyone.

**Do not confuse that server with a clone's own.** The MCP servers listed in a clone's
`settings.local.json` belong to the application and reach clone sessions; the hangar server is
passed at launch to the hangar mode and appears in no `enabledMcpjsonServers` anywhere.
