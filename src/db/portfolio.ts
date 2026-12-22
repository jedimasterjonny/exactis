import { randomUUID } from "node:crypto";

import type { Database } from "@/db/client";

import { queried } from "@/db/queried";
import {
  collections,
  monotonicTimestamp,
  pad10,
  portfolioObjectPath,
  portfolioVersionDoc,
  sha256Hex,
} from "@/db/schema";
import { Stale } from "@/lib/answer";

// A kept version of the household's binary .portfolio file: its exact
// bytes, the sanitized filename it was uploaded under, when it was
// saved, and its version counting up from one.
export interface StoredPortfolio {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly fileName: string;
  readonly savedAt: Date;
  readonly version: number;
}

// Keeps the uploaded `.portfolio` file as the version after `afterVersion`:
// uploads a subarray-safe copy to a unique crash-safe GCS path with
// `ifGenerationMatch: 0`, then commits `portfolio_versions/{pad10(v)}` in a
// single phantom-safe `(default)` Firestore transaction. Concurrent or stale
// uploads never overwrite an existing blob or lock out version numbers.
export async function keepPortfolioAfter(
  db: Database,
  afterVersion: number,
  file: {
    readonly content: Uint8Array<ArrayBuffer>;
    readonly fileName: string;
  },
): Promise<{ readonly savedAt: Date; readonly version: number }> {
  const nextVersion = afterVersion + 1;
  const objectPath = portfolioObjectPath(nextVersion, randomUUID());
  const payload = Buffer.from(
    file.content.buffer,
    file.content.byteOffset,
    file.content.byteLength,
  );
  const sha256 = sha256Hex(payload);
  const gcsFile = db.portfolioBucket.file(objectPath);
  await queried(
    "portfolio.upload",
    gcsFile.save(payload, db.portfolioSaveOptions),
  );
  const rawGeneration = gcsFile.generation();
  if (rawGeneration === undefined) {
    throw new Error("GCS upload did not return an object generation");
  }
  const generation = String(rawGeneration);

  const kept = await queried(
    "portfolio.keepAfter",
    db.household.runTransaction(async (tx) => {
      const col = db.household.collection(collections.portfolioVersions);
      const nextRef = col.doc(pad10(nextVersion));
      const latestSnap = await tx.getQuery(
        col.orderBy("version", "desc").limit(1),
      );
      const nextSnap = await tx.getDoc(nextRef);
      const [latestDoc] = latestSnap.docs;
      const prev =
        latestDoc === undefined
          ? null
          : portfolioVersionDoc.parse(latestDoc.data());
      if (nextSnap.isPresent || (prev?.version ?? 0) !== afterVersion) {
        return null;
      }
      const savedAt = monotonicTimestamp(new Date(), prev?.savedAt);
      tx.create(nextRef, {
        byteLength: payload.byteLength,
        fileName: file.fileName,
        generation,
        objectPath,
        savedAt,
        sha256,
        version: nextVersion,
      });
      return { savedAt: savedAt.toDate(), version: nextVersion };
    }),
  );
  if (kept === null) {
    throw new Stale(
      "The portfolio file changed while this was being saved, so nothing was",
    );
  }
  return kept;
}

// The latest version of the household's `.portfolio` file downloaded from
// GCS at its recorded generation and copied into a standalone Uint8Array,
// or null before one is uploaded.
export async function readLatestPortfolio(
  db: Database,
): Promise<null | StoredPortfolio> {
  const snap = await queried(
    "portfolio.readLatest",
    db.household
      .collection(collections.portfolioVersions)
      .orderBy("version", "desc")
      .limit(1)
      .get(),
  );
  const [doc] = snap.docs;
  if (doc === undefined) {
    return null;
  }
  const meta = portfolioVersionDoc.parse(doc.data());
  const [raw] = await queried(
    "portfolio.download",
    db.portfolioBucket
      .file(meta.objectPath, { generation: meta.generation })
      .download(),
  );
  return {
    content: new Uint8Array(raw),
    fileName: meta.fileName,
    savedAt: meta.savedAt.toDate(),
    version: meta.version,
  };
}

// The version number of the latest `.portfolio` file from Firestore
// metadata alone, without downloading the GCS blob, or null before one is
// uploaded.
export async function readLatestPortfolioVersion(
  db: Database,
): Promise<null | number> {
  const snap = await queried(
    "portfolio.readLatestVersion",
    db.household
      .collection(collections.portfolioVersions)
      .orderBy("version", "desc")
      .limit(1)
      .get(),
  );
  const [doc] = snap.docs;
  return doc === undefined
    ? null
    : portfolioVersionDoc.parse(doc.data()).version;
}
