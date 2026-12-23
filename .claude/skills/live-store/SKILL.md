---
name: live-store
description:
  Reading the live production household, scenarios, or .portfolio file from a
  local session to run fiscal planning checks, projections, or Monte Carlo
  simulations — and (only with explicit owner authorisation) writing back
  scenarios, household edits, or portfolio updates. Target discovery, ADC
  checks, Bun setup, pure engine/store composition, write guardrails, and Cloud
  Run cache invalidation.
---

# Driving the live GCP store

Production holds the household across two Cloud Firestore Standard databases
(`(default)` and `scenarios` in `europe-north2`) and one Google Cloud Storage
bucket (conventionally `<project-id>-portfolios`). Ignore any legacy local
`.env.prod` or `DATABASE_URL` file from before the GCP migration.

Read-only is the default. Never mutate the live store without explicit owner
authorisation for the specific write.

## Discover target and verify ADC

Deployment identifiers never live in the repository. Discover them via `gcloud`
and verify Application Default Credentials (ADC) before running any SDK code:

```bash
gcloud projects list --format='table(projectId,name)'
gcloud firestore databases list --project="<project-id>" --format='table(name,locationId,type)'
gcloud storage buckets list --project="<project-id>" --format='table(name,location)'
gcloud auth application-default print-access-token >/dev/null
```

- **Never remove `>/dev/null`** from `print-access-token` — doing so prints a
  live `roles/owner` OAuth2 bearer token into stdout and session transcripts.
- `gcloud` CLI credentials and ADC
  (`~/.config/gcloud/application_default_credentials.json`) are separate tokens.
  `gcloud storage ls` can succeed while SDK calls via `src/db/client.ts` fail
  with `400 invalid_grant: reauth related error` (or with permission errors on a
  multi-account machine if ADC is logged into a different account than
  `gcloud`).
- If `application-default print-access-token` reports
  `Reauthentication required`, stop and ask the owner to run
  `gcloud auth application-default login` (and
  `gcloud auth application-default set-quota-project "<project-id>"` if
  prompted).
- In sandboxed environments, both `gcloud` (needs writable `~/.config/gcloud`)
  and live SDK calls (need network access and ADC) must run outside the sandbox.

## Read-only access and running the model

Run scripts from the repository root so Bun resolves `@/*` via `tsconfig.json`.
Use `bun --no-env-file` so Bun does not auto-load `.env.local` (which sets
`FIRESTORE_EMULATOR_HOST`, `STORAGE_EMULATOR_HOST`, and the demo project/bucket
names), and still delete those emulator and database-override variables
in-process before the first `getDb()` call in case the shell exported them.
Leaving `STORAGE_EMULATOR_HOST` set alongside `EXACTIS_USE_LIVE_GCP=1` silently
disables CRC32C validation and routes Storage to the emulator.

Never put `EXACTIS_USE_LIVE_GCP=1` in `.env.local`, tests, or any committed
file, and never `export` it into a shell session (a later `bun dev`, `bun test`,
or `bun run restore` would inherit it).

Do not import `src/store/*` or `src/actions/*` in standalone Bun scripts: they
import `"server-only"` and Next.js request/cache primitives (`next/cache`,
`requireSession`). In read-only scripts, do not import write helpers. Compose
the pure `src/db/`, `src/data/`, `src/lib/`, and `src/engine/` layers directly
via stdin so quotes do not break and no scratch file is left behind:

```bash
bun --no-env-file - <<'EOF'
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.STORAGE_EMULATOR_HOST;
delete process.env.FIRESTORE_HOUSEHOLD_DATABASE;
delete process.env.FIRESTORE_SCENARIOS_DATABASE;
process.env.EXACTIS_USE_LIVE_GCP = "1";
process.env.GOOGLE_CLOUD_PROJECT = "<project-id>";
process.env.EXACTIS_PORTFOLIO_BUCKET = "<bucket-name>";

const { getDb } = await import("./src/db/client.ts");
const { listScenarios, readLatest } = await import("./src/db/household.ts");
const { readLatestPortfolio } = await import("./src/db/portfolio.ts");
const { soundKept } = await import("./src/data/household.ts");
const { upcast } = await import("./src/data/shapes.ts");
const { cashFlow } = await import("./src/engine/cash-flow.ts");
const { futureOf, futuresOf, readingOf, runLength } =
  await import("./src/engine/futures.ts");
const { project } = await import("./src/engine/projection.ts");
const { readPortfolioSnapshot } = await import("./src/lib/portfolio-file.ts");

const db = getDb();
const latest = await readLatest(db, ""); // "" = household; non-empty = scenario
const scenarios = await listScenarios(db);
const portfolio = await readLatestPortfolio(db);

if (latest !== null) {
  // `household` is the resolved model for src/engine/*; `kept` is the stored shape.
  const { household, kept } = soundKept(upcast(latest.household));
  const points = project(household.accounts, household.schedule, household.plan);
  const deterministic = futureOf(points, {
    accounts: household.accounts,
    plan: household.plan,
    schedule: household.schedule,
  });
  const monthFlow = cashFlow(household.accounts, household.schedule, {
    at: household.plan.from,
    plan: household.plan,
  });
  if (!("short" in household.spread)) {
    const futures = futuresOf(household.accounts, household.schedule, {
      plan: household.plan,
      spread: household.spread,
    })
      .take(runLength)
      .toArray();
    const reading = readingOf(futures);
  }
}
if (portfolio !== null) {
  const snapshot = readPortfolioSnapshot(portfolio.content, portfolio.fileName);
}
process.exit(0);
EOF
```

### Operational details and traps

- **Exit explicitly:** always end one-shot scripts with `process.exit(0)` so
  Firestore's gRPC keep-alive channels do not hold the event loop open.
- **Bun path:** if `bun` is not on the non-interactive `PATH`, invoke
  `~/.bun/bin/bun` directly.
- **0-indexed months:** `Month.month` is `0`–`11` (`0` = January, `11` =
  December). Off-by-one month numbers silently read the wrong close or corrupt
  dates.
- **Engine input:** `src/engine/*` (`project`, `cashFlow`, `futuresOf`) runs on
  the resolved `household`, not `kept` — passing `kept` would omit derived State
  Pensions, milestone timings, and linked-account rates. Preview a scenario over
  the household with
  `soundKept(planOver(baseline.kept, scenario.kept, forkOf(first.household)))`
  from `src/lib/plan-over.ts`.
- **Available pure readers:**
  - `src/db/household.ts`: `readLatest`, `readFirst`, `readClosed`,
    `readCloses`, `readAsOf`, `readHighestNext`, `listScenarios`
  - `src/db/portfolio.ts`: `readLatestPortfolio`, `readLatestPortfolioVersion`
  - `src/lib/portfolio-file.ts`: `readPortfolioSnapshot`, `readPortfolioFeed`,
    `readPortfolioTargets`
- **Read failure modes:**
  - `upcast(...)` throws `Refusal` if the local checkout is behind production's
    `currentShape` (`src/data/shapes.ts`) — pull `main`; never strip fields.
  - Historical `readClosed`/`readCloses` or older scenarios can throw `Refusal`
    in `soundKept` if validation rules tightened since they were saved — wrap
    with `answerOf(...)` (`src/lib/answer.ts`) or fall back to
    `balancesIn`/`sourcesIn` (`src/data/household.ts`).
  - An empty store (`latest === null`) falls back to
    `nothingKeptIn(monthBefore(thisMonth()))`.
- **Env vars not needed:** reads, projections, and scenario writes do not need
  `HOUSE_PRICE_REGION`, `SESSION_PASSWORD`, or `APP_PASSWORD_HASH`. Only fresh
  Land Registry HPI pulls need `HOUSE_PRICE_REGION` (kept in Secret Manager
  `house-price-region`, never in the repository).

## Authorised write-back

Before running any write script, confirm `<project-id>`, `<bucket-name>`, target
branch/scenario, current `version`, and a dry-run summary of the change with the
owner.

### Guardrails live in code, not IAM

Cloud Run's runtime service account is IAM-locked to append-only `create` on
`(default)` and `objectCreator`/`objectViewer` on GCS, whereas a local owner ADC
typically holds `roles/owner`. Never call raw Firestore or GCS mutation methods
(`delete`, `recursiveDelete`, `tx.update`, `tx.delete`, `bucket.file(...).save`)
directly; always enforce the app's invariants in code:

- **Validate and strip before writing:** read the latest version, run
  `upcast(...)`, build the updated `Kept`, and pass
  **`soundKept(updated).kept`** (not the raw `updated` object, so Zod strips
  stray keys such as `shape`) to `keepAfter(...)` in `src/db/household.ts`.
- **`keepAfter` branch semantics:** on `scenario === ""`, `keepAfter` runs an
  append-only `tx.create()` transaction on `(default)` and honours
  `portfolioVersion` gating; on a scenario branch, `portfolioVersion` is ignored
  and `branches/{branchId}` is updated via `tx.update()`.
- **Existing scenario edits:** refuse when `latest.decided !== undefined`
  (matching `amend` in `src/store/household.ts`). `writeScenarioAfter`
  unconditionally resets `latestDecision: null` and would otherwise silently
  reopen an adopted or rejected scenario.
- **Creating a scenario (preferred for proposals):** a single `keepAfter` with
  edited data as version 1 breaks Compare and Adopt. Match `createScenario`
  (`src/actions/scenarios.ts`) in four steps:
  1. Validate `const scenario = scenarioName.parse(name)`
     (`src/data/schemas.ts`, trimmed 1–40 chars, single-line) and verify
     `(await readLatest(db, scenario)) === null`.
  2. Reserve a disjoint ID range:
     `const next = Math.max(base.next, await readHighestNext(db)) + 2_000` (must
     stay `<= 1_000_000`).
  3. Write the **unmodified** baseline as version 1 so `readFirst` records the
     fork's account IDs for `forkOf` / `planOver`:
     `await keepAfter(db, { scenario, version: 0 }, soundKept({ ...base, next }).kept)`.
  4. Allocate any newly added record IDs from `next` (advancing `next` past
     them) and write the edited `Kept` as version 2:
     `await keepAfter(db, { scenario, version: 1 }, soundKept(edited).kept)`.
- **Scenario decisions and deletes:**
  - Before `decideScenario`, check `latest.decided === undefined` and validate
    the reason with `decisionReason.parse(...)` (`src/data/schemas.ts`). Never
    call `decideScenario(..., { decision: "adopted", ... })` as a substitute for
    adopting in the web UI — it only marks the scenario branch without running
    `planOver`, updating the household, or reweighting `.portfolio`.
  - `dropScenario` is **permanently destructive** (no `version` check, no
    decided-scenario guard, immediate `recursiveDelete`). Confirm the exact
    scenario name and whether it carries a decision before calling it.
- **`.portfolio` write-back:**
  1. Mutate via `src/lib/portfolio-file.ts`, verify
     `content.byteLength <= maxPortfolioBytes` (`src/data/portfolio.ts`, 4 MB)
     and round-trip readability via `readPortfolioSnapshot`, and reuse
     `stored.fileName` on in-place edits (or sanitize new filenames).
  2. Re-verify `afterVersion` immediately before calling
     `keepPortfolioAfter(db, afterVersion, { content, fileName })` in
     `src/db/portfolio.ts`: the GCS upload runs before the Firestore transaction
     checks `afterVersion`, so a stale write leaves an orphaned immutable blob.
  3. Sync `household.targets` afterward (matching
     `syncHouseholdTargetsFromBytes` in `src/store/portfolio.ts`:
     `readPortfolioTargets(content)`, `effectiveSyncedOn(...)`,
     `areTargetsEquivalent(...)`, `holdWhileLive(...)`, `soundKept(...)`, and
     `keepAfter(db, { portfolioVersion: kept.version, scenario: "", version }, validated.kept)`)
     so CMA derivation, linked-account rates, Assumptions, Month end, and
     Cogitator stay in sync.

### Cloud Run cache invalidation

Pages read through `"use cache: remote"` (`cacheLife("hours")`) in
`src/store/household.ts` and `src/store/portfolio.ts`, invalidated via
`updateTag(...)` only when writes run inside the Next.js server.

An out-of-band write to Firestore or GCS will not be overwritten by the web app
(server actions always read fresh and check `version`), **but** a warm Cloud Run
instance can keep serving the prior cached view until it scales to zero or the
cache expires. To make an out-of-band write visible immediately in the UI, roll
a fresh Cloud Run revision:

```bash
gcloud run services update exactis \
  --region=europe-north2 \
  --project="<project-id>" \
  --update-labels="cache-flush=$(date -u +%Y%m%d%H%M%S)" \
  --format=none \
  --quiet
```

- Pass **only** `--update-labels` (never `--labels`, `--set-env-vars`,
  `--set-secrets`, or IAM/ingress flags such as `--allow-unauthenticated` or
  `--no-invoker-iam-check`).
- Do **not** pass `--to-latest` to `gcloud run services update` (it is an
  invalid flag there; traffic already routes to `LATEST` by default — use
  `gcloud run services update-traffic exactis --to-latest ...` only if traffic
  was previously pinned).
- Rolling a revision also re-resolves `:latest` Secret Manager bindings
  (`docs/deploying.md`).

## Public-repository safety

Every rule in `AGENTS.md` under "VERY IMPORTANT: this repository is public"
applies in full:

- Report live figures, counts, logs, and errors to the owner in the session
  only. Never place them — or any real project ID, bucket name, account email,
  `.run.app` URL, or `HOUSE_PRICE_REGION` — into code, comments, tests,
  fixtures, docs, commit messages, or pull requests.
- Keep live household JSON and `.portfolio` bytes in memory only: never dump
  them to workspace files or persistent `/tmp` files, and never leave probe or
  scratch scripts in the repository.
- Never author fixtures, tests, or seed data while the live store is open, and
  report any real-household verification mentioned in commits or pull requests
  as pass or fail only, with no counts.
