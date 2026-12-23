// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

// The backup deploy-scope gate is run against a temporary repository, one
// commit a case, with DEPLOY_PREVIOUS_SHA set to the commit before, and judged
// by its exit code alone: 0 skips the build and 1 runs it.
const script = join(import.meta.dirname, "deploy-backup-ignore.sh");

const identity = Object.fromEntries<string>(
  ["AUTHOR", "COMMITTER"].flatMap((role): [string, string][] => [
    [`GIT_${role}_NAME`, "Test"],
    [`GIT_${role}_EMAIL`, "test@example.com"],
  ]),
);

const manifest = z.object({
  dependencies: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
  engines: z.record(z.string(), z.string()),
  overrides: z.record(z.string(), z.string()).optional(),
  packageManager: z.string(),
  scripts: z.record(z.string(), z.string()),
});

let repo = "";

function commit(files: Readonly<Record<string, string>>): string {
  const before = git("rev-parse", "HEAD");
  write(files);
  return before;
}

function environment(
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...Object.fromEntries(
      Object.keys(process.env)
        .filter((key) => key.startsWith("GIT_") || key.startsWith("DEPLOY_"))
        .map((key): [string, undefined] => [key, undefined]),
    ),
    ...identity,
    ...extra,
  };
}

function git(...args: readonly string[]): string {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is whatever the runner has, as the hooks and CI run it
  const run = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: environment(),
  });
  if (run.status !== 0) {
    throw new Error(run.stderr);
  }
  return run.stdout.trim();
}

function moved(changes: Readonly<Record<string, string>>): string {
  const held = manifest.parse(
    JSON.parse(readFileSync(join(repo, "package.json"), "utf8")),
  );
  for (const [name, version] of Object.entries(changes)) {
    if (name === "packageManager") {
      held.packageManager = version;
    } else if (name === "engines.node") {
      held.engines["node"] = version;
    } else if (name.startsWith("overrides.")) {
      held.overrides = {
        ...held.overrides,
        [name.slice("overrides.".length)]: version,
      };
    } else {
      for (const section of [held.dependencies, held.devDependencies]) {
        if (name in section) {
          section[name] = version;
        }
      }
    }
  }
  return JSON.stringify(held);
}

function verdict(
  base: string | undefined,
  { isForced = false } = {},
): null | number {
  const entries: [string, string][] = [];
  if (isForced) {
    entries.push(["DEPLOY_FORCE", "true"]);
  }
  if (base !== undefined) {
    entries.push(["DEPLOY_PREVIOUS_SHA", base]);
  }
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- bash is whatever the runner has, as the CI runner has its own
  return spawnSync("bash", [script], {
    cwd: repo,
    encoding: "utf8",
    env: environment(Object.fromEntries(entries)),
  }).status;
}

function write(files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "--all");
  git("commit", "--quiet", "--message", "a change");
}

describe("the backup deploy scope gate", () => {
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "deploy-backup-ignore-"));
    git("init", "--quiet", "--initial-branch=main");
    write({
      "./Dockerfile": "FROM node:26.15.1-slim\n",
      "./Dockerfile.backup": "FROM node:26.15.1-slim\n",
      "bun.lock": "lock 1\n",
      "bunfig.toml": '[install]\nlinker = "isolated"\n',
      "Dockerfile.backup.dockerignore": "*\n!src/backup/**\n",
      "docs/deploying.md": "# Deploying\n",
      "package.json": JSON.stringify({
        dependencies: {
          "@google-cloud/firestore": "9.4.1",
          "@google-cloud/storage": "9.1.0",
          next: "16.5.1",
          react: "19.3.1",
        },
        devDependencies: { eslint: "10.16.0", vitest: "5.1.2" },
        engines: { node: ">=26 <27" },
        packageManager: "bun@1.5.0",
        scripts: { backup: "bun scripts/backup.ts", build: "next build" },
      }),
      "README.md": "# App\n",
      "scripts/backup.ts": "export const run = 1;\n",
      "scripts/restore.ts": "export const restore = 1;\n",
      "src/app/page.ts": "export const page = 1;\n",
      "src/backup/backup.ts": "export const backup = 1;\n",
      "src/backup/codec.test.ts": "test\n",
      "src/backup/memory.fixture.ts": "fixture\n",
      "tsconfig.json": "{}\n",
    });
  });
  afterAll(() => {
    rmSync(repo, { force: true, recursive: true });
  });

  it("skips app code, docs, backup tests/fixtures, workflows, restore CLI, and unrelated dependency bumps", () => {
    expect(
      verdict(commit({ "src/app/page.ts": "export const page = 2;\n" })),
    ).toBe(0);
    expect(
      verdict(commit({ "./Dockerfile": "FROM node:26.15.1-slim\nENV P=1\n" })),
    ).toBe(0);
    expect(verdict(commit({ "README.md": "# App\n\nMore.\n" }))).toBe(0);
    expect(verdict(commit({ "src/backup/codec.test.ts": "test 2\n" }))).toBe(0);
    expect(
      verdict(commit({ "src/backup/memory.fixture.ts": "fixture 2\n" })),
    ).toBe(0);
    expect(verdict(commit({ ".github/workflows/ci.yml": "name: CI\n" }))).toBe(
      0,
    );
    expect(
      verdict(commit({ "scripts/restore.ts": "export const restore = 2;\n" })),
    ).toBe(0);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 2\n",
          "package.json": moved({ next: "16.5.2" }),
        }),
      ),
    ).toBe(0);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 3\n",
          "package.json": moved({ eslint: "10.17.0" }),
        }),
      ),
    ).toBe(0);
  });

  it("builds backup source, container files, build config, GCP SDK deps, toolchain pins, and lockfile-only refreshes", () => {
    expect(
      verdict(commit({ "src/backup/backup.ts": "export const backup = 2;\n" })),
    ).toBe(1);
    expect(
      verdict(commit({ "scripts/backup.ts": "export const run = 2;\n" })),
    ).toBe(1);
    expect(
      verdict(
        commit({
          "./Dockerfile.backup":
            "FROM node:26.15.1-slim\nARG AGE_VERSION=v1.4.1\n",
        }),
      ),
    ).toBe(1);
    expect(
      verdict(
        commit({
          "Dockerfile.backup.dockerignore":
            "*\n!src/backup/**\n!scripts/backup.ts\n",
        }),
      ),
    ).toBe(1);
    expect(
      verdict(commit({ "bunfig.toml": '[install]\nlinker = "hoisted"\n' })),
    ).toBe(1);
    expect(verdict(commit({ "tsconfig.json": '{"strict":true}\n' }))).toBe(1);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 4\n",
          "package.json": moved({ "@google-cloud/firestore": "9.4.2" }),
        }),
      ),
    ).toBe(1);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 5\n",
          "package.json": moved({ "@google-cloud/storage": "9.1.1" }),
        }),
      ),
    ).toBe(1);
    expect(
      verdict(
        commit({ "package.json": moved({ packageManager: "bun@1.5.1" }) }),
      ),
    ).toBe(1);
    expect(
      verdict(
        commit({ "package.json": moved({ "engines.node": ">=26.1 <27" }) }),
      ),
    ).toBe(1);
    expect(verdict(commit({ "bun.lock": "lock 6\n" }))).toBe(1);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 7\n",
          "package.json": moved({ "overrides.gaxios": "7.1.3" }),
        }),
      ),
    ).toBe(1);

    // Multi-commit: skipped app-dep bump followed by lockfile-only maintenance MUST build
    const beforeMulti = commit({
      "bun.lock": "lock 8\n",
      "package.json": moved({ next: "16.5.3" }),
    });
    expect(verdict(beforeMulti)).toBe(0);
    commit({ "bun.lock": "lock 9\n" });
    expect(verdict(beforeMulti)).toBe(1);

    // Combined commit: unrelated package.json bump + GCP transitive bump in Bun lockfile MUST build
    commit({
      "bun.lock": JSON.stringify({
        packages: {
          "@google-cloud/firestore": [
            "@google-cloud/firestore@9.4.2",
            "",
            { dependencies: { gaxios: "^7.1.0" } },
          ],
          "@google-cloud/storage": [
            "@google-cloud/storage@9.1.1",
            "",
            { dependencies: {} },
          ],
          gaxios: ["gaxios@7.1.0", "", {}],
        },
      }),
    });
    const beforeTransitive = git("rev-parse", "HEAD");
    commit({
      "bun.lock": JSON.stringify({
        packages: {
          "@google-cloud/firestore": [
            "@google-cloud/firestore@9.4.2",
            "",
            { dependencies: { gaxios: "^7.1.0" } },
          ],
          "@google-cloud/storage": [
            "@google-cloud/storage@9.1.1",
            "",
            { dependencies: {} },
          ],
          gaxios: ["gaxios@7.1.4", "", {}],
        },
      }),
      "package.json": moved({ eslint: "10.18.0" }),
    });
    expect(verdict(beforeTransitive)).toBe(1);
  });

  it("builds a backup source file moved out of src/backup", () => {
    const before = git("rev-parse", "HEAD");
    mkdirSync(join(repo, "docs"), { recursive: true });
    renameSync(
      join(repo, "src/backup/backup.ts"),
      join(repo, "docs/backup.ts"),
    );
    git("add", "--all");
    git("commit", "--quiet", "--message", "a move");

    expect(verdict(before)).toBe(1);
  });

  it("builds when forced or when it cannot decide: nothing changed, no last deployment, or one it cannot reach", () => {
    const docsOnly = commit({ "README.md": "# App\n\nForced.\n" });

    expect(verdict(docsOnly, { isForced: true })).toBe(1);
    expect(verdict(git("rev-parse", "HEAD"))).toBe(1);
    expect(verdict(undefined)).toBe(1);
    expect(verdict("0000000000000000000000000000000000000000")).toBe(1);
  });

  it("keeps to the repository made here whatever repository GIT_DIR names", () => {
    const elsewhere = join(repo, ".git", "elsewhere.git");
    vi.stubEnv("GIT_DIR", elsewhere);
    git("init", "--quiet");
    const before = commit({ "README.md": "# App\n\nElsewhere.\n" });

    expect(verdict(before)).toBe(0);
    expect(existsSync(elsewhere)).toBe(false);
  });
});
