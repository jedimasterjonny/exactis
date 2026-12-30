// @vitest-environment node
import { spawn } from "node:child_process";
import {
  cpSync,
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

// The backup deploy-scope gate is run against temporary clones of a template
// repository, one commit a case, with DEPLOY_PREVIOUS_SHA set to the commit
// before, and judged by its exit code alone: 0 skips the build and 1 runs it.
const script = join(import.meta.dirname, "deploy-backup-ignore.sh");

const identity = Object.fromEntries<string>([
  ...["AUTHOR", "COMMITTER"].flatMap((role): [string, string][] => [
    [`GIT_${role}_NAME`, "Test"],
    [`GIT_${role}_EMAIL`, "test@example.com"],
  ]),
  ["GIT_CONFIG_GLOBAL", "/dev/null"],
  ["GIT_CONFIG_NOSYSTEM", "1"],
]);

const manifest = z.object({
  dependencies: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
  engines: z.record(z.string(), z.string()),
  overrides: z.record(z.string(), z.string()).optional(),
  packageManager: z.string(),
  scripts: z.record(z.string(), z.string()),
});

let root = "";
let template = "";
let cloneSeq = 0;

function cloneRepo(): string {
  cloneSeq += 1;
  const dir = join(root, `case-${String(cloneSeq)}`);
  cpSync(template, dir, { recursive: true });
  return dir;
}

async function commit(
  dir: string,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const before = headSha(dir);
  await write(dir, files);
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

async function git(dir: string, ...args: readonly string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is whatever the runner has, as the hooks and CI run it
    const child = spawn("git", [...args], {
      cwd: dir,
      env: environment(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    const stderrChunks: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) {
        resolve();
      } else {
        reject(new Error(Buffer.concat(stderrChunks).toString("utf8")));
      }
    });
  });
}

function headSha(dir: string): string {
  return readFileSync(
    join(dir, ".git", "refs", "heads", "main"),
    "utf8",
  ).trim();
}

function moved(dir: string, changes: Readonly<Record<string, string>>): string {
  const held = manifest.parse(
    JSON.parse(readFileSync(join(dir, "package.json"), "utf8")),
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

async function verdict(
  dir: string,
  base: string | undefined,
  { isForced = false } = {},
): Promise<null | number> {
  const entries: [string, string][] = [];
  if (isForced) {
    entries.push(["DEPLOY_FORCE", "true"]);
  }
  if (base !== undefined) {
    entries.push(["DEPLOY_PREVIOUS_SHA", base]);
  }
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- bash is whatever the runner has, as the CI runner has its own
    const child = spawn("bash", [script], {
      cwd: dir,
      env: environment(Object.fromEntries(entries)),
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("close", (status) => {
      resolve(status);
    });
  });
}

async function verdictFor(
  files: Readonly<Record<string, string>>,
): Promise<null | number> {
  const dir = cloneRepo();
  const before = await commit(dir, files);
  return verdict(dir, before);
}

async function write(
  dir: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  let hasNewFile = false;
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    if (!existsSync(full)) {
      hasNewFile = true;
      mkdirSync(dirname(full), { recursive: true });
    }
    writeFileSync(full, text);
  }
  if (hasNewFile) {
    await git(dir, "add", "--all");
    await git(dir, "commit", "--quiet", "--message", "a change");
  } else {
    await git(dir, "commit", "--quiet", "--all", "--message", "a change");
  }
}

describe("the backup deploy scope gate", () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "deploy-backup-ignore-"));
    template = join(root, "template");
    mkdirSync(template);
    await git(template, "init", "--quiet", "--initial-branch=main");
    await write(template, {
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
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent(
    "skips app code, docs, backup tests/fixtures, workflows, restore CLI, and unrelated dependency bumps",
    async () => {
      const verdicts = await Promise.all([
        verdictFor({ "src/app/page.ts": "export const page = 2;\n" }),
        verdictFor({ "./Dockerfile": "FROM node:26.15.1-slim\nENV P=1\n" }),
        verdictFor({ "README.md": "# App\n\nMore.\n" }),
        verdictFor({ "src/backup/codec.test.ts": "test 2\n" }),
        verdictFor({ "src/backup/memory.fixture.ts": "fixture 2\n" }),
        verdictFor({ ".github/workflows/ci.yml": "name: CI\n" }),
        verdictFor({ "scripts/restore.ts": "export const restore = 2;\n" }),
        verdictFor({
          "bun.lock": "lock 2\n",
          "package.json": moved(template, { next: "16.5.2" }),
        }),
        verdictFor({
          "bun.lock": "lock 3\n",
          "package.json": moved(template, { eslint: "10.17.0" }),
        }),
      ]);

      expect(verdicts).toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    },
  );

  it.concurrent(
    "builds backup source, container files, build config, GCP SDK deps, toolchain pins, and lockfile-only refreshes",
    async () => {
      const singleVerdicts = Promise.all([
        verdictFor({ "src/backup/backup.ts": "export const backup = 2;\n" }),
        verdictFor({ "scripts/backup.ts": "export const run = 2;\n" }),
        verdictFor({
          "./Dockerfile.backup":
            "FROM node:26.15.1-slim\nARG AGE_VERSION=v1.4.1\n",
        }),
        verdictFor({
          "Dockerfile.backup.dockerignore":
            "*\n!src/backup/**\n!scripts/backup.ts\n",
        }),
        verdictFor({ "bunfig.toml": '[install]\nlinker = "hoisted"\n' }),
        verdictFor({ "tsconfig.json": '{"strict":true}\n' }),
        verdictFor({
          "bun.lock": "lock 4\n",
          "package.json": moved(template, {
            "@google-cloud/firestore": "9.4.2",
          }),
        }),
        verdictFor({
          "bun.lock": "lock 5\n",
          "package.json": moved(template, { "@google-cloud/storage": "9.1.1" }),
        }),
        verdictFor({
          "package.json": moved(template, { packageManager: "bun@1.5.1" }),
        }),
        verdictFor({
          "package.json": moved(template, { "engines.node": ">=26.1 <27" }),
        }),
        verdictFor({ "bun.lock": "lock 6\n" }),
        verdictFor({
          "bun.lock": "lock 7\n",
          "package.json": moved(template, { "overrides.gaxios": "7.1.3" }),
        }),
      ]);

      // Multi-commit: skipped app-dep bump followed by lockfile-only maintenance MUST build
      const multiCommit = async (): Promise<readonly (null | number)[]> => {
        const dir = cloneRepo();
        const beforeMulti = await commit(dir, {
          "bun.lock": "lock 8\n",
          "package.json": moved(dir, { next: "16.5.3" }),
        });
        const first = await verdict(dir, beforeMulti);
        await commit(dir, { "bun.lock": "lock 9\n" });
        const second = await verdict(dir, beforeMulti);
        return [first, second];
      };

      // Combined commit: unrelated package.json bump + GCP transitive bump in Bun lockfile MUST build
      const transitiveCommit = async (): Promise<null | number> => {
        const dir = cloneRepo();
        await commit(dir, {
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
        const beforeTransitive = headSha(dir);
        await commit(dir, {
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
          "package.json": moved(dir, { eslint: "10.18.0" }),
        });
        return verdict(dir, beforeTransitive);
      };

      const [singles, multi, transitive] = await Promise.all([
        singleVerdicts,
        multiCommit(),
        transitiveCommit(),
      ]);

      expect(singles).toStrictEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
      expect(multi).toStrictEqual([0, 1]);
      expect(transitive).toBe(1);
    },
  );

  it.concurrent(
    "builds a backup source file moved out of src/backup",
    async () => {
      const dir = cloneRepo();
      const before = headSha(dir);
      mkdirSync(join(dir, "docs"), { recursive: true });
      renameSync(
        join(dir, "src/backup/backup.ts"),
        join(dir, "docs/backup.ts"),
      );
      await git(dir, "add", "--all");
      await git(dir, "commit", "--quiet", "--message", "a move");

      expect(await verdict(dir, before)).toBe(1);
    },
  );

  it.concurrent(
    "builds when forced or when it cannot decide: nothing changed, no last deployment, or one it cannot reach",
    async () => {
      const dir = cloneRepo();
      const docsOnly = await commit(dir, { "README.md": "# App\n\nForced.\n" });

      const verdicts = await Promise.all([
        verdict(dir, docsOnly, { isForced: true }),
        verdict(dir, headSha(dir)),
        verdict(dir, undefined),
        verdict(dir, "0000000000000000000000000000000000000000"),
      ]);

      expect(verdicts).toStrictEqual([1, 1, 1, 1]);
    },
  );

  it("keeps to the repository made here whatever repository GIT_DIR names", async () => {
    const dir = cloneRepo();
    const elsewhere = join(dir, ".git", "elsewhere.git");
    vi.stubEnv("GIT_DIR", elsewhere);
    await git(dir, "init", "--quiet");
    const before = await commit(dir, { "README.md": "# App\n\nElsewhere.\n" });

    expect(await verdict(dir, before)).toBe(0);
    expect(existsSync(elsewhere)).toBe(false);
  });
});
