# Plan items

- [ ] [Base mark before the branch, ↓0 when in sync](#base-mark-before-the-branch-0-when-in-sync) - the footer change, its test and the golden captures
- [ ] [Docs follow the new shape](#docs-follow-the-new-shape) - skills and comments that quote `=master` or the old order

# Context

The clone footer (`clone-tmux-status.sh footer`) shows how far a branch is behind its base
after the branch name: `… · ABC-1323-storefront ↓4 master`, or `=master` when in sync. The user
wants the base mark to the LEFT of the branch name, and the in-sync case drawn as `↓0 master`
instead of `=master`, so the field has one fixed shape.

Result:

```
 clone_01 · web/src · ✱? · ↓4 master · ABC-1323-storefront
 clone_01 · ✔ · ↓0 master · ABC-1323-storefront
 clone_01 · ✔ · ↓1 feat-a ↓0 master · ABC-1323-storefront     (stacked)
 clone_01 · ✔ · → gone · ABC-1323-storefront                  (target unknown on origin)
```

Its own `·`-separated segment, like the gate; on the default branch (no mark) nothing changes.

## Base mark before the branch, ↓0 when in sync

`app/src/generate/tmux-status-sh.ts`:

- `base_hop`: drop the `-eq 0` branch, always `printf '↓%s %s' "$n" "$2"`; remove
  `GLYPHS.baseInSync`.
- Output assembly (end of `footer)`): emit `[ -n "$sync" ] && out="$out · $sync"` BEFORE the
  branch line, and drop the trailing `out="$out $sync"`.
- Header comment ("## The base mark…") and the `base_hop` comment: "before the branch",
  `↓0 master`, `↓3 feat-a ↓0 master`.

`app/test/clone-bar.test.ts` (base-mark test, ~L313–346): rewrite the assertions to the new
shape — e.g. `endsWith(' · ↓0 trunk · feature/BE-1323_close_the_tab ')`,
`includes('↓0 trunk')` for "no fetch yet", `includes(' · ↓2 trunk · ')`,
`' · ↓1 feat-a ↓2 trunk · '`, `' · → gone · '`, `' · ↓3 trunk · '`; default-branch check
becomes `!/↓\d+ trunk/`.

`pnpm golden`: expected delta is only the two
`dev/golden/gated/*/normalised/artifacts/clone-tmux-status.sh` files (base_hop body, the
assembly lines, comments). Anything else is a finding.

## Docs follow the new shape

Replace `=master`/old order in:

- `app/src/base-fetch.ts:6`
- `.claude/skills/hangar-internals/reference/terminal-and-sessions.md` (~L1353 table: one row
  `↓n master`, n may be 0; ~L1370 prose "before the branch")
- `.claude/skills/hangar-ops/reference/colours-and-terminal.md` (~L107 prose, L115 example line)
- `.claude/skills/hangar-ops/reference/command-notes.md:38`

Grep again after: `git grep -n -e '=master' -e '=trunk' -e 'After the branch'`.

# Verification

- `cd app && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`
- `pnpm golden && git diff --stat dev/golden/gated` — only the two status-script captures
- `pnpm scan`; width check `git diff -U0 | grep '^+' | awk 'length > 101'`
- `hangar colours sync -n | grep -v unchanged` then `hangar colours sync` to regenerate the
  live `clone-tmux-status.sh`; run `sh clone-tmux-status.sh footer clone_01 $PWD/clone_01`
  for one clone on a branch to see the new line.
- Commits on main: `feat(terminal): …` (code + test + golden + plan), `docs(skills): …`,
  then the plan-finalise commit.
