import type {
  CollectionReference,
  DocumentReference,
  DocumentSnapshot,
  Query,
  QuerySnapshot,
} from "@google-cloud/firestore";
import type { Bucket, SaveOptions } from "@google-cloud/storage";

import { Firestore } from "@google-cloud/firestore";
import { Storage } from "@google-cloud/storage";

import { readEnv } from "@/lib/env";

// The 2-database Firestore + GCS store used by the app and tests:
// `household` targets the append-only `(default)` database, `scenarios`
// targets the mutable `scenarios` database, and `portfolioBucket` holds the
// immutable binary `.portfolio` blobs.
export interface Database {
  readonly household: FirestoreDb;
  readonly portfolioBucket: PortfolioBucket;
  readonly portfolioSaveOptions: PortfolioSaveOptions;
  readonly scenarios: FirestoreDb;
}

export interface FirestoreCollection extends FirestoreQuery {
  readonly doc: (id: string) => FirestoreDocRef;
}

export interface FirestoreDb {
  readonly collection: (path: string) => FirestoreCollection;
  readonly getAll: (
    ...refs: readonly FirestoreDocRef[]
  ) => Promise<readonly FirestoreDocSnap[]>;
  readonly recursiveDelete: (ref: FirestoreDocRef) => Promise<void>;
  readonly runTransaction: <TResult>(
    fn: (tx: FirestoreTx) => Promise<TResult>,
  ) => Promise<TResult>;
}

export interface FirestoreDocRef {
  readonly collection: (path: string) => FirestoreCollection;
  readonly delete: () => Promise<void>;
  readonly get: () => Promise<FirestoreDocSnap>;
  readonly id: string;
  readonly path: string;
}

export interface FirestoreDocSnap {
  readonly data: () => Record<string, unknown> | undefined;
  readonly id: string;
  readonly isPresent: boolean;
}

export interface FirestoreQuery {
  readonly get: () => Promise<FirestoreQuerySnap>;
  readonly limit: (count: number) => FirestoreQuery;
  readonly orderBy: (
    field: string,
    direction: "asc" | "desc",
  ) => FirestoreQuery;
  readonly where: (
    field: string,
    op: "<=" | "==",
    value: unknown,
  ) => FirestoreQuery;
}

export interface FirestoreQuerySnap {
  readonly docs: readonly FirestoreDocSnap[];
}

export interface FirestoreTx {
  readonly create: (
    ref: FirestoreDocRef,
    data: Record<string, unknown>,
  ) => void;
  readonly delete: (ref: FirestoreDocRef) => void;
  readonly getDoc: (ref: FirestoreDocRef) => Promise<FirestoreDocSnap>;
  readonly getQuery: (query: FirestoreQuery) => Promise<FirestoreQuerySnap>;
  readonly update: (
    ref: FirestoreDocRef,
    data: Record<string, unknown>,
  ) => void;
}

export interface PortfolioBucket {
  readonly file: (
    objectPath: string,
    options?: { readonly generation?: string },
  ) => PortfolioFile;
}

export interface PortfolioFile {
  readonly download: () => Promise<readonly [Buffer]>;
  readonly generation: () => number | string | undefined;
  readonly save: (data: Buffer, options: PortfolioSaveOptions) => Promise<void>;
}

export type PortfolioSaveOptions = Pick<
  SaveOptions,
  "contentType" | "preconditionOpts" | "resumable" | "validation"
>;

let db: Database | undefined;

// Opens the 2-DB Firestore + GCS store lazily on first use and caches it
// across requests. Fails closed unless `EXACTIS_USE_LIVE_GCP=1` is set
// (Cloud Run only) or both local emulator host variables are configured, so
// local developer ADC credentials can never silently reach production data.
export function getDb(): Database {
  if (db !== undefined) {
    return db;
  }
  const isLiveGcp = process.env["EXACTIS_USE_LIVE_GCP"] === "1";
  const hasFirestoreEmulator = isSet("FIRESTORE_EMULATOR_HOST");
  const hasStorageEmulator = isSet("STORAGE_EMULATOR_HOST");
  if (!isLiveGcp && (!hasFirestoreEmulator || !hasStorageEmulator)) {
    throw new Error(
      "Refusing to connect to live GCP without EXACTIS_USE_LIVE_GCP=1; set FIRESTORE_EMULATOR_HOST and STORAGE_EMULATOR_HOST for local emulators",
    );
  }
  const projectId = readEnv("GOOGLE_CLOUD_PROJECT");
  const bucketName = readEnv("EXACTIS_PORTFOLIO_BUCKET");
  const householdDatabase = envOrDefault(
    "FIRESTORE_HOUSEHOLD_DATABASE",
    "(default)",
  );
  const scenariosDatabase = envOrDefault(
    "FIRESTORE_SCENARIOS_DATABASE",
    "scenarios",
  );
  const household = new Firestore({ databaseId: householdDatabase, projectId });
  const scenarios = new Firestore({ databaseId: scenariosDatabase, projectId });
  const bucket = new Storage({ projectId }).bucket(bucketName);
  db = {
    household: adaptFirestore(household),
    portfolioBucket: adaptBucket(bucket),
    portfolioSaveOptions: hasStorageEmulator
      ? {
          contentType: "application/octet-stream",
          preconditionOpts: { ifGenerationMatch: 0 },
          resumable: false,
          validation: false,
        }
      : {
          contentType: "application/octet-stream",
          preconditionOpts: { ifGenerationMatch: 0 },
          resumable: false,
          validation: "crc32c",
        },
    scenarios: adaptFirestore(scenarios),
  };
  return db;
}

function adaptBucket(bucket: Bucket): PortfolioBucket {
  return {
    file(
      objectPath: string,
      options?: { readonly generation?: string },
    ): PortfolioFile {
      const raw =
        options?.generation === undefined
          ? bucket.file(objectPath)
          : bucket.file(objectPath, { generation: options.generation });
      return {
        download: async (): Promise<readonly [Buffer]> => raw.download(),
        generation: (): number | string | undefined => raw.metadata.generation,
        save: async (
          data: Buffer,
          saveOptions: PortfolioSaveOptions,
        ): Promise<void> => {
          await raw.save(data, saveOptions);
        },
      };
    },
  };
}

function adaptFirestore(firestore: Firestore): FirestoreDb {
  const rawDocs = new WeakMap<FirestoreDocRef, DocumentReference>();
  const rawQueries = new WeakMap<FirestoreQuery, Query>();

  const unwrapDoc = (ref: FirestoreDocRef): DocumentReference => {
    const raw = rawDocs.get(ref);
    if (raw === undefined) {
      throw new Error("Document reference does not belong to this database");
    }
    return raw;
  };

  const unwrapQuery = (query: FirestoreQuery): Query => {
    const raw = rawQueries.get(query);
    if (raw === undefined) {
      throw new Error("Query does not belong to this database");
    }
    return raw;
  };

  const wrapDocSnap = (snap: DocumentSnapshot): FirestoreDocSnap => ({
    data: (): Record<string, unknown> | undefined => snap.data(),
    id: snap.id,
    isPresent: snap.exists,
  });

  const wrapQuerySnap = (snap: QuerySnapshot): FirestoreQuerySnap => ({
    docs: snap.docs.map(wrapDocSnap),
  });

  const wrapQuery = (raw: Query): FirestoreQuery => {
    const wrapped: FirestoreQuery = {
      get: async (): Promise<FirestoreQuerySnap> =>
        wrapQuerySnap(await raw.get()),
      limit: (count: number): FirestoreQuery => wrapQuery(raw.limit(count)),
      orderBy: (field: string, direction: "asc" | "desc"): FirestoreQuery =>
        wrapQuery(raw.orderBy(field, direction)),
      where: (field: string, op: "<=" | "==", value: unknown): FirestoreQuery =>
        wrapQuery(raw.where(field, op, value)),
    };
    rawQueries.set(wrapped, raw);
    return wrapped;
  };

  function wrapDoc(raw: DocumentReference): FirestoreDocRef {
    const wrapped: FirestoreDocRef = {
      collection: (path: string): FirestoreCollection =>
        wrapCollection(raw.collection(path)),
      delete: async (): Promise<void> => {
        await raw.delete();
      },
      get: async (): Promise<FirestoreDocSnap> => wrapDocSnap(await raw.get()),
      id: raw.id,
      path: raw.path,
    };
    rawDocs.set(wrapped, raw);
    return wrapped;
  }

  function wrapCollection(raw: CollectionReference): FirestoreCollection {
    const base = wrapQuery(raw);
    const wrapped: FirestoreCollection = {
      ...base,
      doc: (id: string): FirestoreDocRef => wrapDoc(raw.doc(id)),
    };
    rawQueries.set(wrapped, raw);
    return wrapped;
  }

  return {
    collection: (path: string): FirestoreCollection =>
      wrapCollection(firestore.collection(path)),
    getAll: async (
      ...refs: readonly FirestoreDocRef[]
    ): Promise<readonly FirestoreDocSnap[]> => {
      const snaps = await firestore.getAll(...refs.map(unwrapDoc));
      return snaps.map(wrapDocSnap);
    },
    recursiveDelete: async (ref: FirestoreDocRef): Promise<void> => {
      await firestore.recursiveDelete(unwrapDoc(ref));
    },
    runTransaction: async <TResult>(
      fn: (tx: FirestoreTx) => Promise<TResult>,
    ): Promise<TResult> =>
      firestore.runTransaction(async (rawTx) =>
        fn({
          create: (
            ref: FirestoreDocRef,
            data: Record<string, unknown>,
          ): void => {
            rawTx.create(unwrapDoc(ref), data);
          },
          delete: (ref: FirestoreDocRef): void => {
            rawTx.delete(unwrapDoc(ref));
          },
          getDoc: async (ref: FirestoreDocRef): Promise<FirestoreDocSnap> =>
            wrapDocSnap(await rawTx.get(unwrapDoc(ref))),
          getQuery: async (
            query: FirestoreQuery,
          ): Promise<FirestoreQuerySnap> =>
            wrapQuerySnap(await rawTx.get(unwrapQuery(query))),
          update: (
            ref: FirestoreDocRef,
            data: Record<string, unknown>,
          ): void => {
            rawTx.update(unwrapDoc(ref), data);
          },
        }),
      ),
  };
}

function envOrDefault(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}
