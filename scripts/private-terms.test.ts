// @vitest-environment node
import { spawn } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Each case gets a repository of its own, copied from a single template
// repository with a bare origin beside it, and runs a copy of the script from
// inside it. The script reads the list from the checkout it sits in, so a copy
// here reads the list written here and can never reach this checkout's, which
// holds the real terms. The terms below are invented, as every term in this
// repository has to be.
const script = join(import.meta.dirname, "private-terms.sh");
const zero = "0".repeat(40);

// Who commits in the repository made here, named as git reads it, with global
// and system git configs skipped.
const identity = Object.fromEntries<string>([
  ...["AUTHOR", "COMMITTER"].flatMap((role): [string, string][] => [
    [`GIT_${role}_NAME`, "Test"],
    [`GIT_${role}_EMAIL`, "test@example.com"],
  ]),
  ["GIT_CONFIG_GLOBAL", "/dev/null"],
  ["GIT_CONFIG_NOSYSTEM", "1"],
]);

interface Sandbox {
  readonly base: string;
  readonly commit: (
    files: Readonly<Record<string, string>>,
    message?: string,
  ) => Promise<string>;
  readonly event: (command: string) => string;
  readonly git: (...args: readonly string[]) => Promise<void>;
  readonly guard: (
    args: readonly string[],
    input?: string,
  ) => Promise<{ status: null | number; stderr: string }>;
  readonly repo: string;
  readonly stage: (files: Readonly<Record<string, string>>) => Promise<void>;
  readonly terms: (text: string) => void;
}

let root = "";
let template = "";
let sandboxSeq = 0;

// The environment git and the script run in here: the runner's own less
// every GIT_ variable, then who commits, with global/system git configs
// skipped. A git hook exports GIT_DIR and its siblings, naming the repository
// the hook runs for, and under one git would otherwise write into that
// repository rather than the one made here. A variable set to undefined is
// left out of the child's environment.
function environment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...Object.fromEntries(
      Object.keys(process.env)
        .filter((key) => key.startsWith("GIT_"))
        .map((key): [string, undefined] => [key, undefined]),
    ),
    ...identity,
  };
}

// Clones the template repository into an isolated per-test directory.
function freshSandbox(): Sandbox {
  sandboxSeq += 1;
  const base = join(root, `case-${String(sandboxSeq)}`);
  cpSync(template, base, { recursive: true });
  return sandboxAt(base);
}

// Reads the current HEAD commit hash directly from .git instead of spawning git.
function headSha(repo: string): string {
  const head = readFileSync(join(repo, ".git", "HEAD"), "utf8").trim();
  if (head.startsWith("ref: ")) {
    return readFileSync(join(repo, ".git", head.slice(5)), "utf8").trim();
  }
  return head;
}

// Builds isolated git and script helpers bound to one checkout directory.
function sandboxAt(base: string): Sandbox {
  const repo = join(base, "work");

  const git = async (...args: readonly string[]): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is whatever the runner has, as the hooks and CI run it
      const child = spawn("git", [...args], {
        cwd: repo,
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
  };

  const stage = async (
    files: Readonly<Record<string, string>>,
  ): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
      writeFileSync(join(repo, path), text);
    }
    await git("add", "--all");
  };

  const commit = async (
    files: Readonly<Record<string, string>>,
    message = "a change",
  ): Promise<string> => {
    let hasNewFile = false;
    for (const [path, text] of Object.entries(files)) {
      const full = join(repo, path);
      if (!existsSync(full)) {
        hasNewFile = true;
      }
      writeFileSync(full, text);
    }
    if (hasNewFile) {
      await git("add", "--all");
      await git("commit", "--quiet", "--message", message);
    } else {
      await git("commit", "--quiet", "--all", "--message", message);
    }
    return headSha(repo);
  };

  const guard = async (
    args: readonly string[],
    input = "",
  ): Promise<{ status: null | number; stderr: string }> =>
    new Promise((resolve, reject) => {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- bash is whatever the runner has, as the hooks run it
      const child = spawn("bash", ["scripts/private-terms.sh", ...args], {
        cwd: repo,
        env: environment(),
        stdio: ["pipe", "ignore", "pipe"],
      });
      const stderrChunks: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });
      child.once("error", reject);
      child.once("close", (status) => {
        resolve({
          status,
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });
      child.stdin.end(input);
    });

  // A PreToolUse event for a Bash command, written out as the JSON Claude Code
  // sends, since its snake_case keys are not ours to name.
  const event = (command: string): string =>
    `{"cwd": ${JSON.stringify(repo)}, "hook_event_name": "PreToolUse", "tool_input": {"command": ${JSON.stringify(command)}}, "tool_name": "Bash"}`;

  const terms = (text: string): void => {
    writeFileSync(join(repo, ".private-terms"), text);
  };

  return { base, commit, event, git, guard, repo, stage, terms };
}

// A commit's short name as git prints it for a small repository.
function short(sha: string): string {
  return sha.slice(0, 7);
}

describe("the private terms guard", () => {
  beforeAll(async () => {
    // The temp directory is a symlink on macOS, and git hands the script the
    // path it resolves to, so the repository is named by that path here too.
    root = realpathSync(mkdtempSync(join(tmpdir(), "private-terms-")));
    template = join(root, "template");
    const tpl = sandboxAt(template);
    mkdirSync(join(tpl.repo, "scripts"), { recursive: true });
    copyFileSync(script, join(tpl.repo, "scripts/private-terms.sh"));
    await tpl.git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(tpl.repo, ".gitignore"), ".private-terms\n");
    await tpl.commit({ "README.md": "# App\n" });
    await tpl.git("init", "--quiet", "--bare", join(template, "origin.git"));
    await tpl.git("remote", "add", "origin", "../origin.git");
    await tpl.git("push", "--quiet", "origin", "main");
    tpl.terms("# A comment, and Narnia in it, is not a term.\n\n  Zebedee  \n");
  });
  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent(
    "finds a term whole-word and case-blind, and skips blank lines and comments",
    async () => {
      const { guard } = freshSandbox();
      const [shouting, plain, partial, comment] = await Promise.all([
        guard(["text"], "plain\nthen ZEBEDEE, shouting\n"),
        guard(["text"], "plain\n"),
        guard(["text"], "Zebedees and zebedee_x\n"),
        guard(["text"], "Narnia\n"),
      ]);

      expect(shouting).toStrictEqual({
        status: 2,
        stderr:
          "private-terms: a term from .private-terms is in stdin line 2\n",
      });
      expect(plain.status).toBe(0);
      expect(partial.status).toBe(0);
      expect(comment.status).toBe(0);
    },
  );

  it.concurrent(
    "checks nothing, and says so once, with no list or an empty one",
    async () => {
      const missing = freshSandbox();
      const empty = freshSandbox();
      rmSync(join(missing.repo, ".private-terms"));
      empty.terms("# Nothing but comments.\n\n");

      const [missingResult, emptyResult] = await Promise.all([
        missing.guard(["text"], "Zebedee\n"),
        empty.guard(["text"], "Zebedee\n"),
      ]);

      expect(missingResult).toStrictEqual({
        status: 0,
        stderr: `private-terms: no terms in ${missing.repo}/.private-terms, nothing checked.\n`,
      });
      expect(emptyResult.status).toBe(0);
    },
  );

  it.concurrent(
    "refuses a commit message carrying a term, above git's scissors line",
    async () => {
      const { base, guard } = freshSandbox();
      const badMessage = join(base, "COMMIT_EDITMSG_BAD");
      const scissoredMessage = join(base, "COMMIT_EDITMSG_OK");
      writeFileSync(badMessage, "chore(app): tidy\n\nFor zebedee.\n");
      writeFileSync(
        scissoredMessage,
        `chore(app): tidy\n\nPlain.\n# ${"-".repeat(24)} >8 ${"-".repeat(24)}\n-Zebedee\n`,
      );

      const [bad, ok] = await Promise.all([
        guard(["message", badMessage]),
        guard(["message", scissoredMessage]),
      ]);

      expect(bad).toStrictEqual({
        status: 1,
        stderr:
          "private-terms: a term from .private-terms is in commit message line 3\n",
      });
      expect(ok.status).toBe(0);
    },
  );

  it.concurrent(
    "refuses the lines a staged change adds, and not the ones it removes",
    async () => {
      const { git, guard, stage } = freshSandbox();
      await stage({ "notes.txt": "plain\n+++ Zebedee\n" });

      expect(await guard(["staged"])).toStrictEqual({
        status: 1,
        stderr: "private-terms: a term from .private-terms is in notes.txt:2\n",
      });

      await git("commit", "--quiet", "--message", "a change");
      await stage({ "notes.txt": "plain\n" });

      expect((await guard(["staged"])).status).toBe(0);
    },
  );

  it.concurrent(
    "refuses a new branch by its name, a message or an added line, and skips what the remote has",
    async () => {
      const { commit, git, guard } = freshSandbox();
      const pushed = await commit({ "notes.txt": "Zebedee\n" });
      await git("push", "--quiet", "origin", "main");
      await git("switch", "--quiet", "--create", "zebedee-notes");
      const clean = await commit({ "more.txt": "plain\n" });
      const worded = await commit(
        { "more.txt": "plainer\n" },
        "chore(app): zebedee",
      );
      const added = await commit({ "more.txt": "Zebedee\n" });
      const line = (sha: string, ref: string): string =>
        `refs/heads/${ref} ${sha} refs/heads/${ref} ${zero}\n`;

      const [badBranch, cleanBranch, badCommits, deletedBranch] =
        await Promise.all([
          guard(["push"], line(clean, "zebedee-notes")),
          guard(["push"], line(clean, "notes")),
          guard(["push"], line(added, "notes")),
          guard(["push"], `(delete) ${zero} refs/heads/zebedee ${pushed}\n`),
        ]);

      expect(badBranch).toStrictEqual({
        status: 1,
        stderr: "private-terms: a term from .private-terms is in branch name\n",
      });
      expect(cleanBranch.status).toBe(0);
      expect(badCommits).toStrictEqual({
        status: 1,
        stderr: [
          `private-terms: a term from .private-terms is in commit ${short(worded)} message line 1`,
          `private-terms: a term from .private-terms is in commit ${short(added)} more.txt:1`,
          "",
        ].join("\n"),
      });
      expect(deletedBranch.status).toBe(0);
    },
  );

  it.concurrent(
    "refuses an update by the commits past the remote's tip alone",
    async () => {
      const { commit, git, guard } = freshSandbox();
      const pushed = await commit({ "notes.txt": "Zebedee\n" });
      await git("push", "--quiet", "origin", "main");
      const clean = await commit({ "notes.txt": "plain\n" });
      const added = await commit({
        "notes.txt": "plain\nNarnia, then zebedee\n",
      });

      const [cleanResult, addedResult] = await Promise.all([
        guard(["push"], `refs/heads/main ${clean} refs/heads/main ${pushed}\n`),
        guard(["push"], `refs/heads/main ${added} refs/heads/main ${pushed}\n`),
      ]);

      expect(cleanResult.status).toBe(0);
      expect(addedResult).toStrictEqual({
        status: 1,
        stderr: `private-terms: a term from .private-terms is in commit ${short(added)} notes.txt:2\n`,
      });
    },
  );

  it.concurrent(
    "blocks a publishing command of Claude's by its text or a file it names, and lets anything else by",
    async () => {
      const { event, guard, repo } = freshSandbox();
      writeFileSync(join(repo, "body.md"), "Plain.\nAbout Zebedee.\n");
      writeFileSync(join(repo, "clean.md"), "Plain.\n");

      const [commitCmd, prBody, apiField, cleanBody, nonPublish] =
        await Promise.all([
          guard(["claude-hook"], event('git commit -m "chore(app): zebedee"')),
          guard(
            ["claude-hook"],
            event("gh pr create --title x --body-file body.md"),
          ),
          guard(["claude-hook"], event("gh api repos/a/b -F 'body=@body.md'")),
          guard(["claude-hook"], event("gh pr create --body-file=clean.md")),
          guard(["claude-hook"], event("grep Zebedee body.md")),
        ]);

      expect(commitCmd).toStrictEqual({
        status: 2,
        stderr:
          "private-terms: a term from .private-terms is in the command line 1\n",
      });
      expect(prBody).toStrictEqual({
        status: 2,
        stderr: "private-terms: a term from .private-terms is in body.md:2\n",
      });
      expect(apiField.status).toBe(2);
      expect(cleanBody.status).toBe(0);
      expect(nonPublish.status).toBe(0);
    },
  );

  // The suite runs under the pre-push hook, and a hook in a worktree exports
  // GIT_DIR naming it. Git and the script run here must still reach the
  // repository made here and leave the path the variable names alone.
  it("keeps to the repository made here whatever repository GIT_DIR names", async () => {
    const { base, git, guard, stage } = freshSandbox();
    const elsewhere = join(base, "elsewhere.git");
    vi.stubEnv("GIT_DIR", elsewhere);
    await git("init", "--quiet");
    await stage({ "notes.txt": "Zebedee\n" });

    expect((await guard(["staged"])).status).toBe(1);
    expect(existsSync(elsewhere)).toBe(false);
  });
});
