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

# Validate $base is a reachable commit and collect every changed path in one
# git call. --no-renames reads a move out of src/backup as a removal so it
# still triggers a rebuild.
changed="$(git -c core.quotepath=false diff --name-only --no-renames "$base^{commit}" HEAD -- 2>/dev/null)" || exit 1
[ -n "$changed" ] || exit 1

# Any change to the backup container definition, build config, entrypoint, or
# non-test backup source triggers a build.
pkg_changed=0
lock_changed=0
while IFS= read -r path; do
  case "$path" in
    Dockerfile.backup | Dockerfile.backup.dockerignore | bunfig.toml | tsconfig.json | scripts/backup.ts)
      exit 1
      ;;
    src/backup/*.test.ts | src/backup/*.fixture.ts)
      ;;
    src/backup | src/backup/*)
      exit 1
      ;;
    package.json)
      pkg_changed=1
      ;;
    bun.lock)
      lock_changed=1
      ;;
  esac
done <<< "$changed"

# Check bun.lock independently of package.json so a skipped app-dependency bump
# earlier in $base..HEAD cannot mask a later lockfile-maintenance refresh.
if [ "$lock_changed" -eq 1 ]; then
  has_lock=0
  has_pkg=0
  while IFS= read -r line; do
    case "$line" in
      ===)
        [ "$has_lock" -eq 1 ] && [ "$has_pkg" -eq 0 ] && exit 1
        has_lock=0
        has_pkg=0
        ;;
      bun.lock) has_lock=1 ;;
      package.json) has_pkg=1 ;;
    esac
  done <<< "$(git -c core.quotepath=false log -c --format="tformat:===" --name-only --no-renames "$base..HEAD" -- bun.lock package.json)"
  [ "$has_lock" -eq 1 ] && [ "$has_pkg" -eq 0 ] && exit 1
fi

# Check the manifest (packageManager, engines, overrides/resolutions, or the
# two GCP SDK dependencies kept in Dockerfile.backup's pruned node_modules
# closure) and the bun.lock GCP SDK transitive closure in one node invocation.
if [ "$pkg_changed" -eq 1 ] || [ "$lock_changed" -eq 1 ]; then
  node - \
    "$pkg_changed" \
    "$lock_changed" \
    <( [ "$pkg_changed" -eq 1 ] && git show "$base:package.json" || true ) \
    <( [ "$lock_changed" -eq 1 ] && git show "$base:bun.lock" || true ) <<'JS' || exit 1
const fs = require("node:fs");
const [pkgChanged, lockChanged, basePkgPath, baseLockPath] =
  process.argv.slice(2);
if (pkgChanged === "1") {
  const relevant = (manifest) =>
    JSON.stringify({
      engines: manifest.engines ?? null,
      firestore: manifest.dependencies?.["@google-cloud/firestore"] ?? null,
      overrides: manifest.overrides ?? null,
      packageManager: manifest.packageManager ?? null,
      resolutions: manifest.resolutions ?? null,
      storage: manifest.dependencies?.["@google-cloud/storage"] ?? null,
    });
  const basePkg = JSON.parse(fs.readFileSync(basePkgPath, "utf8"));
  const headPkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  if (relevant(basePkg) !== relevant(headPkg)) process.exit(1);
}
if (lockChanged === "1") {
  const parseLock = (filePath) => {
    const raw = fs
      .readFileSync(filePath, "utf8")
      .replace(/,\s*([}\]])/g, "$1");
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.packages === "object"
        ? parsed.packages
        : null;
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
        for (const field of [
          "dependencies",
          "optionalDependencies",
          "peerDependencies",
        ]) {
          for (const dep of Object.keys(meta[field] ?? {})) queue.push(dep);
        }
      }
    }
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(seen).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    );
  };
  const basePkgs = parseLock(baseLockPath);
  const headPkgs = parseLock("bun.lock");
  if (basePkgs && headPkgs && closure(basePkgs) !== closure(headPkgs)) {
    process.exit(1);
  }
}
JS
fi
exit 0
