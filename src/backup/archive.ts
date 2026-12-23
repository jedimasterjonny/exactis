import { createHash } from "node:crypto";
import { PassThrough, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import type { FirestoreDocEntry, GcpEnvironment } from "@/backup/gcp";

import {
  compareUtf8Bytes,
  isRecord,
  sha256Hex,
  toBuffer,
  toIsolatedUint8Array,
} from "@/backup/codec";
import { backupCollections, isNanoTimestamp } from "@/backup/gcp";

// Deterministic POSIX ustar/PAX `.tar.gz` archive builder & strict verifier with
// standard `sha256sum`-compatible `manifest.sha256`.
//
// Archive layout:
//   backup-meta.json
//   firestore/default/household_versions.ndjson
//   firestore/default/portfolio_versions.ndjson
//   firestore/scenarios/branches.ndjson
//   firestore/scenarios/streams_versions.ndjson
//   firestore/scenarios/tombstones.ndjson
//   gcs/blobs/<objectPath>           (streamed 1-by-1 without buffering all blobs)
//   gcs/metadata.ndjson
//   manifest.sha256                  (LAST entry; covers every other file 1-to-1)
//
// Compatible with standard Unix tools:
//   `age -d -i key.txt ... | tar -xzf - && sha256sum -c manifest.sha256`

const typeTagKey = "$exactisType";
const escapeKey = "$exactisEscape";
const manifestLineRe = /^([0-9a-f]{64}) {2}(.+)$/u;
const maxUstarOctalSize = 0o77_777_777_777;
const defaultMaxDecompressedBytes = 512 * 1024 * 1024;
const paxDecimalRe = /^(?:0|[1-9]\d*)$/u;
const paxLengthRe = /^[1-9]\d*$/u;

export interface BackupMetadata {
  readonly createdAt: string;
  readonly formatVersion: 1;
  readonly householdDatabase: string;
  readonly portfolioBucket: string;
  readonly projectId: string;
  readonly scenariosDatabase: string;
}

export interface VerifiedBackupArchive {
  readonly defaultHouseholdVersions: readonly ArchivedFirestoreDoc[];
  readonly defaultPortfolioVersions: readonly ArchivedFirestoreDoc[];
  readonly gcsBlobs: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
  readonly gcsEntries: readonly ArchivedGcsBlob[];
  readonly gcsMetadata: readonly ArchivedGcsMeta[];
  readonly manifestEntries: ReadonlyMap<string, string>;
  readonly meta: BackupMetadata;
  readonly scenarioBranches: readonly ArchivedFirestoreDoc[];
  readonly scenarioStreamVersions: readonly ArchivedFirestoreDoc[];
  readonly scenarioTombstones: readonly ArchivedFirestoreDoc[];
}

interface ArchivedFirestoreDoc {
  readonly data: Record<string, unknown>;
  readonly id: string;
  readonly path: string;
}

interface ArchivedGcsBlob {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
  readonly generation: string;
  readonly name: string;
  readonly sha256: string;
  readonly size: number;
}

interface ArchivedGcsMeta {
  readonly contentType: string;
  readonly generation: string;
  readonly name: string;
  readonly sha256: string;
  readonly size: number;
}

// Streams `(default)` + `scenarios` Firestore docs + all GCS `.portfolio` blobs
// + `manifest.sha256` into a gzipped POSIX tar stream.
export function createBackupArchiveStream(
  gcp: GcpEnvironment,
  meta: BackupMetadata,
): { readonly done: Promise<void>; readonly stream: Readable } {
  const tarPass = new PassThrough();
  const gzip = createGzip({ level: 6 });
  tarPass.on("error", (err: Error) => {
    gzip.destroy(err);
  });
  gzip.once("close", () => {
    tarPass.destroy();
  });
  tarPass.pipe(gzip);

  const done = writeBackupArchive({ gcp, meta, tarPass });
  done.catch(() => undefined);

  return { done, stream: gzip };
}

export function deserializeFirestoreValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deserializeFirestoreValue(item));
  }
  if (isRecord(value)) {
    return deserializeFirestoreObject(value);
  }
  throw new Error(`Unexpected value type in backup archive: ${typeof value}`);
}

export async function readAndVerifyBackupArchive(
  tarGzInput: Readable | Uint8Array,
  options: { readonly maxDecompressedBytes?: number } = {},
): Promise<VerifiedBackupArchive> {
  const maxDecompressedBytes =
    options.maxDecompressedBytes ?? defaultMaxDecompressedBytes;
  const tarBuf = await gunzipToBuffer(tarGzInput, maxDecompressedBytes);
  const entries = parseTarEntries(tarBuf);
  const manifestEntries = verifyManifest(entries);

  const requireEntry = (entryPath: string): Uint8Array<ArrayBuffer> => {
    const found = entries.get(entryPath);
    if (found === undefined) {
      throw new Error(`Backup archive missing required entry: ${entryPath}`);
    }
    return found;
  };

  const meta = parseBackupMetadata(requireEntry("backup-meta.json"));
  const gcsMetadata = parseGcsMetadata(requireEntry("gcs/metadata.ndjson"));
  const { gcsBlobs, gcsEntries } = collectVerifiedGcsBlobs(
    entries,
    gcsMetadata,
  );

  return {
    defaultHouseholdVersions: parseNdjsonDocs(
      requireEntry("firestore/default/household_versions.ndjson"),
    ),
    defaultPortfolioVersions: parseNdjsonDocs(
      requireEntry("firestore/default/portfolio_versions.ndjson"),
    ),
    gcsBlobs,
    gcsEntries,
    gcsMetadata,
    manifestEntries,
    meta,
    scenarioBranches: parseNdjsonDocs(
      requireEntry("firestore/scenarios/branches.ndjson"),
    ),
    scenarioStreamVersions: parseNdjsonDocs(
      requireEntry("firestore/scenarios/streams_versions.ndjson"),
    ),
    scenarioTombstones: parseNdjsonDocs(
      requireEntry("firestore/scenarios/tombstones.ndjson"),
    ),
  };
}

// Lossless Firestore value serialization preserving exact Timestamp
// `{ seconds, nanoseconds }` and `Uint8Array` Bytes without JS Date truncation.
export function serializeFirestoreValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(
        "Non-finite number cannot be serialized in backup archive",
      );
    }
    return value;
  }
  if (value instanceof Uint8Array) {
    return {
      base64: toBuffer(value).toString("base64"),
      [typeTagKey]: "bytes",
    };
  }
  if (isNanoTimestamp(value)) {
    return {
      nanoseconds: value.nanoseconds,
      seconds: value.seconds,
      [typeTagKey]: "timestamp",
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeFirestoreValue(item));
  }
  if (isRecord(value)) {
    return serializeFirestoreObject(value);
  }
  throw new Error(
    `Unsupported Firestore value type for backup: ${typeof value}`,
  );
}

function applyPaxOverrides(
  baseName: string,
  baseSize: number,
  pax: null | ReadonlyMap<string, string>,
): { readonly name: string; readonly size: number } {
  if (pax === null) {
    return { name: baseName, size: baseSize };
  }
  const paxPath = pax.get("path");
  const paxSize = pax.get("size");
  let size = baseSize;
  if (paxSize !== undefined) {
    if (!paxDecimalRe.test(paxSize)) {
      throw new Error("Invalid PAX size override");
    }
    const parsedSize = Number.parseInt(paxSize, 10);
    if (!Number.isSafeInteger(parsedSize)) {
      throw new Error("PAX size override exceeds safe integer range");
    }
    size = parsedSize;
  }
  return { name: paxPath ?? baseName, size };
}

function assertSafeArchivePath(entryPath: string): void {
  if (
    entryPath === "" ||
    entryPath.startsWith("/") ||
    hasControlChar(entryPath) ||
    entryPath.includes("\\") ||
    entryPath
      .split("/")
      .some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Error(`Unsafe archive entry path: ${JSON.stringify(entryPath)}`);
  }
}

function assertUint8Array(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  throw new Error("Expected binary stream chunk from GCS reader");
}

function buildPaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bodyLen = Buffer.byteLength(body, "utf8");
  let totalLen = bodyLen + String(bodyLen).length;
  while (String(totalLen).length + bodyLen !== totalLen) {
    totalLen = String(totalLen).length + bodyLen;
  }
  return Buffer.from(`${String(totalLen)}${body}`, "utf8");
}

function buildTarHeader(name: string, size: number, typeFlag: string): Buffer {
  const header = Buffer.alloc(512, 0);
  const nameBytes = Buffer.from(name, "utf8");
  nameBytes.copy(header, 0, 0, Math.min(nameBytes.byteLength, 100));
  writeOctal({ buf: header, length: 8, offset: 100, value: 0o644 }); // mode
  writeOctal({ buf: header, length: 8, offset: 108, value: 0 }); // uid
  writeOctal({ buf: header, length: 8, offset: 116, value: 0 }); // gid
  writeOctal({ buf: header, length: 12, offset: 124, value: size }); // size
  writeOctal({ buf: header, length: 12, offset: 136, value: 0 }); // mtime = 0 (deterministic)
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeFlag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  const chk = checksum.toString(8).padStart(6, "0");
  header.write(chk, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function collectVerifiedGcsBlobs(
  entries: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
  gcsMetadata: readonly ArchivedGcsMeta[],
): {
  readonly gcsBlobs: Map<string, Uint8Array<ArrayBuffer>>;
  readonly gcsEntries: readonly ArchivedGcsBlob[];
} {
  const gcsBlobs = new Map<string, Uint8Array<ArrayBuffer>>();
  const gcsEntries: ArchivedGcsBlob[] = [];
  for (const item of gcsMetadata) {
    const blobPath = `gcs/blobs/${item.name}`;
    const blobBytes = entries.get(blobPath);
    if (blobBytes === undefined) {
      throw new Error(
        "Backup archive missing GCS blob referenced in gcs/metadata.ndjson",
      );
    }
    if (
      blobBytes.byteLength !== item.size ||
      sha256Hex(blobBytes) !== item.sha256
    ) {
      throw new Error(
        "Backup archive GCS blob failed metadata size/SHA-256 check",
      );
    }
    gcsBlobs.set(item.name, blobBytes);
    gcsEntries.push({ ...item, bytes: blobBytes });
  }

  for (const entryPath of entries.keys()) {
    if (entryPath.startsWith("gcs/blobs/")) {
      const objectName = entryPath.slice("gcs/blobs/".length);
      if (!gcsBlobs.has(objectName)) {
        throw new Error("Backup archive contains unindexed GCS blob");
      }
    }
  }
  return { gcsBlobs, gcsEntries };
}

function deserializeFirestoreObject(obj: Record<string, unknown>): unknown {
  if (escapeKey in obj && Object.keys(obj).length === 1) {
    const inner = obj[escapeKey];
    if (!isRecord(inner)) {
      throw new Error("Invalid escaped map in backup archive");
    }
    return deserializePlainRecord(inner);
  }
  if (typeTagKey in obj) {
    const tag = obj[typeTagKey];
    if (tag === "bytes") {
      const b64 = obj["base64"];
      if (typeof b64 !== "string") {
        throw new Error("Invalid serialized bytes entry in backup archive");
      }
      return toIsolatedUint8Array(Buffer.from(b64, "base64"));
    }
    if (tag === "timestamp") {
      const seconds = obj["seconds"];
      const nanoseconds = obj["nanoseconds"];
      if (
        typeof seconds !== "number" ||
        typeof nanoseconds !== "number" ||
        !Number.isSafeInteger(seconds) ||
        !Number.isInteger(nanoseconds) ||
        nanoseconds < 0 ||
        nanoseconds > 999_999_999
      ) {
        throw new Error("Invalid serialized timestamp entry in backup archive");
      }
      return { nanoseconds, seconds };
    }
    throw new Error(`Unknown backup value tag: ${String(tag)}`);
  }
  return deserializePlainRecord(obj);
}

function deserializePlainRecord(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(obj)) {
    out[key] = deserializeFirestoreValue(entry);
  }
  return out;
}

function encodeNdjsonDocs(docs: readonly FirestoreDocEntry[]): Buffer {
  if (docs.length === 0) {
    return Buffer.alloc(0);
  }
  const lines = docs.map((doc) =>
    JSON.stringify({
      data: serializeFirestoreValue(doc.data),
      id: doc.id,
      path: doc.path,
    }),
  );
  return Buffer.from(`${lines.join("\n")}\n`, "utf8");
}

async function gunzipToBuffer(
  input: Readable | Uint8Array,
  maxDecompressedBytes: number,
): Promise<Buffer> {
  const gunzip = createGunzip();
  const source =
    input instanceof Uint8Array ? Readable.from([toBuffer(input)]) : input;
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback): void {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxDecompressedBytes) {
        callback(
          new Error("Backup archive exceeded maximum decompressed size"),
        );
        return;
      }
      chunks.push(chunk);
      callback();
    },
  });
  await pipeline(source, gunzip, sink);
  return Buffer.concat(chunks, totalBytes);
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseBackupMetadata(bytes: Uint8Array): BackupMetadata {
  const raw: unknown = JSON.parse(toBuffer(bytes).toString("utf8"));
  if (
    !isRecord(raw) ||
    raw["formatVersion"] !== 1 ||
    typeof raw["projectId"] !== "string" ||
    typeof raw["householdDatabase"] !== "string" ||
    typeof raw["scenariosDatabase"] !== "string" ||
    typeof raw["portfolioBucket"] !== "string" ||
    typeof raw["createdAt"] !== "string"
  ) {
    throw new Error("Invalid or unsupported backup-meta.json");
  }
  return {
    createdAt: raw["createdAt"],
    formatVersion: 1,
    householdDatabase: raw["householdDatabase"],
    portfolioBucket: raw["portfolioBucket"],
    projectId: raw["projectId"],
    scenariosDatabase: raw["scenariosDatabase"],
  };
}

function parseGcsMetadata(bytes: Uint8Array): readonly ArchivedGcsMeta[] {
  const text = toBuffer(bytes).toString("utf8");
  if (text.trim() === "") {
    return [];
  }
  const out: ArchivedGcsMeta[] = [];
  for (const line of text.split("\n")) {
    if (line === "") {
      continue;
    }
    const parsed: unknown = JSON.parse(line);
    if (
      !isRecord(parsed) ||
      typeof parsed["name"] !== "string" ||
      typeof parsed["generation"] !== "string" ||
      typeof parsed["size"] !== "number" ||
      typeof parsed["contentType"] !== "string" ||
      typeof parsed["sha256"] !== "string"
    ) {
      throw new Error("Invalid GCS metadata NDJSON record in backup archive");
    }
    out.push({
      contentType: parsed["contentType"],
      generation: parsed["generation"],
      name: parsed["name"],
      sha256: parsed["sha256"].toLowerCase(),
      size: parsed["size"],
    });
  }
  return out;
}

function parseManifestText(manifestText: string): Map<string, string> {
  const manifestEntries = new Map<string, string>();
  for (const line of manifestText.split("\n")) {
    if (line === "") {
      continue;
    }
    const match = manifestLineRe.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error("Malformed line in manifest.sha256");
    }
    const digest = match[1];
    const filePath = match[2];
    assertSafeArchivePath(filePath);
    if (filePath === "manifest.sha256") {
      throw new Error("manifest.sha256 must not self-reference");
    }
    if (manifestEntries.has(filePath)) {
      throw new Error("Duplicate path in manifest.sha256");
    }
    manifestEntries.set(filePath, digest);
  }
  return manifestEntries;
}

function parseNdjsonDocs(bytes: Uint8Array): readonly ArchivedFirestoreDoc[] {
  const text = toBuffer(bytes).toString("utf8");
  if (text.trim() === "") {
    return [];
  }
  const docs: ArchivedFirestoreDoc[] = [];
  for (const line of text.split("\n")) {
    if (line === "") {
      continue;
    }
    const parsed: unknown = JSON.parse(line);
    if (
      !isRecord(parsed) ||
      typeof parsed["path"] !== "string" ||
      typeof parsed["id"] !== "string" ||
      !isRecord(parsed["data"])
    ) {
      throw new Error("Invalid Firestore NDJSON record in backup archive");
    }
    docs.push({
      data: deserializePlainRecord(parsed["data"]),
      id: parsed["id"],
      path: parsed["path"],
    });
  }
  return docs;
}

function parseOctal(buf: Buffer, offset: number, length: number): number {
  const raw = stripNullTail(
    buf.subarray(offset, offset + length).toString("ascii"),
  ).trim();
  if (raw === "") {
    return 0;
  }
  if (!/^[0-7]+$/u.test(raw)) {
    throw new Error("Invalid octal field in tar header");
  }
  return Number.parseInt(raw, 8);
}

function parsePaxRecords(buf: Buffer): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let offset = 0;
  while (offset < buf.byteLength) {
    const spaceIdx = buf.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      throw new Error("Malformed PAX extended header");
    }
    const lenStr = buf.subarray(offset, spaceIdx).toString("ascii");
    const recLen = paxLengthRe.test(lenStr) ? Number.parseInt(lenStr, 10) : -1;
    const minLen = spaceIdx - offset + 3;
    if (
      !Number.isSafeInteger(recLen) ||
      recLen < minLen ||
      offset + recLen > buf.byteLength ||
      buf[offset + recLen - 1] !== 0x0a
    ) {
      throw new Error("Invalid PAX record length");
    }
    const recBody = buf
      .subarray(spaceIdx + 1, offset + recLen - 1)
      .toString("utf8");
    const eqIdx = recBody.indexOf("=");
    if (eqIdx === -1) {
      throw new Error("Malformed PAX key=value record");
    }
    out.set(recBody.slice(0, eqIdx), recBody.slice(eqIdx + 1));
    offset += recLen;
  }
  return out;
}

function parseTarEntries(
  tarBytes: Buffer,
): ReadonlyMap<string, Uint8Array<ArrayBuffer>> {
  const entries = new Map<string, Uint8Array<ArrayBuffer>>();
  let offset = 0;
  let nextPax: null | ReadonlyMap<string, string> = null;

  while (offset + 512 <= tarBytes.byteLength) {
    const header = tarBytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }
    const parsedHeader = parseTarHeaderBlock(header);
    offset += 512;

    if (parsedHeader.typeFlag === "x") {
      nextPax = readPaxPayload(tarBytes, offset, parsedHeader.size);
      offset += Math.ceil(parsedHeader.size / 512) * 512;
      continue;
    }

    const resolved = applyPaxOverrides(
      parsedHeader.baseName,
      parsedHeader.size,
      nextPax,
    );
    nextPax = null;
    const payload = readTarPayload(tarBytes, offset, resolved.size);
    offset += Math.ceil(resolved.size / 512) * 512;
    recordTarEntry(entries, parsedHeader.typeFlag, {
      name: resolved.name,
      payload,
    });
  }
  if (nextPax !== null) {
    throw new Error("Dangling PAX extended header at end of tar archive");
  }

  return entries;
}

function parseTarHeaderBlock(header: Buffer): {
  readonly baseName: string;
  readonly size: number;
  readonly typeFlag: string;
} {
  verifyHeaderChecksum(header);
  const typeFlag = header.subarray(156, 157).toString("ascii");
  const rawName = stripNullTail(header.subarray(0, 100).toString("utf8"));
  const rawPrefix = stripNullTail(header.subarray(345, 500).toString("utf8"));
  const size = parseOctal(header, 124, 12);
  const baseName = rawPrefix === "" ? rawName : `${rawPrefix}/${rawName}`;
  return { baseName, size, typeFlag };
}

function readPaxPayload(
  tarBytes: Buffer,
  offset: number,
  size: number,
): ReadonlyMap<string, string> {
  if (offset + size > tarBytes.byteLength) {
    throw new Error("Truncated PAX header payload in tar archive");
  }
  return parsePaxRecords(tarBytes.subarray(offset, offset + size));
}

function readTarPayload(
  tarBytes: Buffer,
  offset: number,
  size: number,
): Uint8Array<ArrayBuffer> {
  if (offset + size > tarBytes.byteLength) {
    throw new Error("Truncated entry payload in tar archive");
  }
  return toIsolatedUint8Array(tarBytes.subarray(offset, offset + size));
}

function recordTarEntry(
  entries: Map<string, Uint8Array<ArrayBuffer>>,
  typeFlag: string,
  entry: { readonly name: string; readonly payload: Uint8Array<ArrayBuffer> },
): void {
  if (typeFlag === "5") {
    const dirName = entry.name.endsWith("/")
      ? entry.name.slice(0, -1)
      : entry.name;
    assertSafeArchivePath(dirName);
    return;
  }
  if (typeFlag !== "0" && typeFlag !== "\0") {
    throw new Error(
      `Unsupported tar entry type flag: ${JSON.stringify(typeFlag)}`,
    );
  }
  assertSafeArchivePath(entry.name);
  if (entries.has(entry.name)) {
    throw new Error(`Duplicate entry path in backup archive: ${entry.name}`);
  }
  entries.set(entry.name, entry.payload);
}

function serializeFirestoreObject(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const sortedKeys = Object.keys(obj).sort(compareUtf8Bytes);
  const serialized: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    serialized[key] = serializeFirestoreValue(obj[key]);
  }
  if (typeTagKey in obj || escapeKey in obj) {
    return { [escapeKey]: serialized };
  }
  return serialized;
}

function stripNullTail(raw: string): string {
  const nullIdx = raw.indexOf("\0");
  return nullIdx === -1 ? raw : raw.slice(0, nullIdx);
}

function verifyHeaderChecksum(header: Buffer): void {
  const stored = parseOctal(header, 148, 8);
  let computed = 0;
  for (const [index, byte] of header.entries()) {
    computed += index >= 148 && index < 156 ? 0x20 : byte;
  }
  if (stored !== computed) {
    throw new Error("Tar header checksum mismatch");
  }
}

function verifyManifest(
  entries: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
): Map<string, string> {
  const manifestBytes = entries.get("manifest.sha256");
  if (manifestBytes === undefined) {
    throw new Error("Backup archive missing manifest.sha256");
  }
  const manifestEntries = parseManifestText(
    toBuffer(manifestBytes).toString("utf8"),
  );

  // Bijective verification: every non-manifest entry must be listed in
  // manifest.sha256, and every listed entry must exist with exact SHA-256.
  for (const [entryPath, payload] of entries.entries()) {
    if (entryPath === "manifest.sha256") {
      continue;
    }
    const expectedHash = manifestEntries.get(entryPath);
    if (expectedHash === undefined) {
      throw new Error(
        `Archive contains unlisted file not in manifest.sha256: ${entryPath}`,
      );
    }
    if (sha256Hex(payload) !== expectedHash) {
      throw new Error(
        `SHA-256 manifest verification failed for archive entry: ${entryPath}`,
      );
    }
  }
  for (const listedPath of manifestEntries.keys()) {
    if (!entries.has(listedPath)) {
      throw new Error(
        `Archive missing file listed in manifest.sha256: ${listedPath}`,
      );
    }
  }
  return manifestEntries;
}

async function writeBackupArchive(params: {
  readonly gcp: GcpEnvironment;
  readonly meta: BackupMetadata;
  readonly tarPass: PassThrough;
}): Promise<void> {
  const { gcp, meta, tarPass } = params;
  try {
    const manifest = new Map<string, string>();

    await writeTarBufferEntry({
      data: Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, "utf8"),
      entryPath: "backup-meta.json",
      manifest,
      out: tarPass,
    });

    await writeFirestoreEntries(tarPass, gcp, manifest);
    await writeGcsEntries(tarPass, gcp, manifest);
    await writeManifestEntry(tarPass, manifest);

    // Standard POSIX tar end-of-archive marker (two 512-byte zero blocks).
    await writeChunk(tarPass, Buffer.alloc(1024, 0));
    tarPass.end();
  } catch (error: unknown) {
    const err =
      error instanceof Error
        ? error
        : new Error("Backup archive creation failed");
    tarPass.destroy(err);
    throw err;
  }
}

async function writeChunk(stream: PassThrough, chunk: Buffer): Promise<void> {
  if (stream.destroyed) {
    throw new Error("Backup archive stream closed before completion");
  }
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      function cleanup(): void {
        stream.off("drain", onDrain);
        stream.off("close", onClose);
      }
      function onClose(): void {
        cleanup();
        reject(new Error("Backup archive stream closed before drain"));
      }
      function onDrain(): void {
        cleanup();
        resolve();
      }
      stream.once("drain", onDrain);
      stream.once("close", onClose);
    });
  }
}

async function writeFirestoreCollection(params: {
  readonly collectionPath: string;
  readonly db: GcpEnvironment["householdDb"];
  readonly entryPath: string;
  readonly manifest: Map<string, string>;
  readonly out: PassThrough;
}): Promise<void> {
  const docs = await params.db.listDocs(params.collectionPath);
  await writeTarBufferEntry({
    data: encodeNdjsonDocs(docs),
    entryPath: params.entryPath,
    manifest: params.manifest,
    out: params.out,
  });
}

async function writeFirestoreEntries(
  tarPass: PassThrough,
  gcp: GcpEnvironment,
  manifest: Map<string, string>,
): Promise<void> {
  await writeFirestoreCollection({
    collectionPath: backupCollections.householdVersions,
    db: gcp.householdDb,
    entryPath: "firestore/default/household_versions.ndjson",
    manifest,
    out: tarPass,
  });

  await writeFirestoreCollection({
    collectionPath: backupCollections.portfolioVersions,
    db: gcp.householdDb,
    entryPath: "firestore/default/portfolio_versions.ndjson",
    manifest,
    out: tarPass,
  });

  await writeFirestoreCollection({
    collectionPath: backupCollections.branches,
    db: gcp.scenariosDb,
    entryPath: "firestore/scenarios/branches.ndjson",
    manifest,
    out: tarPass,
  });

  const streamIds = await gcp.scenariosDb.listDocumentIds(
    backupCollections.streams,
  );
  const allStreamVersions: FirestoreDocEntry[] = [];
  for (const streamId of streamIds) {
    const versions = await gcp.scenariosDb.listDocs(
      `${backupCollections.streams}/${streamId}/${backupCollections.versions}`,
    );
    allStreamVersions.push(...versions);
  }
  allStreamVersions.sort((left, right) =>
    compareUtf8Bytes(left.path, right.path),
  );
  await writeTarBufferEntry({
    data: encodeNdjsonDocs(allStreamVersions),
    entryPath: "firestore/scenarios/streams_versions.ndjson",
    manifest,
    out: tarPass,
  });

  await writeFirestoreCollection({
    collectionPath: backupCollections.tombstones,
    db: gcp.scenariosDb,
    entryPath: "firestore/scenarios/tombstones.ndjson",
    manifest,
    out: tarPass,
  });
}

async function writeGcsEntries(
  tarPass: PassThrough,
  gcp: GcpEnvironment,
  manifest: Map<string, string>,
): Promise<void> {
  const gcsObjects = await gcp.portfolioBucket.listObjects("");
  const gcsMetaLines: string[] = [];
  for (const obj of gcsObjects) {
    const entryPath = `gcs/blobs/${obj.name}`;
    const readStream = gcp.portfolioBucket.createReadStream(
      obj.name,
      obj.generation,
    );
    const blobSha256 = await writeTarStreamEntry({
      entryPath,
      expectedSize: obj.size,
      manifest,
      out: tarPass,
      source: readStream,
    });
    const metaEntry: ArchivedGcsMeta = {
      contentType: obj.contentType,
      generation: obj.generation,
      name: obj.name,
      sha256: blobSha256,
      size: obj.size,
    };
    gcsMetaLines.push(JSON.stringify(metaEntry));
  }

  const gcsMetaBuf =
    gcsMetaLines.length === 0
      ? Buffer.alloc(0)
      : Buffer.from(`${gcsMetaLines.join("\n")}\n`, "utf8");
  await writeTarBufferEntry({
    data: gcsMetaBuf,
    entryPath: "gcs/metadata.ndjson",
    manifest,
    out: tarPass,
  });
}

async function writeManifestEntry(
  tarPass: PassThrough,
  manifest: Map<string, string>,
): Promise<void> {
  const sortedEntries = [...manifest.entries()].sort(([left], [right]) =>
    compareUtf8Bytes(left, right),
  );
  const manifestContent = `${sortedEntries
    .map(([entryPath, digest]) => `${digest}  ${entryPath}`)
    .join("\n")}\n`;
  await writeTarBufferEntry({
    data: Buffer.from(manifestContent, "utf8"),
    entryPath: "manifest.sha256",
    manifest,
    out: tarPass,
  });
}

function writeOctal(params: {
  readonly buf: Buffer;
  readonly length: number;
  readonly offset: number;
  readonly value: number;
}): void {
  const oct = params.value.toString(8).padStart(params.length - 1, "0");
  params.buf.write(oct, params.offset, params.length - 1, "ascii");
  params.buf[params.offset + params.length - 1] = 0;
}

async function writeTarBufferEntry(params: {
  readonly data: Uint8Array;
  readonly entryPath: string;
  readonly manifest: Map<string, string>;
  readonly out: PassThrough;
}): Promise<void> {
  const buf = toBuffer(params.data);
  await writeTarHeaderWithPax(params.out, params.entryPath, buf.byteLength);
  if (buf.byteLength > 0) {
    await writeChunk(params.out, buf);
    await writeTarPadding(params.out, buf.byteLength);
  }
  if (params.entryPath !== "manifest.sha256") {
    params.manifest.set(params.entryPath, sha256Hex(buf));
  }
}

async function writeTarHeaderWithPax(
  out: PassThrough,
  entryPath: string,
  size: number,
): Promise<void> {
  assertSafeArchivePath(entryPath);
  const pathBytes = Buffer.byteLength(entryPath, "utf8");
  if (pathBytes > 100 || size > maxUstarOctalSize) {
    const paxChunks: Buffer[] = [];
    if (pathBytes > 100) {
      paxChunks.push(buildPaxRecord("path", entryPath));
    }
    if (size > maxUstarOctalSize) {
      paxChunks.push(buildPaxRecord("size", String(size)));
    }
    const paxData = Buffer.concat(paxChunks);
    const paxHeader = buildTarHeader(
      "PaxHeaders/entry",
      paxData.byteLength,
      "x",
    );
    await writeChunk(out, paxHeader);
    await writeChunk(out, paxData);
    await writeTarPadding(out, paxData.byteLength);
  }
  const shortName = pathBytes <= 100 ? entryPath : "PaxHeaders/longname";
  const headerSize = size <= maxUstarOctalSize ? size : 0;
  await writeChunk(out, buildTarHeader(shortName, headerSize, "0"));
}

async function writeTarPadding(
  out: PassThrough,
  byteLength: number,
): Promise<void> {
  const pad = (512 - (byteLength % 512)) % 512;
  if (pad > 0) {
    await writeChunk(out, Buffer.alloc(pad, 0));
  }
}

async function writeTarStreamEntry(params: {
  readonly entryPath: string;
  readonly expectedSize: number;
  readonly manifest: Map<string, string>;
  readonly out: PassThrough;
  readonly source: Readable;
}): Promise<string> {
  await writeTarHeaderWithPax(
    params.out,
    params.entryPath,
    params.expectedSize,
  );
  const hash = createHash("sha256");
  let written = 0;
  for await (const rawChunk of params.source) {
    const buf = Buffer.isBuffer(rawChunk)
      ? rawChunk
      : toBuffer(assertUint8Array(rawChunk));
    if (buf.byteLength === 0) {
      continue;
    }
    written += buf.byteLength;
    if (written > params.expectedSize) {
      throw new Error("GCS object stream exceeded declared metadata size");
    }
    hash.update(buf);
    await writeChunk(params.out, buf);
  }
  if (written !== params.expectedSize) {
    throw new Error("GCS object stream ended short of declared metadata size");
  }
  await writeTarPadding(params.out, written);
  const digest = hash.digest("hex");
  params.manifest.set(params.entryPath, digest);
  return digest;
}
