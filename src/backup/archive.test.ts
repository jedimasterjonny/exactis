// @vitest-environment node
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import type { GcsObjectMetadata } from "@/backup/gcp";

import {
  createBackupArchiveStream,
  deserializeFirestoreValue,
  readAndVerifyBackupArchive,
  serializeFirestoreValue,
} from "@/backup/archive";
import { sha256Hex } from "@/backup/codec";
import { backupCollections } from "@/backup/gcp";
import { createMemoryGcp, readReadableToBuffer } from "@/backup/memory.fixture";

function buildRawTar(
  entries: readonly {
    readonly data: Buffer;
    readonly name: string;
    readonly prefix?: string;
    readonly typeFlag?: string;
  }[],
): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0);
    Buffer.from(entry.name, "utf8").copy(header, 0);
    header.write("0000644\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(
      `${entry.data.byteLength.toString(8).padStart(11, "0")}\0`,
      124,
      "ascii",
    );
    header.write("00000000000\0", 136, "ascii");
    header.fill(0x20, 148, 156);
    header.write(entry.typeFlag ?? "0", 156, 1, "ascii");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    if (entry.prefix !== undefined) {
      Buffer.from(entry.prefix, "utf8").copy(header, 345);
    }
    let sum = 0;
    for (const byte of header) {
      sum += byte;
    }
    header.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
    header[154] = 0;
    header[155] = 0x20;
    parts.push(header);
    if (entry.data.byteLength > 0) {
      parts.push(entry.data);
      const pad = (512 - (entry.data.byteLength % 512)) % 512;
      if (pad > 0) {
        parts.push(Buffer.alloc(pad, 0));
      }
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

function buildValidTarWithOverrides(
  overrideEntries: Readonly<Record<string, Buffer>>,
  options: { readonly shouldOmitManifest?: boolean } = {},
): Buffer {
  const base: Record<string, Buffer> = {
    "backup-meta.json": Buffer.from(
      JSON.stringify({
        createdAt: "2026-12-23T00:00:00.000Z",
        formatVersion: 1,
        householdDatabase: "(default)",
        portfolioBucket: "demo-bucket",
        projectId: "demo-project",
        scenariosDatabase: "scenarios",
      }),
    ),
    "firestore/default/household_versions.ndjson": Buffer.alloc(0),
    "firestore/default/portfolio_versions.ndjson": Buffer.alloc(0),
    "firestore/scenarios/branches.ndjson": Buffer.alloc(0),
    "firestore/scenarios/streams_versions.ndjson": Buffer.alloc(0),
    "firestore/scenarios/tombstones.ndjson": Buffer.alloc(0),
    "gcs/metadata.ndjson": Buffer.alloc(0),
    ...overrideEntries,
  };
  const tarEntries: { readonly data: Buffer; readonly name: string }[] = [];
  const manifestLines: string[] = [];
  for (const [name, data] of Object.entries(base)) {
    tarEntries.push({ data, name });
    if (name !== "manifest.sha256") {
      manifestLines.push(`${sha256Hex(data)}  ${name}`);
    }
  }
  if (
    options.shouldOmitManifest !== true &&
    !("manifest.sha256" in overrideEntries)
  ) {
    tarEntries.push({
      data: Buffer.from(`${manifestLines.join("\n")}\n`, "utf8"),
      name: "manifest.sha256",
    });
  }
  return gzipSync(buildRawTar(tarEntries));
}

describe("Firestore lossless value serialization", () => {
  it("round-trips primitives, arrays, bytes, nanosecond timestamps, and escaped maps", () => {
    const sample = {
      arr: [null, true, false, 3.14, "ok"],
      bytes: new Uint8Array([0, 1, 255]),
      escapedMap: { $exactisEscape: "literal", nested: 1 },
      taggedMap: { $exactisType: "user-field", value: 2 },
      ts: { nanoseconds: 123_456_000, seconds: 1_776_019_523 },
    };
    const encoded = serializeFirestoreValue(sample);
    const decoded = deserializeFirestoreValue(encoded);
    expect(decoded).toStrictEqual(sample);

    expect(() => serializeFirestoreValue(Number.POSITIVE_INFINITY)).toThrow(
      /Non-finite/u,
    );
    expect(() => serializeFirestoreValue(Symbol("bad"))).toThrow(
      /Unsupported Firestore value/u,
    );
    expect(() => deserializeFirestoreValue(Symbol("bad"))).toThrow(
      /Unexpected value type/u,
    );
    expect(() => deserializeFirestoreValue({ $exactisEscape: 123 })).toThrow(
      /Invalid escaped map/u,
    );
    expect(() =>
      deserializeFirestoreValue({ $exactisType: "bytes", base64: 123 }),
    ).toThrow(/Invalid serialized bytes/u);
    expect(() =>
      deserializeFirestoreValue({
        $exactisType: "timestamp",
        nanoseconds: -1,
        seconds: 10,
      }),
    ).toThrow(/Invalid serialized timestamp/u);
    expect(() =>
      deserializeFirestoreValue({ $exactisType: "unknown" }),
    ).toThrow(/Unknown backup value tag/u);
  });
});

describe("deterministic tar.gz backup archive builder and strict verifier", () => {
  it("streams empty and populated stores with PAX long paths and GNU tar compatibility", async () => {
    const emptyGcp = createMemoryGcp();
    const emptyArchive = createBackupArchiveStream(emptyGcp.env, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    const emptyGz = await readReadableToBuffer(emptyArchive.stream);
    await emptyArchive.done;
    const verifiedEmpty = await readAndVerifyBackupArchive(emptyGz);
    expect(verifiedEmpty.gcsMetadata).toStrictEqual([]);
    expect(verifiedEmpty.defaultHouseholdVersions).toStrictEqual([]);

    const gcp = createMemoryGcp();
    // 981-byte object name -> `gcs/blobs/...` is 991 bytes -> PAX body ` path=...\n` is 998 bytes,
    // which crosses the 3-to-4-digit length boundary (998 + 3 = 1001 -> 998 + 4 = 1002).
    const longPath = `portfolio/${"a".repeat(961)}.portfolio`;
    const exactBlockBlob = Buffer.alloc(512, 0xab);
    await gcp.portfolioBucket.saveObject(longPath, exactBlockBlob, {
      contentType: "application/octet-stream",
      ifGenerationMatch: 0,
      validation: "crc32c",
    });
    // Two incompressible blobs (each repeating a 48 KiB > 32 KiB deflate window
    // random block) exceed zlib's internal block buffer so PassThrough triggers
    // backpressure & `drain`.
    const randomBlock = randomBytes(48_000);
    const largeBlob = Buffer.concat([randomBlock, randomBlock, randomBlock]);
    await gcp.portfolioBucket.saveObject(
      "portfolio/large.portfolio",
      largeBlob,
      {
        contentType: "application/octet-stream",
        ifGenerationMatch: 0,
        validation: "crc32c",
      },
    );
    await gcp.portfolioBucket.saveObject(
      "portfolio/large-2.portfolio",
      largeBlob,
      {
        contentType: "application/octet-stream",
        ifGenerationMatch: 0,
        validation: "crc32c",
      },
    );
    await gcp.scenariosDb.createDoc(
      `${backupCollections.streams}/stream-1/${backupCollections.versions}/0000000001`,
      { savedAt: { nanoseconds: 1000, seconds: 10 }, version: 1 },
    );
    await gcp.scenariosDb.createDoc(
      `${backupCollections.streams}/stream-2/${backupCollections.versions}/0000000001`,
      { savedAt: { nanoseconds: 2000, seconds: 20 }, version: 1 },
    );

    const archive = createBackupArchiveStream(gcp.env, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    // Wait until gzip has buffered output before draining to exercise backpressure/drain
    await new Promise<void>((resolve) => {
      archive.stream.once("readable", resolve);
    });
    const gz = await readReadableToBuffer(archive.stream);
    await archive.done;

    // eslint-disable-next-line sonarjs/no-os-command-from-path -- verify POSIX tar interoperability with host tar
    const tarList = execFileSync("tar", ["-tzf", "-"], {
      encoding: "utf8",
      input: gz,
    });
    expect(tarList).toContain(`gcs/blobs/${longPath}`);
    expect(tarList).toContain("manifest.sha256");

    const verified = await readAndVerifyBackupArchive(Readable.from([gz]));
    expect(verified.gcsBlobs.get(longPath)).toStrictEqual(
      new Uint8Array(exactBlockBlob),
    );
    expect(verified.gcsBlobs.get("portfolio/large.portfolio")?.byteLength).toBe(
      largeBlob.byteLength,
    );
    expect(verified.scenarioStreamVersions).toHaveLength(2);

    // Multi-byte UTF-8 path > 100 bytes uses PAX and keeps ustar header fields intact
    const utf8Gcp = createMemoryGcp();
    const utf8LongPath = `portfolio/${"é".repeat(100)}.portfolio`;
    await utf8Gcp.portfolioBucket.saveObject(utf8LongPath, Buffer.from("ok"), {
      contentType: "application/octet-stream",
      ifGenerationMatch: 0,
      validation: "crc32c",
    });
    const utf8Archive = createBackupArchiveStream(utf8Gcp.env, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    const utf8Gz = await readReadableToBuffer(utf8Archive.stream);
    await utf8Archive.done;
    const utf8Verified = await readAndVerifyBackupArchive(utf8Gz);
    expect(utf8Verified.gcsBlobs.get(utf8LongPath)).toStrictEqual(
      new Uint8Array(Buffer.from("ok")),
    );
    await expect(
      readAndVerifyBackupArchive(utf8Gz, { maxDecompressedBytes: 128 }),
    ).rejects.toThrow(/exceeded maximum decompressed size/u);
  });

  it("rejects stream size mismatches, non-binary chunks, non-Error throws, and early stream close", async () => {
    const gcp = createMemoryGcp();

    const overEnv = {
      ...gcp.env,
      portfolioBucket: {
        ...gcp.env.portfolioBucket,
        createReadStream: (): Readable =>
          Readable.from([Buffer.alloc(0), new Uint8Array([1, 2, 3])]),
        listObjects: async (): Promise<readonly GcsObjectMetadata[]> => {
          await Promise.resolve();
          return [
            {
              contentType: "application/octet-stream",
              generation: "1",
              name: "a.bin",
              size: 2,
            },
          ];
        },
      },
    };
    const overArchive = createBackupArchiveStream(overEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await expect(readReadableToBuffer(overArchive.stream)).rejects.toThrow(
      /exceeded declared metadata size/u,
    );

    const shortEnv = {
      ...gcp.env,
      portfolioBucket: {
        ...gcp.env.portfolioBucket,
        createReadStream: (): Readable => Readable.from([Buffer.from([1])]),
        listObjects: async (): Promise<readonly GcsObjectMetadata[]> => {
          await Promise.resolve();
          return [
            {
              contentType: "application/octet-stream",
              generation: "1",
              name: "a.bin",
              size: 5,
            },
          ];
        },
      },
    };
    const shortArchive = createBackupArchiveStream(shortEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await expect(readReadableToBuffer(shortArchive.stream)).rejects.toThrow(
      /ended short of declared metadata size/u,
    );

    const badChunkEnv = {
      ...gcp.env,
      portfolioBucket: {
        ...gcp.env.portfolioBucket,
        createReadStream: (): Readable => Readable.from(["not-bytes"]),
        listObjects: async (): Promise<readonly GcsObjectMetadata[]> => {
          await Promise.resolve();
          return [
            {
              contentType: "application/octet-stream",
              generation: "1",
              name: "a.bin",
              size: 5,
            },
          ];
        },
      },
    };
    const badChunkArchive = createBackupArchiveStream(badChunkEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await expect(readReadableToBuffer(badChunkArchive.stream)).rejects.toThrow(
      /Expected binary stream chunk/u,
    );

    const nonErrorEnv = {
      ...gcp.env,
      householdDb: {
        ...gcp.env.householdDb,
        listDocs: async (): Promise<readonly never[]> => {
          await Promise.resolve();
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- testing non-Error catch path
          throw "raw-string-error";
        },
      },
    };
    const nonErrorArchive = createBackupArchiveStream(nonErrorEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await expect(readReadableToBuffer(nonErrorArchive.stream)).rejects.toThrow(
      /Backup archive creation failed/u,
    );

    const hugeSizeEnv = {
      ...gcp.env,
      portfolioBucket: {
        ...gcp.env.portfolioBucket,
        createReadStream: (): Readable => Readable.from([Buffer.from([1])]),
        listObjects: async (): Promise<readonly GcsObjectMetadata[]> => {
          await Promise.resolve();
          return [
            {
              contentType: "application/octet-stream",
              generation: "1",
              name: "huge.bin",
              size: 9_000_000_000,
            },
          ];
        },
      },
    };
    const hugeArchive = createBackupArchiveStream(hugeSizeEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await expect(readReadableToBuffer(hugeArchive.stream)).rejects.toThrow(
      /ended short/u,
    );

    const bigGcp = createMemoryGcp();
    // 48 KiB exceeds deflate's 32 KiB LZ77 window, so repeating the buffer
    // stays incompressible and exceeds zlib's internal block buffer to trigger
    // `readable` while `writeChunk` is suspended awaiting `drain`.
    const incompressible = randomBytes(48_000);
    const chunks = Array.from({ length: 8 }, () => incompressible);
    const backpressureEnv = {
      ...bigGcp.env,
      portfolioBucket: {
        ...bigGcp.env.portfolioBucket,
        createReadStream: (): Readable => Readable.from(chunks),
        listObjects: async (): Promise<readonly GcsObjectMetadata[]> => {
          await Promise.resolve();
          return [
            {
              contentType: "application/octet-stream",
              generation: "1",
              name: "portfolio/big.bin",
              size: incompressible.byteLength * chunks.length,
            },
          ];
        },
      },
    };
    const earlyArchive = createBackupArchiveStream(backpressureEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    await new Promise<void>((resolve) => {
      earlyArchive.stream.once("readable", resolve);
    });
    earlyArchive.stream.destroy();
    await expect(earlyArchive.done).rejects.toThrow(/closed before drain/u);

    let releaseListGate = (): void => undefined;
    const listGate = new Promise<void>((resolve) => {
      releaseListGate = resolve;
    });
    const delayedEnv = {
      ...gcp.env,
      householdDb: {
        ...gcp.env.householdDb,
        listDocs: async (): Promise<readonly never[]> => {
          await listGate;
          return [];
        },
      },
    };
    const preDestroyedArchive = createBackupArchiveStream(delayedEnv, {
      createdAt: "2026-12-23T00:00:00.000Z",
      formatVersion: 1,
      householdDatabase: "(default)",
      portfolioBucket: "demo-bucket",
      projectId: "demo-project",
      scenariosDatabase: "scenarios",
    });
    const closed = new Promise<void>((resolve) => {
      preDestroyedArchive.stream.once("close", resolve);
    });
    preDestroyedArchive.stream.destroy();
    await closed;
    releaseListGate();
    await expect(preDestroyedArchive.done).rejects.toThrow(
      /closed before completion/u,
    );
  });

  it("rejects corrupted tar headers, PAX headers, manifests, metadata, and GCS blob mismatches", async () => {
    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({}, { shouldOmitManifest: true }),
      ),
    ).rejects.toThrow(/missing manifest\.sha256/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "manifest.sha256": Buffer.from("bad-line\n"),
        }),
      ),
    ).rejects.toThrow(/Malformed line/u);

    const zeroHash = "0".repeat(64);
    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "manifest.sha256": Buffer.from(`${zeroHash}  manifest.sha256\n`),
        }),
      ),
    ).rejects.toThrow(/must not self-reference/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "manifest.sha256": Buffer.from(
            `${zeroHash}  backup-meta.json\n${zeroHash}  backup-meta.json\n`,
          ),
        }),
      ),
    ).rejects.toThrow(/Duplicate path in manifest/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({ "manifest.sha256": Buffer.from("") }),
      ),
    ).rejects.toThrow(/unlisted file/u);

    const goodTarGz = buildValidTarWithOverrides({});
    const rawTar = gunzipSync(goodTarGz);
    const idx = rawTar.indexOf(Buffer.from("demo-project"));
    rawTar[idx] = 0x58;
    await expect(readAndVerifyBackupArchive(gzipSync(rawTar))).rejects.toThrow(
      /SHA-256 manifest verification failed/u,
    );

    const metaBuf = Buffer.from(
      JSON.stringify({
        createdAt: "2026-12-23T00:00:00.000Z",
        formatVersion: 1,
        householdDatabase: "(default)",
        portfolioBucket: "demo-bucket",
        projectId: "demo-project",
        scenariosDatabase: "scenarios",
      }),
    );
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            { data: metaBuf, name: "backup-meta.json" },
            {
              data: Buffer.from(
                `${sha256Hex(metaBuf)}  backup-meta.json\n${zeroHash}  missing.txt\n`,
              ),
              name: "manifest.sha256",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/missing file listed in manifest/u);

    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            { data: metaBuf, name: "backup-meta.json" },
            {
              data: Buffer.from(`${sha256Hex(metaBuf)}  backup-meta.json\n`),
              name: "manifest.sha256",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/missing required entry/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "backup-meta.json": Buffer.from(JSON.stringify({ formatVersion: 2 })),
        }),
      ),
    ).rejects.toThrow(/Invalid or unsupported backup-meta\.json/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "firestore/default/household_versions.ndjson":
            Buffer.from('{"bad":true}\n'),
        }),
      ),
    ).rejects.toThrow(/Invalid Firestore NDJSON/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "gcs/metadata.ndjson": Buffer.from('{"bad":true}\n'),
        }),
      ),
    ).rejects.toThrow(/Invalid GCS metadata NDJSON/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "gcs/metadata.ndjson": Buffer.from(
            `${JSON.stringify({
              contentType: "application/octet-stream",
              generation: "1",
              name: "missing.portfolio",
              sha256: zeroHash,
              size: 1,
            })}\n`,
          ),
        }),
      ),
    ).rejects.toThrow(/missing GCS blob/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "gcs/blobs/bad.portfolio": Buffer.from("abc"),
          "gcs/metadata.ndjson": Buffer.from(
            `${JSON.stringify({
              contentType: "application/octet-stream",
              generation: "1",
              name: "bad.portfolio",
              sha256: zeroHash,
              size: 3,
            })}\n`,
          ),
        }),
      ),
    ).rejects.toThrow(/failed metadata size\/SHA-256 check/u);

    await expect(
      readAndVerifyBackupArchive(
        buildValidTarWithOverrides({
          "gcs/blobs/orphan.portfolio": Buffer.from("abc"),
        }),
      ),
    ).rejects.toThrow(/unindexed GCS blob/u);

    const badChecksumTar = buildRawTar([
      { data: Buffer.from("x"), name: "a.txt" },
    ]);
    badChecksumTar[0] = 0x7a;
    await expect(
      readAndVerifyBackupArchive(gzipSync(badChecksumTar)),
    ).rejects.toThrow(/checksum mismatch/u);

    const badOctalTar = buildRawTar([
      { data: Buffer.from("x"), name: "a.txt" },
    ]);
    badOctalTar.write("zzzzzzz\0", 148, "ascii");
    await expect(
      readAndVerifyBackupArchive(gzipSync(badOctalTar)),
    ).rejects.toThrow(/Invalid octal field/u);

    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            { data: Buffer.from("a"), name: "dup.txt" },
            { data: Buffer.from("b"), name: "dup.txt" },
          ]),
        ),
      ),
    ).rejects.toThrow(/Duplicate entry path/u);

    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([{ data: Buffer.from("a"), name: "../evil.txt" }]),
        ),
      ),
    ).rejects.toThrow(/Unsafe archive entry path/u);

    const validTar = buildRawTar([
      { data: Buffer.alloc(100, 1), name: "a.txt" },
    ]);
    await expect(
      readAndVerifyBackupArchive(gzipSync(validTar.subarray(0, 520))),
    ).rejects.toThrow(/Truncated entry payload/u);

    const paxTar = buildRawTar([
      { data: Buffer.from("12 path=a\n"), name: "PaxHeaders/e", typeFlag: "x" },
    ]);
    await expect(
      readAndVerifyBackupArchive(gzipSync(paxTar.subarray(0, 516))),
    ).rejects.toThrow(/Truncated PAX header payload/u);

    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("nospace"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Malformed PAX extended header/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("999 a=b\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Invalid PAX record length/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("7 noeq\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Malformed PAX key=value/u);

    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("abc a=b\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Invalid PAX record length/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("8 a=b!xx"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Invalid PAX record length/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("13 size=-512\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
            { data: Buffer.alloc(0), name: "dir/", typeFlag: "5" },
          ]),
        ),
      ),
    ).rejects.toThrow(/Invalid PAX size override/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("27 size=999999999999999999\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
            { data: Buffer.alloc(0), name: "a.txt", typeFlag: "0" },
          ]),
        ),
      ),
    ).rejects.toThrow(/exceeds safe integer range/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            {
              data: Buffer.from("10 size=1\n"),
              name: "PaxHeaders/e",
              typeFlag: "x",
            },
          ]),
        ),
      ),
    ).rejects.toThrow(/Dangling PAX extended header/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            { data: Buffer.alloc(0), name: "link.txt", typeFlag: "2" },
          ]),
        ),
      ),
    ).rejects.toThrow(/Unsupported tar entry type flag/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([
            { data: Buffer.alloc(0), name: "../evil/", typeFlag: "5" },
          ]),
        ),
      ),
    ).rejects.toThrow(/Unsafe archive entry path/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([{ data: Buffer.from("a"), name: "bad\nline.txt" }]),
        ),
      ),
    ).rejects.toThrow(/Unsafe archive entry path/u);
    await expect(
      readAndVerifyBackupArchive(
        gzipSync(
          buildRawTar([{ data: Buffer.from("a"), name: "bad\x7fname.txt" }]),
        ),
      ),
    ).rejects.toThrow(/Unsafe archive entry path/u);

    const paxData = Buffer.from("10 size=1\n");
    const leafManifest = Buffer.from(
      `${sha256Hex(Buffer.from("x"))}  sub/leaf.txt\n`,
      "utf8",
    );
    const prefixedTar = buildRawTar([
      { data: Buffer.alloc(0), name: "dir/", typeFlag: "5" },
      { data: Buffer.alloc(0), name: "dir2", typeFlag: "5" },
      { data: paxData, name: "PaxHeaders/e", typeFlag: "x" },
      {
        data: Buffer.from("x"),
        name: "leaf.txt",
        prefix: "sub",
        typeFlag: "\0",
      },
      { data: leafManifest, name: "manifest.sha256" },
    ]);
    await expect(
      readAndVerifyBackupArchive(gzipSync(prefixedTar)),
    ).rejects.toThrow(/missing required entry: backup-meta\.json/u);

    const blankSizeTar = buildRawTar([
      { data: Buffer.alloc(0), name: "a.txt" },
      {
        data: Buffer.from(`${sha256Hex(Buffer.alloc(0))}  a.txt\n`, "utf8"),
        name: "manifest.sha256",
      },
    ]);
    blankSizeTar.fill(0x20, 124, 136);
    blankSizeTar.fill(0x20, 148, 156);
    let recomputed = 0;
    for (const byte of blankSizeTar.subarray(0, 512)) {
      recomputed += byte;
    }
    blankSizeTar.write(recomputed.toString(8).padStart(6, "0"), 148, "ascii");
    blankSizeTar[154] = 0;
    blankSizeTar[155] = 0x20;
    await expect(
      readAndVerifyBackupArchive(gzipSync(blankSizeTar)),
    ).rejects.toThrow(/missing required entry: backup-meta\.json/u);
  });
});
