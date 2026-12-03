# The commit gate lets through a branch's initial plan commit, and nothing else

## Context

A managed repo is adopting a plan lifecycle:
- A plan at `<clone>/.claude/plans/<name>.md` (gitignored) is committed first, with `git add -f`
  and the message `chore(plan): <KEY> add the implementation plan`.
- Each work commit carries its item's tick lines in the plan.
- The last commit `git rm`s the plan, with the message `chore(plan): <KEY> finalise the plan`.

The user wants the gate to allow commit 1 while it is armed or ACTIVE, and keep refusing every
other commit, plan commits included. The granular-commits skill must stage the plan per item,
line by line, and end with the finalise commit. The request came from clone_04's session, and
the user confirmed nothing for it exists yet.

## Design

### `bin/hangar-commit-gate`

The hook decides from the command line plus the index, before the commit runs.

- **Pure `initialPlanCommit(command, facts)`**, exported and tested.
  - **What the line must look like.** After splitting on `&&`, every part is one of:
    - `git add -f|--force <path>` (at most one), or
    - `git commit` with only `-m <msg>` (repeatable), `-F <file>` or `-q`. The commit must come
      last.
    - No global git options, and no `;`, `|`, `||`, backtick or `$` outside a quoted heredoc
      body.
  - **The heredoc form.** `-m "$(cat <<'EOF' … EOF)"` is accepted when the delimiter is quoted,
    because then the body is literal.
  - **What is staged.** With an add path P: the index is empty, or holds exactly P as `A`, and P
    is not in HEAD. Without one: the index is exactly one `A` entry. Either way the path matches
    `^\.claude/plans/[^/]+\.md$`.
  - **The message.** Its first line is exactly `chore(plan): <KEY> add the implementation plan`,
    and `<KEY>` equals the lock's ticket when the lock has one. A body is allowed.
- **The hook** gathers those facts only when `commits(command)` is true under an active lock:
  - `git diff --cached --name-status`, `git cat-file -e HEAD:<p>`, and the `-F` file's text;
  - the add path is resolved against `payload.cwd`.
  - It allows the commit, with no output, only when the verdict is ok. An armed gate needs nothing
    new, because it already allows commits.
- **The denial text** names the one exception and its exact shape, since that text may be all an
  agent ever reads.
- **`status`** names each plan tracked under `.claude/plans/` and its open (`[ ]`) and partly
  done (`[~]`) items from `# Plan items`.

### `personal-skills/granular-commits/SKILL.md`

A plan-lifecycle section, which applies only when a plan is tracked in HEAD (the skill is
personal, so the rule lives in the repo):
- **Staging a tick.** Write the index copy as HEAD's text plus only this item's tick and new-item
  lines (`git show :<p>`, edit, `git hash-object -w`, `git update-index --cacheinfo`).
  Hunk-level staging is not enough, because ticks sit on adjacent lines.
- **Every stage of the plan needs `git add -f`.**
- **Plan edits never travel alone.**
- **The finalise commit** comes last, once every item is `[x]`.

### Docs

- `hangar-internals/reference/root-tools.md`: why the exception exists, and why it is decided
  from the line plus the index.
- The root `CLAUDE.md` gate paragraph, only if a sentence there becomes untrue.

## Tasks
- [x] Pure `initialPlanCommit` + tests in `test/personal-tools.test.ts`
- [x] Hook wiring, denial text, `status` plan items (scratch copy, then `mv`)
- [x] granular-commits plan-lifecycle section
- [x] Docs: root-tools.md, root CLAUDE.md check
  - Deviations, agreed with the user:
    - The message is checked for the lock's ticket only, not the exact subject.
    - Heredoc messages are refused.
    - The verdict fails closed.
    - The end-to-end probe was run by the user, because auto mode refused it: 16/16 and the status
      block as expected.
    - The root `CLAUDE.md` is unchanged, because its gate paragraph stays true.

## Standing tasks — keep this plan current
- [ ] After every finished task: tick its box, note deviations or deferrals, and **stage this
      file in the same commit** as the work it records. Never batch plan updates afterwards.
- [ ] Last commit: `git rm` this plan.

## Verification
- Gates: typecheck, lint, format:check, test, golden (no gated diff), scan.
- Probe the hook from a scratch copy under a temp hangar with a temp git repo (root-tools.md has
  the recipe):
  - the initial plan commit passes;
  - each of these is denied: a code file beside it, a second add, `-a`, `--amend`, a wrong key, a
    plan already in HEAD, an unquoted heredoc, `;` chaining.
- clone_04 is live with the gate ACTIVE, so it is read, never written.
