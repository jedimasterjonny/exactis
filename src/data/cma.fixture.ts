import type { Cma, Mapping } from "@/data/cma";

import { targets } from "@/data/targets.fixture";
import { readCma } from "@/lib/cma-workbook";
import { cmaFile } from "@/lib/cma-workbook.fixture";

// The August 2026 BlackRock vintage as the reader reads it out of the
// workbook the fixture writes. For tests.
export const cma: Cma = readCma(cmaFile());

// An invented 2026 BNY Investments ten-year GBP vintage with an exact
// symmetric pairwise correlation matrix across its equity and fixed
// income classes. For tests.
export const bnyCma: Cma = {
  asOf: "2026-01-27",
  assets: [
    {
      name: "Developed ex UK Equity",
      rate: 0.068,
      risk: { volatility: 0.15 },
      sleeve: "stocks",
    },
    {
      name: "UK Equity",
      rate: 0.072,
      risk: { volatility: 0.14 },
      sleeve: "stocks",
    },
    {
      name: "Emerging Market Equity",
      rate: 0.078,
      risk: { volatility: 0.18 },
      sleeve: "stocks",
    },
    {
      name: "Global Equity",
      rate: 0.07,
      risk: { volatility: 0.155 },
      sleeve: "stocks",
    },
    {
      name: "US Equity",
      rate: 0.066,
      risk: { volatility: 0.16 },
      sleeve: "stocks",
    },
    {
      name: "Global Aggregate (Hedged)",
      rate: 0.041,
      risk: { volatility: 0.045 },
      sleeve: "bonds",
    },
    {
      name: "Global Aggregate",
      rate: 0.043,
      risk: { volatility: 0.085 },
      sleeve: "bonds",
    },
    {
      name: "UK Inflation Linked",
      rate: 0.044,
      risk: { volatility: 0.11 },
      sleeve: "bonds",
    },
    {
      name: "UK Gilt 3-5 Year",
      rate: 0.039,
      risk: { volatility: 0.035 },
      sleeve: "bonds",
    },
    {
      name: "3 Month Gilt",
      rate: 0.034,
      risk: { volatility: 0.008 },
      sleeve: "bonds",
    },
  ],
  correlations: [
    [1, 0.78, 0.68, 0.96, 0.94, 0.14, 0.1, 0.18, 0.06, -0.02],
    [0.78, 1, 0.65, 0.82, 0.72, 0.12, 0.08, 0.16, 0.05, -0.01],
    [0.68, 0.65, 1, 0.76, 0.6, 0.16, 0.12, 0.14, 0.04, 0],
    [0.96, 0.82, 0.76, 1, 0.9, 0.15, 0.11, 0.18, 0.06, -0.02],
    [0.94, 0.72, 0.6, 0.9, 1, 0.12, 0.09, 0.15, 0.04, -0.02],
    [0.14, 0.12, 0.16, 0.15, 0.12, 1, 0.62, 0.66, 0.74, 0.25],
    [0.1, 0.08, 0.12, 0.11, 0.09, 0.62, 1, 0.45, 0.5, 0.18],
    [0.18, 0.16, 0.14, 0.18, 0.15, 0.66, 0.45, 1, 0.6, 0.15],
    [0.06, 0.05, 0.04, 0.06, 0.04, 0.74, 0.5, 0.6, 1, 0.42],
    [-0.02, -0.01, 0, -0.02, -0.02, 0.25, 0.18, 0.15, 0.42, 1],
  ],
  vintage: { month: 0, year: 2026 },
};

// The class each of the reference target allocation's categories is
// mapped onto for BlackRock, by the category's name: each equity onto
// its index's class, the hedged global bonds onto the class hedged to
// sterling, the index-linked gilts onto theirs and the short-dated
// gilts onto cash. FTSE All-Share, which asks for nothing, is mapped
// onto UK equities as it would be, and FTSE USA, asking for nothing
// too, onto nothing.
const assetOf: ReadonlyMap<string, string> = new Map([
  ["FTSE All-Share", "UK large cap equities"],
  ["FTSE Global All Cap ex-UK", "Global ex-UK large cap equities"],
  ["Global bonds, hedged", "Global aggregate bonds (GBP hedged)"],
  ["Global emerging markets", "Emerging large cap equities"],
  ["Global small cap", "Global small cap equities"],
  ["Index-linked gilts", "UK index-linked gilts (5+ year)"],
  ["Short-dated gilts", "UK cash"],
  ["UK equity", "UK large cap equities"],
]);

// The class each of the reference target allocation's categories is
// mapped onto for BNY Investments, by the category's name. FTSE USA,
// asking for nothing, is left unmapped as in BlackRock's mappings.
const bnyAssetOf: ReadonlyMap<string, string> = new Map([
  ["FTSE All-Share", "UK Equity"],
  ["FTSE Global All Cap ex-UK", "Developed ex UK Equity"],
  ["Global bonds, hedged", "Global Aggregate (Hedged)"],
  ["Global emerging markets", "Emerging Market Equity"],
  ["Global small cap", "Global Equity"],
  ["Index-linked gilts", "UK Inflation Linked"],
  ["Short-dated gilts", "UK Gilt 3-5 Year"],
  ["UK equity", "UK Equity"],
]);

// The reference target allocation's categories mapped onto BNY's 2026
// classes, in the order the allocation lists them. For tests.
export const bnyMappings: readonly Mapping[] = targets.categories.flatMap(
  ({ id, name }) => {
    const asset = bnyAssetOf.get(name);
    return asset === undefined ? [] : [{ asset, category: id }];
  },
);

// The reference target allocation's categories mapped onto the August
// 2026 BlackRock vintage's classes, in the order the allocation lists
// them. For tests.
export const mappings: readonly Mapping[] = targets.categories.flatMap(
  ({ id, name }) => {
    const asset = assetOf.get(name);
    return asset === undefined ? [] : [{ asset, category: id }];
  },
);
