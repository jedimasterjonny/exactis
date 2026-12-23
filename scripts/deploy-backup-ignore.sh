#!/usr/bin/env bash
# Backup job deploy scope gate: exit 0 and the exactis-backup container
# build/deploy is skipped, exit 1 and it runs. Called by ci.yml's
# build-backup-image job on pushes to main so app-only changes, docs, tests,
# workflows, or unrelated dependency bumps do not rebuild and redeploy a
# byte-identical exactis-backup image.
#
# The diff is read from the last successful exactis-backup production
# deployment (DEPLOY_PREVIOUS_SHA), not from HEAD~1, since a pull request lands
# as several commits in one push and skipped commits sit between deployments.
# Anything this cannot decide builds: DEPLOY_FORCE=true (workflow_dispatch), no
# last deployment, an unreachable commit, or nothing changed at all (deliberate
# redeploy).
set -eu

[ "${DEPLOY_FORCE:-}" = "true" ] && exit 1

base="${DEPLOY_PREVIOUS_SHA:-}"
[ -n "$base" ] || exit 1
git cat-file -e "$base^{commit}" 2>/dev/null || exit 1

git diff --quiet --no-renames "$base" HEAD && exit 1

# Any change to the backup container definition, build config, entrypoint, or
# non-test backup source triggers a build. --no-renames reads a move out of
# src/backup as a removal so it still triggers a rebuild.
git diff --quiet --no-renames "$base" HEAD -- \
  Dockerfile.backup \
  Dockerfile.backup.dockerignore \
  bunfig.toml \
  tsconfig.json \
  scripts/backup.ts \
  src/backup \
  ':!*.test.ts' \
  ':!*.fixture.ts' || exit 1

# The manifest: only packageManager, engines, overrides/resolutions, or the two
# GCP SDK dependencies kept in Dockerfile.backup's pruned node_modules closure
# can reach the backup image.
if ! git diff --quiet "$base" HEAD -- package.json; then
  node - <(git show "$base:package.json") package.json <<'JS' || exit 1
const fs = require("node:fs");
const [base, head] = process.argv
  .slice(2)
  .map((path) => JSON.parse(fs.readFileSync(path, "utf8")));
const relevant = (manifest) =>
  JSON.stringify({
    engines: manifest.engines ?? null,
    firestore: manifest.dependencies?.["@google-cloud/firestore"] ?? null,
    overrides: manifest.overrides ?? null,
    packageManager: manifest.packageManager ?? null,
    resolutions: manifest.resolutions ?? null,
    storage: manifest.dependencies?.["@google-cloud/storage"] ?? null,
  });
if (relevant(base) !== relevant(head)) process.exit(1);
JS
fi

# Check bun.lock independently of package.json so a skipped app-dependency bump
# earlier in $base..HEAD cannot mask a later lockfile-maintenance refresh or
# transitive update in the GCP SDK closure.
if ! git diff --quiet "$base" HEAD -- bun.lock; then
  for sha in $(git rev-list "$base..HEAD" -- bun.lock); do
    if [ -z "$(git diff-tree --no-commit-id --name-only -r "$sha" -- package.json)" ]; then
      exit 1
    fi
  done
  node - <(git show "$base:bun.lock") bun.lock <<'JS' || exit 1
const fs = require("node:fs");
const parseLock = (filePath) => {
  const raw = fs.readFileSync(filePath, "utf8").replace(/,\s*([}\]])/g, "$1");
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.packages === "object" ? parsed.packages : null;
  } catch {
    return null;
  }
};
const closure = (packages) => {
  const seen = {};
  const queue = ["@google-cloud/firestore", "@google-cloud/storage"];
  while (queue.length > 0) {
    const name = queue.pop();
    if (name in seen) continue;
    const entry = packages[name];
    if (!Array.isArray(entry)) continue;
    seen[name] = entry[0] ?? null;
    const meta = entry[2];
    if (meta && typeof meta === "object") {
      for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
        for (const dep of Object.keys(meta[field] ?? {})) queue.push(dep);
      }
    }
  }
  return JSON.stringify(
    Object.fromEntries(Object.entries(seen).sort(([a], [b]) => (a < b ? -1 : 1))),
  );
};
const [basePkgs, headPkgs] = process.argv.slice(2).map(parseLock);
if (basePkgs && headPkgs && closure(basePkgs) !== closure(headPkgs)) {
  process.exit(1);
}
JS
fi
exit 0
