// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const firestoreCalls: {
  readonly databaseId?: string;
  readonly projectId?: string;
}[] = [];
const storageCalls: { readonly projectId?: string }[] = [];
const bucketCalls: string[] = [];

const sdk = {
  bucketFile: vi.fn(),
  docDelete: vi.fn(),
  docGet: vi.fn(),
  fileDownload: vi.fn(),
  fileSave: vi.fn(),
  getAll: vi.fn<(...refs: unknown[]) => Promise<unknown>>(),
  queryGet: vi.fn(),
  recursiveDelete: vi.fn<(ref: unknown) => Promise<unknown>>(),
  txCreate: vi.fn(),
  txDelete: vi.fn(),
  txGet: vi.fn(),
  txUpdate: vi.fn(),
};

function fakeFirestore(options: {
  databaseId?: string;
  projectId?: string;
}): Record<string, unknown> {
  firestoreCalls.push(options);
  return {
    collection: (path: string): Record<string, unknown> =>
      makeFakeCollection(path),
    getAll: async (...refs: unknown[]): Promise<unknown> => sdk.getAll(...refs),
    recursiveDelete: async (ref: unknown): Promise<unknown> =>
      sdk.recursiveDelete(ref),
    runTransaction: async <TResult>(
      fn: (tx: Record<string, unknown>) => Promise<TResult>,
    ): Promise<TResult> =>
      fn({
        create: sdk.txCreate,
        delete: sdk.txDelete,
        get: sdk.txGet,
        update: sdk.txUpdate,
      }),
  };
}

function fakeStorage(options: { projectId?: string }): Record<string, unknown> {
  storageCalls.push(options);
  return {
    bucket: (name: string): Record<string, unknown> => {
      bucketCalls.push(name);
      return {
        file: (
          objectPath: string,
          fileOptions?: { generation?: string },
        ): Record<string, unknown> => {
          sdk.bucketFile(objectPath, fileOptions);
          const metadata: { generation?: string } =
            fileOptions?.generation === undefined
              ? {}
              : { generation: fileOptions.generation };
          const file = {
            download: sdk.fileDownload,
            metadata,
            save: async (data: Buffer, saveOptions: unknown): Promise<void> => {
              await sdk.fileSave(data, saveOptions);
              file.metadata = { generation: "42" };
            },
          };
          return file;
        },
      };
    },
  };
}

function makeFakeCollection(path: string): Record<string, unknown> {
  return {
    ...makeFakeQuery(path),
    doc: (id: string): Record<string, unknown> =>
      makeFakeDoc(`${path}/${id}`, id),
  };
}

function makeFakeDoc(path: string, id: string): Record<string, unknown> {
  return {
    collection: (sub: string): Record<string, unknown> =>
      makeFakeCollection(`${path}/${sub}`),
    delete: sdk.docDelete,
    get: sdk.docGet,
    id,
    path,
  };
}

function makeFakeQuery(path: string): Record<string, unknown> {
  return {
    get: sdk.queryGet,
    limit: (): Record<string, unknown> => makeFakeQuery(path),
    orderBy: (): Record<string, unknown> => makeFakeQuery(path),
    where: (): Record<string, unknown> => makeFakeQuery(path),
  };
}

function stubCleanEnv(): void {
  vi.stubEnv("EXACTIS_PORTFOLIO_BUCKET", "");
  vi.stubEnv("EXACTIS_USE_LIVE_GCP", "");
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "");
  vi.stubEnv("FIRESTORE_HOUSEHOLD_DATABASE", "");
  vi.stubEnv("FIRESTORE_SCENARIOS_DATABASE", "");
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "");
  vi.stubEnv("STORAGE_EMULATOR_HOST", "");
}

vi.mock("@google-cloud/firestore", () =>
  Object.fromEntries([["Firestore", fakeFirestore]]),
);

vi.mock("@google-cloud/storage", () =>
  Object.fromEntries([["Storage", fakeStorage]]),
);

describe("getDb", () => {
  beforeEach(() => {
    vi.resetModules();
    firestoreCalls.length = 0;
    storageCalls.length = 0;
    bucketCalls.length = 0;
    stubCleanEnv();
  });

  it("fails closed when neither EXACTIS_USE_LIVE_GCP=1 nor both emulator hosts are set", async () => {
    const { getDb } = await import("./client");
    const refusal =
      "Refusing to connect to live GCP without EXACTIS_USE_LIVE_GCP=1; set FIRESTORE_EMULATOR_HOST and STORAGE_EMULATOR_HOST for local emulators";

    expect(() => getDb()).toThrow(refusal);

    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080");
    expect(() => getDb()).toThrow(refusal);

    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "");
    vi.stubEnv("STORAGE_EMULATOR_HOST", "http://127.0.0.1:9199");
    expect(() => getDb()).toThrow(refusal);
  });

  it("opens both Firestore databases and the GCS bucket in emulator mode with validation disabled and caches the handle", async () => {
    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080");
    vi.stubEnv("STORAGE_EMULATOR_HOST", "http://127.0.0.1:9199");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "demo-exactis");
    vi.stubEnv("EXACTIS_PORTFOLIO_BUCKET", "demo-exactis-portfolios");

    const { getDb } = await import("./client");
    const db = getDb();

    expect(getDb()).toBe(db);
    expect(firestoreCalls).toStrictEqual([
      { databaseId: "(default)", projectId: "demo-exactis" },
      { databaseId: "scenarios", projectId: "demo-exactis" },
    ]);
    expect(storageCalls).toStrictEqual([{ projectId: "demo-exactis" }]);
    expect(bucketCalls).toStrictEqual(["demo-exactis-portfolios"]);
    expect(db.portfolioSaveOptions).toStrictEqual({
      contentType: "application/octet-stream",
      preconditionOpts: { ifGenerationMatch: 0 },
      resumable: false,
      validation: false,
    });
  });

  it("opens live GCP mode with crc32c validation and explicit database names when EXACTIS_USE_LIVE_GCP=1", async () => {
    vi.stubEnv("EXACTIS_USE_LIVE_GCP", "1");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "demo-live");
    vi.stubEnv("EXACTIS_PORTFOLIO_BUCKET", "demo-live-portfolios");
    vi.stubEnv("FIRESTORE_HOUSEHOLD_DATABASE", "(default)");
    vi.stubEnv("FIRESTORE_SCENARIOS_DATABASE", "scenarios");

    const { getDb } = await import("./client");
    const db = getDb();

    expect(firestoreCalls).toStrictEqual([
      { databaseId: "(default)", projectId: "demo-live" },
      { databaseId: "scenarios", projectId: "demo-live" },
    ]);
    expect(db.portfolioSaveOptions).toStrictEqual({
      contentType: "application/octet-stream",
      preconditionOpts: { ifGenerationMatch: 0 },
      resumable: false,
      validation: "crc32c",
    });
  });

  it("delegates Firestore and GCS operations through the thin SDK adapters and rejects foreign references", async () => {
    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080");
    vi.stubEnv("STORAGE_EMULATOR_HOST", "http://127.0.0.1:9199");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "demo-exactis");
    vi.stubEnv("EXACTIS_PORTFOLIO_BUCKET", "demo-exactis-portfolios");

    const { getDb } = await import("./client");
    const db = getDb();

    const docSnap = {
      data: (): Record<string, unknown> => ({ version: 1 }),
      exists: true,
      id: "0000000001",
    };
    const querySnap = { docs: [docSnap] };

    sdk.docGet.mockResolvedValue(docSnap);
    sdk.docDelete.mockResolvedValue(undefined);
    sdk.queryGet.mockResolvedValue(querySnap);
    sdk.getAll.mockResolvedValue([docSnap]);
    sdk.recursiveDelete.mockResolvedValue(undefined);
    sdk.txGet.mockResolvedValueOnce(docSnap).mockResolvedValueOnce(querySnap);
    sdk.fileSave.mockResolvedValue(undefined);
    sdk.fileDownload.mockResolvedValue([Buffer.from([1, 2, 3])]);

    const col = db.household.collection("household_versions");
    const docRef = col.doc("0000000001");
    const subCol = docRef.collection("versions");
    const query = subCol
      .where("rateSet", "==", "cma")
      .orderBy("version", "desc")
      .limit(1);

    expect(docRef.id).toBe("0000000001");
    expect(docRef.path).toBe("household_versions/0000000001");

    const gotDoc = await docRef.get();
    expect(gotDoc.id).toBe("0000000001");
    expect(gotDoc.isPresent).toBe(true);
    expect(gotDoc.data()).toStrictEqual({ version: 1 });
    await docRef.delete();

    const gotQuery = await query.get();
    expect(gotQuery.docs).toHaveLength(1);

    const all = await db.household.getAll(docRef);
    expect(all).toHaveLength(1);
    expect(sdk.getAll).toHaveBeenCalledOnce();

    await db.household.recursiveDelete(docRef);
    expect(sdk.recursiveDelete).toHaveBeenCalledOnce();

    const txResult = await db.household.runTransaction(async (tx) => {
      const readDoc = await tx.getDoc(docRef);
      const readQuery = await tx.getQuery(query);
      tx.create(docRef, { version: 1 });
      tx.update(docRef, { version: 2 });
      tx.delete(docRef);
      return { docCount: readQuery.docs.length, isPresent: readDoc.isPresent };
    });
    expect(txResult).toStrictEqual({ docCount: 1, isPresent: true });
    expect(sdk.txCreate).toHaveBeenCalledOnce();
    expect(sdk.txUpdate).toHaveBeenCalledOnce();
    expect(sdk.txDelete).toHaveBeenCalledOnce();

    const foreignDoc = db.scenarios.collection("branches").doc("s_1");
    const foreignQuery = db.scenarios.collection("branches").limit(1);
    await expect(db.household.getAll(foreignDoc)).rejects.toThrow(
      "Document reference does not belong to this database",
    );
    await expect(
      db.household.runTransaction(async (tx) => tx.getQuery(foreignQuery)),
    ).rejects.toThrow("Query does not belong to this database");

    const uploaded = db.portfolioBucket.file(
      "portfolio/0000000001-u.portfolio",
    );
    await uploaded.save(Buffer.from([1, 2, 3]), db.portfolioSaveOptions);
    expect(uploaded.generation()).toBe("42");
    expect(sdk.fileSave).toHaveBeenCalledOnce();

    const pinned = db.portfolioBucket.file("portfolio/0000000001-u.portfolio", {
      generation: "42",
    });
    const [downloaded] = await pinned.download();
    expect(downloaded).toStrictEqual(Buffer.from([1, 2, 3]));
    expect(sdk.bucketFile).toHaveBeenLastCalledWith(
      "portfolio/0000000001-u.portfolio",
      { generation: "42" },
    );
  });
});
