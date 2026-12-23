// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AlreadyExistsError,
  assertGcpEnvironmentAuthorized,
  createLiveGcpFromEnv,
  equalNanoTimestamps,
  isAlreadyExistsError,
  isNanoTimestamp,
  isPreconditionFailedError,
  PreconditionFailedError,
  requireTrimmedEnv,
} from "@/backup/gcp";

interface MockDoc {
  readonly data: Record<string, unknown>;
  readonly id: string;
  readonly path: string;
}

interface MockSnap {
  readonly data: () => Record<string, unknown> | undefined;
  readonly isPresent: boolean;
}

const mockFirestoreState = {
  createMock:
    vi.fn<(path: string, data: Record<string, unknown>) => Promise<void>>(),
  docGetMock: vi.fn<(path: string) => Promise<MockSnap>>(),
  listDocIdsMock:
    vi.fn<(collectionPath: string) => Promise<readonly string[]>>(),
  listDocsMock:
    vi.fn<(collectionPath: string) => Promise<readonly MockDoc[]>>(),
};

const mockStorageState = {
  createReadStreamMock:
    vi.fn<(path: string, generation?: string) => Readable>(),
  downloadMock:
    vi.fn<(path: string, generation?: string) => Promise<[Buffer]>>(),
  getFilesMock:
    vi.fn<
      (
        prefix: string,
      ) => Promise<
        [
          readonly {
            readonly metadata: Record<string, unknown>;
            readonly name: string;
          }[],
        ]
      >
    >(),
  getMetadataMock:
    vi.fn<(path: string) => Promise<[Record<string, unknown>]>>(),
  saveMock:
    vi.fn<
      (
        path: string,
        data: Buffer,
        options: Record<string, unknown>,
      ) => Promise<void>
    >(),
};

function envOf(
  entries: readonly (readonly [string, string])[],
): Record<string, string> {
  return Object.fromEntries(entries);
}

vi.mock("@google-cloud/firestore", () => {
  function makeCollection(collectionPath: string): Record<string, unknown> {
    return {
      get: async (): Promise<Record<string, unknown>> => {
        const docs = await mockFirestoreState.listDocsMock(collectionPath);
        return {
          docs: docs.map((entry) => ({
            data: () => entry.data,
            id: entry.id,
            ref: { path: entry.path },
          })),
        };
      },
      listDocuments: async (): Promise<readonly { readonly id: string }[]> => {
        const ids = await mockFirestoreState.listDocIdsMock(collectionPath);
        return ids.map((id) => ({ id }));
      },
    };
  }

  function makeDoc(docPath: string): Record<string, unknown> {
    return {
      create: async (data: Record<string, unknown>): Promise<void> => {
        await mockFirestoreState.createMock(docPath, data);
      },
      get: async (): Promise<Record<string, unknown>> => {
        const snap = await mockFirestoreState.docGetMock(docPath);
        return Object.fromEntries<unknown>([
          ["data", snap.data],
          ["exists", snap.isPresent],
        ]);
      },
    };
  }

  class MockTimestamp {
    public readonly nanoseconds: number;
    public readonly seconds: number;
    public constructor(seconds: number, nanoseconds: number) {
      this.seconds = seconds;
      this.nanoseconds = nanoseconds;
    }
  }

  class MockFirestore {
    public readonly collection = makeCollection;
    public readonly doc = makeDoc;
  }

  return Object.fromEntries<unknown>([
    ["Firestore", MockFirestore],
    ["Timestamp", MockTimestamp],
  ]);
});

vi.mock("@google-cloud/storage", () => {
  function makeFile(
    objectPath: string,
    options?: { readonly generation?: string },
  ): Record<string, unknown> {
    return {
      createReadStream: (): Readable =>
        mockStorageState.createReadStreamMock(objectPath, options?.generation),
      download: async (): Promise<[Buffer]> =>
        mockStorageState.downloadMock(objectPath, options?.generation),
      getMetadata: async (): Promise<[Record<string, unknown>]> =>
        mockStorageState.getMetadataMock(objectPath),
      save: async (
        data: Buffer,
        saveOptions: Record<string, unknown>,
      ): Promise<void> => {
        await mockStorageState.saveMock(objectPath, data, saveOptions);
      },
    };
  }

  function makeBucket(): Record<string, unknown> {
    return {
      file: makeFile,
      getFiles: async (options: {
        readonly prefix: string;
      }): Promise<unknown> => mockStorageState.getFilesMock(options.prefix),
    };
  }

  class MockStorage {
    public readonly bucket = makeBucket;
  }

  return Object.fromEntries<unknown>([["Storage", MockStorage]]);
});

describe("backup GCP environment guards and adapters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fails closed unless EXACTIS_USE_LIVE_GCP=1, CLOUD_RUN_JOB (when allowed), or both emulators are set", () => {
    expect(() => assertGcpEnvironmentAuthorized({})).toThrow(
      /Refusing to connect to live GCP/u,
    );
    expect(() =>
      assertGcpEnvironmentAuthorized(
        envOf([["FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080"]]),
      ),
    ).toThrow(/Refusing to connect to live GCP/u);
    expect(() =>
      assertGcpEnvironmentAuthorized(
        envOf([["CLOUD_RUN_JOB", "exactis-backup"]]),
      ),
    ).toThrow(/Refusing to connect to live GCP/u);

    expect(
      assertGcpEnvironmentAuthorized(
        envOf([["CLOUD_RUN_JOB", "exactis-backup"]]),
        { shouldAllowCloudRunJob: true },
      ),
    ).toStrictEqual({ isFirestoreEmulator: false, isStorageEmulator: false });

    expect(
      assertGcpEnvironmentAuthorized(
        envOf([
          ["FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080"],
          ["STORAGE_EMULATOR_HOST", "http://127.0.0.1:9199"],
        ]),
      ),
    ).toStrictEqual({ isFirestoreEmulator: true, isStorageEmulator: true });

    expect(
      assertGcpEnvironmentAuthorized(envOf([["EXACTIS_USE_LIVE_GCP", "1"]])),
    ).toStrictEqual({ isFirestoreEmulator: false, isStorageEmulator: false });
  });

  it("validates required env vars, timestamps, and GCP error type guards", () => {
    expect(requireTrimmedEnv(envOf([["FOO", "  bar  "]]), "FOO")).toBe("bar");
    expect(() => requireTrimmedEnv(envOf([["FOO", "   "]]), "FOO")).toThrow(
      /FOO is required/u,
    );
    expect(() => requireTrimmedEnv({}, "MISSING")).toThrow(
      /MISSING is required/u,
    );

    expect(
      equalNanoTimestamps(
        { nanoseconds: 1000, seconds: 50 },
        { nanoseconds: 1000, seconds: 50 },
      ),
    ).toBe(true);
    expect(
      equalNanoTimestamps(
        { nanoseconds: 2000, seconds: 50 },
        { nanoseconds: 1000, seconds: 50 },
      ),
    ).toBe(false);

    expect(isNanoTimestamp({ nanoseconds: 0, seconds: 10 })).toBe(true);
    expect(isNanoTimestamp(new Timestamp(10, 500))).toBe(true);
    expect(
      isNanoTimestamp({ extra: "keep", nanoseconds: 0, seconds: 10 }),
    ).toBe(false);
    expect(isNanoTimestamp({ nanoseconds: -1, seconds: 10 })).toBe(false);
    expect(isNanoTimestamp({ nanoseconds: 1_000_000_000, seconds: 10 })).toBe(
      false,
    );
    expect(isNanoTimestamp(null)).toBe(false);

    expect(isAlreadyExistsError(new AlreadyExistsError())).toBe(true);
    expect(isAlreadyExistsError({ code: 6 })).toBe(true);
    expect(isAlreadyExistsError({ code: "ALREADY_EXISTS" })).toBe(true);
    expect(isAlreadyExistsError({ code: 5 })).toBe(false);
    expect(isAlreadyExistsError("nope")).toBe(false);

    expect(isPreconditionFailedError(new PreconditionFailedError())).toBe(true);
    expect(isPreconditionFailedError({ code: 412 })).toBe(true);
    expect(isPreconditionFailedError({ code: "412" })).toBe(true);
    expect(isPreconditionFailedError({ code: 404 })).toBe(false);
    expect(isPreconditionFailedError(null)).toBe(false);
  });

  it("adapts live Firestore read/write values and GCS operations cleanly", async () => {
    const ctx = createLiveGcpFromEnv(
      envOf([
        ["EXACTIS_PORTFOLIO_BUCKET", "demo-bucket"],
        ["EXACTIS_USE_LIVE_GCP", "1"],
        ["FIRESTORE_HOUSEHOLD_DATABASE", ""],
        ["FIRESTORE_SCENARIOS_DATABASE", "custom-scenarios"],
        ["GOOGLE_CLOUD_PROJECT", "demo-project"],
      ]),
    );
    expect(ctx.householdDatabase).toBe("(default)");
    expect(ctx.scenariosDatabase).toBe("custom-scenarios");
    expect(ctx.gcp.householdDb.databaseId).toBe("(default)");
    expect(ctx.gcp.portfolioBucket.bucketName).toBe("demo-bucket");

    mockFirestoreState.createMock.mockResolvedValue(undefined);
    await ctx.gcp.householdDb.createDoc("household_versions/0000000001", {
      arr: [1, { nested: new Uint8Array([9, 8]) }],
      bytes: new Uint8Array([1, 2]),
      empty: null,
      savedAt: { nanoseconds: 123_000, seconds: 1_700_000_000 },
    });
    const createdPayload = mockFirestoreState.createMock.mock.calls[0]?.[1];
    expect(createdPayload?.["savedAt"]).toBeInstanceOf(Timestamp);
    expect(createdPayload?.["bytes"]).toBeInstanceOf(Buffer);

    mockFirestoreState.docGetMock.mockResolvedValueOnce({
      data: () => undefined,
      isPresent: false,
    });
    expect(
      await ctx.gcp.householdDb.getDoc("household_versions/0000000002"),
    ).toBeNull();

    mockFirestoreState.docGetMock.mockResolvedValueOnce({
      data: () => undefined,
      isPresent: true,
    });
    expect(
      await ctx.gcp.householdDb.getDoc("household_versions/0000000003"),
    ).toBeNull();

    mockFirestoreState.docGetMock.mockResolvedValueOnce({
      data: () => ({
        arr: [null, new Uint8Array([7])],
        nested: { ts: new Timestamp(10, 2000) },
        plain: "ok",
      }),
      isPresent: true,
    });
    const fetched = await ctx.gcp.householdDb.getDoc(
      "household_versions/0000000001",
    );
    expect(fetched).toStrictEqual({
      arr: [null, new Uint8Array([7])],
      nested: { ts: { nanoseconds: 2000, seconds: 10 } },
      plain: "ok",
    });

    mockFirestoreState.listDocsMock.mockResolvedValueOnce([
      { data: { n: 2 }, id: "b", path: "col/b" },
      { data: { n: 1 }, id: "a", path: "col/a" },
    ]);
    const listed = await ctx.gcp.householdDb.listDocs("col");
    expect(listed.map((d) => d.id)).toStrictEqual(["a", "b"]);

    mockFirestoreState.listDocIdsMock.mockResolvedValueOnce(["s2", "s1"]);
    expect(await ctx.gcp.scenariosDb.listDocumentIds("streams")).toStrictEqual([
      "s1",
      "s2",
    ]);

    mockStorageState.saveMock.mockResolvedValue(undefined);
    mockStorageState.getMetadataMock.mockResolvedValueOnce([
      {
        contentType: "application/octet-stream",
        crc32c: "abc",
        generation: "100",
        md5Hash: "def",
        name: "portfolio/v1.portfolio",
        size: "4",
      },
    ]);
    const saved = await ctx.gcp.portfolioBucket.saveObject(
      "portfolio/v1.portfolio",
      new Uint8Array([1, 2, 3, 4]),
      {
        contentType: "application/octet-stream",
        ifGenerationMatch: 0,
        validation: "crc32c",
      },
    );
    expect(saved).toStrictEqual({
      contentType: "application/octet-stream",
      crc32c: "abc",
      generation: "100",
      md5Hash: "def",
      name: "portfolio/v1.portfolio",
      size: 4,
    });

    mockStorageState.getMetadataMock.mockRejectedValueOnce({ code: 404 });
    await expect(
      ctx.gcp.portfolioBucket.saveObject(
        "portfolio/missing.portfolio",
        new Uint8Array([1]),
        {
          contentType: "application/octet-stream",
          ifGenerationMatch: 0,
          validation: "crc32c",
        },
      ),
    ).rejects.toThrow(/metadata could not be read back/u);

    mockStorageState.getMetadataMock.mockRejectedValueOnce(new Error("boom"));
    await expect(ctx.gcp.portfolioBucket.getMetadata("err")).rejects.toThrow(
      /boom/u,
    );

    mockStorageState.getMetadataMock.mockResolvedValueOnce([{}]);
    await expect(ctx.gcp.portfolioBucket.getMetadata("nogen")).rejects.toThrow(
      /missing generation/u,
    );

    mockStorageState.downloadMock.mockResolvedValueOnce([Buffer.from("hi")]);
    expect(
      await ctx.gcp.portfolioBucket.downloadObject("p", "100"),
    ).toStrictEqual(new Uint8Array([104, 105]));
    mockStorageState.downloadMock.mockResolvedValueOnce([Buffer.from("lo")]);
    expect(await ctx.gcp.portfolioBucket.downloadObject("p")).toStrictEqual(
      new Uint8Array([108, 111]),
    );

    mockStorageState.createReadStreamMock.mockReturnValueOnce(
      Readable.from([Buffer.from("x")]),
    );
    ctx.gcp.portfolioBucket.createReadStream("p", "100");
    mockStorageState.createReadStreamMock.mockReturnValueOnce(
      Readable.from([Buffer.from("y")]),
    );
    ctx.gcp.portfolioBucket.createReadStream("p");
    expect(mockStorageState.createReadStreamMock).toHaveBeenCalledTimes(2);

    mockStorageState.getFilesMock.mockResolvedValueOnce([
      [
        { metadata: { generation: 2 }, name: "z.bin" },
        { metadata: { generation: 1, size: 5 }, name: "a.bin" },
      ],
    ]);
    const files = await ctx.gcp.portfolioBucket.listObjects();
    expect(files.map((f) => f.name)).toStrictEqual(["a.bin", "z.bin"]);

    const emuCtx = createLiveGcpFromEnv(
      envOf([
        ["EXACTIS_PORTFOLIO_BUCKET", "demo-bucket"],
        ["FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080"],
        ["GOOGLE_CLOUD_PROJECT", "demo-project"],
        ["STORAGE_EMULATOR_HOST", "http://127.0.0.1:9199"],
      ]),
    );
    mockStorageState.getMetadataMock.mockResolvedValueOnce([
      { generation: "1", size: 1 },
    ]);
    await emuCtx.gcp.portfolioBucket.saveObject("e.bin", new Uint8Array([1]), {
      contentType: "application/octet-stream",
      ifGenerationMatch: 0,
      validation: "crc32c",
    });
    expect(mockStorageState.saveMock.mock.lastCall?.[2]["validation"]).toBe(
      false,
    );
  });
});
