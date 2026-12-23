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
  backups produced by the `exactis-backup` Cloud Run Job (see below). After any
  out-of-band PITR or backup restore, roll a fresh Cloud Run revision to flush
  Next.js's in-memory `"use cache: remote"` cache.

## Off-GCP Encrypted Backups and Restore

The `exactis-backup` Cloud Run Job (`Dockerfile.backup`, Node 26 +
SHA-256-verified upstream `age` binary) creates off-GCP backups under a
read-only GCP service account:

- Streams both Firestore databases (`(default)` and `scenarios`, preserving
  exact microsecond `Timestamp` and `Uint8Array` values) and every `.portfolio`
  object in Cloud Storage into a deterministic POSIX `.tar.gz` archive with a
  `sha256sum`-compatible `manifest.sha256`.
- Validates the configured `AGE_RECIPIENT` (supporting both post-quantum
  `age1pq1...` and classic `age1...` recipients and rejecting secret keys),
  pipes the archive through `age -r`, and uploads the ciphertext to an
  S3-compatible object store via zero-dependency AWS SigV4 (atomic single-shot
  PUT or multipart upload with `AbortMultipartUpload` on any error).
- Fails closed unless all required environment variables are set:
  `EXACTIS_USE_LIVE_GCP=1` (or `CLOUD_RUN_JOB` for the backup job, or both
  emulator hosts), `GOOGLE_CLOUD_PROJECT`, `EXACTIS_PORTFOLIO_BUCKET`,
  `AGE_RECIPIENT`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and
  `R2_SECRET_ACCESS_KEY`. Optional overrides: `FIRESTORE_HOUSEHOLD_DATABASE`
  (defaults to `(default)`), `FIRESTORE_SCENARIOS_DATABASE` (defaults to
  `scenarios`), and `BACKUP_PREFIX` (defaults to `exactis/`).

To verify or restore an encrypted archive locally into a fresh or emulator
target (requires `age` on `PATH`; pass `--input <file>` for a local archive or
`--r2-key <object-key>` to download from R2, and set `EXACTIS_USE_LIVE_GCP=1` or
both emulator hosts — `CLOUD_RUN_JOB` does not authorize restore):

```bash
# Dry-run: decrypts and verifies every file against manifest.sha256 without writing
bun run restore -- --input /path/to/backup.tar.gz.age --identity /path/to/age.key --dry-run

# Apply: uploads .portfolio blobs, remaps GCS object generations, and restores both databases
bun run restore -- --input /path/to/backup.tar.gz.age --identity /path/to/age.key --yes
```

After restoring into production, roll a fresh Cloud Run revision on `exactis` to
flush `"use cache: remote"`.

## CI/CD (Keyless Cloud Run Deploys)

`.github/workflows/ci.yml` deploys automatically on pushes to `main` (and on
manual `workflow_dispatch`) after `check`, `range` and `commit` all succeed,
with separate scoped pipelines for the web service and the backup job:

1. **`build-image` → `deploy`** (Cloud Run service `exactis`) — `build-image`
   holds zero GCP credentials (`actions: read`, `contents: read`,
   `deployments: read`). It finds the SHA of the last successful `deploy` job in
   the `production` GitHub Environment, runs `scripts/deploy-ignore.sh` to skip
   changes that cannot reach `Dockerfile` (docs, tests, workflows,
   `src/backup/`, `Dockerfile.backup*`, inert dev-tooling bumps; forced on
   `workflow_dispatch`), builds the `linux/amd64` container image, and uploads
   only the OCI tarball artifact. `deploy` runs in `environment: production`
   (`concurrency` group `deploy-production`, `cancel-in-progress: false`) with
   zero repository checkout, exchanges a GitHub OIDC token via Workload Identity
   Federation (`google-github-actions/auth`), pushes to
   `europe-north2-docker.pkg.dev/<project-id>/exactis/exactis`, and updates the
   Cloud Run service to the pushed `@sha256:...` digest with
   `--update-labels=git-sha=<sha>`.
2. **`build-backup-image` → `deploy-backup`** (Cloud Run Job `exactis-backup`) —
   mirrors the same split-privilege boundary using `Dockerfile.backup` and
   `scripts/deploy-backup-ignore.sh` (skipping app-only changes, docs, tests,
   and unrelated dependencies; comparing against the last successful
   `deploy-backup` deployment in `production`). `deploy-backup` runs under its
   own `deploy-backup-production` concurrency group, pushes to
   `europe-north2-docker.pkg.dev/<project-id>/exactis/exactis-backup`, and
   updates the Cloud Run Job to the exact pushed `@sha256:...` digest with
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
