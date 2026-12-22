# Deploying

## Cloud Run and IAP

Production runs as a single Cloud Run v2 service (`exactis`) in `europe-north2`
(`min = 0`, `max = 1`, 1 vCPU / 1 GiB RAM, 60s timeout, HTTP/1.1), built from
the multi-stage standalone Next.js `Dockerfile`:

- **Direct Cloud Run IAP** sits in front of the app's own password with IAM
  invoker enforcement enabled (`invoker_iam_disabled = false`, fail-closed), so
  only an allowlisted Google account can invoke the service at all.
- Bookmark one canonical `*.europe-north2.run.app` URL so `__Host-` session
  cookies are not split across hostnames. Do not enable PWA
  `display: standalone` while behind IAP, as iOS isolates standalone WebKit
  storage and breaks IAP OAuth flows.
- Runtime flags on Cloud Run set `EXACTIS_USE_LIVE_GCP=1`,
  `GOOGLE_CLOUD_PROJECT`, `EXACTIS_PORTFOLIO_BUCKET`,
  `FIRESTORE_HOUSEHOLD_DATABASE=(default)`, and
  `FIRESTORE_SCENARIOS_DATABASE=scenarios`.

## Store (Firestore and Cloud Storage)

Two Cloud Firestore Standard databases and one Cloud Storage bucket in
`europe-north2` hold the store:

- **`(default)` database** — append-only `household_versions` (gzipped UTF-8
  JSON) and `portfolio_versions` metadata, keyed by zero-padded 10-digit version
  numbers. The runtime service account holds a custom append-only role (`get`,
  `list`, `create` — no `update` or `delete`), so application code cannot alter
  or erase committed history.
- **`scenarios` database** — mutable/deletable scenario `branches`, version
  `streams` and `tombstones`. Runtime IAM confines mutations and deletes here.
- **Portfolio bucket** (`<project-id>-portfolios`) — uniform bucket-level
  access, 30-day Soft Delete, and runtime IAM restricted to `objectCreator` and
  `objectViewer`. Each `.portfolio` snapshot writes to a unique
  `portfolio/{pad10(v)}-{uuid}.portfolio` path with `ifGenerationMatch: 0` and
  CRC32C validation; reads pin the recorded object generation.
- **Composite indexes** — provisioned in infrastructure-as-code on both
  `(default)` `household_versions` and `scenarios` `versions` before any
  application deploy that queries them:
  `(rateSet ASC, savedAt DESC, version DESC)` and `(rateSet ASC, version ASC)`
  (with single-field index exemptions on `householdGz` and `closeStarts`).
- **Backups and restore caveat** — Firestore runs with 7-day PITR, 14-week
  weekly scheduled backups and delete protection, paired with off-GCP encrypted
  backups. After any out-of-band PITR or backup restore, roll a fresh Cloud Run
  revision to flush Next.js's in-memory `"use cache: remote"` cache.

## CI/CD (Keyless Cloud Run Deploys)

`.github/workflows/ci.yml` deploys automatically on pushes to `main` (and on
manual `workflow_dispatch`) after `check`, `range` and `commit` all succeed:

1. **`build-image`** holds zero GCP credentials (`contents: read`,
   `deployments: read`). It finds the SHA of the last successful `production`
   deployment, runs `scripts/deploy-ignore.sh` to skip changes that cannot reach
   the container image (docs, tests, workflows, inert dev-tooling bumps; forced
   on `workflow_dispatch`), builds the `linux/amd64` container image, and
   uploads only the image tarball artifact.
2. **`deploy`** runs in the `production` GitHub Environment (deployment branch
   policy restricted to `main`, `concurrency` group `deploy-production` with
   `cancel-in-progress: false`). It does not check out the repository or run
   Bun/Node code: it downloads the tarball artifact, exchanges a GitHub OIDC
   token via Workload Identity Federation (`google-github-actions/auth`), pushes
   the image to `europe-north2-docker.pkg.dev/<project-id>/exactis/exactis`, and
   updates Cloud Run to the pushed `@sha256:...` digest with
   `--update-labels=git-sha=<sha>`.

Configure these three Environment secrets on the `production` GitHub Environment
before enabling deploys (stored under `secrets.*` rather than `vars.*` so GitHub
Actions masks the project ID, project number and deployer identity in public CI
logs; the workflow also redacts `.run.app` URLs from `gcloud` output):

- `GCP_PROJECT_ID` — target GCP project ID (`<project-id>`)
- `GCP_WIF_PROVIDER` — full Workload Identity Provider resource name
  (`projects/<project-number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`)
- `GCP_DEPLOY_SERVICE_ACCOUNT` — deployer service account email
  (`exactis-deploy@<project-id>.iam.gserviceaccount.com`)

## Secrets and Zero-Downtime Rotation

`SESSION_PASSWORD`, `APP_PASSWORD_HASH` and `HOUSE_PRICE_REGION` live in Google
Secret Manager (`session-password`, `app-password-hash` and
`house-price-region`) and are mounted as `:latest` environment variables on
Cloud Run.

Always strip trailing newlines when adding a secret version:

```bash
read -rs SECRET && printf '%s' "$SECRET" \
  | gcloud secrets versions add session-password \
      --project="<project-id>" \
      --data-file=-
```

Because Cloud Run resolves `:latest` only when a container starts, rotating
`SESSION_PASSWORD` (`session-password`) or `APP_PASSWORD_HASH`
(`app-password-hash`) to sign everyone out immediately takes five steps:

1. Add the new secret version with `printf '%s'` (no trailing newline).
2. Record the current ready revision:
   ```bash
   OLD_REV="$(gcloud run services describe exactis \
     --region=europe-north2 \
     --project="<project-id>" \
     --format='value(status.latestReadyRevisionName)')"
   ```
3. Force a new revision without `--set-secrets` (passing `--set-secrets` for one
   secret replaces the service's other secret bindings):
   ```bash
   gcloud run services update exactis \
     --region=europe-north2 \
     --project="<project-id>" \
     --update-labels="rotated-at=$(date -u +%Y%m%d%H%M%S)" \
     --to-latest \
     --quiet
   ```
4. Confirm 100% traffic is on the new revision and existing browser cookies
   redirect to `/login`.
5. Delete the old revision and destroy the old secret version:
   ```bash
   gcloud run revisions delete "$OLD_REV" \
     --region=europe-north2 \
     --project="<project-id>" \
     --quiet
   gcloud secrets versions destroy "<OLD_VERSION>" \
     --secret=session-password \
     --project="<project-id>" \
     --quiet
   ```

## Local Development (Firebase Emulators)

Local `bun dev` runs against the Firebase Firestore and Cloud Storage emulators
rather than a remote database. Prerequisites: Bun (`packageManager`), Node
(`.node-version`), OpenJDK 27 (`java-27-openjdk-headless`), and the Firebase
CLI.

1. Copy `.env.example` to `.env.local` and set `SESSION_PASSWORD`,
   `APP_PASSWORD_HASH` (throwaway password, per `.env.example`) and
   `HOUSE_PRICE_REGION`. Leave `EXACTIS_USE_LIVE_GCP` unset so
   `src/db/client.ts` refuses live GCP even if local gcloud ADC is logged in.
2. Start the emulators with gitignored persistence under `.emulator-data/`:
   ```bash
   firebase emulators:start --project demo-exactis --only firestore,storage \
     --import=.emulator-data --export-on-exit=.emulator-data
   ```
   Note that `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` omits `http://`, whereas
   `STORAGE_EMULATOR_HOST=http://127.0.0.1:9199` requires it.
3. Run `bun dev` and seed only synthetic fixture data (never real household
   data, per `AGENTS.md`).
