# Standing holds

Each one is a package `pnpm outdated` offers and a sweep must not take. It fails **silently** if
taken anyway, and that is why it is written down. `pnpm deps:survey` measures the unblock fact on
every run (`dev/deps-survey.ts`, `TS_PEER_HOST`).

## TypeScript stays inside typescript-eslint's `typescript` peer

`typescript-eslint` declares a `typescript` peer range with an upper bound (`<6.1.0` at the time of
writing), and no major of it exists that admits TypeScript 7.

- **How it fails**: nothing in this repo sets `strict-peer-dependencies`, so pnpm installs across a
  violated peer with a warning. `pnpm lint` then runs against a parser that was never built for
  that compiler. Install succeeds, the gates may even pass, and the lint results cannot be trusted.
- **What moves anyway**: TypeScript patch releases inside the peer range. The survey's TypeScript
  line _is_ that range, so a 6.0.x patch shows up under TAKE like any other package.
- **Pin it exact**: `^6.0.3` would admit 6.1.
- **Unblocks when**: a `typescript-eslint` release past the floor peers a range that admits the
  next TypeScript major. That is a migration: read TypeScript's breaking changes, check
  `tsconfig.json`'s flags (`erasableSyntaxOnly`, `verbatimModuleSyntax`) and move both packages in
  one commit.

## Not a hold: `@types/node`

It tracks the runtime major in `.nvmrc` (and `app/.nvmrc`, and `engines.node`), so newer majors
are never offered. Moving Node itself is a separate decision covering all three files plus
`@types/node`, and it is never part of a sweep.
