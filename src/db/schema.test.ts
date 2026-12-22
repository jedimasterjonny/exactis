// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { describe, expect, it } from "vitest";

import { bnyCma } from "@/data/cma.fixture";
import { kept as reference } from "@/data/household.fixture";

import {
  branchId,
  closedMonthOf,
  collections,
  compressHousehold,
  decompressHousehold,
  householdMetadata,
  householdVersionDoc,
  monotonicTimestamp,
  monthCode,
  nextCloseStarts,
  pad10,
  portfolioObjectPath,
  portfolioVersionDoc,
  scenarioBranchDoc,
  scenarioVersionDoc,
  sha256Hex,
} from "./schema";

describe("Firestore and GCS schema helpers", () => {
  it("encodes branch IDs deterministically and safely for household and arbitrary scenario names", () => {
    expect(branchId("")).toBe("household");
    for (const name of ["Retire early", "50/50 split", ".", "..", "__foo__"]) {
      const id = branchId(name);
      expect(id).toMatch(/^s_[0-9a-f]{64}$/u);
      expect(id).toBe(branchId(name));
    }
    expect(branchId("a")).not.toBe(branchId("b"));
    expect(collections.householdVersions).toBe("household_versions");
  });

  it("zero-pads positive version numbers and rejects invalid ones", () => {
    expect(pad10(1)).toBe("0000000001");
    expect(pad10(750)).toBe("0000000750");
    expect(pad10(9_999_999_999)).toBe("9999999999");
    expect(() => pad10(0)).toThrow(RangeError);
    expect(() => pad10(-1)).toThrow(RangeError);
    expect(() => pad10(1.5)).toThrow(RangeError);
    expect(() => pad10(10_000_000_000)).toThrow(RangeError);
  });

  it("formats crash-safe GCS portfolio paths and SHA-256 digests", () => {
    expect(portfolioObjectPath(42, "abc-123")).toBe(
      "portfolio/0000000042-abc-123.portfolio",
    );
    expect(sha256Hex(new Uint8Array([1, 2, 3]))).toBe(
      "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
    );
  });

  it("compresses and restores households deterministically including nested BNY correlation matrices", () => {
    const withBny = { ...reference, bny: { latest: bnyCma, previous: null } };
    const first = compressHousehold(withBny);
    const second = compressHousehold(withBny);

    expect(first).toStrictEqual(second);
    expect(first.slice(0, 8)).toStrictEqual(
      new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]),
    );
    expect(decompressHousehold(first)).toStrictEqual(withBny);
  });

  it("extracts closedMonth only when asOf and the last point match as exact two-key month objects", () => {
    expect(monthCode({ month: 7, year: 2026 })).toBe(24_319);
    expect(closedMonthOf(reference)).toBe(24_319);
    expect(closedMonthOf(null)).toBeNull();
    expect(closedMonthOf({ ...reference, points: [] })).toBeNull();
    expect(
      closedMonthOf({ ...reference, asOf: { month: 6, year: 2026 } }),
    ).toBeNull();
    expect(
      closedMonthOf({ ...reference, asOf: { ...reference.asOf, day: 31 } }),
    ).toBeNull();
    expect(
      closedMonthOf({
        ...reference,
        points: [{ month: { ...reference.asOf, extra: true } }],
      }),
    ).toBeNull();
  });

  it("extracts scalar metadata with safe defaults for arbitrary legacy payloads", () => {
    expect(householdMetadata(reference)).toStrictEqual({
      closedMonth: 24_319,
      nextId: reference.next,
      rateSet: reference.rateSet,
    });
    expect(householdMetadata({})).toStrictEqual({
      closedMonth: null,
      nextId: 0,
      rateSet: null,
    });
    expect(householdMetadata("not an object")).toStrictEqual({
      closedMonth: null,
      nextId: 0,
      rateSet: null,
    });
  });

  it("clamps timestamps monotonically across backward clocks and sub-millisecond nanoseconds", () => {
    const t1 = new Timestamp(1_700_000_000, 500_000_000);
    const t2 = new Timestamp(1_700_000_000, 500_123_000);

    expect(monotonicTimestamp(new Date("2026-09-15T12:00:00Z"))).toStrictEqual(
      Timestamp.fromDate(new Date("2026-09-15T12:00:00Z")),
    );
    expect(monotonicTimestamp(new Date(1_699_999_999_000), t1)).toStrictEqual(
      t1,
    );
    expect(monotonicTimestamp(new Date(1_700_000_000_500), t2)).toStrictEqual(
      t2,
    );
    expect(monotonicTimestamp(new Date(1_700_000_001_000), t2)).toStrictEqual(
      Timestamp.fromDate(new Date(1_700_000_001_000)),
    );
  });

  it("tracks closeStarts only when a new unbroken run for a month starts", () => {
    const m5 = monthCode({ month: 5, year: 2026 });
    const m6 = monthCode({ month: 6, year: 2026 });
    const s1 = nextCloseStarts(
      {},
      { closedMonth: null, previousClosed: null, version: 1 },
    );
    expect(s1).toStrictEqual({});

    const s2 = nextCloseStarts(s1, {
      closedMonth: m5,
      previousClosed: null,
      version: 2,
    });
    expect(s2).toStrictEqual({ [String(m5)]: 2 });

    const s3 = nextCloseStarts(s2, {
      closedMonth: m5,
      previousClosed: m5,
      version: 3,
    });
    expect(s3).toStrictEqual({ [String(m5)]: 2 });

    const s4 = nextCloseStarts(s3, {
      closedMonth: m6,
      previousClosed: m5,
      version: 4,
    });
    expect(s4).toStrictEqual({ [String(m5)]: 2, [String(m6)]: 4 });

    const s5 = nextCloseStarts(s4, {
      closedMonth: m5,
      previousClosed: null,
      version: 5,
    });
    expect(s5).toStrictEqual({ [String(m5)]: 5, [String(m6)]: 4 });
  });

  it("validates stored Firestore document shapes", () => {
    const now = Timestamp.fromDate(new Date("2026-09-15T12:00:00Z"));
    const gz = compressHousehold(reference);
    expect(
      householdVersionDoc.parse({
        closedMonth: 24_319,
        closeStarts: { "24319": 1 },
        householdGz: gz,
        nextId: 20,
        rateSet: "custom",
        savedAt: now,
        version: 1,
      }).version,
    ).toBe(1);
    expect(
      portfolioVersionDoc.parse({
        byteLength: 3,
        fileName: "plan.portfolio",
        generation: "1",
        objectPath: "portfolio/0000000001-u.portfolio",
        savedAt: now,
        sha256: sha256Hex(new Uint8Array([1, 2, 3])),
        version: 1,
      }).version,
    ).toBe(1);
    expect(
      scenarioBranchDoc.parse({
        closeStarts: {},
        latestClosedMonth: null,
        latestDecision: null,
        latestNext: 20,
        latestSavedAt: now,
        latestVersion: 1,
        name: "Retire early",
        streamId: "stream-1",
      }).name,
    ).toBe("Retire early");
    expect(
      scenarioVersionDoc.parse({
        closedMonth: null,
        decision: "adopted",
        householdGz: gz,
        rateSet: "cma",
        reason: null,
        savedAt: now,
        scenario: "Retire early",
        version: 2,
      }).decision,
    ).toBe("adopted");
  });
});
