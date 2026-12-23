import { Readable } from "node:stream";

import type { AgeRunner } from "@/backup/age";
import type { FirestoreStore, GcpEnvironment } from "@/backup/gcp";

import { createCliAgeRunner } from "@/backup/age";
import {
  readAndVerifyBackupArchive,
  serializeFirestoreValue,
} from "@/backup/archive";
import { canonicalJson, sha256Hex, toBuffer } from "@/backup/codec";
import {
  backupCollections,
  isAlreadyExistsError,
  isPreconditionFailedError,
} from "@/backup/gcp";

// Operator disaster-recovery restore runner for off-GCP backups.
//
// Decrypts an `age`-encrypted backup archive using an operator-supplied private
// key file, strictly verifies `manifest.sha256` (every entry 1-to-1 + every GCS
// blob SHA-256), and idempotently restores into fresh Firestore `(default)` +
// `scenarios` DBs and GCS bucket.
//
// When restoring into a fresh GCS bucket, GCS assigns a fresh server-side
// `generation` to every restored blob; `portfolio_versions/{pad10(v)}.generation`
// is automatically updated to the restored bucket's generation so pinned
// downloads work immediately.

export interface RunRestoreOptions {
  readonly ageRunner?: AgeRunner;
  readonly encryptedInput: Readable | Uint8Array;
  readonly identityFilePath: string;
  readonly isDryRun?: boolean;
  readonly isStorageEmulator?: boolean;
}

export interface RunRestoreResult {
  readonly isDryRun: boolean;
  readonly isManifestVerified: true;
  readonly restoredGenerationMap: ReadonlyMap<string, string>;
  readonly status: "PASS";
}

export async function runRestore(
  gcp: GcpEnvironment,
  options: RunRestoreOptions,
): Promise<RunRestoreResult> {
  const ageRunner = options.ageRunner ?? createCliAgeRunner();
  const isDryRun = options.isDryRun ?? false;
  const isStorageEmulator = options.isStorageEmulator ?? false;

  const sourceStream =
    options.encryptedInput instanceof Uint8Array
      ? Readable.from([toBuffer(options.encryptedInput)])
      : options.encryptedInput;

  const decrypted = ageRunner.decryptStream(
    sourceStream,
    options.identityFilePath,
  );
  const verified = await readAndVerifyBackupArchive(decrypted.output);
  await decrypted.done;

  const validated = validateRestoreArchivePaths(verified);

  if (isDryRun) {
    return {
      isDryRun: true,
      isManifestVerified: true,
      restoredGenerationMap: new Map<string, string>(),
      status: "PASS",
    };
  }

  // 1. Restore GCS blobs first, recording the restored bucket's assigned generations.
  const restoredGenerationMap = new Map<string, string>();
  for (const blob of verified.gcsEntries) {
    const generation = await restoreGcsBlob({
      blobBytes: blob.bytes,
      contentType: blob.contentType,
      gcp,
      isStorageEmulator,
      name: blob.name,
      sha256: blob.sha256,
    });
    restoredGenerationMap.set(blob.name, generation);
  }

  // 2. Restore `(default)` portfolio_versions with remapped GCS generations.
  for (const entry of validated.portfolioDocs) {
    const patchedData: Record<string, unknown> = {
      ...entry.data,
      generation: restoredGenerationMap.get(entry.objectPath),
    };
    await createDocIdempotent({
      context: "portfolio_versions",
      data: patchedData,
      db: gcp.householdDb,
      docPath: entry.path,
    });
  }

  // 3. Restore `(default)` household_versions.
  for (const doc of verified.defaultHouseholdVersions) {
    await createDocIdempotent({
      context: "household_versions",
      data: doc.data,
      db: gcp.householdDb,
      docPath: doc.path,
    });
  }

  // 4. Restore `scenarios` stream versions FIRST, then branches, then tombstones.
  for (const doc of verified.scenarioStreamVersions) {
    await createDocIdempotent({
      context: "scenario_version",
      data: doc.data,
      db: gcp.scenariosDb,
      docPath: doc.path,
    });
  }
  for (const doc of verified.scenarioBranches) {
    await createDocIdempotent({
      context: "scenario_branch",
      data: doc.data,
      db: gcp.scenariosDb,
      docPath: doc.path,
    });
  }
  for (const doc of verified.scenarioTombstones) {
    await createDocIdempotent({
      context: "scenario_tombstone",
      data: doc.data,
      db: gcp.scenariosDb,
      docPath: doc.path,
    });
  }

  return {
    isDryRun: false,
    isManifestVerified: true,
    restoredGenerationMap,
    status: "PASS",
  };
}

function assertCollectionDocPath(
  doc: { readonly id: string; readonly path: string },
  collection: string,
): void {
  const segments = doc.path.split("/");
  if (
    segments.length !== 2 ||
    segments[0] !== collection ||
    segments[1] !== doc.id ||
    doc.id === ""
  ) {
    throw new Error(
      `Archived document path does not match ${collection}: ${doc.path}`,
    );
  }
}

function assertStreamVersionDocPath(doc: {
  readonly id: string;
  readonly path: string;
}): void {
  const segments = doc.path.split("/");
  if (
    segments.length !== 4 ||
    segments[0] !== backupCollections.streams ||
    segments[1] === "" ||
    segments[2] !== backupCollections.versions ||
    segments[3] !== doc.id ||
    doc.id === ""
  ) {
    throw new Error(`Archived scenario version path is invalid: ${doc.path}`);
  }
}

async function createDocIdempotent(params: {
  readonly context: string;
  readonly data: Record<string, unknown>;
  readonly db: FirestoreStore;
  readonly docPath: string;
}): Promise<void> {
  try {
    await params.db.createDoc(params.docPath, params.data);
  } catch (error: unknown) {
    if (!isAlreadyExistsError(error)) {
      throw error;
    }
    const existing = await params.db.getDoc(params.docPath);
    if (existing === null) {
      throw new Error(
        `Firestore returned ALREADY_EXISTS (${params.context}) but doc could not be read`,
      );
    }
    const isMatch =
      canonicalJson(serializeFirestoreValue(existing)) ===
      canonicalJson(serializeFirestoreValue(params.data));
    if (!isMatch) {
      throw new Error(
        `Restore idempotency mismatch (${params.context}): existing document differs`,
      );
    }
  }
}

async function restoreGcsBlob(params: {
  readonly blobBytes: Uint8Array;
  readonly contentType: string;
  readonly gcp: GcpEnvironment;
  readonly isStorageEmulator: boolean;
  readonly name: string;
  readonly sha256: string;
}): Promise<string> {
  try {
    const savedMeta = await params.gcp.portfolioBucket.saveObject(
      params.name,
      params.blobBytes,
      {
        contentType: params.contentType,
        ifGenerationMatch: 0,
        validation: params.isStorageEmulator ? false : "crc32c",
      },
    );
    return savedMeta.generation;
  } catch (error: unknown) {
    if (!isPreconditionFailedError(error)) {
      throw error;
    }
    const existingMeta = await params.gcp.portfolioBucket.getMetadata(
      params.name,
    );
    if (existingMeta === null) {
      throw new Error(
        "GCS returned 412 during restore but existing object metadata missing",
      );
    }
    const existingBytes = await params.gcp.portfolioBucket.downloadObject(
      params.name,
      existingMeta.generation,
    );
    if (
      existingBytes.byteLength !== params.blobBytes.byteLength ||
      sha256Hex(existingBytes) !== params.sha256
    ) {
      throw new Error(
        "Restore idempotency mismatch (GCS): existing bucket object differs from backup",
      );
    }
    return existingMeta.generation;
  }
}

function validateRestoreArchivePaths(
  verified: Awaited<ReturnType<typeof readAndVerifyBackupArchive>>,
): {
  readonly portfolioDocs: readonly {
    readonly data: Record<string, unknown>;
    readonly objectPath: string;
    readonly path: string;
  }[];
} {
  const portfolioDocs: {
    readonly data: Record<string, unknown>;
    readonly objectPath: string;
    readonly path: string;
  }[] = [];
  for (const doc of verified.defaultPortfolioVersions) {
    assertCollectionDocPath(doc, backupCollections.portfolioVersions);
    const objectPath = doc.data["objectPath"];
    if (typeof objectPath !== "string") {
      throw new Error("Archived portfolio_versions doc missing objectPath");
    }
    if (!verified.gcsBlobs.has(objectPath)) {
      throw new Error(
        "Archived portfolio_versions doc references missing GCS object",
      );
    }
    portfolioDocs.push({ data: doc.data, objectPath, path: doc.path });
  }
  for (const doc of verified.defaultHouseholdVersions) {
    assertCollectionDocPath(doc, backupCollections.householdVersions);
  }
  for (const doc of verified.scenarioStreamVersions) {
    assertStreamVersionDocPath(doc);
  }
  for (const doc of verified.scenarioBranches) {
    assertCollectionDocPath(doc, backupCollections.branches);
  }
  for (const doc of verified.scenarioTombstones) {
    assertCollectionDocPath(doc, backupCollections.tombstones);
  }
  return { portfolioDocs };
}
