// @vitest-environment node
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createCliAgeRunner } from "@/backup/age";
import { serializeFirestoreValue } from "@/backup/archive";
import { normalizeBackupPrefix, runBackup } from "@/backup/backup";
import {
  executeCliEntry,
  parseRestoreCliArgs,
  runBackupCli,
  runRestoreCli,
  sanitizeCliMessage,
} from "@/backup/cli";
import {
  bytesEqual,
  canonicalJson,
  sha256Hex,
  toBuffer,
  toIsolatedUint8Array,
} from "@/backup/codec";
import {
  AlreadyExistsError,
  backupCollections,
  PreconditionFailedError,
} from "@/backup/gcp";
import {
  createMemoryGcp,
  createTestAeadAgeRunner,
  makeSyntheticClassicRecipient,
  readReadableToBuffer,
} from "@/backup/memory.fixture";
import { runRestore } from "@/backup/restore";
import { R2Client } from "@/backup/sigv4";

interface TestR2Server {
  readonly abortedUploadIds: string[];
  readonly activeMultiparts: Map<
    string,
    { readonly key: string; readonly parts: Map<number, Buffer> }
  >;
  readonly close: () => Promise<void>;
  readonly endpoint: string;
  readonly objects: Map<string, Buffer>;
  readonly requestCount: () => number;
  readonly setOnPartUploaded: (cb: (() => void) | null) => void;
}

function handleMultipartRequest(
  state: {
    readonly abortedUploadIds: string[];
    readonly activeMultiparts: Map<
      string,
      { readonly key: string; readonly parts: Map<number, Buffer> }
    >;
    readonly getOnPartUploaded: () => (() => void) | null;
    readonly nextUploadId: () => string;
    readonly objects: Map<string, Buffer>;
  },
  params: {
    readonly body: Buffer;
    readonly method: string;
    readonly objectKey: string;
    readonly reqUrl: URL;
    readonly res: http.ServerResponse;
  },
): void {
  const { body, method, objectKey, reqUrl, res } = params;
  if (method === "POST" && reqUrl.searchParams.has("uploads")) {
    const uploadId = state.nextUploadId();
    state.activeMultiparts.set(uploadId, { key: objectKey, parts: new Map() });
    res.statusCode = 200;
    res.end(`<UploadId>${uploadId}</UploadId>`);
    return;
  }
  const uploadId = reqUrl.searchParams.get("uploadId") ?? "";
  if (method === "DELETE") {
    state.activeMultiparts.delete(uploadId);
    state.abortedUploadIds.push(uploadId);
    res.statusCode = 204;
    res.end();
    return;
  }
  const mp = state.activeMultiparts.get(uploadId);
  if (mp === undefined) {
    res.statusCode = 404;
    res.end();
    return;
  }
  if (method === "PUT") {
    const partNumber = Number(reqUrl.searchParams.get("partNumber") ?? "0");
    mp.parts.set(partNumber, body);
    res.statusCode = 200;
    res.setHeader(
      "etag",
      `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`,
    );
    res.end();
    state.getOnPartUploaded()?.();
    return;
  }
  const ordered = [...mp.parts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, buf]) => buf);
  state.objects.set(mp.key, Buffer.concat(ordered));
  state.activeMultiparts.delete(uploadId);
  res.statusCode = 200;
  res.end(`<ETag>"mp-${String(ordered.length)}"</ETag>`);
}

async function seedSyntheticStore(): Promise<
  ReturnType<typeof createMemoryGcp>
> {
  const gcp = createMemoryGcp();

  const blob42 = toIsolatedUint8Array(
    Buffer.from("PK\x03\x04synthetic-portfolio-v42-payload"),
  );
  const blob79 = toIsolatedUint8Array(Buffer.alloc(3500, 0x5a));
  const path42 =
    "portfolio/0000000042-00000000-0000-4000-8000-000000000042.portfolio";
  const path79 =
    "portfolio/0000000079-00000000-0000-4000-8000-000000000079.portfolio";

  const meta42 = await gcp.portfolioBucket.saveObject(path42, blob42, {
    contentType: "application/octet-stream",
    ifGenerationMatch: 0,
    validation: "crc32c",
  });
  const meta79 = await gcp.portfolioBucket.saveObject(path79, blob79, {
    contentType: "application/octet-stream",
    ifGenerationMatch: 0,
    validation: "crc32c",
  });

  await gcp.householdDb.createDoc(
    `${backupCollections.portfolioVersions}/0000000042`,
    {
      byteLength: blob42.byteLength,
      fileName: "northstar-v42.portfolio",
      generation: meta42.generation,
      objectPath: path42,
      savedAt: { nanoseconds: 123_456_000, seconds: 1_780_000_001 },
      sha256: sha256Hex(blob42),
      version: 42,
    },
  );
  await gcp.householdDb.createDoc(
    `${backupCollections.portfolioVersions}/0000000079`,
    {
      byteLength: blob79.byteLength,
      fileName: "northstar-v79.portfolio",
      generation: meta79.generation,
      objectPath: path79,
      savedAt: { nanoseconds: 654_321_000, seconds: 1_785_000_002 },
      sha256: sha256Hex(blob79),
      version: 79,
    },
  );

  await gcp.householdDb.createDoc(
    `${backupCollections.householdVersions}/0000000001`,
    {
      closedMonth: 2026 * 12 + 5,
      closeStarts: { [String(2026 * 12 + 5)]: 1 },
      householdGz: toIsolatedUint8Array(Buffer.from([0x1f, 0x8b, 0x08, 0x00])),
      nextId: 10,
      rateSet: "cma",
      savedAt: { nanoseconds: 1000, seconds: 1_776_019_523 },
      version: 1,
    },
  );

  const scenarioName = "50/50 split";
  const streamId = "stream-synthetic-1";
  await gcp.scenariosDb.createDoc(
    `${backupCollections.streams}/${streamId}/${backupCollections.versions}/0000000001`,
    {
      closedMonth: null,
      decision: "rejected",
      householdGz: toIsolatedUint8Array(Buffer.from([0x1f, 0x8b, 0x08, 0x01])),
      rateSet: "custom",
      reason: "Synthetic test reason",
      savedAt: { nanoseconds: 999_999_000, seconds: 1_776_100_000 },
      scenario: scenarioName,
      version: 1,
    },
  );
  await gcp.scenariosDb.createDoc(`${backupCollections.branches}/s_branch_1`, {
    closeStarts: {},
    latestClosedMonth: null,
    latestDecision: "rejected",
    latestNext: 33,
    latestSavedAt: { nanoseconds: 999_999_000, seconds: 1_776_100_000 },
    latestVersion: 1,
    name: scenarioName,
    streamId,
  });
  await gcp.scenariosDb.createDoc(
    `${backupCollections.tombstones}/tombstone-1`,
    { deletedAt: { nanoseconds: 500_000_000, seconds: 1_776_200_000 } },
  );

  return gcp;
}

async function startTestR2Server(): Promise<TestR2Server> {
  const objects = new Map<string, Buffer>();
  const activeMultiparts = new Map<
    string,
    { readonly key: string; readonly parts: Map<number, Buffer> }
  >();
  const abortedUploadIds: string[] = [];
  let uploadCounter = 0;
  let requests = 0;
  let onPartUploaded: (() => void) | null = null;

  const state = {
    abortedUploadIds,
    activeMultiparts,
    getOnPartUploaded: (): (() => void) | null => onPartUploaded,
    nextUploadId: (): string => {
      uploadCounter += 1;
      return `u-${String(uploadCounter)}`;
    },
    objects,
  };

  const server = http.createServer((req, res) => {
    void (async (): Promise<void> => {
      requests += 1;
      const reqUrl = new URL(
        req.url ?? "/",
        `http://${req.headers.host ?? "127.0.0.1"}`,
      );
      const body = await readReadableToBuffer(req);
      const slashIdx = reqUrl.pathname.indexOf("/", 1);
      const objectKey =
        slashIdx === -1
          ? ""
          : decodeURIComponent(reqUrl.pathname.slice(slashIdx + 1));

      if (
        reqUrl.searchParams.has("uploads") ||
        reqUrl.searchParams.has("uploadId")
      ) {
        handleMultipartRequest(state, {
          body,
          method: req.method ?? "GET",
          objectKey,
          reqUrl,
          res,
        });
        return;
      }
      if (req.method === "PUT") {
        objects.set(objectKey, body);
        res.statusCode = 200;
        res.setHeader("etag", '"single"');
        res.end();
        return;
      }
      const found = objects.get(objectKey);
      res.statusCode = found === undefined ? 404 : 200;
      res.end(found);
    })();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address !== "object") {
    throw new Error("Expected TCP address for test R2 server");
  }
  return {
    abortedUploadIds,
    activeMultiparts,
    close: async (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    objects,
    requestCount: (): number => requests,
    setOnPartUploaded: (cb: (() => void) | null): void => {
      onPartUploaded = cb;
    },
  };
}

describe("off-GCP backup and idempotent restore pipeline", () => {
  const recipient = makeSyntheticClassicRecipient(17);
  const wrongRecipient = makeSyntheticClassicRecipient(29);
  const r2AccessKey = "DEMOACCESSKEY123";
  const r2SecretKey = "DemoSecretKey4567890+/=";
  let tmpDir = "";
  let keyFile = "";
  let wrongKeyFile = "";
  let stub: TestR2Server;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "exactis-backup-e2e-"));
    keyFile = path.join(tmpDir, "operator.key");
    wrongKeyFile = path.join(tmpDir, "wrong.key");
    await writeFile(keyFile, `${recipient}\n`, { mode: 0o600 });
    await writeFile(wrongKeyFile, `${wrongRecipient}\n`, { mode: 0o600 });
    stub = await startTestR2Server();
  });

  afterAll(async () => {
    await stub.close();
    await rm(tmpDir, { force: true, recursive: true });
  });

  it("normalizes backup prefixes cleanly", () => {
    expect(normalizeBackupPrefix("")).toBe("");
    expect(normalizeBackupPrefix("///")).toBe("");
    expect(normalizeBackupPrefix("/exactis/")).toBe("exactis/");
    expect(normalizeBackupPrefix("backups/prod")).toBe("backups/prod/");
  });

  it("round-trips single-shot and multipart backups with GCS generation remapping and idempotency", async () => {
    const source = await seedSyntheticStore();
    const ageRunner = createTestAeadAgeRunner();
    const r2Client = new R2Client({
      bucket: "demo-r2-bucket",
      credentials: { accessKeyId: r2AccessKey, secretAccessKey: r2SecretKey },
      endpoint: stub.endpoint,
      shouldAllowInsecureLocalhost: true,
    });

    const single = await runBackup(source.env, {
      ageRecipient: recipient,
      ageRunner,
      now: new Date("2026-12-23T22:00:00Z"),
      portfolioBucket: "demo-exactis-portfolios",
      projectId: "demo-exactis",
      r2Client,
    });
    expect(single.status).toBe("PASS");
    expect(single.uploadMode).toBe("single");
    expect(single.objectKey).toBe(
      "exactis/exactis-backup-20261223T220000Z.tar.gz.age",
    );

    const multi = await runBackup(source.env, {
      ageRecipient: recipient,
      ageRunner,
      partSize: 512,
      portfolioBucket: "demo-exactis-portfolios",
      projectId: "demo-exactis",
      r2Client,
    });
    expect(multi.status).toBe("PASS");
    expect(multi.uploadMode).toBe("multipart");
    expect(stub.activeMultiparts.size).toBe(0);

    const encrypted = await r2Client.getObject(multi.objectKey);
    const ciphertextText = toBuffer(encrypted).toString("utf8");
    expect(ciphertextText).not.toContain("50/50 split");
    expect(ciphertextText).not.toContain("northstar-v79");
    expect(ciphertextText).not.toContain("manifest.sha256");

    const target = createMemoryGcp();
    target.portfolioBucket.bumpGeneration(500n);

    const restored = await runRestore(target.env, {
      ageRunner,
      encryptedInput: encrypted,
      identityFilePath: keyFile,
    });
    expect(restored.status).toBe("PASS");
    expect(restored.isManifestVerified).toBe(true);

    const srcH = await source.householdDb.listDocs(
      backupCollections.householdVersions,
    );
    const dstH = await target.householdDb.listDocs(
      backupCollections.householdVersions,
    );
    expect(
      canonicalJson(
        dstH.map((doc) => ({
          data: serializeFirestoreValue(doc.data),
          path: doc.path,
        })),
      ),
    ).toBe(
      canonicalJson(
        srcH.map((doc) => ({
          data: serializeFirestoreValue(doc.data),
          path: doc.path,
        })),
      ),
    );

    const dstP42 = await target.householdDb.getDoc(
      `${backupCollections.portfolioVersions}/0000000042`,
    );
    const srcP42 = await source.householdDb.getDoc(
      `${backupCollections.portfolioVersions}/0000000042`,
    );
    expect(dstP42?.["objectPath"]).toBe(srcP42?.["objectPath"]);
    expect(dstP42?.["generation"]).not.toBe(srcP42?.["generation"]);

    const dstP79 = await target.householdDb.getDoc(
      `${backupCollections.portfolioVersions}/0000000079`,
    );
    const srcP79 = await source.householdDb.getDoc(
      `${backupCollections.portfolioVersions}/0000000079`,
    );
    expect(dstP79?.["generation"]).not.toBe(srcP79?.["generation"]);
    const restoredBlob = await target.portfolioBucket.downloadObject(
      String(dstP79?.["objectPath"]),
      String(dstP79?.["generation"]),
    );
    const originalBlob = await source.portfolioBucket.downloadObject(
      String(srcP79?.["objectPath"]),
      String(srcP79?.["generation"]),
    );
    expect(bytesEqual(restoredBlob, originalBlob)).toBe(true);

    // Verify all scenarios DB collections (branches, stream versions, tombstones)
    for (const colPath of [
      backupCollections.branches,
      `${backupCollections.streams}/stream-demo-1/${backupCollections.versions}`,
      backupCollections.tombstones,
    ]) {
      const srcDocs = await source.scenariosDb.listDocs(colPath);
      const dstDocs = await target.scenariosDb.listDocs(colPath);
      expect(
        canonicalJson(
          dstDocs.map((doc) => ({
            data: serializeFirestoreValue(doc.data),
            path: doc.path,
          })),
        ),
      ).toBe(
        canonicalJson(
          srcDocs.map((doc) => ({
            data: serializeFirestoreValue(doc.data),
            path: doc.path,
          })),
        ),
      );
    }

    // Dry-run verifies archive with zero writes to target GCP
    const dryRunTarget = createMemoryGcp();
    const dryRun = await runRestore(dryRunTarget.env, {
      ageRunner,
      encryptedInput: encrypted,
      identityFilePath: keyFile,
      isDryRun: true,
    });
    expect(dryRun.isDryRun).toBe(true);
    expect(dryRun.status).toBe("PASS");
    expect(dryRunTarget.householdDb.docs.size).toBe(0);
    expect(dryRunTarget.scenariosDb.docs.size).toBe(0);
    expect(dryRunTarget.portfolioBucket.objects.size).toBe(0);

    const secondRestore = await runRestore(target.env, {
      ageRunner,
      encryptedInput: Readable.from([toBuffer(encrypted)]),
      identityFilePath: keyFile,
      isStorageEmulator: true,
    });
    expect(secondRestore.status).toBe("PASS");

    const existingH1 = await target.householdDb.getDoc(
      `${backupCollections.householdVersions}/0000000001`,
    );
    target.householdDb.unsafeSetRaw(
      `${backupCollections.householdVersions}/0000000001`,
      { ...existingH1, nextId: 999 },
    );
    await expect(
      runRestore(target.env, {
        ageRunner,
        encryptedInput: encrypted,
        identityFilePath: keyFile,
      }),
    ).rejects.toThrow(/Restore idempotency mismatch/u);

    const untouched = createMemoryGcp();
    await expect(
      runRestore(untouched.env, {
        ageRunner,
        encryptedInput: encrypted,
        identityFilePath: wrongKeyFile,
      }),
    ).rejects.toThrow(/Unsupported state|unable to authenticate/u);
    expect(untouched.householdDb.docs.size).toBe(0);
    expect(untouched.scenariosDb.docs.size).toBe(0);
    expect(untouched.portfolioBucket.objects.size).toBe(0);
  });

  it("commits zero objects and aborts multiparts when GCS or age CLI fails mid-stream", async () => {
    const source = await seedSyntheticStore();
    const r2Client = new R2Client({
      bucket: "demo-r2-bucket",
      credentials: { accessKeyId: r2AccessKey, secretAccessKey: r2SecretKey },
      endpoint: stub.endpoint,
      shouldAllowInsecureLocalhost: true,
    });

    const failShortScript = path.join(tmpDir, "fake-age-short.sh");
    await writeFile(
      failShortScript,
      "#!/bin/sh\nprintf 'partial-bytes'\nprintf 'age boom\\n' >&2\nexit 1\n",
    );
    await chmod(failShortScript, 0o755);

    const reqsBefore = stub.requestCount();
    const objsBefore = stub.objects.size;
    await expect(
      runBackup(source.env, {
        ageRecipient: recipient,
        ageRunner: createCliAgeRunner(failShortScript),
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        r2Client,
      }),
    ).rejects.toThrow(/age encrypt exited with code 1: age boom/u);
    expect(stub.requestCount()).toBe(reqsBefore);
    expect(stub.objects.size).toBe(objsBefore);

    const partUploadedMarker = path.join(tmpDir, "part-uploaded.flag");
    const failMultiScript = path.join(tmpDir, "fake-age-multi.sh");
    await writeFile(
      failMultiScript,
      `#!/bin/sh\ndd if=/dev/zero bs=512 count=4 2>/dev/null\nuntil [ -f "${partUploadedMarker}" ]; do sleep 0.005; done\nprintf 'mid fail\\n' >&2\nexit 1\n`,
    );
    await chmod(failMultiScript, 0o755);

    stub.setOnPartUploaded(() => {
      void writeFile(partUploadedMarker, "1");
    });
    const abortsBefore = stub.abortedUploadIds.length;
    try {
      await expect(
        runBackup(source.env, {
          ageRecipient: recipient,
          ageRunner: createCliAgeRunner(failMultiScript),
          partSize: 512,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          r2Client,
        }),
      ).rejects.toThrow(/mid fail/u);
    } finally {
      stub.setOnPartUploaded(null);
    }
    expect(stub.activeMultiparts.size).toBe(0);
    expect(stub.abortedUploadIds).toHaveLength(abortsBefore + 1);
  });

  it("handles restore edge cases (GCS/Firestore errors, invalid portfolio_versions docs, default runners)", async () => {
    const source = await seedSyntheticStore();
    const ageRunner = createTestAeadAgeRunner();
    const r2Client = new R2Client({
      bucket: "demo-r2-bucket",
      credentials: { accessKeyId: r2AccessKey, secretAccessKey: r2SecretKey },
      endpoint: stub.endpoint,
      shouldAllowInsecureLocalhost: true,
    });
    const backup = await runBackup(source.env, {
      ageRecipient: recipient,
      ageRunner,
      portfolioBucket: "demo-exactis-portfolios",
      projectId: "demo-exactis",
      r2Client,
    });
    const encrypted = await r2Client.getObject(backup.objectKey);

    const badSaveEnv = createMemoryGcp();
    await expect(
      runRestore(
        {
          ...badSaveEnv.env,
          portfolioBucket: {
            ...badSaveEnv.env.portfolioBucket,
            saveObject: async () => {
              await Promise.resolve();
              throw new Error("gcs save exploded");
            },
          },
        },
        { ageRunner, encryptedInput: encrypted, identityFilePath: keyFile },
      ),
    ).rejects.toThrow(/gcs save exploded/u);

    const missingMetaEnv = createMemoryGcp();
    await expect(
      runRestore(
        {
          ...missingMetaEnv.env,
          portfolioBucket: {
            ...missingMetaEnv.env.portfolioBucket,
            getMetadata: async () => {
              await Promise.resolve();
              return null;
            },
            saveObject: async () => {
              await Promise.resolve();
              throw new PreconditionFailedError();
            },
          },
        },
        { ageRunner, encryptedInput: encrypted, identityFilePath: keyFile },
      ),
    ).rejects.toThrow(/existing object metadata missing/u);

    const mismatchBlobEnv = createMemoryGcp();
    await mismatchBlobEnv.portfolioBucket.saveObject(
      "portfolio/0000000042-00000000-0000-4000-8000-000000000042.portfolio",
      randomBytes(10),
      {
        contentType: "application/octet-stream",
        ifGenerationMatch: 0,
        validation: "crc32c",
      },
    );
    await expect(
      runRestore(mismatchBlobEnv.env, {
        ageRunner,
        encryptedInput: encrypted,
        identityFilePath: keyFile,
      }),
    ).rejects.toThrow(/Restore idempotency mismatch \(GCS\)/u);

    const badFsEnv = createMemoryGcp();
    await expect(
      runRestore(
        {
          ...badFsEnv.env,
          householdDb: {
            ...badFsEnv.env.householdDb,
            createDoc: async () => {
              await Promise.resolve();
              throw new Error("firestore boom");
            },
          },
        },
        { ageRunner, encryptedInput: encrypted, identityFilePath: keyFile },
      ),
    ).rejects.toThrow(/firestore boom/u);

    const vanishedDocEnv = createMemoryGcp();
    await expect(
      runRestore(
        {
          ...vanishedDocEnv.env,
          householdDb: {
            ...vanishedDocEnv.env.householdDb,
            createDoc: async () => {
              await Promise.resolve();
              throw new AlreadyExistsError();
            },
            getDoc: async () => {
              await Promise.resolve();
              return null;
            },
          },
        },
        { ageRunner, encryptedInput: encrypted, identityFilePath: keyFile },
      ),
    ).rejects.toThrow(/doc could not be read/u);

    const badPortSource = createMemoryGcp();
    await badPortSource.householdDb.createDoc(
      `${backupCollections.portfolioVersions}/0000000001`,
      { version: 1 },
    );
    const badPortBackup = await runBackup(badPortSource.env, {
      ageRecipient: recipient,
      ageRunner,
      portfolioBucket: "demo-exactis-portfolios",
      projectId: "demo-exactis",
      r2Client,
    });
    const badPortEnc = await r2Client.getObject(badPortBackup.objectKey);
    await expect(
      runRestore(createMemoryGcp().env, {
        ageRunner,
        encryptedInput: badPortEnc,
        identityFilePath: keyFile,
      }),
    ).rejects.toThrow(/missing objectPath/u);

    const missingObjSource = createMemoryGcp();
    await missingObjSource.householdDb.createDoc(
      `${backupCollections.portfolioVersions}/0000000001`,
      { objectPath: "portfolio/missing.portfolio", version: 1 },
    );
    const missingObjBackup = await runBackup(missingObjSource.env, {
      ageRecipient: recipient,
      ageRunner,
      portfolioBucket: "demo-exactis-portfolios",
      projectId: "demo-exactis",
      r2Client,
    });
    const missingObjEnc = await r2Client.getObject(missingObjBackup.objectKey);
    await expect(
      runRestore(createMemoryGcp().env, {
        ageRunner,
        encryptedInput: missingObjEnc,
        identityFilePath: keyFile,
      }),
    ).rejects.toThrow(/missing GCS object/u);

    await expect(
      runRestore(createMemoryGcp().env, {
        encryptedInput: encrypted,
        identityFilePath: "",
      }),
    ).rejects.toThrow(/valid file path/u);
    await expect(
      runBackup(source.env, {
        ageRecipient: "bad",
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        r2Client,
      }),
    ).rejects.toThrow(/Invalid AGE_RECIPIENT/u);

    // Reject archived NDJSON documents targeting unexpected Firestore collection paths
    const badPathCases: readonly {
      readonly entry: string;
      readonly pattern: RegExp;
      readonly record: Record<string, unknown>;
    }[] = [
      {
        entry: "firestore/default/household_versions.ndjson",
        pattern: /does not match household_versions/u,
        record: { data: {}, id: "1", path: "other_collection/1" },
      },
      {
        entry: "firestore/scenarios/streams_versions.ndjson",
        pattern: /scenario version path is invalid/u,
        record: { data: {}, id: "1", path: "branches/1" },
      },
    ];
    for (const badCase of badPathCases) {
      const files = new Map<string, Buffer>([
        [
          "backup-meta.json",
          Buffer.from(
            `${JSON.stringify({
              createdAt: "2026-12-23T00:00:00.000Z",
              formatVersion: 1,
              householdDatabase: "(default)",
              portfolioBucket: "demo-bucket",
              projectId: "demo-project",
              scenariosDatabase: "scenarios",
            })}\n`,
            "utf8",
          ),
        ],
        ["firestore/default/household_versions.ndjson", Buffer.alloc(0)],
        ["firestore/default/portfolio_versions.ndjson", Buffer.alloc(0)],
        ["firestore/scenarios/branches.ndjson", Buffer.alloc(0)],
        ["firestore/scenarios/streams_versions.ndjson", Buffer.alloc(0)],
        ["firestore/scenarios/tombstones.ndjson", Buffer.alloc(0)],
        ["gcs/metadata.ndjson", Buffer.alloc(0)],
      ]);
      files.set(
        badCase.entry,
        Buffer.from(`${JSON.stringify(badCase.record)}\n`, "utf8"),
      );
      const manifestText = `${[...files.entries()]
        .map(([name, buf]) => `${sha256Hex(buf)}  ${name}`)
        .join("\n")}\n`;
      files.set("manifest.sha256", Buffer.from(manifestText, "utf8"));
      const blocks: Buffer[] = [];
      for (const [name, data] of files.entries()) {
        const hdr = Buffer.alloc(512, 0);
        Buffer.from(name, "utf8").copy(hdr, 0);
        hdr.write("0000644\0", 100, "ascii");
        hdr.write("0000000\0", 108, "ascii");
        hdr.write("0000000\0", 116, "ascii");
        hdr.write(
          `${data.byteLength.toString(8).padStart(11, "0")}\0`,
          124,
          "ascii",
        );
        hdr.write("00000000000\0", 136, "ascii");
        hdr.fill(0x20, 148, 156);
        hdr.write("0", 156, "ascii");
        hdr.write("ustar\0", 257, "ascii");
        hdr.write("00", 263, "ascii");
        let sum = 0;
        for (const byte of hdr) {
          sum += byte;
        }
        hdr.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
        hdr[154] = 0;
        hdr[155] = 0x20;
        blocks.push(hdr);
        if (data.byteLength > 0) {
          blocks.push(data);
          const pad = (512 - (data.byteLength % 512)) % 512;
          if (pad > 0) {
            blocks.push(Buffer.alloc(pad, 0));
          }
        }
      }
      blocks.push(Buffer.alloc(1024, 0));
      const encHandle = ageRunner.encryptStream(
        Readable.from([gzipSync(Buffer.concat(blocks))]),
        recipient,
      );
      const crafted = await readReadableToBuffer(encHandle.output);
      await encHandle.done;
      const craftedTarget = createMemoryGcp();
      await expect(
        runRestore(craftedTarget.env, {
          ageRunner,
          encryptedInput: crafted,
          identityFilePath: keyFile,
        }),
      ).rejects.toThrow(badCase.pattern);
      expect(craftedTarget.householdDb.docs.size).toBe(0);
      expect(craftedTarget.scenariosDb.docs.size).toBe(0);
    }
  });

  it("exercises memory.fixture edge branches (missing/wrong-generation reads, arrays, stream errors)", async () => {
    const gcp = createMemoryGcp();
    await gcp.householdDb.createDoc("col/a", { tags: ["x", "y"] });
    await gcp.householdDb.createDoc("col/a/sub/b", { deep: true });
    expect(await gcp.householdDb.listDocs("col")).toHaveLength(1);
    expect(await gcp.householdDb.listDocumentIds("col")).toStrictEqual(["a"]);
    await gcp.portfolioBucket.saveObject("a.bin", new Uint8Array([1]), {
      contentType: "application/octet-stream",
      ifGenerationMatch: 0,
      validation: "crc32c",
    });
    expect(await gcp.portfolioBucket.listObjects("other/")).toStrictEqual([]);
    await expect(
      gcp.portfolioBucket.downloadObject("missing.bin"),
    ).rejects.toThrow(/not available/u);
    await expect(
      gcp.portfolioBucket.downloadObject("a.bin", "wrong-gen"),
    ).rejects.toThrow(/not available/u);
    const errStream = gcp.portfolioBucket.createReadStream("missing.bin");
    await expect(readReadableToBuffer(errStream)).rejects.toThrow(
      /not available/u,
    );
    await expect(readReadableToBuffer(Readable.from(["text"]))).rejects.toThrow(
      /Expected binary chunk/u,
    );
    expect(
      await readReadableToBuffer(Readable.from([new Uint8Array([5])])),
    ).toStrictEqual(Buffer.from([5]));
    expect(await gcp.householdDb.getDoc("col/missing")).toBeNull();
    expect(await gcp.portfolioBucket.getMetadata("missing.bin")).toBeNull();

    const failingSrc = new Readable({
      read(): void {
        this.destroy(new Error("enc boom"));
      },
    });
    const failedEnc = createTestAeadAgeRunner().encryptStream(
      failingSrc,
      recipient,
    );
    await expect(readReadableToBuffer(failedEnc.output)).rejects.toThrow(
      /enc boom/u,
    );
  });

  it("parses restore CLI args, sanitizes errors, and runs backup/restore CLIs end-to-end", async () => {
    const sampleArchive = path.join(tmpDir, "sample.age");
    const sampleKey = path.join(tmpDir, "sample.key");
    expect(
      parseRestoreCliArgs([
        "--input",
        sampleArchive,
        "--identity",
        sampleKey,
        "--yes",
      ]),
    ).toStrictEqual({
      identityFile: sampleKey,
      inputFile: sampleArchive,
      isDryRun: false,
    });
    expect(
      parseRestoreCliArgs([
        "--r2-key",
        "exactis/a.age",
        "--identity",
        sampleKey,
        "--dry-run",
      ]),
    ).toStrictEqual({
      identityFile: sampleKey,
      isDryRun: true,
      r2Key: "exactis/a.age",
    });
    expect(() =>
      parseRestoreCliArgs([
        "--unknown",
        "--input",
        sampleArchive,
        "--identity",
        sampleKey,
        "--dry-run",
      ]),
    ).toThrow(/Unknown restore CLI argument: --unknown/u);
    expect(() =>
      parseRestoreCliArgs(["--input", "--identity", sampleKey, "--dry-run"]),
    ).toThrow(/Missing value for --input/u);
    expect(() =>
      parseRestoreCliArgs([
        "--input",
        sampleArchive,
        "--input",
        sampleArchive,
        "--identity",
        sampleKey,
        "--yes",
      ]),
    ).toThrow(/Duplicate --input/u);
    expect(() => parseRestoreCliArgs(["--input", "a", "--yes"])).toThrow(
      /Usage:/u,
    );
    expect(() =>
      parseRestoreCliArgs(["--input", "a", "--identity", "k"]),
    ).toThrow(/--dry-run.*--yes/u);
    expect(() =>
      parseRestoreCliArgs([
        "--input",
        "a",
        "--identity",
        "k",
        "--dry-run",
        "--yes",
      ]),
    ).toThrow(/--dry-run.*--yes/u);
    expect(() => parseRestoreCliArgs(["--identity", "k", "--dry-run"])).toThrow(
      /Specify exactly one of --input/u,
    );
    expect(() =>
      parseRestoreCliArgs([
        "--input",
        "a",
        "--r2-key",
        "b",
        "--identity",
        "k",
        "--yes",
      ]),
    ).toThrow(/Specify exactly one of --input/u);

    expect(sanitizeCliMessage("raw")).toBe("backup/restore error");
    expect(
      sanitizeCliMessage(
        new Error(
          "failed https://secret.example/path and projects/demo/databases/(default)",
        ),
      ),
    ).toBe("failed [redacted-url] and [redacted-gcp-path]");

    const source = await seedSyntheticStore();
    const ageRunner = createTestAeadAgeRunner();
    const r2Client = new R2Client({
      bucket: "demo-r2-bucket",
      credentials: { accessKeyId: r2AccessKey, secretAccessKey: r2SecretKey },
      endpoint: stub.endpoint,
      shouldAllowInsecureLocalhost: true,
    });

    const stdoutLines: string[] = [];
    await runBackupCli({
      ageRunner,
      createGcp: () => ({
        gcp: source.env,
        householdDatabase: "(default)",
        isStorageEmulator: false,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      createR2Client: () => r2Client,
      env: Object.fromEntries([["AGE_RECIPIENT", recipient]]),
      now: new Date("2026-12-24T22:00:00Z"),
      writeStdout: (line) => {
        stdoutLines.push(line);
      },
    });
    expect(stdoutLines[0]).toContain("exactis-backup: PASS");
    const uploadedKey = "exactis/exactis-backup-20261224T220000Z.tar.gz.age";

    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    await runBackupCli({
      ageRunner,
      createGcp: () => ({
        gcp: source.env,
        householdDatabase: "(default)",
        isStorageEmulator: false,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      createR2Client: () => r2Client,
      env: Object.fromEntries([
        ["AGE_RECIPIENT", recipient],
        ["BACKUP_PREFIX", "custom-prefix/"],
      ]),
    });
    expect(stdoutSpy).toHaveBeenCalledTimes(1);

    await expect(
      runBackupCli({
        createGcp: () => ({
          gcp: source.env,
          householdDatabase: "(default)",
          isStorageEmulator: false,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          scenariosDatabase: "scenarios",
        }),
        createR2Client: () => r2Client,
        env: Object.fromEntries([["AGE_RECIPIENT", "bad"]]),
      }),
    ).rejects.toThrow(/Invalid AGE_RECIPIENT/u);

    const streamTarget = createMemoryGcp();
    const cachedEncrypted = await r2Client.getObject(uploadedKey);
    await runRestoreCli({
      ageRunner,
      argv: ["--input", sampleArchive, "--identity", keyFile, "--yes"],
      createGcp: () => ({
        gcp: streamTarget.env,
        householdDatabase: "(default)",
        isStorageEmulator: true,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      env: {},
      openInputFile: () => Readable.from([toBuffer(cachedEncrypted)]),
    });
    expect(stdoutSpy).toHaveBeenCalledTimes(2);

    const dryRunCliTarget = createMemoryGcp();
    const dryRunLines: string[] = [];
    await runRestoreCli({
      ageRunner,
      argv: ["--input", sampleArchive, "--identity", keyFile, "--dry-run"],
      createGcp: () => ({
        gcp: dryRunCliTarget.env,
        householdDatabase: "(default)",
        isStorageEmulator: true,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      env: {},
      openInputFile: () => Readable.from([toBuffer(cachedEncrypted)]),
      writeStdout: (line) => {
        dryRunLines.push(line);
      },
    });
    expect(dryRunLines[0]).toContain("mode=dry-run");
    expect(dryRunCliTarget.householdDb.docs.size).toBe(0);

    await expect(
      runRestoreCli({
        argv: ["--input", sampleArchive, "--identity", "", "--yes"],
        createGcp: () => ({
          gcp: streamTarget.env,
          householdDatabase: "(default)",
          isStorageEmulator: true,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          scenariosDatabase: "scenarios",
        }),
        env: {},
      }),
    ).rejects.toThrow(/Missing value for --identity/u);

    await expect(
      runRestoreCli({
        argv: ["--input", sampleArchive, "--identity", "   \t ", "--yes"],
        createGcp: () => ({
          gcp: streamTarget.env,
          householdDatabase: "(default)",
          isStorageEmulator: true,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          scenariosDatabase: "scenarios",
        }),
        env: {},
      }),
    ).rejects.toThrow(/Missing value for --identity/u);

    // Covers default ageRunner wiring without spawning any external binary
    await expect(
      runRestoreCli({
        argv: ["--input", sampleArchive, "--identity", "-", "--dry-run"],
        createGcp: () => ({
          gcp: streamTarget.env,
          householdDatabase: "(default)",
          isStorageEmulator: true,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          scenariosDatabase: "scenarios",
        }),
        env: {},
        openInputFile: () => Readable.from([toBuffer(cachedEncrypted)]),
      }),
    ).rejects.toThrow(/valid file path/u);

    const prevExitCode = process.exitCode;
    try {
      await executeCliEntry({
        label: "exactis-backup",
        run: async () => {
          await Promise.resolve();
          throw new Error("default stderr test");
        },
      });
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = prevExitCode;
    }

    await expect(runBackupCli()).rejects.toThrow(/Refusing to connect/u);
    await expect(
      runBackupCli({
        createGcp: () => ({
          gcp: source.env,
          householdDatabase: "(default)",
          isStorageEmulator: false,
          portfolioBucket: "demo-exactis-portfolios",
          projectId: "demo-exactis",
          scenariosDatabase: "scenarios",
        }),
        env: {},
      }),
    ).rejects.toThrow(/R2_BUCKET is required/u);
    await expect(runRestoreCli()).rejects.toThrow(/Usage:/u);
    await expect(
      runRestoreCli({
        argv: ["--r2-key", "k", "--identity", keyFile, "--dry-run"],
        env: {},
      }),
    ).rejects.toThrow(/Refusing to connect/u);

    const r2Target = createMemoryGcp();
    const restoreLines: string[] = [];
    await runRestoreCli({
      ageRunner,
      argv: ["--r2-key", uploadedKey, "--identity", keyFile, "--yes"],
      createGcp: () => ({
        gcp: r2Target.env,
        householdDatabase: "(default)",
        isStorageEmulator: false,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      createR2Client: () => r2Client,
      env: {},
      writeStdout: (line) => {
        restoreLines.push(line);
      },
    });
    expect(restoreLines[0]).toContain("exactis-restore: PASS");

    const encryptedBytes = await r2Client.getObject(uploadedKey);
    const archivePath = path.join(tmpDir, "local.tar.gz.age");
    await writeFile(archivePath, encryptedBytes);
    const fileTarget = createMemoryGcp();
    await runRestoreCli({
      ageRunner,
      argv: ["--input", archivePath, "--identity", keyFile, "--yes"],
      createGcp: () => ({
        gcp: fileTarget.env,
        householdDatabase: "(default)",
        isStorageEmulator: true,
        portfolioBucket: "demo-exactis-portfolios",
        projectId: "demo-exactis",
        scenariosDatabase: "scenarios",
      }),
      env: {},
      writeStdout: (line) => {
        restoreLines.push(line);
      },
    });
    expect(restoreLines[1]).toContain("exactis-restore: PASS");

    const stderrLines: string[] = [];
    let exitCode = 0;
    await executeCliEntry({
      label: "exactis-backup",
      run: async () => {
        await Promise.resolve();
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      writeStderr: (line) => {
        stderrLines.push(line);
      },
    });
    expect(exitCode).toBe(0);
    expect(stderrLines).toStrictEqual([]);

    await executeCliEntry({
      label: "exactis-restore",
      run: async () => {
        await Promise.resolve();
        throw new Error("boom https://r2.example.invalid/x");
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      writeStderr: (line) => {
        stderrLines.push(line);
      },
    });
    expect(exitCode).toBe(1);
    expect(stderrLines[0]).toBe(
      "exactis-restore: FAIL (boom [redacted-url])\n",
    );

    await expect(runBackupCli({ env: {} })).rejects.toThrow(
      /Refusing to connect to live GCP/u,
    );
    await expect(
      runRestoreCli({
        argv: ["--r2-key", "k", "--identity", keyFile, "--dry-run"],
        createGcp: () => ({
          gcp: createMemoryGcp().env,
          householdDatabase: "(default)",
          isStorageEmulator: false,
          portfolioBucket: "demo-bucket",
          projectId: "demo-project",
          scenariosDatabase: "scenarios",
        }),
        env: {},
      }),
    ).rejects.toThrow(/R2_BUCKET is required/u);
  });
});
