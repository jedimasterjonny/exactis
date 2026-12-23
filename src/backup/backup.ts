import type { AgeRunner } from "@/backup/age";
import type { BackupMetadata } from "@/backup/archive";
import type { GcpEnvironment } from "@/backup/gcp";
import type { R2Client, R2UploadResult } from "@/backup/sigv4";

import { createCliAgeRunner, validateAgeRecipient } from "@/backup/age";
import { createBackupArchiveStream } from "@/backup/archive";
import {
  defaultHouseholdDatabase,
  defaultScenariosDatabase,
} from "@/backup/gcp";

// Off-GCP encrypted backup runner.
//
// Streams `(default)` + `scenarios` Firestore docs + all GCS `.portfolio` blobs
// into a deterministic `.tar.gz` archive containing `manifest.sha256`, encrypts
// in-flight with `AGE_RECIPIENT` (public key only), and uploads atomically to
// Cloudflare R2 via AWS SigV4. Any upstream or upload error aborts cleanly so
// zero partial objects or stranded multipart parts land in R2.

export interface RunBackupOptions {
  readonly ageRecipient: string;
  readonly ageRunner?: AgeRunner;
  readonly backupPrefix?: string;
  readonly householdDatabase?: string;
  readonly now?: Date;
  readonly partSize?: number;
  readonly portfolioBucket: string;
  readonly projectId: string;
  readonly r2Client: R2Client;
  readonly scenariosDatabase?: string;
}

export interface RunBackupResult {
  readonly ciphertextBytes: number;
  readonly etag: string;
  readonly objectKey: string;
  readonly status: "PASS";
  readonly uploadMode: "multipart" | "single";
}

export function normalizeBackupPrefix(prefix: string): string {
  let start = 0;
  while (start < prefix.length && prefix[start] === "/") {
    start += 1;
  }
  let end = prefix.length;
  while (end > start && prefix[end - 1] === "/") {
    end -= 1;
  }
  const trimmed = prefix.slice(start, end);
  return trimmed === "" ? "" : `${trimmed}/`;
}

export async function runBackup(
  gcp: GcpEnvironment,
  options: RunBackupOptions,
): Promise<RunBackupResult> {
  const ageRunner = options.ageRunner ?? createCliAgeRunner();
  const recipient = validateAgeRecipient(options.ageRecipient);
  const now = options.now ?? new Date();
  const prefix = normalizeBackupPrefix(options.backupPrefix ?? "exactis/");
  const objectKey = `${prefix}exactis-backup-${formatUtcStamp(now)}.tar.gz.age`;

  const meta: BackupMetadata = {
    createdAt: now.toISOString(),
    formatVersion: 1,
    householdDatabase: options.householdDatabase ?? defaultHouseholdDatabase,
    portfolioBucket: options.portfolioBucket,
    projectId: options.projectId,
    scenariosDatabase: options.scenariosDatabase ?? defaultScenariosDatabase,
  };

  const archive = createBackupArchiveStream(gcp, meta);
  const encrypted = ageRunner.encryptStream(archive.stream, recipient);

  const upload: R2UploadResult = await options.r2Client.uploadStreamAtomically(
    objectKey,
    encrypted.output,
    {
      contentType: "application/octet-stream",
      ...(options.partSize === undefined ? {} : { partSize: options.partSize }),
    },
  );

  // Ensure both archive producer and age process completed cleanly with zero errors.
  await Promise.all([archive.done, encrypted.done]);

  return {
    ciphertextBytes: upload.byteLength,
    etag: upload.etag,
    objectKey: upload.key,
    status: "PASS",
    uploadMode: upload.mode,
  };
}

function formatUtcStamp(date: Date): string {
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`;
}
