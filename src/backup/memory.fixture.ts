import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { PassThrough, Readable } from "node:stream";

import type { AgeRunner, AgeStreamHandle } from "@/backup/age";
import type {
  FirestoreDocEntry,
  FirestoreStore,
  GcpEnvironment,
  GcsBucketStore,
  GcsObjectMetadata,
  GcsSaveOptions,
} from "@/backup/gcp";

import { bech32Encode, validateAgeRecipient } from "@/backup/age";
import {
  compareUtf8Bytes,
  toBuffer,
  toIsolatedUint8Array,
} from "@/backup/codec";
import {
  AlreadyExistsError,
  defaultHouseholdDatabase,
  defaultScenariosDatabase,
  PreconditionFailedError,
} from "@/backup/gcp";

// Compact in-memory Firestore + GCS + AEAD AgeRunner test fixture for pure
// in-process, Java-free, external-binary-free unit tests.

export interface MemoryGcp {
  readonly env: GcpEnvironment;
  readonly householdDb: MemoryFirestore;
  readonly portfolioBucket: MemoryGcsBucket;
  readonly scenariosDb: MemoryFirestore;
}

interface StoredGcsObject {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly metadata: GcsObjectMetadata;
}

class MemoryFirestore implements FirestoreStore {
  public readonly databaseId: string;
  public readonly docs = new Map<string, Record<string, unknown>>();

  public constructor(databaseId: string) {
    this.databaseId = databaseId;
  }

  public async createDoc(
    path: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    await Promise.resolve();
    if (this.docs.has(path)) {
      throw new AlreadyExistsError(`Document already exists: ${path}`);
    }
    this.docs.set(path, cloneRecord(data));
  }

  public async getDoc(path: string): Promise<null | Record<string, unknown>> {
    await Promise.resolve();
    const found = this.docs.get(path);
    return found === undefined ? null : cloneRecord(found);
  }

  public async listDocs(
    collectionPath: string,
  ): Promise<readonly FirestoreDocEntry[]> {
    await Promise.resolve();
    const prefix = `${collectionPath}/`;
    const targetDepth = collectionPath.split("/").length + 1;
    const entries: FirestoreDocEntry[] = [];
    for (const [docPath, data] of this.docs.entries()) {
      if (!docPath.startsWith(prefix)) {
        continue;
      }
      const segments = docPath.split("/");
      if (segments.length !== targetDepth) {
        continue;
      }
      entries.push({
        data: cloneRecord(data),
        id: docPath.slice(docPath.lastIndexOf("/") + 1),
        path: docPath,
      });
    }
    entries.sort((left, right) => compareUtf8Bytes(left.id, right.id));
    return entries;
  }

  public async listDocumentIds(
    collectionPath: string,
  ): Promise<readonly string[]> {
    await Promise.resolve();
    const prefix = `${collectionPath}/`;
    const ids = new Set<string>();
    for (const docPath of this.docs.keys()) {
      if (!docPath.startsWith(prefix)) {
        continue;
      }
      const tail = docPath.slice(prefix.length);
      const slash = tail.indexOf("/");
      ids.add(slash === -1 ? tail : tail.slice(0, slash));
    }
    return [...ids].sort(compareUtf8Bytes);
  }

  public unsafeSetRaw(path: string, data: Record<string, unknown>): void {
    this.docs.set(path, cloneRecord(data));
  }
}

class MemoryGcsBucket implements GcsBucketStore {
  public readonly bucketName: string;
  public readonly objects = new Map<string, StoredGcsObject>();
  private generationCounter = 1_700_000_000_000_000n;

  public constructor(bucketName: string) {
    this.bucketName = bucketName;
  }

  public bumpGeneration(delta: bigint): void {
    this.generationCounter += delta;
  }

  public createReadStream(objectPath: string, generation?: string): Readable {
    const found = this.objects.get(objectPath);
    if (
      found === undefined ||
      (generation !== undefined && found.metadata.generation !== generation)
    ) {
      return new Readable({
        read(): void {
          this.destroy(new Error(`GCS object not available: ${objectPath}`));
        },
      });
    }
    return Readable.from([toBuffer(toIsolatedUint8Array(found.bytes))]);
  }

  public async downloadObject(
    objectPath: string,
    generation?: string,
  ): Promise<Uint8Array<ArrayBuffer>> {
    await Promise.resolve();
    const found = this.objects.get(objectPath);
    if (
      found === undefined ||
      (generation !== undefined && found.metadata.generation !== generation)
    ) {
      throw new Error(`GCS object not available: ${objectPath}`);
    }
    return toIsolatedUint8Array(found.bytes);
  }

  public async getMetadata(
    objectPath: string,
  ): Promise<GcsObjectMetadata | null> {
    await Promise.resolve();
    const found = this.objects.get(objectPath);
    return found === undefined ? null : { ...found.metadata };
  }

  public async listObjects(prefix = ""): Promise<readonly GcsObjectMetadata[]> {
    await Promise.resolve();
    const out: GcsObjectMetadata[] = [];
    for (const [name, obj] of this.objects.entries()) {
      if (name.startsWith(prefix)) {
        out.push({ ...obj.metadata });
      }
    }
    out.sort((left, right) => compareUtf8Bytes(left.name, right.name));
    return out;
  }

  public async saveObject(
    objectPath: string,
    bytes: Uint8Array,
    options: GcsSaveOptions,
  ): Promise<GcsObjectMetadata> {
    await Promise.resolve();
    if (options.ifGenerationMatch === 0 && this.objects.has(objectPath)) {
      throw new PreconditionFailedError(`Object already exists: ${objectPath}`);
    }
    const copy = toIsolatedUint8Array(bytes);
    this.generationCounter += 1n;
    const metadata: GcsObjectMetadata = {
      contentType: options.contentType,
      generation: this.generationCounter.toString(),
      name: objectPath,
      size: copy.byteLength,
    };
    this.objects.set(objectPath, { bytes: copy, metadata });
    return metadata;
  }
}

export function createMemoryGcp(
  bucketName = "demo-exactis-portfolios",
): MemoryGcp {
  const householdDb = new MemoryFirestore(defaultHouseholdDatabase);
  const scenariosDb = new MemoryFirestore(defaultScenariosDatabase);
  const portfolioBucket = new MemoryGcsBucket(bucketName);
  return {
    env: { householdDb, portfolioBucket, scenariosDb },
    householdDb,
    portfolioBucket,
    scenariosDb,
  };
}

// Pure-Node ChaCha20-Poly1305 AEAD AgeRunner for deterministic in-process
// round-trip and tamper tests without requiring the external `age` binary on
// CI runners.
export function createTestAeadAgeRunner(): AgeRunner {
  return {
    decryptStream(input: Readable, identityFilePath: string): AgeStreamHandle {
      const out = new PassThrough();
      const done = (async (): Promise<void> => {
        try {
          const identity = (await readFile(identityFilePath, "utf8")).trim();
          const key = createHash("sha256").update(identity, "utf8").digest();
          const full = await readReadableToBuffer(input);
          const nonce = full.subarray(0, 12);
          const tag = full.subarray(12, 28);
          const ciphertext = full.subarray(28);
          const decipher = createDecipheriv("chacha20-poly1305", key, nonce, {
            authTagLength: 16,
          });
          decipher.setAuthTag(tag);
          const plain = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final(),
          ]);
          out.end(plain);
        } catch (error: unknown) {
          out.emit("error", error);
          out.destroy();
          throw error;
        }
      })();
      done.catch(() => undefined);
      return { done, output: out };
    },

    encryptStream(input: Readable, rawRecipient: string): AgeStreamHandle {
      const recipient = validateAgeRecipient(rawRecipient);
      const key = createHash("sha256").update(recipient, "utf8").digest();
      const out = new PassThrough();
      const done = (async (): Promise<void> => {
        try {
          const nonce = randomBytes(12);
          const cipher = createCipheriv("chacha20-poly1305", key, nonce, {
            authTagLength: 16,
          });
          const plain = await readReadableToBuffer(input);
          const encrypted = Buffer.concat([
            cipher.update(plain),
            cipher.final(),
          ]);
          const tag = cipher.getAuthTag();
          out.write(nonce);
          out.write(tag);
          out.end(encrypted);
        } catch (error: unknown) {
          out.emit("error", error);
          out.destroy();
          throw error;
        }
      })();
      done.catch(() => undefined);
      return { done, output: out };
    },
  };
}

export function makeSyntheticClassicRecipient(seedByte = 7): string {
  const bytes = new Uint8Array(32).fill(seedByte);
  return bech32Encode("age", bytes);
}

export function makeSyntheticPqRecipient(seedByte = 11): string {
  const bytes = new Uint8Array(1216).fill(seedByte);
  return bech32Encode("age1pq", bytes);
}

export async function readReadableToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const raw of stream) {
    if (Buffer.isBuffer(raw)) {
      chunks.push(raw);
    } else if (raw instanceof Uint8Array) {
      chunks.push(toBuffer(raw));
    } else {
      throw new Error("Expected binary chunk in test stream");
    }
  }
  return Buffer.concat(chunks);
}

function cloneRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = cloneValue(value);
  }
  return out;
}

function cloneValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return toIsolatedUint8Array(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = cloneValue(entry);
    }
    return out;
  }
  return value;
}
