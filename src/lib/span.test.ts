// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Plan } from "@/data/plan";

import { working } from "@/data/owners.fixture";

import { decadesOf, placed, spanSlicesOf, uniquePositions } from "./span";

// Forty years from 2026, so the span ends in 2066 and the shares are round.
const plan: Plan = {
  born: 1992,
  from: 2026,
  inflation: 0,
  month: 0,
  owners: [working],
  rate: 0.05,
  retires: 92,
  years: 40,
};

describe("decadesOf", () => {
  it("rules each decade the span reaches past its first year", () => {
    expect(decadesOf(plan)).toStrictEqual([2030, 2040, 2050, 2060]);
    expect(decadesOf({ ...plan, from: 2030, years: 9 })).toStrictEqual([]);
    expect(decadesOf({ ...plan, from: 2030, years: 10 })).toStrictEqual([2040]);
  });
});

describe("placed", () => {
  it("places a year by its share of the span, a fraction of one that far into it", () => {
    expect(placed(2026, plan)).toBe(0);
    expect(placed(2036, plan)).toBe(25);
    expect(placed(2046.5, plan)).toBeCloseTo(51.25);
    expect(placed(2066, plan)).toBe(100);
  });

  it("holds a year outside the span to its edge", () => {
    expect(placed(2000, plan)).toBe(0);
    expect(placed(2100, plan)).toBe(100);
  });
});

describe("uniquePositions", () => {
  it("sorts positions and collapses values within floating-point noise", () => {
    expect(uniquePositions([])).toStrictEqual([]);
    expect(uniquePositions([50, 25, 25 + 1e-12, 75, 50])).toStrictEqual([
      25, 50, 75,
    ]);
  });
});

describe("spanSlicesOf", () => {
  it("returns no slices when given no intervals", () => {
    expect(spanSlicesOf([], 1.2)).toStrictEqual([]);
  });

  it("fuses contiguous phases (including within positive or negative epsilon) into one capped pill", () => {
    for (const secondLeft of [25 + 1e-12, 25 - 1e-12]) {
      expect(
        spanSlicesOf(
          [
            { left: 10, right: 25 },
            { left: secondLeft, right: 40 },
          ],
          1.2,
        ),
      ).toStrictEqual([
        {
          hasLeftCap: true,
          hasRightCap: true,
          isOverlap: false,
          left: 10,
          width: 30,
        },
      ]);
    }
  });

  it("keeps genuine gaps separate with outer caps on each pill", () => {
    expect(
      spanSlicesOf(
        [
          { left: 0, right: 20 },
          { left: 35, right: 50 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 0,
        width: 20,
      },
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 35,
        width: 15,
      },
    ]);
  });

  it("splits single and overlapping regions without rounding their internal seams", () => {
    expect(
      spanSlicesOf(
        [
          { left: 10, right: 40 },
          { left: 25, right: 60 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: false,
        isOverlap: false,
        left: 10,
        width: 15,
      },
      {
        hasLeftCap: false,
        hasRightCap: false,
        isOverlap: true,
        left: 25,
        width: 15,
      },
      {
        hasLeftCap: false,
        hasRightCap: true,
        isOverlap: false,
        left: 40,
        width: 20,
      },
    ]);
  });

  it("merges adjacent overlap regions when three or more intervals stack", () => {
    expect(
      spanSlicesOf(
        [
          { left: 0, right: 60 },
          { left: 10, right: 50 },
          { left: 20, right: 40 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: false,
        isOverlap: false,
        left: 0,
        width: 10,
      },
      {
        hasLeftCap: false,
        hasRightCap: false,
        isOverlap: true,
        left: 10,
        width: 40,
      },
      {
        hasLeftCap: false,
        hasRightCap: true,
        isOverlap: false,
        left: 50,
        width: 10,
      },
    ]);
  });

  it("expands isolated narrow pills to sliver, clamps right-edge slivers inside 100%, and leaves touching narrow slices unexpanded", () => {
    expect(
      spanSlicesOf(
        [
          { left: 10, right: 10.4 },
          { left: 99.6, right: 100 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 10,
        width: 1.2,
      },
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 98.8,
        width: 1.2,
      },
    ]);

    expect(
      spanSlicesOf(
        [
          { left: 20, right: 30.5 },
          { left: 30, right: 40 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: false,
        isOverlap: false,
        left: 20,
        width: 10,
      },
      {
        hasLeftCap: false,
        hasRightCap: false,
        isOverlap: true,
        left: 30,
        width: 0.5,
      },
      {
        hasLeftCap: false,
        hasRightCap: true,
        isOverlap: false,
        left: 30.5,
        width: 9.5,
      },
    ]);
  });

  it("keeps uncovered edge points visible as clamped slivers and ignores points already covered by a slice", () => {
    expect(
      spanSlicesOf(
        [
          { left: 0, right: 0 },
          { left: 100, right: 100 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 0,
        width: 1.2,
      },
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 98.8,
        width: 1.2,
      },
    ]);

    expect(
      spanSlicesOf(
        [
          { left: 0, right: 0 },
          { left: 0, right: 30 },
        ],
        1.2,
      ),
    ).toStrictEqual([
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: 0,
        width: 30,
      },
    ]);
  });
});
