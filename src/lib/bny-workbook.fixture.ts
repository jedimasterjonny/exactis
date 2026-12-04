import type { Cell } from "@/lib/workbook";
import type { Written } from "@/lib/workbook.fixture";

import { workbookOf } from "@/lib/workbook.fixture";

// Purely invented BNY Investments 10-year GBP asset class rows matching
// the verified structure of BNY's Expected Risk and Return sheet
// (including Alternatives and United Kingdom Inflation rows that the
// reader excludes, and the three EM rows aliased on Correlation).
export interface BnyFixtureRow {
  readonly arithmetic: number;
  readonly correlationLabel?: string;
  readonly geometric: Cell | undefined;
  readonly index: string;
  readonly name: string;
  readonly section?: string;
  readonly volatility: Cell | undefined;
}

const defaultRows: readonly BnyFixtureRow[] = [
  {
    arithmetic: 0.081,
    geometric: 0.07,
    index: "MSCI ACWI IMI",
    name: "Global Equity",
    section: "Equity",
    volatility: 0.155,
  },
  {
    arithmetic: 0.078,
    geometric: 0.068,
    index: "MSCI World ex UK",
    name: "Developed ex UK Equity",
    volatility: 0.15,
  },
  {
    arithmetic: 0.081,
    geometric: 0.072,
    index: "FTSE All-Share",
    name: "UK Equity",
    volatility: 0.14,
  },
  {
    arithmetic: 0.079,
    geometric: 0.066,
    index: "Russell 3000",
    name: "US Equity",
    volatility: 0.16,
  },
  {
    arithmetic: 0.094,
    geometric: 0.078,
    index: "MSCI Emerging Markets",
    name: "Emerging Market Equity",
    volatility: 0.18,
  },
  {
    arithmetic: 0.034,
    geometric: 0.034,
    index: "UK 3M Gilt",
    name: "3 Month Gilt",
    section: "Fixed Income",
    volatility: 0.008,
  },
  {
    arithmetic: 0.04,
    geometric: 0.039,
    index: "UK Gilt 3-5Y",
    name: "UK Gilt 3-5 Year",
    volatility: 0.035,
  },
  {
    arithmetic: 0.05,
    geometric: 0.044,
    index: "UK Inflation Linked",
    name: "UK Inflation Linked",
    volatility: 0.11,
  },
  {
    arithmetic: 0.042,
    geometric: 0.041,
    index: "Global Aggregate (Hedged)",
    name: "Global Aggregate (Hedged)",
    volatility: 0.045,
  },
  {
    arithmetic: 0.047,
    geometric: 0.043,
    index: "Global Aggregate",
    name: "Global Aggregate",
    volatility: 0.085,
  },
  {
    arithmetic: 0.058,
    correlationLabel: "EM Sovereign USD",
    geometric: 0.052,
    index: "EM Sovereign USD",
    name: "Emerging Mkts Sovereign USD",
    volatility: 0.105,
  },
  {
    arithmetic: 0.055,
    correlationLabel: "EM Corporate USD",
    geometric: 0.05,
    index: "EM Corporate USD",
    name: "Emerging Mkts Corporate USD",
    volatility: 0.095,
  },
  {
    arithmetic: 0.061,
    correlationLabel: "EM Sovereign Local 10% Cap",
    geometric: 0.053,
    index: "EM Sovereign Local",
    name: "Emerging Mkts Sovereign Local",
    volatility: 0.125,
  },
  {
    arithmetic: 0.095,
    geometric: 0.082,
    index: "Global Private Equity",
    name: "Private Equity",
    section: "Alternatives",
    volatility: 0.22,
  },
];

// Builds a synthetic BNY Investments GBP CMA workbook mirroring the
// real sheet layout, row-0 #VALUE! cell, Alternatives and UK Inflation
// rows, aliased EM labels on Correlation, trailing-space Disclosures
// tab, and docProps/core.xml modification timestamp. For tests.
export function bnyFile({
  correlations,
  modified = "2026-01-27T22:48:03Z",
  rows = defaultRows,
}: {
  readonly correlations?: Written;
  readonly modified?: null | string;
  readonly rows?: readonly BnyFixtureRow[];
} = {}): Uint8Array {
  const returnsRows: Written = [
    [undefined, "#VALUE!"],
    [undefined, "EXPECTED RISK AND RETURN"],
    [
      undefined,
      "Asset Class",
      "Representative Index",
      "Arithmetic Return",
      "Geometric Return",
      "Volatility",
    ],
    ...rows.map((row) => [
      row.section,
      row.name,
      row.index,
      row.arithmetic,
      row.geometric,
      row.volatility,
    ]),
    [undefined, "United Kingdom Inflation", "UK CPI", 0.024, 0.024, 0.015],
  ];
  const correlationRows: Written = correlations ?? [
    [],
    [undefined, "CORRELATION"],
    [
      undefined,
      undefined,
      "Equity",
      undefined,
      undefined,
      undefined,
      undefined,
      "Fixed Income",
    ],
    [
      undefined,
      undefined,
      ...rows.map((row) => row.correlationLabel ?? row.name),
    ],
    ...rows.map((row, rowIndex) => [
      row.section,
      row.correlationLabel ?? row.name,
      ...rows.map((_, colIndex) => pairCorrelation(rowIndex, colIndex)),
    ]),
  ];
  return workbookOf(
    Object.fromEntries([
      ["Correlation", correlationRows],
      ["Disclosures ", [["For illustrative test purposes only."]]],
      ["Expected Risk and Return", returnsRows],
    ]),
    modified ?? undefined,
  );
}

// Deterministic symmetric correlation entry for invented fixture rows.
function pairCorrelation(one: number, other: number): number {
  if (one === other) {
    return 1;
  }
  const low = Math.min(one, other);
  const high = Math.max(one, other);
  return Math.round((0.05 + ((low * 3 + high * 7) % 13) * 0.05) * 1e6) / 1e6;
}
