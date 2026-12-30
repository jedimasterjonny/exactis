#!/usr/bin/env bash
# Deploy scope gate: exit 0 and the container build/deploy is skipped, exit 1
# and it runs. Called by ci.yml's build-image job on pushes to main so a change
# that cannot reach the built container image (a document, a test, a workflow,
# a hook, or an inert dev-tooling bump) does not build and deploy a
# byte-identical image.
#
# The diff is read from the last successful production deployment
# (DEPLOY_PREVIOUS_SHA), not from HEAD~1, since a pull request lands as several
# commits in one push and skipped commits sit between deployments. Anything
# this cannot decide builds: DEPLOY_FORCE=true (workflow_dispatch), no last
# deployment, a commit this clone does not reach, a file it does not exempt, a
# dev dependency it does not know to be inert, or nothing changed at all
# (deliberate redeploy).
set -eu

[ "${DEPLOY_FORCE:-}" = "true" ] && exit 1

base="${DEPLOY_PREVIOUS_SHA:-}"
[ -n "$base" ] || exit 1

# Validate $base is a reachable commit and collect every changed path in one
# git call. A rename is read as a removal and an addition (--no-renames) so
# moving a source file out of the build still triggers a rebuild.
changed="$(git -c core.quotepath=false diff --name-only --no-renames "$base^{commit}" HEAD -- 2>/dev/null)" || exit 1
[ -n "$changed" ] || exit 1

# A change to anything outside what cannot reach the container build triggers a
# build. Dockerfile, .dockerignore, bunfig.toml, next.config.ts, tsconfig.json,
# postcss.config.mjs, and src/** are deliberately NOT exempted.
pkg_changed=0
lock_changed=0
while IFS= read -r path; do
  case "$path" in
    *.md | *.test.ts | *.test.tsx | \
    .github | .github/* | .husky | .husky/* | .claude | .claude/* | \
    e2e | e2e/* | scripts | scripts/* | docs | docs/* | \
    src/backup | src/backup/* | \
    Dockerfile.backup | Dockerfile.backup.dockerignore | \
    eslint.config.mjs | knip.json | lint-staged.config.mts | \
    commitlint.config.mjs | vitest.setup.ts | vitest.mocks.dom.ts | \
    vitest.mocks.node.ts | vitest.config.mts | vitest.e2e.config.mts | \
    renovate.json | components.json | .prettierrc.json | .prettierignore | \
    .gitattributes | .gitignore | .node-version | .mcp.json | .env.example)
      ;;
    package.json)
      pkg_changed=1
      ;;
    bun.lock)
      lock_changed=1
      ;;
    *)
      exit 1
      ;;
  esac
done <<< "$changed"

# Check lockfile-only maintenance commits independently of package.json so a
# skipped inert devDependency bump earlier in $base..HEAD cannot mask a later
# bun.lock refresh.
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

# The manifest: only devDependencies may differ, and only those known to be
# inert (linters, formatters, test runners, type packages, and dev-only tools
# that ship nothing into the container). Build-affecting devDependencies such
# as tailwindcss, @tailwindcss/postcss, babel-plugin-react-compiler, and shadcn
# trigger a rebuild. The lockfile moving with no manifest change is lock file
# maintenance, which refreshes runtime transitives, and builds.
if [ "$pkg_changed" -eq 1 ]; then
  node - <(git show "$base:package.json") package.json <<'JS' || exit 1
const fs = require("node:fs");
const [base, head] = process.argv
  .slice(2)
  .map((path) => JSON.parse(fs.readFileSync(path, "utf8")));
const rest = (manifest) =>
  JSON.stringify({ ...manifest, devDependencies: undefined });
if (rest(base) !== rest(head)) process.exit(1);
const inert =
  /^(?:eslint(?:-|$)|@eslint-community\/|@eslint-react\/|prettier(?:-|$)|vitest$|@vitest\/|@testing-library\/|@types\/|typescript$|@typescript\/|typescript-eslint$|knip$|oxlint$|lint-staged$|@commitlint\/|jsdom$|next-devtools-mcp$)/;
const before = base.devDependencies ?? {};
const after = head.devDependencies ?? {};
for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
  if (before[name] !== after[name] && !inert.test(name)) process.exit(1);
}
JS
fi
exit 0
