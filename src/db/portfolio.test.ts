// @vitest-environment node
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { inMemory } from "@/db/memory.fixture";
import { collections, pad10 } from "@/db/schema";
import { Stale } from "@/lib/answer";

import type { StoredPortfolio } from "./portfolio";

import {
  keepPortfolioAfter,
  readLatestPortfolio,
  readLatestPortfolioVersion,
} from "./portfolio";

const memory = inMemory();
const { close, db, empty, ready, seedPortfolio } = memory;

describe("portfolio file store", () => {
  beforeAll(ready);
  beforeEach(empty);
  afterAll(close);

  it("reads nothing before anything is kept, then preserves exact bytes across versions including subarray views", async () => {
    expect(await readLatestPortfolio(db)).toBeNull();
    expect(await readLatestPortfolioVersion(db)).toBeNull();

    const firstBytes = new Uint8Array([0x00, 0x50, 0x4b, 0x03, 0x04, 0xff]);
    const first = await keepPortfolioAfter(db, 0, {
      content: firstBytes,
      fileName: "northstar.portfolio",
    });
    expect(first).toStrictEqual({
      savedAt: expect.any(Date) as unknown,
      version: 1,
    });
    expect(await readLatestPortfolioVersion(db)).toBe(1);

    const readFirst: null | StoredPortfolio = await readLatestPortfolio(db);
    expect(readFirst).toStrictEqual({
      content: firstBytes,
      fileName: "northstar.portfolio",
      savedAt: first.savedAt,
      version: 1,
    });
    expect(Buffer.isBuffer(readFirst?.content)).toBe(false);

    // Slice into a larger ArrayBuffer to prove byteOffset and byteLength
    // are honoured rather than uploading the whole backing buffer.
    const backing = new Uint8Array([0xaa, 0xbb, 0x00, 0x7f, 0xff, 0xcc]);
    const subarray = new Uint8Array(backing.buffer, 2, 3);
    const second = await keepPortfolioAfter(db, 1, {
      content: subarray,
      fileName: "northstar-v2.portfolio",
    });
    expect(second).toStrictEqual({
      savedAt: expect.any(Date) as unknown,
      version: 2,
    });

    const readSecond = await readLatestPortfolio(db);
    expect(readSecond).toStrictEqual({
      content: new Uint8Array([0x00, 0x7f, 0xff]),
      fileName: "northstar-v2.portfolio",
      savedAt: second.savedAt,
      version: 2,
    });
    expect(Buffer.isBuffer(readSecond?.content)).toBe(false);
  });

  it("reads the latest portfolio version from Firestore metadata without touching GCS", async () => {
    await keepPortfolioAfter(db, 0, {
      content: new Uint8Array([0x01, 0x02]),
      fileName: "northstar.portfolio",
    });
    const fileSpy = vi.spyOn(db.portfolioBucket, "file");

    expect(await readLatestPortfolioVersion(db)).toBe(1);
    expect(fileSpy).not.toHaveBeenCalled();
  });

  it("refuses stale and forged future versions with Stale without overwriting prior versions or locking out future retries", async () => {
    await expect(
      keepPortfolioAfter(db, 3, {
        content: new Uint8Array([1, 2, 3]),
        fileName: "northstar.portfolio",
      }),
    ).rejects.toThrow(Stale);
    expect(await readLatestPortfolio(db)).toBeNull();

    const first = new Uint8Array([0x10, 0x20]);
    const second = new Uint8Array([0x30, 0x40]);
    await keepPortfolioAfter(db, 0, {
      content: first,
      fileName: "northstar.portfolio",
    });
    await keepPortfolioAfter(db, 1, {
      content: second,
      fileName: "northstar-v2.portfolio",
    });

    await expect(
      keepPortfolioAfter(db, 1, {
        content: new Uint8Array([0x99]),
        fileName: "stale.portfolio",
      }),
    ).rejects.toStrictEqual(
      new Stale(
        "The portfolio file changed while this was being saved, so nothing was",
      ),
    );
    await expect(
      keepPortfolioAfter(db, 99, {
        content: new Uint8Array([0x99]),
        fileName: "future.portfolio",
      }),
    ).rejects.toThrow(
      "The portfolio file changed while this was being saved, so nothing was",
    );

    // A crash after GCS upload leaves an orphan unique blob that never locks
    // out version 3 for the next valid upload.
    vi.spyOn(db.household, "runTransaction").mockRejectedValueOnce(
      Object.assign(new Error("14 UNAVAILABLE: transient tx failure"), {
        code: 14,
      }),
    );
    await expect(
      keepPortfolioAfter(db, 2, {
        content: new Uint8Array([0x50]),
        fileName: "crashed.portfolio",
      }),
    ).rejects.toThrow("Failed store operation: portfolio.keepAfter");

    const third = await keepPortfolioAfter(db, 2, {
      content: new Uint8Array([0x60]),
      fileName: "northstar-v3.portfolio",
    });
    expect(third.version).toBe(3);
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: new Uint8Array([0x60]),
      fileName: "northstar-v3.portfolio",
      version: 3,
    });
  });

  it("supports non-1-based migrated versions, rejects stale version 0, and enforces append-only WORM", async () => {
    seedPortfolio([
      {
        content: new Uint8Array([0x75]),
        fileName: "northstar-v750.portfolio",
        version: 750,
      },
    ]);
    expect(await readLatestPortfolioVersion(db)).toBe(750);

    await expect(
      keepPortfolioAfter(db, 0, {
        content: new Uint8Array([0x99]),
        fileName: "stale.portfolio",
      }),
    ).rejects.toThrow(Stale);

    const kept = await keepPortfolioAfter(db, 750, {
      content: new Uint8Array([0x76]),
      fileName: "northstar-v751.portfolio",
    });
    expect(kept.version).toBe(751);

    const ref = db.household
      .collection(collections.portfolioVersions)
      .doc(pad10(750));
    await expect(ref.delete()).rejects.toThrow("Permission denied");
    await expect(
      db.household.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.update(ref, { fileName: "other.portfolio" });
      }),
    ).rejects.toThrow("Permission denied");
  });

  it("throws if a GCS upload returns no object generation and scrubs GCS errors", async () => {
    vi.spyOn(db.portfolioBucket, "file").mockReturnValueOnce({
      download: async (): Promise<readonly [Buffer]> => {
        await Promise.resolve();
        return [Buffer.alloc(0)];
      },
      generation: (): undefined => undefined,
      save: async (): Promise<void> => {
        await Promise.resolve();
      },
    });

    await expect(
      keepPortfolioAfter(db, 0, {
        content: new Uint8Array([0x01]),
        fileName: "northstar.portfolio",
      }),
    ).rejects.toThrow("GCS upload did not return an object generation");

    vi.spyOn(db.portfolioBucket, "file").mockReturnValueOnce({
      download: async (): Promise<readonly [Buffer]> => {
        await Promise.resolve();
        return [Buffer.alloc(0)];
      },
      generation: (): undefined => undefined,
      save: async (): Promise<void> =>
        Promise.reject(
          Object.assign(
            new Error(
              "Upload to https://storage.googleapis.com/upload/b/bucket failed",
            ),
            { code: 500, response: { body: "binary payload" } },
          ),
        ),
    });

    await expect(
      keepPortfolioAfter(db, 0, {
        content: new Uint8Array([0x50, 0x4b]),
        fileName: "northstar.portfolio",
      }),
    ).rejects.toStrictEqual(
      new Error("Failed store operation: portfolio.upload", {
        cause: { code: 500, message: "Upload to [a URL] failed" },
      }),
    );
  });
});
