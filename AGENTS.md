<!-- prettier-ignore-start -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- prettier-ignore-end -->

# VERY IMPORTANT: this repository is public

Everything that reaches GitHub is published for good: code, comments, tests,
fixtures, docs, screenshots, commit messages, branch names, issues, pull
requests, reviews and comments, anything a bot posts on your behalf, and the CI
logs, which print every commit message in full. These rules come before every
other rule in this file.

- Nothing about a real person or the real household goes into the repository or
  onto GitHub: identity, ages or birth years, places, property, vehicles,
  employers, pension schemes, providers, funds, or any money figure. Nothing
  derived from them either: sums, monthly or yearly splits, payoff months, plan
  lengths, years worked out from an age, or ratios.
- Invent every fixture, test value and piece of seed or demo data from scratch.
  Never copy real figures, and never round, scale, shift or otherwise transform
  them into test data: a transformed real value is still real, so a series moved
  by a constant keeps its real steps and a rounded total is still the real
  total. Do not open the live store, the balances sheet, an export or another
  planning tool while writing fixtures, tests or seed data. Published data that
  is the same for every household, such as tax bands or a price index, may be
  real; which of it applies to this household may not. Fictional people get
  names and birth years with no link to anyone real.
- A check against the real household is done read only, on this machine, and
  reported as pass or fail only, with no counts. Figures, logs and errors from
  the real store go to the owner in the session, never into a commit message,
  PR, comment or anything else that is pushed.
- Screenshots use fixture data only. A branch pushed just to deliver a file is
  public, and deleting it unpublishes nothing.
- A value that belongs to the deployment rather than the code, such as the house
  price region, is read from the environment. Its value never appears in the
  code, a test or a comment; `.env.example` lists it empty.
- If real data is already on GitHub, stop and tell the owner in the session. Do
  not commit, comment or open an issue about it.
- Before every commit and every PR, read the diff, the message and the PR body
  for anything above. When unsure whether something is real, leave it out and
  ask the owner.

# Working agreements

This file is the source of truth for how work is done here. It is checked in, so
it travels between machines; agent memory does not. Never let a convention that
matters live only in memory — put it here, or in a skill under `.claude/skills/`
when it applies only sometimes. Conventions only, never household facts.

- Propose the commit split before starting work that spans more than one
  decision.
- History is audited after the fact. Expect to be asked to confirm minimum diff
  surface and true atomicity.
- "Accepted" on a review finding means acknowledged and closed. It is not an
  instruction to go and fix it.
- Work lands by pull request, merged by rebase once CI is green: the check job
  at the tip and a commit job for every commit beneath it. Merge and squash
  commits are disabled in the repository settings. Branch protection is
  deliberately not used, so CI is the gate and the discipline is the lock.
- Node is pinned in `.node-version`, the only place the version is written.
  `engines.node` is a separate statement, the range the package supports, and
  Renovate is held to it.

# Code style

`tsconfig.json` is strict well beyond `strict`. Read it before assuming a
default. `lib` is ES2025, so an API newer than that is a type error rather than
a runtime one.

ESLint runs `strictTypeChecked` and `stylisticTypeChecked` at
`--max-warnings 0`. The rules most often tripped over:

- Type-only imports must be written `import type`, on their own line.
- Every function needs an explicit return type, not only exported ones.
  Contextually typed callbacks are exempt.
- A type assertion from `any` or `unknown` is rejected. Parse or narrow instead.
- A `switch` over a union must be exhaustive.
- A number in a boolean position is an error, because `{items.length && <x/>}`
  renders a literal `0`.
- perfectionist sorts imports and object keys naturally. Write them sorted.
- Booleans are prefixed `is`, `should`, `has`, `can`, `did` or `will`; type
  parameters start with `T`; unused bindings need a leading underscore.
- Every `eslint-disable` needs a `-- reason` description.
- Tailwind class names are resolved against `src/app/globals.css`. An unknown
  class, two classes setting the same property, and a class built from string
  pieces are errors.

ESLint reads only code. JSON and YAML, `package.json`, `renovate.json` and the
workflows among them, are formatted by Prettier and not linted. knip fails on an
unused dependency, export or file.

The `.mjs` config files stay outside the TypeScript program. ESLint loads a
`.ts` config only through jiti or an unstable flag, and neither is worth a
moving part on every invocation.

`node_modules` is not hoisted (`linker = "isolated"` in `bunfig.toml`), so an
import of a transitive dependency fails with `ERR_MODULE_NOT_FOUND` by design.
Declare the package in `package.json`; never reach through whatever pulled it
in.

Prettier owns formatting. Run `bun run format` rather than hand-aligning
anything.

Tests run on Vitest with jsdom and Testing Library, colocated as
`*.test.ts`/`*.test.tsx`. `globals` is off, so `describe`, `it` and `expect` are
imported. A test that asserts nothing fails, and test order is shuffled.

- Console output during a test fails that test, on every method that emits and
  wherever in the file it comes from. A `console.log` left in prints nothing and
  goes red.
- Do not silence the guard. Reassigning, restoring or re-mocking a console
  method is detected and reported as tampering.
- To assert on console output, call `takeConsoleOutput()` from
  `vitest.setup.ts`. It returns the running test's lines and clears them.
- Unit tests run under `pool: "threads"` with `isolate: false` across three
  `sequence.groupOrder`-separated projects in `vitest.config.mts`: `node`
  (`*.test.ts`, `environment: "node"`), `node-isolated` (the two files that mock
  GCP SDKs directly or call `vi.resetModules()`, `isolate: true`), and `dom`
  (`*.test.tsx` plus the `renderHook` suites
  `src/hooks/use-{editor,remover,sender}.test.ts`, `environment: "jsdom"`).
  Separating `node` and `dom` by `groupOrder` keeps workers from tearing down
  and rebuilding `jsdom` whenever `sequence.shuffle` interleaves files across
  environments.
- Under `isolate: false`, Vitest resets its mock registry between files while
  keeping evaluated importers cached, so per-file `vi.mock()` factories split
  spy identity across files. Shared framework mocks and `{ spy: true }` module
  spies live as worker-cached singletons in `vitest.mocks.node.ts` and
  `vitest.mocks.dom.ts` (`restoreMocks: true` restores spied exports to their
  real implementations after each test). Add new action/store stubs or shared
  spies there rather than writing per-file `vi.mock()` factories, and use
  `vi.spyOn` for object methods such as `toast.add`.
- `vitest.setup.ts` lazy-loads `@testing-library/*` only when `document` exists,
  clears `localStorage` and `sessionStorage` in `beforeEach`, re-arms the
  console guard in `beforeAll`, and fast-paths `window.getComputedStyle` when
  stylesheets contain only custom properties (falling back to `jsdom` for
  pseudo-elements, `[popover]`, and author CSS rules).

`e2e/` is a second suite, run by `bun run test:e2e`. It serves the last
`bun run build` directly via `.next/standalone/server.js` (with every GCP
environment variable poisoned so local ADC credentials can never be reached) and
drives it over HTTP, as a browser with JavaScript off would, so it reaches what
the unit suite mocks: the proxy as Next runs it, a server action posted from a
form, and the cookie that action sets. It needs a build, so it runs in CI after
one rather than in a hook. Anything the server writes to stderr fails it, as
console output fails a unit test.

Unit tests (`bun run test:coverage`) stay pure in-process and Java-free using
the strict invariant-checking in-memory Firestore and GCS fake in
`src/db/memory.fixture.ts`, so pre-push hooks and per-commit CI runners need no
emulator or JDK.

# Components

`src/components` has three layers, and the dependency arrows only ever point
downwards:

- `ui/` is vendored. Every byte is what `shadcn add --overwrite` writes, and
  nothing in it is edited, ever - not to format it, not to satisfy a rule, not
  to prune an export nothing imports. Prettier, ESLint and knip are switched off
  over it, because holding upstream's code to conventions written for ours cost
  187 hand-edits that the next overwrite discarded anyway. tsc and `next build`
  still type check it like any other directory, so what is off is style rather
  than correctness.
- `kit/` is ours, and is the only thing allowed to import from `ui/`. A wrapper
  re-exports exactly the names the app uses, so upstream churn in the rest
  cannot reach a screen. Most are one re-export; one becomes a real component
  when it has something to add, as `badge` does for the `positive` and `caution`
  tones. Held to every gate, at 100% coverage.
- `app/` is the app's own composed components, tiered by atomic design into
  `atoms/`, `molecules/`, `organisms/` and `templates/`, with the routes in
  `src/app` as the fifth tier. A component composes what is below it, never
  above, and only an organism composes beside it. It talks to `kit/`, never to
  `ui/`.

`src/components/README.md` is the map: which component sits in which tier, how
to place a new one, and what enforces each rule. It carries the detail so this
file does not have to restate it.

`no-restricted-imports` enforces all three rules rather than trusting them - the
vendored boundary, the tier direction, and the same-tier edge that only
organisms get - and it bars a relative import in a component so that `@/` is the
one spelling those bans have to read. `bun run cycles` covers the loop that the
organisms' freedom makes possible. That check is oxlint rather than an ESLint
rule, because `import/no-cycle` cost 76% of the lint's rule time; it carries a
canary proving it can still fail, since a cycle checker that resolves nothing
reports a clean tree. A customisation that has to survive belongs in the
wrapper, never in the vendored file, and taking a component by hand means
`shadcn add`, nothing more: no formatting pass, no return types, no pruning.

The premise that `ui/` is byte-identical to the registry is what the exemptions
rest on, so it is checked weekly by `.github/workflows/vendor.yml` rather than
assumed. On drift it opens a pull request.

# The model

`src/engine/README.md` is the specification of the model: the rules of a month
and of a run, each with its reason, stated once under a heading of its own. A
rule changes there, in the code that holds it and in its test, in the same
commit. The comments above `cashFlow`, `project` and `drawnFrom` say what each
takes, hands back and does in what order, and name the sections that say why. A
comment added or changed beside code a section specifies, in `src/engine`,
`src/lib` or `src/data`, says what that code does and leaves the reason to the
section, since a rule stated in four places drifted in the one a change missed.
`README.md` and `TODO.md` point at it rather than restating it: the one tours
the app around the engine, and the other lists what the model does not yet hold.

# Store schema and indexes

There are no SQL migrations. Changes to the household document shape append a
step to `src/data/shapes.ts` so older versions carry forward on read and older
builds refuse newer shapes.

Persistence is split across two Firestore Standard databases and one GCS bucket:

- `(default)` holds append-only `household_versions` and `portfolio_versions`
  documents keyed by zero-padded 10-digit version numbers (`pad10`). The Cloud
  Run runtime service account has append-only IAM (`get`, `list`, `create` — no
  `update` or `delete`), so code targeting `(default)` must only create new
  documents via `tx.create()` and never update or delete them.
- `scenarios` holds mutable scenario `branches`, version `streams` and
  `tombstones`. Deleting a scenario atomically records a tombstone and removes
  the branch summary before calling `recursiveDelete` on the stream.
- Binary `.portfolio` blobs are written to unique GCS paths
  (`portfolio/{pad10(v)}-{uuid}.portfolio`) with `ifGenerationMatch: 0` before
  their `portfolio_versions` metadata document is created, and downloads pin the
  recorded `generation`. Runtime IAM grants object-create and object-view only.
- `src/db/client.ts` (and `src/backup/gcp.ts` for restore) fail closed unless
  `EXACTIS_USE_LIVE_GCP=1` is set (Cloud Run only) or both
  `FIRESTORE_EMULATOR_HOST` and `STORAGE_EMULATOR_HOST` are present;
  `runBackupCli` also authorizes live GCP when Cloud Run sets `CLOUD_RUN_JOB`.
  Never set `EXACTIS_USE_LIVE_GCP=1` in tests or local dev config. Unit tests
  for `src/backup/` stay Java-free and `age`-binary-free using
  `src/backup/memory.fixture.ts` and `/bin/sh` stubs.

Any new Firestore query that requires a composite index must be added to
infrastructure-as-code and applied before the commit that runs the query lands
on `main`. Keep `src/db/memory.fixture.ts` aligned with real Firestore and GCS
invariants (valid doc IDs, no `undefined` or nested arrays, 1 MiB document
limit, reads before writes in transactions, inequality-first `orderBy`,
append-only `(default)` WORM, and GCS `ifGenerationMatch: 0` / generation
checks).

# Commit hygiene

Conventional Commits, and every commit carries a scope. A bare `type:` header
does not appear in this history and should not be the first.

The scope names the surface touched, not the reason for the change: `ts`,
`lint`, `hooks`, `format`, `deps`, `workflow` for the config files, `ui`,
`theme`, `accounts`, `auth`, `projection` for the app, `vendor` for the vendored
components and the terms they are kept on. The vocabulary is open-ended and
grows with the codebase, so a commit touching a surface none of the existing
names cover brings a new one. What it must not do is give a surface a second
spelling, because then neither name finds the whole story. Read the vocabulary
back off the history before inventing a name.

The type states the kind of change, and it is read against the diff rather than
against the subject. A `docs:` commit that edits source, a `style:` one that
changes behaviour, a `feat:` one that only moves code: each took its type from
what the commit was about rather than from what it did, and each is usually a
commit that should have been two.

commitlint checks the type, the subject, the body and the header length, and
rejects a scope that is missing or upper-case. That the type and the scope are
the right ones is not machine-enforced, and no scope enum is set to make it so,
because the vocabulary is open by design.

The hooks also hold every commit message, every added line, every push and
Claude's `gh` and `git` commands against `.private-terms`, a local, gitignored
list at the root of the main checkout, one term per line. Keep it current with
every real name, place and figure the household's data holds, since a value
missing from it passes. It catches literal values only, so the "VERY IMPORTANT"
rules on this repository being public still apply in full. Never commit the
list, and never print it.

- One decision per commit. Split scaffolding from the deliberate change layered
  on top.
- Minimum diff surface. Formatter sweeps, drive-by renames and unrelated tidying
  get their own commit or do not happen.
- Every commit stands alone. Regenerate `bun.lock` per commit. Checking the
  whole series is not a step before pushing: the commit job owns that, and owns
  it better, because it takes the range as a matrix and gives every commit a
  runner of its own, so a series costs the time of its slowest commit where a
  local walk costs the sum of all of them. The local equivalent is throwaway
  worktrees, one per commit - `git worktree add` at each, then
  `bun install --frozen-lockfile` and every gate the hook runs - and they have
  to run one after another, since worktrees checked side by side report failures
  that are not there. Reach for that when an answer is needed without a push,
  not on the way to one.
- Drop verification artefacts before the work lands: smoke-test files, scratch
  scripts, probe commits. Never fold them into a real commit.
- The body says what was decided, what was rejected and why, and what was
  verified (against the real household: pass or fail only). Not a restatement of
  the diff.
- Fix a wrong commit by amending or rebasing it, not with a follow-up `fix:`.
  Ask first before rewriting a commit you did not create in this session.

## Never commit red

The pre-commit hook already blocks unformatted, unlinted and mistyped code, a
cycle in the import graph, and a dependency or export nothing uses. The suite
under coverage is the one check not in it: that is `.husky/pre-push`, which runs
it once for a series rather than once for every commit in one. So what matters
here is what neither hook reaches:

- IMPORTANT: never use `--no-verify`. CI runs the same checks on every push and
  pull request, so bypassing the hook defers the failure rather than avoiding
  it.
- `git rebase` does not re-run the hook, and nor does `git cherry-pick`. After
  reordering or amending, every commit in the series must still be green, not
  only the tip. The pre-push hook does not stand in for that: it runs the suite
  at the tip, so a middle commit can be red under a green push. The commit job
  is what finds it, and that is where the check belongs rather than a gap in
  front of it - a red middle commit blocks the merge whether or not anything
  local saw it first.
- Never suppress a diagnostic to clear a check, and never delete, skip or
  `.only` a test or loosen an assertion to match behaviour that is broken. A
  skipped test reports nothing, which is worse than red.
- Coverage is 100% per file. Reaching it by widening `coverage.exclude` is the
  same act as deleting a test. The single standing exception is
  `src/components/ui`, which is vendored rather than written here: covering it
  would mean testing upstream's API rather than this app's, and what stands in
  for the claim is the weekly check proving those files are upstream's
  unaltered. Anything that argues for a second entry is almost certainly a
  missing test.

# Skills

Knowledge that applies only sometimes lives in `.claude/skills/`, loaded when
the task calls for it rather than every session:

- `shadcn-add`, for adding or updating a shadcn component. The short version:
  the generated file is vendored untouched and the work is the wrapper in
  `src/components/kit`, and a dependency lands with the first file that imports
  it.
- `lint-stack-upgrade`, for bumping ESLint or TypeScript or enabling a further
  `react/` or `import/` rule. The short version: peer ranges are enforced by
  nothing here, and TypeScript 7 cannot lint here at all.
- `live-store`, for checking the real household, running fiscal planning or
  projections against production, or (with explicit owner authorisation) writing
  scenarios or updates to the live Firestore and Cloud Storage store. The short
  version: discover `<project-id>` via `gcloud`, verify ADC, use
  `bun --no-env-file` and clear emulator vars before `getDb()`, compose
  `src/db/` + `src/data/` + `src/engine/` instead of `src/store/`, follow the
  app's scenario/portfolio write invariants, and roll a Cloud Run revision after
  out-of-band writes.

# Next config traps

Verified against the installed package, not from memory. Several are silent:

- `experimental.ppr` still has a deprecated type and still passes the config
  schema, so a TypeScript config compiles clean and then `next build`
  hard-throws. It merged into `cacheComponents`. This is the likeliest trap
  here, because nothing catches it before runtime.
- `devIndicators.buildActivity` and its siblings are stripped with no warning at
  all: that schema object is non-strict, so unknown sub-keys vanish rather than
  being reported.
- An unknown top-level key warns but does not fail, so a typo survives a build.
- The `eslint` key was removed in 16. In a typed config it is a `TS2353` and the
  build exits 1.
- `middleware.ts` is now `proxy.ts`, and the named export `middleware` is now
  `proxy`. There is no edge runtime for it.
- Never set `typescript.ignoreBuildErrors`, and never set
  `experimental.useTypeScriptCli: false`. The legacy in-process checker discards
  diagnostics in files matching `spec`/`test`/`__tests__`, so type errors in
  tests disappear from `next build` entirely.
