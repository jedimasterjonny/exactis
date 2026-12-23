import type { Readable } from "node:stream";

import { Firestore, Timestamp } from "@google-cloud/firestore";
import { Storage } from "@google-cloud/storage";

import {
  compareUtf8Bytes,
  isRecord,
  toBuffer,
  toIsolatedUint8Array,
} from "@/backup/codec";

// Minimal Firestore and Cloud Storage contracts plus live GCP adapters used by
// the off-GCP backup job and restore CLI. Kept self-contained from Next.js app
// modules so backup-only and app-only CI builds stay cleanly decoupled.

export const backupCollections = {
  branches: "branches",
  householdVersions: "household_versions",
  portfolioVersions: "portfolio_versions",
  streams: "streams",
  tombstones: "tombstones",
  versions: "versions",
} as const;

export const defaultHouseholdDatabase = "(default)";
export const defaultScenariosDatabase = "scenarios";

export type BackupEnv = Readonly<Record<string, string | undefined>>;

export interface FirestoreDocEntry {
  readonly data: Record<string, unknown>;
  readonly id: string;
  readonly path: string;
}

export interface FirestoreStore {
  readonly createDoc: (
    path: string,
    data: Record<string, unknown>,
  ) => Promise<void>;
  readonly databaseId: string;
  readonly getDoc: (path: string) => Promise<null | Record<string, unknown>>;
  readonly listDocs: (
    collectionPath: string,
  ) => Promise<readonly FirestoreDocEntry[]>;
  readonly listDocumentIds: (
    collectionPath: string,
  ) => Promise<readonly string[]>;
}

export interface GcpEnvironment {
  readonly householdDb: FirestoreStore;
  readonly portfolioBucket: GcsBucketStore;
  readonly scenariosDb: FirestoreStore;
}

export interface GcsBucketStore {
  readonly bucketName: string;
  readonly createReadStream: (
    objectPath: string,
    generation?: string,
  ) => Readable;
  readonly downloadObject: (
    objectPath: string,
    generation?: string,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  readonly getMetadata: (
    objectPath: string,
  ) => Promise<GcsObjectMetadata | null>;
  readonly listObjects: (
    prefix?: string,
  ) => Promise<readonly GcsObjectMetadata[]>;
  readonly saveObject: (
    objectPath: string,
    bytes: Uint8Array,
    options: GcsSaveOptions,
  ) => Promise<GcsObjectMetadata>;
}

export interface GcsObjectMetadata {
  readonly contentType: string;
  readonly crc32c?: string;
  readonly generation: string;
  readonly md5Hash?: string;
  readonly name: string;
  readonly size: number;
}

export interface GcsSaveOptions {
  readonly contentType: string;
  readonly ifGenerationMatch: number;
  readonly validation: "crc32c" | false;
}

export interface LiveGcpContext {
  readonly gcp: GcpEnvironment;
  readonly householdDatabase: string;
  readonly isStorageEmulator: boolean;
  readonly portfolioBucket: string;
  readonly projectId: string;
  readonly scenariosDatabase: string;
}

export interface NanoTimestamp {
  readonly nanoseconds: number;
  readonly seconds: number;
}

interface RawGcsMetadata {
  readonly contentType?: string;
  readonly crc32c?: string;
  readonly generation?: number | string;
  readonly md5Hash?: string;
  readonly name?: string;
  readonly size?: number | string;
}

export class AlreadyExistsError extends Error {
  public readonly code = 6;

  public constructor(message = "ALREADY_EXISTS") {
    super(message);
    this.name = "AlreadyExistsError";
  }
}

export class PreconditionFailedError extends Error {
  public readonly code = 412;

  public constructor(message = "Precondition Failed") {
    super(message);
    this.name = "PreconditionFailedError";
  }
}

// Fail-closed guard preventing accidental live GCP connections from developer
// workstations holding local ADC credentials.
export function assertGcpEnvironmentAuthorized(
  env: BackupEnv,
  options: { readonly shouldAllowCloudRunJob?: boolean } = {},
): {
  readonly isFirestoreEmulator: boolean;
  readonly isStorageEmulator: boolean;
} {
  const isFirestoreEmulator = isNonEmpty(env["FIRESTORE_EMULATOR_HOST"]);
  const isStorageEmulator = isNonEmpty(env["STORAGE_EMULATOR_HOST"]);
  const isLiveAuthorized =
    env["EXACTIS_USE_LIVE_GCP"] === "1" ||
    (options.shouldAllowCloudRunJob === true &&
      isNonEmpty(env["CLOUD_RUN_JOB"]));

  if (!isLiveAuthorized && (!isFirestoreEmulator || !isStorageEmulator)) {
    throw new Error(
      "Refusing to connect to live GCP: set EXACTIS_USE_LIVE_GCP=1 (or both FIRESTORE_EMULATOR_HOST and STORAGE_EMULATOR_HOST)",
    );
  }
  return { isFirestoreEmulator, isStorageEmulator };
}

export function createLiveGcpFromEnv(
  env: BackupEnv,
  options: { readonly shouldAllowCloudRunJob?: boolean } = {},
): LiveGcpContext {
  const { isStorageEmulator } = assertGcpEnvironmentAuthorized(env, options);
  const projectId = requireTrimmedEnv(env, "GOOGLE_CLOUD_PROJECT");
  const portfolioBucket = requireTrimmedEnv(env, "EXACTIS_PORTFOLIO_BUCKET");
  const householdDatabase = envOrDefault(
    env,
    "FIRESTORE_HOUSEHOLD_DATABASE",
    defaultHouseholdDatabase,
  );
  const scenariosDatabase = envOrDefault(
    env,
    "FIRESTORE_SCENARIOS_DATABASE",
    defaultScenariosDatabase,
  );

  return {
    gcp: {
      householdDb: createLiveFirestoreStore(projectId, householdDatabase),
      portfolioBucket: createLiveGcsBucketStore({
        bucketName: portfolioBucket,
        isStorageEmulator,
        projectId,
      }),
      scenariosDb: createLiveFirestoreStore(projectId, scenariosDatabase),
    },
    householdDatabase,
    isStorageEmulator,
    portfolioBucket,
    projectId,
    scenariosDatabase,
  };
}

export function equalNanoTimestamps(
  left: NanoTimestamp,
  right: NanoTimestamp,
): boolean {
  return (
    left.seconds === right.seconds && left.nanoseconds === right.nanoseconds
  );
}

export function isAlreadyExistsError(error: unknown): boolean {
  if (error instanceof AlreadyExistsError) {
    return true;
  }
  if (isRecord(error)) {
    const code = error["code"];
    return code === 6 || code === "ALREADY_EXISTS";
  }
  return false;
}

// Runtime type guard for Firestore Timestamp-like objects (both real
// `@google-cloud/firestore` Timestamp instances and plain `{ seconds, nanoseconds }`).
export function isNanoTimestamp(value: unknown): value is NanoTimestamp {
  if (!isRecord(value) || Object.keys(value).length !== 2) {
    return false;
  }
  const seconds = value["seconds"];
  const nanoseconds = value["nanoseconds"];
  return (
    typeof seconds === "number" &&
    typeof nanoseconds === "number" &&
    Number.isSafeInteger(seconds) &&
    Number.isInteger(nanoseconds) &&
    nanoseconds >= 0 &&
    nanoseconds <= 999_999_999
  );
}

export function isPreconditionFailedError(error: unknown): boolean {
  if (error instanceof PreconditionFailedError) {
    return true;
  }
  if (isRecord(error)) {
    const code = error["code"];
    return code === 412 || code === "412";
  }
  return false;
}

export function requireTrimmedEnv(env: BackupEnv, name: string): string {
  const value = (env[name] ?? "").trim();
  if (value === "") {
    throw new Error(`${name} is required and must not be empty`);
  }
  return value;
}

function createLiveFirestoreStore(
  projectId: string,
  databaseId: string,
): FirestoreStore {
  const db = new Firestore({ databaseId, projectId });
  return {
    createDoc: async (
      path: string,
      data: Record<string, unknown>,
    ): Promise<void> => {
      await db.doc(path).create(toFirestoreSdkRecord(data));
    },
    databaseId,
    getDoc: async (path: string): Promise<null | Record<string, unknown>> => {
      const snap = await db.doc(path).get();
      if (!snap.exists) {
        return null;
      }
      const raw = snap.data();
      return raw === undefined ? null : fromFirestoreSdkRecord(raw);
    },
    listDocs: async (
      collectionPath: string,
    ): Promise<readonly FirestoreDocEntry[]> => {
      const snap = await db.collection(collectionPath).get();
      const entries: FirestoreDocEntry[] = snap.docs.map((doc) => ({
        data: fromFirestoreSdkRecord(doc.data()),
        id: doc.id,
        path: doc.ref.path,
      }));
      entries.sort((left, right) => compareUtf8Bytes(left.id, right.id));
      return entries;
    },
    listDocumentIds: async (
      collectionPath: string,
    ): Promise<readonly string[]> => {
      const refs = await db.collection(collectionPath).listDocuments();
      return refs.map((ref) => ref.id).sort(compareUtf8Bytes);
    },
  };
}

function createLiveGcsBucketStore(config: {
  readonly bucketName: string;
  readonly isStorageEmulator: boolean;
  readonly projectId: string;
}): GcsBucketStore {
  const storage = new Storage({ projectId: config.projectId });
  const getMetadata = async (
    objectPath: string,
  ): Promise<GcsObjectMetadata | null> => {
    const file = storage.bucket(config.bucketName).file(objectPath);
    try {
      const [meta] = await file.getMetadata();
      return normalizeMetadata(objectPath, meta);
    } catch (error: unknown) {
      if (isRecord(error) && error["code"] === 404) {
        return null;
      }
      throw error;
    }
  };

  return {
    bucketName: config.bucketName,
    createReadStream: (objectPath: string, generation?: string): Readable => {
      const file = storage
        .bucket(config.bucketName)
        .file(
          objectPath,
          generation === undefined ? undefined : { generation },
        );
      return file.createReadStream();
    },
    downloadObject: async (
      objectPath: string,
      generation?: string,
    ): Promise<Uint8Array<ArrayBuffer>> => {
      const file = storage
        .bucket(config.bucketName)
        .file(
          objectPath,
          generation === undefined ? undefined : { generation },
        );
      const [buf] = await file.download();
      return toIsolatedUint8Array(buf);
    },
    getMetadata,
    listObjects: async (prefix = ""): Promise<readonly GcsObjectMetadata[]> => {
      const [files] = await storage
        .bucket(config.bucketName)
        .getFiles({ autoPaginate: true, prefix });
      const out: GcsObjectMetadata[] = files.map((file) =>
        normalizeMetadata(file.name, file.metadata),
      );
      out.sort((left, right) => compareUtf8Bytes(left.name, right.name));
      return out;
    },
    saveObject: async (
      objectPath: string,
      bytes: Uint8Array,
      options: GcsSaveOptions,
    ): Promise<GcsObjectMetadata> => {
      const file = storage.bucket(config.bucketName).file(objectPath);
      await file.save(toBuffer(bytes), {
        metadata: { contentType: options.contentType },
        preconditionOpts: { ifGenerationMatch: options.ifGenerationMatch },
        resumable: false,
        validation: config.isStorageEmulator ? false : options.validation,
      });
      const meta = await getMetadata(objectPath);
      if (meta === null) {
        throw new Error("Uploaded GCS object metadata could not be read back");
      }
      return meta;
    },
  };
}

function envOrDefault(env: BackupEnv, name: string, fallback: string): string {
  const value = (env[name] ?? "").trim();
  return value === "" ? fallback : value;
}

function fromFirestoreSdkRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = fromFirestoreSdkValue(value);
  }
  return out;
}

function fromFirestoreSdkValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Timestamp) {
    return { nanoseconds: value.nanoseconds, seconds: value.seconds };
  }
  if (value instanceof Uint8Array) {
    return toIsolatedUint8Array(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => fromFirestoreSdkValue(item));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = fromFirestoreSdkValue(entry);
  }
  return out;
}

function isNonEmpty(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== "";
}

function normalizeMetadata(
  fallbackName: string,
  meta: RawGcsMetadata,
): GcsObjectMetadata {
  const generation =
    meta.generation === undefined ? "" : String(meta.generation);
  if (generation === "") {
    throw new Error("GCS object metadata missing generation");
  }
  return {
    contentType: meta.contentType ?? "application/octet-stream",
    ...(meta.crc32c === undefined ? {} : { crc32c: meta.crc32c }),
    generation,
    ...(meta.md5Hash === undefined ? {} : { md5Hash: meta.md5Hash }),
    name: meta.name ?? fallbackName,
    size: Number(meta.size ?? 0),
  };
}

function toFirestoreSdkRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = toFirestoreSdkValue(value);
  }
  return out;
}

function toFirestoreSdkValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return toBuffer(value);
  }
  if (isNanoTimestamp(value)) {
    return new Timestamp(value.seconds, value.nanoseconds);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toFirestoreSdkValue(item));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = toFirestoreSdkValue(entry);
  }
  return out;
}
