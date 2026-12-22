import { Timestamp } from "@google-cloud/firestore";
import { randomUUID } from "node:crypto";

import type {
  Database,
  FirestoreCollection,
  FirestoreDb,
  FirestoreDocRef,
  FirestoreDocSnap,
  FirestoreQuery,
  FirestoreQuerySnap,
  FirestoreTx,
  PortfolioBucket,
  PortfolioFile,
  PortfolioSaveOptions,
} from "@/db/client";
import type { DecisionKind } from "@/db/schema";

import {
  branchId,
  collections,
  compressHousehold,
  householdMetadata,
  householdVersionDoc,
  nextCloseStarts,
  pad10,
  portfolioObjectPath,
  scenarioBranchDoc,
  sha256Hex,
} from "@/db/schema";

// A strict in-memory 2-DB Firestore + GCS store for tests. Enforces real
// Firestore and GCS invariants (valid document IDs, no nested arrays or
// `undefined`, 1 MiB document size ceiling, reads-before-writes in
// transactions, inequality-first `orderBy`, append-only `(default)` WORM
// IAM, and GCS `ifGenerationMatch: 0`) without booting Java or emulators.
export interface Memory {
  readonly clearPortfolios: () => void;
  readonly close: () => Promise<void>;
  readonly db: Database;
  readonly empty: () => Promise<void>;
  readonly ready: () => Promise<void>;
  readonly seedHousehold: (rows: readonly SeedHouseholdRow[]) => void;
  readonly seedPortfolio: (rows: readonly SeedPortfolioRow[]) => void;
}

export interface SeedHouseholdRow {
  readonly decision?: DecisionKind | null;
  readonly household: unknown;
  readonly reason?: null | string;
  readonly savedAt?: Date;
  readonly scenario: string;
  readonly version: number;
}

interface Filter {
  readonly field: string;
  readonly op: "<=" | "==";
  readonly value: unknown;
}

interface Order {
  readonly direction: "asc" | "desc";
  readonly field: string;
}

interface SeedPortfolioRow {
  readonly content: Uint8Array;
  readonly fileName: string;
  readonly savedAt?: Date;
  readonly version: number;
}

interface StoredObject {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly generation: string;
}

const maxDocBytes = 1_048_576;
const maxDocIdBytes = 1500;

export function inMemory(): Memory {
  const householdDocs = new Map<string, Record<string, unknown>>();
  const scenarioDocs = new Map<string, Record<string, unknown>>();
  const objects = new Map<string, StoredObject>();
  let nextGeneration = 1;

  const household = createMemoryFirestore(householdDocs, {
    isAppendOnly: true,
  });
  const scenarios = createMemoryFirestore(scenarioDocs, {
    isAppendOnly: false,
  });
  const portfolioBucket: PortfolioBucket = {
    file(
      objectPath: string,
      options?: { readonly generation?: string },
    ): PortfolioFile {
      let savedGeneration = options?.generation;
      return {
        download: async (): Promise<readonly [Buffer]> => {
          await Promise.resolve();
          const stored = objects.get(objectPath);
          if (
            stored === undefined ||
            (savedGeneration !== undefined &&
              stored.generation !== savedGeneration)
          ) {
            throw storeError(404, `No such object: ${objectPath}`);
          }
          return [Buffer.from(stored.bytes)];
        },
        generation: (): number | string | undefined => savedGeneration,
        save: async (
          data: Buffer,
          saveOptions: PortfolioSaveOptions,
        ): Promise<void> => {
          await Promise.resolve();
          if (
            saveOptions.preconditionOpts?.ifGenerationMatch === 0 &&
            objects.has(objectPath)
          ) {
            throw storeError(412, `Precondition failed: ${objectPath}`);
          }
          const generation = String(nextGeneration++);
          objects.set(objectPath, { bytes: new Uint8Array(data), generation });
          savedGeneration = generation;
        },
      };
    },
  };
  const db: Database = {
    household,
    portfolioBucket,
    portfolioSaveOptions: {
      contentType: "application/octet-stream",
      preconditionOpts: { ifGenerationMatch: 0 },
      resumable: false,
      validation: false,
    },
    scenarios,
  };

  return {
    clearPortfolios: (): void => {
      for (const path of [...householdDocs.keys()]) {
        if (path.startsWith(`${collections.portfolioVersions}/`)) {
          householdDocs.delete(path);
        }
      }
      objects.clear();
    },
    close: async (): Promise<void> => {
      await Promise.resolve();
    },
    db,
    empty: async (): Promise<void> => {
      await Promise.resolve();
      householdDocs.clear();
      scenarioDocs.clear();
      objects.clear();
      nextGeneration = 1;
    },
    ready: async (): Promise<void> => {
      await Promise.resolve();
    },
    seedHousehold: (rows: readonly SeedHouseholdRow[]): void => {
      for (const row of rows) {
        seedHouseholdRow(householdDocs, scenarioDocs, row);
      }
    },
    seedPortfolio: (rows: readonly SeedPortfolioRow[]): void => {
      for (const row of rows) {
        const bytes = new Uint8Array(row.content);
        const objectPath = portfolioObjectPath(row.version, randomUUID());
        const generation = String(nextGeneration++);
        objects.set(objectPath, { bytes, generation });
        const docPath = `${collections.portfolioVersions}/${pad10(row.version)}`;
        const doc: Record<string, unknown> = {
          byteLength: bytes.byteLength,
          fileName: row.fileName,
          generation,
          objectPath,
          savedAt: Timestamp.fromDate(row.savedAt ?? new Date()),
          sha256: sha256Hex(bytes),
          version: row.version,
        };
        assertValidDocument(doc);
        householdDocs.set(docPath, cloneDoc(doc));
      }
    },
  };
}

function assertValidDocId(id: string): void {
  if (
    id === "" ||
    id === "." ||
    id === ".." ||
    id.includes("/") ||
    /^__.*__$/u.test(id) ||
    Buffer.byteLength(id, "utf8") > maxDocIdBytes
  ) {
    throw storeError(3, `Invalid Firestore document ID: ${id}`);
  }
}

function assertValidDocument(data: Record<string, unknown>): void {
  const bytes = measureValue(data, false);
  if (bytes > maxDocBytes) {
    throw storeError(3, "Document exceeds Firestore 1 MiB limit");
  }
}

function cloneDoc(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, cloneValue(value)]),
  );
}

function cloneValue(value: unknown): unknown {
  if (value instanceof Timestamp) {
    return new Timestamp(value.seconds, value.nanoseconds);
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, cloneValue(v)]),
    );
  }
  return value;
}

function compareValues(left: unknown, right: unknown): number {
  if (left instanceof Timestamp && right instanceof Timestamp) {
    return left.seconds === right.seconds
      ? left.nanoseconds - right.nanoseconds
      : left.seconds - right.seconds;
  }
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  if (typeof left === "string" && typeof right === "string") {
    if (left < right) {
      return -1;
    }
    return left > right ? 1 : 0;
  }
  return left === right ? 0 : -1;
}

function createMemoryFirestore(
  docs: Map<string, Record<string, unknown>>,
  { isAppendOnly }: { readonly isAppendOnly: boolean },
): FirestoreDb {
  let txQueue: Promise<undefined> = Promise.resolve(undefined);

  const makeSnap = (
    path: string,
    source: ReadonlyMap<string, Record<string, unknown>>,
  ): FirestoreDocSnap => {
    const id = path.slice(path.lastIndexOf("/") + 1);
    const found = source.get(path);
    return {
      data: (): Record<string, unknown> | undefined =>
        found === undefined ? undefined : cloneDoc(found),
      id,
      isPresent: found !== undefined,
    };
  };

  const runQuery = (
    collectionPath: string,
    spec: {
      readonly filters: readonly Filter[];
      readonly limitCount?: number;
      readonly orders: readonly Order[];
    },
    source: ReadonlyMap<string, Record<string, unknown>>,
  ): FirestoreQuerySnap => {
    const inequality = spec.filters.find((filter) => filter.op === "<=");
    const [firstOrder] = spec.orders;
    if (
      inequality !== undefined &&
      firstOrder !== undefined &&
      firstOrder.field !== inequality.field
    ) {
      throw storeError(
        3,
        `Inequality filter on ${inequality.field} must match first orderBy ${firstOrder.field}`,
      );
    }
    const prefix = `${collectionPath}/`;
    const matched = [...source.entries()]
      .filter(([path]) => {
        if (!path.startsWith(prefix)) {
          return false;
        }
        return !path.slice(prefix.length).includes("/");
      })
      .filter(([, data]) =>
        spec.filters.every((filter) =>
          matchesFilter(data[filter.field], filter),
        ),
      )
      .toSorted(([, left], [, right]) => {
        for (const order of spec.orders) {
          const diff = compareValues(left[order.field], right[order.field]);
          if (diff !== 0) {
            return order.direction === "asc" ? diff : -diff;
          }
        }
        return 0;
      });
    const sliced =
      spec.limitCount === undefined
        ? matched
        : matched.slice(0, spec.limitCount);
    return { docs: sliced.map(([path]) => makeSnap(path, source)) };
  };

  const querySpecs = new WeakMap<
    FirestoreQuery,
    {
      readonly collectionPath: string;
      readonly filters: readonly Filter[];
      readonly limitCount?: number;
      readonly orders: readonly Order[];
    }
  >();

  const makeQuery = (
    collectionPath: string,
    spec: {
      readonly filters: readonly Filter[];
      readonly limitCount?: number;
      readonly orders: readonly Order[];
    },
  ): FirestoreQuery => {
    const query: FirestoreQuery = {
      get: async (): Promise<FirestoreQuerySnap> => {
        await Promise.resolve();
        return runQuery(collectionPath, spec, docs);
      },
      limit: (count: number): FirestoreQuery =>
        makeQuery(collectionPath, { ...spec, limitCount: count }),
      orderBy: (field: string, direction: "asc" | "desc"): FirestoreQuery =>
        makeQuery(collectionPath, {
          ...spec,
          orders: [...spec.orders, { direction, field }],
        }),
      where: (field: string, op: "<=" | "==", value: unknown): FirestoreQuery =>
        makeQuery(collectionPath, {
          ...spec,
          filters: [...spec.filters, { field, op, value }],
        }),
    };
    querySpecs.set(query, { collectionPath, ...spec });
    return query;
  };

  function makeDoc(collectionPath: string, id: string): FirestoreDocRef {
    assertValidDocId(id);
    const path = `${collectionPath}/${id}`;
    return {
      collection: (sub: string): FirestoreCollection =>
        makeCollection(`${path}/${sub}`),
      delete: async (): Promise<void> => {
        await Promise.resolve();
        if (isAppendOnly) {
          throw storeError(7, "Permission denied: append-only database");
        }
        docs.delete(path);
      },
      get: async (): Promise<FirestoreDocSnap> => {
        await Promise.resolve();
        return makeSnap(path, docs);
      },
      id,
      path,
    };
  }

  function makeCollection(collectionPath: string): FirestoreCollection {
    const base = makeQuery(collectionPath, { filters: [], orders: [] });
    const collection: FirestoreCollection = {
      ...base,
      doc: (id: string): FirestoreDocRef => makeDoc(collectionPath, id),
    };
    querySpecs.set(collection, { collectionPath, filters: [], orders: [] });
    return collection;
  }

  return {
    collection: makeCollection,
    getAll: async (
      ...refs: readonly FirestoreDocRef[]
    ): Promise<readonly FirestoreDocSnap[]> => {
      await Promise.resolve();
      return refs.map((ref) => makeSnap(ref.path, docs));
    },
    recursiveDelete: async (ref: FirestoreDocRef): Promise<void> => {
      await Promise.resolve();
      if (isAppendOnly) {
        throw storeError(7, "Permission denied: append-only database");
      }
      const prefix = `${ref.path}/`;
      for (const path of [...docs.keys()]) {
        if (path === ref.path || path.startsWith(prefix)) {
          docs.delete(path);
        }
      }
    },
    runTransaction: async <TResult>(
      fn: (tx: FirestoreTx) => Promise<TResult>,
    ): Promise<TResult> => {
      const prior = txQueue;
      const { promise, resolve } = Promise.withResolvers<undefined>();
      txQueue = promise;
      await prior;
      try {
        let hasWritten = false;
        const staged = new Map(docs);
        const assertCanRead = (): void => {
          if (hasWritten) {
            throw storeError(
              3,
              "Firestore transactions require all reads to be executed before all writes",
            );
          }
        };
        const tx: FirestoreTx = {
          create: (
            ref: FirestoreDocRef,
            data: Record<string, unknown>,
          ): void => {
            hasWritten = true;
            assertValidDocument(data);
            if (staged.has(ref.path)) {
              throw storeError(6, `Document already exists: ${ref.path}`);
            }
            staged.set(ref.path, cloneDoc(data));
          },
          delete: (ref: FirestoreDocRef): void => {
            hasWritten = true;
            if (isAppendOnly) {
              throw storeError(7, "Permission denied: append-only database");
            }
            staged.delete(ref.path);
          },
          getDoc: async (ref: FirestoreDocRef): Promise<FirestoreDocSnap> => {
            await Promise.resolve();
            assertCanRead();
            return makeSnap(ref.path, staged);
          },
          getQuery: async (
            query: FirestoreQuery,
          ): Promise<FirestoreQuerySnap> => {
            await Promise.resolve();
            assertCanRead();
            const spec = querySpecs.get(query);
            if (spec === undefined) {
              throw storeError(3, "Unknown query");
            }
            return runQuery(spec.collectionPath, spec, staged);
          },
          update: (
            ref: FirestoreDocRef,
            data: Record<string, unknown>,
          ): void => {
            hasWritten = true;
            if (isAppendOnly) {
              throw storeError(7, "Permission denied: append-only database");
            }
            assertValidDocument(data);
            const current = staged.get(ref.path);
            if (current === undefined) {
              throw storeError(5, `No document to update: ${ref.path}`);
            }
            staged.set(ref.path, { ...current, ...cloneDoc(data) });
          },
        };
        const result = await fn(tx);
        docs.clear();
        for (const [path, value] of staged) {
          docs.set(path, value);
        }
        return result;
      } finally {
        resolve(undefined);
      }
    },
  };
}

function matchesFilter(actual: unknown, filter: Filter): boolean {
  if (filter.op === "==") {
    return compareValues(actual, filter.value) === 0;
  }
  return compareValues(actual, filter.value) <= 0;
}

function measureValue(value: unknown, isInArray: boolean): number {
  if (value === undefined) {
    throw storeError(3, "Firestore does not accept undefined property values");
  }
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return 8;
  }
  if (typeof value === "string") {
    return Buffer.byteLength(value, "utf8") + 1;
  }
  if (value instanceof Timestamp) {
    return 8;
  }
  if (value instanceof Uint8Array) {
    return value.byteLength;
  }
  if (Array.isArray(value)) {
    if (isInArray) {
      throw storeError(3, "Firestore does not support nested arrays");
    }
    return value.reduce<number>(
      (sum, item) => sum + measureValue(item, true),
      0,
    );
  }
  if (typeof value === "object") {
    return Object.entries(value).reduce<number>(
      (sum, [key, entry]) =>
        sum + Buffer.byteLength(key, "utf8") + 1 + measureValue(entry, false),
      0,
    );
  }
  throw storeError(3, `Unsupported Firestore value type: ${typeof value}`);
}

function seedHouseholdRow(
  householdDocs: Map<string, Record<string, unknown>>,
  scenarioDocs: Map<string, Record<string, unknown>>,
  row: SeedHouseholdRow,
): void {
  const householdGz = compressHousehold(row.household);
  const { closedMonth, nextId, rateSet } = householdMetadata(row.household);
  const savedAt = Timestamp.fromDate(row.savedAt ?? new Date());
  if (row.scenario === "") {
    const prevPath =
      row.version > 1
        ? `${collections.householdVersions}/${pad10(row.version - 1)}`
        : undefined;
    const prevRaw =
      prevPath === undefined ? undefined : householdDocs.get(prevPath);
    const prev =
      prevRaw === undefined ? null : householdVersionDoc.parse(prevRaw);
    const closeStarts = nextCloseStarts(prev?.closeStarts ?? {}, {
      closedMonth,
      previousClosed: prev?.closedMonth ?? null,
      version: row.version,
    });
    const doc: Record<string, unknown> = {
      closedMonth,
      closeStarts,
      householdGz,
      nextId,
      rateSet,
      savedAt,
      version: row.version,
    };
    assertValidDocument(doc);
    householdDocs.set(
      `${collections.householdVersions}/${pad10(row.version)}`,
      cloneDoc(doc),
    );
    return;
  }
  const branchPath = `${collections.branches}/${branchId(row.scenario)}`;
  const existingBranchRaw = scenarioDocs.get(branchPath);
  const existingBranch =
    existingBranchRaw === undefined
      ? null
      : scenarioBranchDoc.parse(existingBranchRaw);
  const streamId = existingBranch?.streamId ?? randomUUID();
  const decision = row.decision ?? null;
  const reason = row.reason ?? null;
  const closeStarts = nextCloseStarts(existingBranch?.closeStarts ?? {}, {
    closedMonth,
    previousClosed: existingBranch?.latestClosedMonth ?? null,
    version: row.version,
  });
  const branchDoc: Record<string, unknown> = {
    closeStarts,
    latestClosedMonth: closedMonth,
    latestDecision: decision,
    latestNext: nextId,
    latestSavedAt: savedAt,
    latestVersion: row.version,
    name: row.scenario,
    streamId,
  };
  const versionDoc: Record<string, unknown> = {
    closedMonth,
    decision,
    householdGz,
    rateSet,
    reason,
    savedAt,
    scenario: row.scenario,
    version: row.version,
  };
  assertValidDocument(branchDoc);
  assertValidDocument(versionDoc);
  scenarioDocs.set(branchPath, cloneDoc(branchDoc));
  scenarioDocs.set(
    `${collections.streams}/${streamId}/${collections.versions}/${pad10(row.version)}`,
    cloneDoc(versionDoc),
  );
}

function storeError(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}
