import type { Readable } from "node:stream";

import { createReadStream } from "node:fs";

import type { AgeRunner } from "@/backup/age";
import type { BackupEnv, LiveGcpContext } from "@/backup/gcp";

import { runBackup } from "@/backup/backup";
import { createLiveGcpFromEnv, requireTrimmedEnv } from "@/backup/gcp";
import { runRestore } from "@/backup/restore";
import { R2Client } from "@/backup/sigv4";

// CLI orchestration and environment binding for the Cloud Run backup job
// (`scripts/backup.ts`) and operator restore CLI (`scripts/restore.ts`).
// All deployment identifiers are read strictly from environment variables with
// zero hardcoded project, bucket, endpoint, or recipient defaults.

export interface BackupCliDeps {
  readonly ageRunner?: AgeRunner;
  readonly createGcp?: (env: BackupEnv) => LiveGcpContext;
  readonly createR2Client?: (env: BackupEnv) => R2Client;
  readonly env?: BackupEnv;
  readonly now?: Date;
  readonly writeStdout?: (line: string) => void;
}

export type RestoreCliArgs =
  | {
      readonly identityFile: string;
      readonly inputFile: string;
      readonly isDryRun: boolean;
    }
  | {
      readonly identityFile: string;
      readonly isDryRun: boolean;
      readonly r2Key: string;
    };

export interface RestoreCliDeps {
  readonly ageRunner?: AgeRunner;
  readonly argv?: readonly string[];
  readonly createGcp?: (env: BackupEnv) => LiveGcpContext;
  readonly createR2Client?: (env: BackupEnv) => R2Client;
  readonly env?: BackupEnv;
  readonly openInputFile?: (filePath: string) => Readable;
  readonly writeStdout?: (line: string) => void;
}

type RestoreValueFlag = "--identity" | "--input" | "--r2-key";

export async function executeCliEntry(params: {
  readonly label: "exactis-backup" | "exactis-restore";
  readonly run: () => Promise<void>;
  readonly setExitCode?: (code: number) => void;
  readonly writeStderr?: (line: string) => void;
}): Promise<void> {
  try {
    await params.run();
  } catch (error: unknown) {
    const writeStderr = params.writeStderr ?? defaultWriteStderr;
    const setExitCode = params.setExitCode ?? defaultSetExitCode;
    writeStderr(`${params.label}: FAIL (${sanitizeCliMessage(error)})\n`);
    setExitCode(1);
  }
}

export function parseRestoreCliArgs(argv: readonly string[]): RestoreCliArgs {
  const options = new Map<RestoreValueFlag, string>();
  let isDryRun = false;
  let isConfirmed = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--input" || arg === "--r2-key" || arg === "--identity") {
      setCliOption(options, arg, argv[i + 1]);
      i += 1;
    } else if (arg === "--dry-run") {
      isDryRun = true;
    } else if (arg === "--yes") {
      isConfirmed = true;
    } else {
      throw new Error(`Unknown restore CLI argument: ${arg}`);
    }
  }

  return buildRestoreCliArgs(options, isDryRun, isConfirmed);
}

export async function runBackupCli(deps: BackupCliDeps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  const gcpContext = (deps.createGcp ?? createBackupGcpFromEnv)(env);
  const r2Client = (deps.createR2Client ?? createR2ClientFromEnv)(env);
  const ageRecipient = requireTrimmedEnv(env, "AGE_RECIPIENT");
  const backupPrefix = env["BACKUP_PREFIX"] ?? "exactis/";

  const result = await runBackup(gcpContext.gcp, {
    ageRecipient,
    ...(deps.ageRunner === undefined ? {} : { ageRunner: deps.ageRunner }),
    backupPrefix,
    householdDatabase: gcpContext.householdDatabase,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    portfolioBucket: gcpContext.portfolioBucket,
    projectId: gcpContext.projectId,
    r2Client,
    scenariosDatabase: gcpContext.scenariosDatabase,
  });

  const writeStdout = deps.writeStdout ?? defaultWriteStdout;
  writeStdout(
    `exactis-backup: ${result.status} key=${result.objectKey} mode=${result.uploadMode} ciphertext_bytes=${String(result.ciphertextBytes)}\n`,
  );
}

export async function runRestoreCli(deps: RestoreCliDeps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  const args = parseRestoreCliArgs(deps.argv ?? process.argv.slice(2));
  const gcpContext = (deps.createGcp ?? createRestoreGcpFromEnv)(env);

  let encryptedInput: Readable | Uint8Array;
  if ("inputFile" in args) {
    const openInputFile = deps.openInputFile ?? defaultOpenInputFile;
    encryptedInput = openInputFile(args.inputFile);
  } else {
    const r2Client = (deps.createR2Client ?? createR2ClientFromEnv)(env);
    encryptedInput = await r2Client.getObject(args.r2Key);
  }

  const result = await runRestore(gcpContext.gcp, {
    ...(deps.ageRunner === undefined ? {} : { ageRunner: deps.ageRunner }),
    encryptedInput,
    identityFilePath: args.identityFile,
    isDryRun: args.isDryRun,
    isStorageEmulator: gcpContext.isStorageEmulator,
  });

  const writeStdout = deps.writeStdout ?? defaultWriteStdout;
  const modeSuffix = result.isDryRun
    ? "mode=dry-run (no writes applied)"
    : 'mode=apply (roll Cloud Run revision to flush "use cache: remote")';
  writeStdout(
    `exactis-restore: ${result.status} manifest=VERIFIED ${modeSuffix}\n`,
  );
}

export function sanitizeCliMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return "backup/restore error";
  }
  const redactedUrls = error.message
    .split(" ")
    .map((token) => (token.includes("://") ? "[redacted-url]" : token))
    .join(" ");
  return redactedUrls.replaceAll(/projects\/[^\s,]+/gu, "[redacted-gcp-path]");
}

function buildRestoreCliArgs(
  options: ReadonlyMap<RestoreValueFlag, string>,
  isDryRun: boolean,
  isConfirmed: boolean,
): RestoreCliArgs {
  const identityFile = options.get("--identity");
  if (identityFile === undefined) {
    throw new Error(
      "Usage: restore (--input <file.tar.gz.age> | --r2-key <key>) --identity <age-key-file> (--dry-run | --yes)",
    );
  }
  if (isDryRun === isConfirmed) {
    throw new Error(
      "Specify exactly one of --dry-run (verify only) or --yes (apply restore)",
    );
  }
  const inputFile = options.get("--input");
  const r2Key = options.get("--r2-key");
  if (inputFile !== undefined && r2Key === undefined) {
    return { identityFile, inputFile, isDryRun };
  }
  if (r2Key !== undefined && inputFile === undefined) {
    return { identityFile, isDryRun, r2Key };
  }
  throw new Error("Specify exactly one of --input <file> or --r2-key <key>");
}

function createBackupGcpFromEnv(env: BackupEnv): LiveGcpContext {
  return createLiveGcpFromEnv(env, { shouldAllowCloudRunJob: true });
}

function createR2ClientFromEnv(env: BackupEnv): R2Client {
  return new R2Client({
    bucket: requireTrimmedEnv(env, "R2_BUCKET"),
    credentials: {
      accessKeyId: requireTrimmedEnv(env, "R2_ACCESS_KEY_ID"),
      secretAccessKey: requireTrimmedEnv(env, "R2_SECRET_ACCESS_KEY"),
    },
    endpoint: requireTrimmedEnv(env, "R2_ENDPOINT"),
  });
}

function createRestoreGcpFromEnv(env: BackupEnv): LiveGcpContext {
  return createLiveGcpFromEnv(env);
}

function defaultOpenInputFile(filePath: string): Readable {
  return createReadStream(filePath);
}

function defaultSetExitCode(code: number): void {
  process.exitCode = code;
}

function defaultWriteStderr(line: string): void {
  process.stderr.write(line);
}

function defaultWriteStdout(line: string): void {
  process.stdout.write(line);
}

function setCliOption(
  options: Map<RestoreValueFlag, string>,
  flag: RestoreValueFlag,
  value: string | undefined,
): void {
  if (options.has(flag)) {
    throw new Error(`Duplicate ${flag} argument`);
  }
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  options.set(flag, value);
}
