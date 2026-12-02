# The hygiene gates, the pre-commit hook, and rewriting this repo's history

This repo has no CI and cuts no releases: its GitHub remote is a private backup of `main`. The
gates in `app/CLAUDE.md` are run by hand before a commit, and the one git hook is fast feedback for
whoever ran `pnpm hooks`. Nothing else enforces them.

## `pnpm scan` is two gates, and they are not interchangeable

`scan:secrets` is gitleaks over the whole history; `scan:literals` is `dev/scrub-check.sh` over the
tracked tree. The split is measured: against a canary of seven planted credentials gitleaks caught
the Atlassian token, an `ATBB` Bitbucket token, an AWS key id, a GitHub PAT and a quoted
`db_password`, and **missed both plain `USER_READWRITE_PASSWORD=<human-chosen value>` lines**,
because low entropy defeats its `generic-api-key` rule. That is one of this hangar's four real
credentials and the exact shape a person pastes, so `scrub-check.sh` carries the pattern for it.

`pnpm scan:secrets` fails when gitleaks is absent, while the pre-commit hook skips it. So a machine
without gitleaks gets no history scan except by running `pnpm scan` there and seeing it go red.

## The pre-commit hook

**`app/.husky/pre-commit`** runs both scans on what is STAGED. It calls `gitleaks` by NAME and skips
with a message when it is absent: gitleaks is a per-machine developer tool (`brew install
gitleaks`), not a dependency of this package, and must not block a commit on a machine that never
installed it. `scrub-check.sh` has no such dependency and always runs.

**Nothing installs the hook for you.** `app/pnpm-workspace.yaml` sets `ignoreScripts: true` — no
dependency's install scripts run, the supply-chain defence — and that includes this package's own
`prepare`, which is where husky would normally install itself. So `pnpm hooks` is a manual, once
per clone of this repo. The same file's `minimumReleaseAge` (14 days, in minutes) is the floor every
dependency bump waits for.

## Commit messages are a convention, not a check

The `type(scope): subject` format in `app/CLAUDE.md` is house style for a readable log, and nothing
validates it.

## Rewriting history

**A root rebase cannot run in a live hangar.** `.claude/settings.json`, `clone-colours.sh`,
`clone-terminal.sh` and `hangar.config.yaml` are generated and untracked, but are tracked in the
early commits of this history — so replaying the root commit tries to overwrite the live files and
git refuses. Do it in a throwaway clone and fetch the result back. `git filter-repo` cannot
re-sign; `git rebase --root --exec` re-signs from `commit.gpgsign`.
