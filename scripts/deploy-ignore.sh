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
git cat-file -e "$base^{commit}" 2>/dev/null || exit 1

git diff --quiet --no-renames "$base" HEAD && exit 1

# A change to anything outside what cannot reach the container build triggers a
# build. Dockerfile, .dockerignore, bunfig.toml, next.config.ts, tsconfig.json,
# postcss.config.mjs, and src/** are deliberately NOT exempted. A rename is
# read as a removal and an addition so moving a source file out of the build
# still triggers a rebuild.
git diff --quiet --no-renames "$base" HEAD -- . \
  ':!*.md' ':!*.test.ts' ':!*.test.tsx' \
  ':!.github' ':!.husky' ':!.claude' ':!e2e' ':!scripts' ':!docs' \
  ':!src/backup' ':!Dockerfile.backup' ':!Dockerfile.backup.dockerignore' \
  ':!eslint.config.mjs' ':!knip.json' ':!lint-staged.config.mts' \
  ':!commitlint.config.mjs' ':!vitest.setup.ts' ':!vitest.config.mts' \
  ':!vitest.e2e.config.mts' ':!vitest.mocks.dom.ts' ':!vitest.mocks.node.ts' \
  ':!renovate.json' \
  ':!components.json' ':!.prettierrc.json' ':!.prettierignore' \
  ':!.gitattributes' ':!.gitignore' ':!.node-version' ':!.mcp.json' \
  ':!.env.example' ':!package.json' ':!bun.lock' || exit 1

# The manifest: only devDependencies may differ, and only those known to be
# inert (linters, formatters, test runners, type packages, and dev-only tools
# that ship nothing into the container). Build-affecting devDependencies such
# as tailwindcss, @tailwindcss/postcss, babel-plugin-react-compiler, and shadcn
# trigger a rebuild. The lockfile moving with no manifest change is lock file
# maintenance, which refreshes runtime transitives, and builds.
if ! git diff --quiet "$base" HEAD -- package.json; then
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

# Check lockfile-only maintenance commits independently of package.json so a
# skipped inert devDependency bump earlier in $base..HEAD cannot mask a later
# bun.lock refresh.
if ! git diff --quiet "$base" HEAD -- bun.lock; then
  for sha in $(git rev-list "$base..HEAD" -- bun.lock); do
    if [ -z "$(git diff-tree --no-commit-id --name-only -r "$sha" -- package.json)" ]; then
      exit 1
    fi
  done
fi
exit 0
