import { describe, expect, it } from "vitest";

import type { AccountGrowthSources, Cma, Mapping } from "@/data/cma";
import type { PortfolioFeed } from "@/data/portfolio";
import type { Portfolio, Target, Targets } from "@/data/targets";

import { curve } from "@/data/inflation.fixture";
import { refused, saved } from "@/lib/answer";

import { portfolioSyncStatus } from "./portfolio-sync";

const cma: Cma = {
  asOf: "2026-06-30",
  assets: [
    {
      name: "UK large cap equities",
      rate: 0.075,
      risk: { volatility: 0.16 },
      sleeve: "stocks",
    },
    {
      name: "Global aggregate bonds (GBP hedged)",
      rate: 0.042,
      risk: { volatility: 0.05 },
      sleeve: "bonds",
    },
  ],
  correlations: [
    [1, 0.2],
    [0.2, 1],
  ],
  vintage: { month: 7, year: 2026 },
};

const equityCategory: Target = {
  classes: ["Equity"],
  id: "equity",
  isImplemented: true,
  name: "UK equity",
  share: 0.8,
  value: 80_000,
};

const bondsCategory: Target = {
  classes: ["Bonds"],
  id: "bonds",
  isImplemented: true,
  name: "Global bonds, hedged",
  share: 0.2,
  value: 20_000,
};

const unmappedCategory: Target = {
  classes: ["Equity"],
  id: "small-cap",
  isImplemented: true,
  name: "Global small cap",
  share: 0.05,
  value: 1000,
};

const baseTargets: Targets = {
  categories: [equityCategory, bondsCategory],
  importedOn: "2026-08-25",
  portfolios: [],
};

const mappings: readonly Mapping[] = [
  { asset: "UK large cap equities", category: "equity" },
  { asset: "Global aggregate bonds (GBP hedged)", category: "bonds" },
];

const household: AccountGrowthSources = {
  bny: null,
  bnyMappings: [],
  cma: { latest: cma, previous: null },
  cmaMode: "blackrock",
  curve,
  deductions: { dividends: 0.02, fees: 0.002 },
  glide: [],
  mappings,
  rateSet: "custom",
  targets: baseTargets,
};

const cmaHousehold: AccountGrowthSources = { ...household, rateSet: "cma" };

const august = { month: 7, year: 2026 };

function feedOf({
  categories = baseTargets.categories,
  latestQuoteDate = "2026-08-25",
  latestTransactionDate = "2026-08-24",
  portfolios = [],
  targets,
}: {
  readonly categories?: readonly Target[];
  readonly latestQuoteDate?: null | string;
  readonly latestTransactionDate?: null | string;
  readonly portfolios?: readonly Portfolio[];
  readonly targets?: PortfolioFeed["targets"];
} = {}): Pick<
  PortfolioFeed,
  "latestQuoteDate" | "latestTransactionDate" | "targets"
> {
  return {
    latestQuoteDate,
    latestTransactionDate,
    targets: targets ?? saved({ categories, portfolios }),
  };
}

const unmappedCategories: readonly Target[] = [
  { ...equityCategory, share: equityCategory.share - 0.05 },
  bondsCategory,
  unmappedCategory,
];

const shiftedShareCategories: readonly Target[] = [
  { ...equityCategory, share: equityCategory.share + 0.05 },
  { ...bondsCategory, share: bondsCategory.share - 0.05 },
];

const bumpedValueCategories: readonly Target[] = [
  { ...equityCategory, value: equityCategory.value + 500 },
  bondsCategory,
];

describe("portfolioSyncStatus", () => {
  it("returns refused when the portfolio feed's targets could not be read", () => {
    expect(
      portfolioSyncStatus({
        feed: feedOf({
          targets: refused("The file has no Asset Allocation taxonomy"),
        }),
        household,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({
      kind: "refused",
      reason: "The file has no Asset Allocation taxonomy",
    });
  });

  it("returns synced with saved targets when live targets are structurally equivalent", () => {
    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: [bondsCategory, equityCategory] }),
        household,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({ kind: "synced", targets: baseTargets });
  });

  it("applies the closeMonth cut freshness guard only when closeMonth is supplied", () => {
    const preCutTargets: Targets = { ...baseTargets, importedOn: "2026-08-24" };
    const preCutHousehold: AccountGrowthSources = {
      ...household,
      targets: preCutTargets,
    };

    // Without closeMonth, structural equivalence is synced regardless of importedOn.
    expect(
      portfolioSyncStatus({
        feed: feedOf({ latestQuoteDate: "2026-08-25" }),
        household: preCutHousehold,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({ kind: "synced", targets: preCutTargets });

    // With closeMonth (August cut is 2026-08-25), cut-day quotes outdate pre-cut saved targets
    // even when savedOn predates the cut.
    expect(
      portfolioSyncStatus({
        closeMonth: august,
        feed: feedOf({ latestQuoteDate: "2026-08-25" }),
        household: preCutHousehold,
        savedOn: "2026-08-24",
      }),
    ).toStrictEqual({ kind: "unsynced" });

    // When effectiveSyncedOn predates the cut (even with a cut-day savedOn), pre-cut
    // equivalent targets remain synced so Close reports staleness rather than sync drift.
    expect(
      portfolioSyncStatus({
        closeMonth: august,
        feed: feedOf({
          latestQuoteDate: "2026-08-24",
          latestTransactionDate: "2026-08-20",
        }),
        household: preCutHousehold,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({ kind: "synced", targets: preCutTargets });

    // When both effectiveSyncedOn and importedOn reach the cut, status is synced.
    expect(
      portfolioSyncStatus({
        closeMonth: august,
        feed: feedOf({ latestQuoteDate: "2026-08-25" }),
        household,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({ kind: "synced", targets: baseTargets });
  });

  it("classifies share-only divergence as retargeted only in a scenario with saved targets", () => {
    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: shiftedShareCategories }),
        household,
        isInScenario: true,
        savedOn: "2026-08-25",
        shouldCheckBlockerInScenario: true,
      }),
    ).toStrictEqual({ kind: "retargeted" });

    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: shiftedShareCategories }),
        household,
        isInScenario: false,
        savedOn: "2026-08-25",
        shouldCheckBlockerInScenario: true,
      }),
    ).toStrictEqual({ kind: "unsynced" });

    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: bumpedValueCategories }),
        household,
        isInScenario: true,
        savedOn: "2026-08-25",
        shouldCheckBlockerInScenario: false,
      }),
    ).toStrictEqual({ kind: "unsynced" });
  });

  it("omits blockedReason when no targets are saved yet, even under live CMA rates with unmapped categories", () => {
    const result = portfolioSyncStatus({
      feed: feedOf({ categories: unmappedCategories }),
      household: { ...cmaHousehold, targets: null },
      isInScenario: true,
      savedOn: "2026-08-25",
      shouldCheckBlockerInScenario: true,
    });

    expect(result).toStrictEqual({ kind: "unsynced" });
    expect("blockedReason" in result).toBe(false);
  });

  it("omits blockedReason when unsynced targets remain valid under custom or live CMA rates", () => {
    const customResult = portfolioSyncStatus({
      feed: feedOf({ categories: unmappedCategories }),
      household,
      savedOn: "2026-08-25",
    });
    const validCmaResult = portfolioSyncStatus({
      feed: feedOf({ categories: bumpedValueCategories }),
      household: cmaHousehold,
      savedOn: "2026-08-25",
    });

    expect(customResult).toStrictEqual({ kind: "unsynced" });
    expect("blockedReason" in customResult).toBe(false);
    expect(validCmaResult).toStrictEqual({ kind: "unsynced" });
    expect("blockedReason" in validCmaResult).toBe(false);
  });

  it("reports live-CMA sync blockers outside a scenario and respects shouldCheckBlockerInScenario inside a scenario", () => {
    const expectedReason =
      "Global small cap has no BlackRock CMA class, so this allocation cannot be synced while the plan runs on the CMA's rates. Choose custom rates, sync it and give its new categories a class, then choose From CMA again";

    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: unmappedCategories }),
        household: cmaHousehold,
        savedOn: "2026-08-25",
      }),
    ).toStrictEqual({ blockedReason: expectedReason, kind: "unsynced" });

    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: unmappedCategories }),
        household: cmaHousehold,
        isInScenario: false,
        savedOn: "2026-08-25",
        shouldCheckBlockerInScenario: false,
      }),
    ).toStrictEqual({ blockedReason: expectedReason, kind: "unsynced" });

    // Assumptions evaluates live-CMA blockers inside a scenario.
    expect(
      portfolioSyncStatus({
        feed: feedOf({ categories: unmappedCategories }),
        household: cmaHousehold,
        isInScenario: true,
        savedOn: "2026-08-25",
        shouldCheckBlockerInScenario: true,
      }),
    ).toStrictEqual({ blockedReason: expectedReason, kind: "unsynced" });

    // Cogitator skips live-CMA blockers inside a scenario.
    const skippedInScenario = portfolioSyncStatus({
      feed: feedOf({ categories: unmappedCategories }),
      household: cmaHousehold,
      isInScenario: true,
      savedOn: "2026-08-25",
      shouldCheckBlockerInScenario: false,
    });

    expect(skippedInScenario).toStrictEqual({ kind: "unsynced" });
    expect("blockedReason" in skippedInScenario).toBe(false);
  });
});
