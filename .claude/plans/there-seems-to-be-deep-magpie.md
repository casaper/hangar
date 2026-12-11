# Plan items

- [x] [Declare args before the reply branch](#declare-args-before-the-reply-branch) - fixes the agent-response-ide/term palette rows failing in VS Code

## Context

Running the palette row `agent-response-ide` (and `-term`) from VS Code fails with
"Cannot access 'args' before initialization". It was seen in clone_04's window, but the code is
shared: every clone's VS Code is affected.

Cause: `app/vscode-extension/extension.cjs`, in the palette-row handler (~line 357-372), the
`row.response !== undefined` branch assigns `args = ['key','response',...,'--choose', reply.id]`
before `let args = ['key','palette',...]` is declared a few lines later, so it hits the temporal
dead zone. Introduced by 5401cd5 (agent-response-term/ide).

## Declare args before the reply branch

Edit `app/vscode-extension/extension.cjs`: move `let args = ['key', 'palette', where.clone, '--entry', row.name];`
above `if (row.response !== undefined)` (the reply branch keeps its reassignment). Check that the
`branchPick`/`waypoint` branches above do not use `args`. Note the reply branch then falls through
to the `row.takes` / `--selection` code, which would append `--typed`/`--selection`; confirm those
are not set for response rows (`takes` undefined, `needs` for the selection) or make the branch
run its own command and return instead.

Install: the extension is copied into `~/.vscode/extensions/hangar.hangar-keys-<hash>` by
`hangar ide vscode sync`; re-run it (or `doctor --fix`) and reload the VS Code window.

## Verification

- `node --check app/vscode-extension/extension.cjs`
- `pnpm test` / `format:check` / lint gates from `app/CLAUDE.md`, plus `pnpm scan`.
- `hangar ide vscode sync` (preview first), reload clone_04's VS Code window, run
  "Hangar: agent-response-ide" and confirm the QuickPick appears and the markdown opens.
