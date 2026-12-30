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

// The deploy-scope gate is run against a repository made here, one commit a
// case, with DEPLOY_PREVIOUS_SHA set to the commit before, and judged by its
// exit code alone: 0 skips the build and 1 runs it.
const script = join(import.meta.dirname, "deploy-ignore.sh");

const identity = Object.fromEntries<string>(
  ["AUTHOR", "COMMITTER"].flatMap((role): [string, string][] => [
    [`GIT_${role}_NAME`, "Test"],
    [`GIT_${role}_EMAIL`, "test@example.com"],
  ]),
);

const manifest = z.object({
  dependencies: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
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
    for (const section of [held.dependencies, held.devDependencies]) {
      if (name in section) {
        section[name] = version;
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

describe("the deploy scope gate", () => {
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "deploy-ignore-"));
    git("init", "--quiet", "--initial-branch=main");
    write({
      "./Dockerfile": "FROM node:26.14.0-slim\n",
      ".dockerignore": ".env*\n",
      "bun.lock": "lock 1\n",
      "docs/deploying.md": "# Deploying\n",
      "package.json": JSON.stringify({
        dependencies: { next: "16.5.0", react: "19.3.1" },
        devDependencies: {
          eslint: "10.16.0",
          shadcn: "4.23.1",
          vitest: "5.1.2",
        },
        scripts: { build: "next build" },
      }),
      "README.md": "# App\n",
      "src/app/page.ts": "export const page = 1;\n",
      "src/lib/helper.test.ts": "test\n",
      "src/lib/helper.ts": "export const helper = 1;\n",
    });
  });
  afterAll(() => {
    rmSync(repo, { force: true, recursive: true });
  });

  it("skips documents, tests, workflows, and inert tooling bumps", () => {
    expect(verdict(commit({ "README.md": "# App\n\nMore.\n" }))).toBe(0);
    expect(
      verdict(commit({ "docs/deploying.md": "# Deploying\n\nMore.\n" })),
    ).toBe(0);
    expect(verdict(commit({ "src/lib/helper.test.ts": "test 2\n" }))).toBe(0);
    expect(verdict(commit({ ".github/workflows/ci.yml": "name: CI\n" }))).toBe(
      0,
    );
    expect(
      verdict(commit({ "src/backup/backup.ts": "export const backup = 1;\n" })),
    ).toBe(0);
    expect(
      verdict(commit({ "./Dockerfile.backup": "FROM node:26.15.1-slim\n" })),
    ).toBe(0);
    expect(
      verdict(
        commit({ "Dockerfile.backup.dockerignore": "*\n!src/backup/**\n" }),
      ),
    ).toBe(0);
    expect(
      verdict(
        commit({
          "vitest.mocks.dom.ts": "export {};\n",
          "vitest.mocks.node.ts": "export {};\n",
        }),
      ),
    ).toBe(0);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 2\n",
          "package.json": moved({ eslint: "10.17.0" }),
        }),
      ),
    ).toBe(0);
  });

  it("builds source, container config, runtime dependencies, build-affecting devDependencies, lockfile-only refreshes, and script changes", () => {
    expect(
      verdict(commit({ "src/app/page.ts": "export const page = 2;\n" })),
    ).toBe(1);
    expect(
      verdict(
        commit({ "./Dockerfile": "FROM node:26.14.0-slim\nENV PORT=8080\n" }),
      ),
    ).toBe(1);
    expect(verdict(commit({ ".dockerignore": ".env*\n.git\n" }))).toBe(1);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 3\n",
          "package.json": moved({ react: "19.3.2" }),
        }),
      ),
    ).toBe(1);
    expect(
      verdict(
        commit({
          "bun.lock": "lock 4\n",
          "package.json": moved({ shadcn: "4.24.0" }),
        }),
      ),
    ).toBe(1);
    expect(verdict(commit({ "bun.lock": "lock 5\n" }))).toBe(1);
    const beforeMulti = commit({
      "bun.lock": "lock 5a\n",
      "package.json": moved({ eslint: "10.18.0" }),
    });
    expect(verdict(beforeMulti)).toBe(0);
    commit({ "bun.lock": "lock 5b\n" });
    expect(verdict(beforeMulti)).toBe(1);
    expect(
      verdict(
        commit({
          "package.json": moved({}).replace(
            '"build":"next build"',
            '"build":"next build --debug"',
          ),
        }),
      ),
    ).toBe(1);
  });

  it("builds a source file moved out of the build", () => {
    const before = git("rev-parse", "HEAD");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    renameSync(
      join(repo, "src/lib/helper.ts"),
      join(repo, "scripts/helper.ts"),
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
