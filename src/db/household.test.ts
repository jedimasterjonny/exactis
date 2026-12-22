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

import { bnyCma } from "@/data/cma.fixture";
import { blank, kept as reference } from "@/data/household.fixture";
import { sam } from "@/data/owners.fixture";
import { currentShape, stamped } from "@/data/shapes";
import { inMemory } from "@/db/memory.fixture";
import { branchId, collections, pad10, scenarioBranchDoc } from "@/db/schema";

import {
  decideScenario,
  dropScenario,
  keepAfter,
  listScenarios,
  readAsOf,
  readClosed,
  readCloses,
  readFirst,
  readHighestNext,
  readLatest,
} from "./household";

const memory = inMemory();
const { close, db, empty, ready, seedHousehold, seedPortfolio } = memory;

// The names of the scenarios kept, in order.
async function namesIn(): Promise<readonly string[]> {
  return (await listScenarios(db)).map(({ name }) => name);
}

// The household before anything is saved with a second owner added.
const named = { ...blank, next: 3, owners: [...blank.owners, sam] };

// The reference household on the CMA's rates, and a month on, with fees
// of a quarter of a point.
const derived = { ...reference, rateSet: "cma" } as const;
const later = {
  ...derived,
  deductions: { ...reference.deductions, fees: 0.0025 },
};

describe("household store", () => {
  beforeAll(ready);
  beforeEach(empty);
  afterAll(close);

  it("reads nothing before anything is kept, then the latest version kept", async () => {
    expect(await readLatest(db, "")).toBeNull();

    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "", version: 1 }, named);

    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });
  });

  it("stamps every version it keeps and round-trips nested BNY correlation arrays via gzip", async () => {
    const withBny = { ...reference, bny: { latest: bnyCma, previous: null } };
    await keepAfter(db, { scenario: "", version: 0 }, withBny);

    expect(await readLatest(db, "")).toStrictEqual({
      household: { ...withBny, shape: currentShape },
      version: 1,
    });
  });

  it("refuses a save after the version another save has kept, or a forged future version, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "", version: 1 }, named);

    await expect(
      keepAfter(db, { scenario: "", version: 1 }, blank),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    await expect(
      keepAfter(db, { scenario: "", version: 5 }, blank),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });
  });

  it("atomically gates keepAfter on portfolioVersion when provided", async () => {
    await keepAfter(
      db,
      { portfolioVersion: 0, scenario: "", version: 0 },
      blank,
    );
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });

    seedPortfolio([
      {
        content: new Uint8Array([1, 2, 3]),
        fileName: "northstar.portfolio",
        version: 1,
      },
    ]);

    await expect(
      keepAfter(db, { portfolioVersion: 0, scenario: "", version: 1 }, named),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    await expect(
      keepAfter(db, { portfolioVersion: 5, scenario: "", version: 1 }, named),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });

    await keepAfter(
      db,
      { portfolioVersion: 1, scenario: "", version: 1 },
      named,
    );
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });

    const stored = await db.household
      .collection(collections.householdVersions)
      .doc(pad10(2))
      .get();
    expect(stored.isPresent).toBe(true);
  });

  // The household kept twice, then a scenario branched from it and
  // saved twice in turn, then the household saved again.
  it("counts a scenario's versions from one on their own, reads its first back, and leaves the household's as they were", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "", version: 1 }, named);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, named);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, reference);

    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped(reference),
      version: 2,
    });
    expect(await readFirst(db, "Retire early")).toStrictEqual({
      household: stamped(named),
      version: 1,
    });
    expect(await readFirst(db, "Never kept")).toBeNull();

    await keepAfter(db, { scenario: "", version: 2 }, blank);

    expect(await readLatest(db, "")).toMatchObject({ version: 3 });
    expect(await readLatest(db, "Retire early")).toMatchObject({ version: 2 });
    expect(await readLatest(db, "Never kept")).toBeNull();
  });

  it("handles scenario names with slashes, dots, and double underscores safely", async () => {
    for (const name of ["50/50 split", ".", "..", "__reserved__"]) {
      await keepAfter(db, { scenario: name, version: 0 }, blank);
      await keepAfter(db, { scenario: name, version: 1 }, named);
      expect(await readLatest(db, name)).toStrictEqual({
        household: stamped(named),
        version: 2,
      });
    }
    expect(await namesIn()).toStrictEqual([
      ".",
      "..",
      "50/50 split",
      "__reserved__",
    ]);
  });

  // The household and a scenario each at their first version: a save
  // after it lands on either, and a second save after it is refused on
  // the branch it was made to, as is a second scenario by one name or a
  // save to a dropped scenario.
  it("refuses a save after the version another save has kept on the same branch alone", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);

    await expect(
      keepAfter(db, { scenario: "Retire early", version: 0 }, named),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    await expect(
      keepAfter(db, { scenario: "Missing", version: 1 }, named),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    await keepAfter(db, { scenario: "Retire early", version: 1 }, named);
    await expect(
      keepAfter(db, { scenario: "Retire early", version: 1 }, blank),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );
    await keepAfter(db, { scenario: "", version: 1 }, reference);
    await expect(
      keepAfter(db, { scenario: "", version: 1 }, named),
    ).rejects.toThrow(
      "The household changed while this was being saved, so nothing was",
    );

    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(reference),
      version: 2,
    });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });
  });

  it("lists the scenarios kept by name, once each and in order, and not the household", async () => {
    expect(await listScenarios(db)).toStrictEqual([]);

    await keepAfter(db, { scenario: "", version: 0 }, blank);

    expect(await listScenarios(db)).toStrictEqual([]);

    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, named);
    await keepAfter(db, { scenario: "Move house", version: 0 }, blank);

    expect(await namesIn()).toStrictEqual(["Move house", "Retire early"]);
  });

  it("lists each scenario as its latest version stands, decided or open, with when it was saved", async () => {
    const day = (date: string): Date => new Date(`${date}T12:00:00Z`);
    seedHousehold([
      { household: blank, scenario: "", version: 1 },
      { household: blank, scenario: "Four-day week", version: 1 },
      {
        decision: "rejected",
        household: blank,
        reason: "Too tight in the early years",
        savedAt: day("2026-11-01"),
        scenario: "Four-day week",
        version: 2,
      },
      { household: blank, scenario: "Sabbatical year", version: 1 },
      {
        decision: "adopted",
        household: blank,
        savedAt: day("2026-11-03"),
        scenario: "Sabbatical year",
        version: 2,
      },
      { household: blank, scenario: "Bonds sooner", version: 1 },
      {
        decision: "rejected",
        household: blank,
        scenario: "Bonds sooner",
        version: 2,
      },
      {
        household: blank,
        savedAt: day("2026-11-04"),
        scenario: "Bonds sooner",
        version: 3,
      },
    ]);

    expect(await listScenarios(db)).toStrictEqual([
      { decision: null, name: "Bonds sooner", savedAt: day("2026-11-04") },
      {
        decision: "rejected",
        name: "Four-day week",
        savedAt: day("2026-11-01"),
      },
      {
        decision: "adopted",
        name: "Sabbatical year",
        savedAt: day("2026-11-03"),
      },
    ]);
  });

  it("reads the highest next id any branch's latest version holds, decided or not, and nought before anything is kept", async () => {
    expect(await readHighestNext(db)).toBe(0);

    seedHousehold([
      { household: { ...blank, next: 20 }, scenario: "", version: 1 },
      { household: { ...blank, next: 21 }, scenario: "", version: 2 },
      {
        household: { ...blank, next: 2021 },
        scenario: "Four-day week",
        version: 1,
      },
      {
        household: { ...blank, next: 4021 },
        scenario: "Sabbatical year",
        version: 1,
      },
      {
        decision: "rejected",
        household: { ...blank, next: 4021 },
        scenario: "Sabbatical year",
        version: 2,
      },
    ]);

    expect(await readHighestNext(db)).toBe(4021);
  });

  it("drops every version of a scenario, allows safe same-name recreation, ignores missing names, and never drops the household", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, named);
    await keepAfter(db, { scenario: "Move house", version: 0 }, reference);

    await dropScenario(db, "Retire early");
    await dropScenario(db, "Never kept");

    expect(await readLatest(db, "Retire early")).toBeNull();
    expect(await namesIn()).toStrictEqual(["Move house"]);
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });

    // Recreating under the same name gets a fresh stream starting at version 1.
    await keepAfter(db, { scenario: "Retire early", version: 0 }, reference);
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped(reference),
      version: 1,
    });

    await expect(dropScenario(db, "")).rejects.toThrow(
      "The household is never dropped",
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  it("keeps a decision as the version read copied whole after it, read back at the branch's latest alone", async () => {
    seedHousehold([
      { household: blank, scenario: "Four-day week", version: 1 },
    ]);

    await decideScenario(
      db,
      { scenario: "Four-day week", version: 1 },
      { decision: "rejected", reason: "Too tight in the early years" },
    );

    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      decided: {
        decision: "rejected",
        reason: "Too tight in the early years",
        savedAt: expect.any(Date) as unknown,
      },
      household: blank,
      version: 2,
    });
    expect(await readFirst(db, "Four-day week")).toStrictEqual({
      household: blank,
      version: 1,
    });

    await keepAfter(db, { scenario: "Four-day week", version: 2 }, named);
    await decideScenario(
      db,
      { scenario: "Four-day week", version: 3 },
      { decision: "adopted", reason: null },
    );

    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      decided: {
        decision: "adopted",
        reason: null,
        savedAt: expect.any(Date) as unknown,
      },
      household: stamped(named),
      version: 4,
    });
  });

  it("refuses a decision on a version a save has been kept after, or one gone, and writes nothing", async () => {
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, blank);
    await keepAfter(db, { scenario: "Four-day week", version: 1 }, named);

    await expect(
      decideScenario(
        db,
        { scenario: "Four-day week", version: 1 },
        { decision: "rejected", reason: null },
      ),
    ).rejects.toThrow(
      "The scenario changed while this was being decided, so nothing was",
    );
    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      household: stamped(named),
      version: 2,
    });

    await dropScenario(db, "Four-day week");

    await expect(
      decideScenario(
        db,
        { scenario: "Four-day week", version: 2 },
        { decision: "rejected", reason: null },
      ),
    ).rejects.toThrow(
      "The scenario changed while this was being decided, so nothing was",
    );
    expect(await readLatest(db, "Four-day week")).toBeNull();
  });

  it("never keeps a decision on the household and enforces append-only WORM on household versions", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);

    await expect(
      decideScenario(
        db,
        { scenario: "", version: 1 },
        { decision: "adopted", reason: null },
      ),
    ).rejects.toThrow("The household takes no decision");

    const ref = db.household
      .collection(collections.householdVersions)
      .doc(pad10(1));
    await expect(ref.delete()).rejects.toThrow("Permission denied");
    await expect(
      db.household.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.update(ref, { version: 2 });
      }),
    ).rejects.toThrow("Permission denied");
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });
  });

  it("reads the version the CMA's rates stood at by a moment on the branch, or the first to run on them where none by then did", async () => {
    const day = (date: string): Date => new Date(`${date}T12:00:00Z`);
    seedHousehold([
      {
        household: reference,
        savedAt: day("2026-09-01"),
        scenario: "",
        version: 1,
      },
      {
        household: derived,
        savedAt: day("2026-09-01"),
        scenario: "Retire early",
        version: 1,
      },
    ]);

    expect(await readAsOf(db, "", day("2026-09-15"))).toBeNull();
    expect(await readAsOf(db, "Retire early", day("2026-09-15"))).toStrictEqual(
      { household: derived, savedAt: day("2026-09-01"), version: 1 },
    );

    seedHousehold([
      {
        household: derived,
        savedAt: day("2026-09-10"),
        scenario: "",
        version: 2,
      },
      {
        household: later,
        savedAt: day("2026-09-20"),
        scenario: "",
        version: 3,
      },
    ]);

    expect(await readAsOf(db, "", day("2026-09-15"))).toStrictEqual({
      household: derived,
      savedAt: day("2026-09-10"),
      version: 2,
    });
    expect(await readAsOf(db, "", day("2026-09-20"))).toMatchObject({
      version: 3,
    });
    expect(await readAsOf(db, "", day("2026-09-05"))).toMatchObject({
      version: 2,
    });
    // A nonexistent scenario falls back to the household branch.
    expect(await readAsOf(db, "Never kept", day("2026-09-15"))).toStrictEqual({
      household: derived,
      savedAt: day("2026-09-10"),
      version: 2,
    });
  });

  it("reads the household's version for a scenario made after the moment, and a scenario's own once it was there", async () => {
    const day = (date: string): Date => new Date(`${date}T12:00:00Z`);
    seedHousehold([
      {
        household: derived,
        savedAt: day("2026-09-01"),
        scenario: "",
        version: 1,
      },
      {
        household: reference,
        savedAt: day("2026-09-10"),
        scenario: "Retire early",
        version: 1,
      },
      {
        household: later,
        savedAt: day("2026-09-20"),
        scenario: "Retire early",
        version: 2,
      },
      {
        household: later,
        savedAt: day("2026-09-20"),
        scenario: "Move house",
        version: 1,
      },
    ]);

    expect(await readAsOf(db, "Move house", day("2026-09-15"))).toStrictEqual({
      household: derived,
      savedAt: day("2026-09-01"),
      version: 1,
    });
    expect(await readAsOf(db, "Retire early", day("2026-09-15"))).toStrictEqual(
      { household: later, savedAt: day("2026-09-20"), version: 2 },
    );
  });

  it("reads the version a month's close kept, the first of the latest run holding it", async () => {
    const august = { month: 7, year: 2026 };
    const september = { month: 8, year: 2026 };
    expect(await readClosed(db, "", august)).toBeNull();
    expect(await readClosed(db, "Missing", august)).toBeNull();

    const [point] = reference.points.slice(-1);
    const closed = {
      ...reference,
      asOf: september,
      points: [...reference.points, { ...point, month: september }],
    };
    const versions = [
      blank,
      reference,
      { ...reference, ages: { ends: 95 } },
      closed,
      closed,
    ];
    seedHousehold(
      versions.map((household, at) => ({
        household,
        scenario: "",
        version: at + 1,
      })),
    );

    expect(await readClosed(db, "", august)).toStrictEqual({
      household: reference,
      version: 2,
    });
    expect(await readClosed(db, "", september)).toStrictEqual({
      household: closed,
      version: 4,
    });

    await keepAfter(db, { scenario: "", version: 5 }, reference);

    expect(await readClosed(db, "", august)).toMatchObject({ version: 6 });
  });

  it("reads no close of a month the branch never closed", async () => {
    seedHousehold([
      {
        household: { ...reference, asOf: { month: 6, year: 2026 } },
        scenario: "",
        version: 1,
      },
      { household: reference, scenario: "Retire early", version: 1 },
    ]);

    expect(await readClosed(db, "", { month: 7, year: 2026 })).toBeNull();
    expect(
      await readClosed(db, "Retire early", { month: 6, year: 2026 }),
    ).toBeNull();
    expect(
      await readClosed(db, "Retire early", { month: 7, year: 2026 }),
    ).toMatchObject({ version: 1 });
  });

  it("reads the closes of a span of months via closeStarts and batched getAll, breaking runs on extra keys", async () => {
    expect(
      await readCloses(db, "", {
        from: { month: 4, year: 2026 },
        to: { month: 6, year: 2026 },
      }),
    ).toStrictEqual([]);
    expect(
      await readCloses(db, "Missing", {
        from: { month: 4, year: 2026 },
        to: { month: 6, year: 2026 },
      }),
    ).toStrictEqual([]);

    const closedAt = (month: number): typeof reference => ({
      ...reference,
      asOf: { month, year: 2026 },
      points: [
        ...reference.points.slice(0, -1),
        ...reference.points
          .slice(-1)
          .map((point) => ({ ...point, month: { month, year: 2026 } })),
      ],
    });
    const july = closedAt(6);
    const versions = [
      blank,
      closedAt(5),
      july,
      { ...july, ages: { ends: 95 } },
      { ...july, points: closedAt(5).points },
      july,
      { ...july, asOf: { ...july.asOf, day: 31 } },
      july,
      closedAt(7),
    ];
    seedHousehold([
      ...versions.map((household, at) => ({
        household,
        scenario: "",
        version: at + 1,
      })),
      { household: closedAt(5), scenario: "Retire early", version: 1 },
    ]);

    expect(
      await readCloses(db, "", {
        from: { month: 4, year: 2026 },
        to: { month: 6, year: 2026 },
      }),
    ).toStrictEqual([
      { household: closedAt(5), month: { month: 5, year: 2026 }, version: 2 },
      { household: july, month: { month: 6, year: 2026 }, version: 8 },
    ]);
    expect(
      await readCloses(db, "Retire early", {
        from: { month: 5, year: 2026 },
        to: { month: 6, year: 2026 },
      }),
    ).toStrictEqual([
      { household: closedAt(5), month: { month: 5, year: 2026 }, version: 1 },
    ]);
    expect(
      await readCloses(db, "Retire early", {
        from: { month: 6, year: 2026 },
        to: { month: 7, year: 2026 },
      }),
    ).toStrictEqual([]);
  });

  it("handles a branch with no version documents cleanly", async () => {
    await keepAfter(db, { scenario: "Empty stream", version: 0 }, blank);
    const branchSnap = await db.scenarios
      .collection(collections.branches)
      .doc(branchId("Empty stream"))
      .get();
    const { streamId } = scenarioBranchDoc.parse(branchSnap.data());
    await db.scenarios.recursiveDelete(
      db.scenarios.collection(collections.streams).doc(streamId),
    );
    expect(await readLatest(db, "Empty stream")).toBeNull();
  });

  it("scrubs Firestore gRPC errors and drops bound payloads when an operation fails", async () => {
    vi.spyOn(db.scenarios, "runTransaction").mockRejectedValueOnce(
      Object.assign(
        new Error(
          "14 UNAVAILABLE: failed on projects/example-project/databases/scenarios/documents/branches/s_abc",
        ),
        { code: 14, details: "sensitive scenario payload" },
      ),
    );

    await expect(
      keepAfter(db, { scenario: "Retire early", version: 0 }, named),
    ).rejects.toStrictEqual(
      new Error("Failed store operation: household.keepAfter", {
        cause: { code: 14, message: "14 UNAVAILABLE: failed on [a resource]" },
      }),
    );
  });
});
