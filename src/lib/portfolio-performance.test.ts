// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { TransactionType } from "@/data/portfolio";

import type { EcbFxTable } from "./portfolio-fx";
import type { RawPerformanceInput } from "./portfolio-performance";

import {
  buildPerformanceBasis,
  evaluatePortfolioPerformance,
} from "./portfolio-performance";

function dayOf(iso: string): number {
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
}

function tx(
  overrides: Partial<RawPerformanceInput["transactions"][number]> & {
    readonly type: TransactionType;
  },
): RawPerformanceInput["transactions"][number] {
  return {
    accountId: undefined,
    amountMinor: 0,
    currency: "GBP",
    epochDay: dayOf("2026-01-15"),
    fxUnits: [],
    index: 0,
    otherAccountId: undefined,
    securityId: undefined,
    sharesScaled: 0,
    timestamp: 0,
    transferCreditMinor: overrides.amountMinor ?? 0,
    ...overrides,
  };
}

describe("buildPerformanceBasis and evaluatePortfolioPerformance", () => {
  it("returns empty performance when no dated transactions exist", () => {
    const basis = buildPerformanceBasis({
      cashAccounts: new Map([["cash-1", "GBP"]]),
      securities: new Map(),
      transactions: [
        tx({
          accountId: "cash-1",
          amountMinor: 100_000,
          epochDay: null,
          type: "deposit",
        }),
      ],
    });

    expect(basis.points).toStrictEqual([]);
    expect(evaluatePortfolioPerformance(basis, null)).toStrictEqual({
      fxStatus: { kind: "none" },
      isTruncatedHistory: false,
      points: [],
      summary: null,
      unpricedSecurities: [],
    });
  });

  it("tracks client-wide transferals, integer cash/shares, GBX scaling, leap-year month-ends, and ignores orphaned or security-transfer cash amounts", () => {
    const basis = buildPerformanceBasis({
      cashAccounts: new Map([
        ["cash-active", "GBP"],
        ["cash-pence", "gbx"],
        ["cash-retired", " gbp "],
      ]),
      securities: new Map([
        [
          "sec-gbp",
          {
            currency: "GBP",
            name: "Sterling Index",
            prices: [
              [dayOf("2024-01-31"), 10_000_000_000],
              [dayOf("2024-02-29"), 10_500_000_000],
              [dayOf("2024-03-15"), 11_000_000_000],
            ],
          },
        ],
        [
          "sec-gbx",
          {
            currency: "GBX",
            name: "Pence ETF",
            prices: [
              [dayOf("2024-01-20"), 25_000_000_000],
              [dayOf("2024-03-10"), 27_500_000_000],
            ],
          },
        ],
        [
          "sec-sold-out",
          {
            currency: "GBP",
            name: "Sold Security",
            prices: [
              [dayOf("2024-01-31"), 5_000_000_000],
              // Newer quote on a sold-out security must not extend asOf.
              [dayOf("2024-06-30"), 6_000_000_000],
            ],
          },
        ],
      ]),
      transactions: [
        // Undated opening deposit is folded in before first dated month.
        tx({
          accountId: "cash-retired",
          amountMinor: 10_000,
          epochDay: null,
          index: 0,
          type: "deposit",
        }),
        // Deposit into retired cash account (+£1,000), plus zero-amount deposit ignored.
        tx({
          accountId: "cash-retired",
          amountMinor: 100_000,
          epochDay: dayOf("2024-01-10"),
          index: 1,
          timestamp: 20,
          type: "deposit",
        }),
        tx({
          accountId: "cash-retired",
          amountMinor: 0,
          epochDay: dayOf("2024-01-10"),
          index: 2,
          timestamp: 10,
          type: "deposit",
        }),
        // Cash transfer from retired account to active account (£600): nets to 0 transferal.
        tx({
          accountId: "cash-retired",
          amountMinor: 60_000,
          epochDay: dayOf("2024-01-12"),
          index: 3,
          otherAccountId: "cash-active",
          type: "cash-transfer",
        }),
        // Purchase 5 shares of sec-gbp @ £100 = £500 from active cash.
        tx({
          accountId: "cash-active",
          amountMinor: 50_000,
          epochDay: dayOf("2024-01-15"),
          index: 4,
          securityId: "sec-gbp",
          sharesScaled: 500_000_000,
          type: "purchase",
        }),
        // Inbound delivery of 10 shares of sec-gbx priced in GBX (£250 transferal = 25,000p).
        tx({
          amountMinor: 2_500_000,
          currency: "gbx",
          epochDay: dayOf("2024-01-20"),
          index: 5,
          securityId: "sec-gbx",
          sharesScaled: 1_000_000_000,
          type: "inbound-delivery",
        }),
        // Buy and sell sec-sold-out completely within January (0 shares left at end).
        tx({
          accountId: "cash-active",
          amountMinor: 5000,
          epochDay: dayOf("2024-01-22"),
          index: 6,
          securityId: "sec-sold-out",
          sharesScaled: 100_000_000,
          type: "purchase",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 5000,
          epochDay: dayOf("2024-01-25"),
          index: 7,
          securityId: "sec-sold-out",
          sharesScaled: 100_000_000,
          type: "sale",
        }),
        // Orphaned purchase, orphaned deposit, and orphaned delivery targeting undeclared entities are ignored.
        tx({
          accountId: "cash-ghost",
          amountMinor: 99_900,
          epochDay: dayOf("2024-01-26"),
          index: 8,
          securityId: "sec-ghost",
          sharesScaled: 100_000_000,
          type: "purchase",
        }),
        tx({
          accountId: "cash-ghost",
          amountMinor: 75_000,
          epochDay: dayOf("2024-01-26"),
          index: 9,
          type: "deposit",
        }),
        tx({
          amountMinor: 75_000,
          epochDay: dayOf("2024-01-26"),
          index: 10,
          securityId: "sec-ghost",
          sharesScaled: 100_000_000,
          type: "inbound-delivery",
        }),
        // Security transfers with non-zero GBX and USD amounts do not affect cash, transferals, or foreignCurrencies.
        tx({
          amountMinor: 5_000_000,
          currency: "GBX",
          epochDay: dayOf("2024-01-26"),
          index: 11,
          securityId: "sec-gbp",
          sharesScaled: 500_000_000,
          type: "security-transfer",
        }),
        tx({
          amountMinor: 50_000,
          currency: "USD",
          epochDay: dayOf("2024-01-26"),
          index: 12,
          securityId: "sec-gbp",
          sharesScaled: 500_000_000,
          type: "security-transfer",
        }),
        // February: dividend (+£20), interest (+£5), tax refund (+£3), fee refund (+£2),
        // fee (-£4), tax (-£6), interest charge (-£1) -> net +£19 cash, 0 transferals!
        tx({
          accountId: "cash-active",
          amountMinor: 2000,
          epochDay: dayOf("2024-02-05"),
          index: 13,
          type: "dividend",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 500,
          epochDay: dayOf("2024-02-06"),
          index: 14,
          type: "interest",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 300,
          epochDay: dayOf("2024-02-07"),
          index: 15,
          type: "tax-refund",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 200,
          epochDay: dayOf("2024-02-08"),
          index: 16,
          type: "fee-refund",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 400,
          epochDay: dayOf("2024-02-09"),
          index: 17,
          type: "fee",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 600,
          epochDay: dayOf("2024-02-10"),
          index: 18,
          type: "tax",
        }),
        tx({
          accountId: "cash-active",
          amountMinor: 100,
          epochDay: dayOf("2024-02-11"),
          index: 19,
          type: "interest-charge",
        }),
        // Small GBX cash deposit (+£1.00 = 100p) and removal (-£100) + outbound delivery (-£50, 2 sh sec-gbx).
        tx({
          accountId: "cash-pence",
          amountMinor: 10_000,
          currency: "GBX",
          epochDay: dayOf("2024-02-12"),
          index: 20,
          type: "deposit",
        }),
        tx({
          accountId: "cash-retired",
          amountMinor: 10_000,
          epochDay: dayOf("2024-02-20"),
          index: 21,
          type: "removal",
        }),
        tx({
          amountMinor: 5000,
          epochDay: dayOf("2024-02-20"),
          index: 22,
          securityId: "sec-gbx",
          sharesScaled: 200_000_000,
          type: "outbound-delivery",
        }),
      ],
    });

    const result = evaluatePortfolioPerformance(basis, null);

    expect(basis.foreignCurrencies).toStrictEqual([]);
    expect(result.fxStatus).toStrictEqual({ kind: "none" });
    expect(result.isTruncatedHistory).toBe(false);
    expect(result.unpricedSecurities).toStrictEqual([]);
    // Jan 31: invested = 100 (undated) + 1000 + 250 = 1350;
    // cash = 100 + 1000 - 600 (retired=500) + 600 - 500 (active=100) = 600;
    // sec = 5*100 (500) + 10*250*0.01 (25) = 525 -> value = 1125; gain = -225.
    // Feb 29 (leap year!): invested = 1350 + 1 - 100 - 50 = 1201;
    // cash = 400 (retired) + 119 (active) + 1 (pence) = 520;
    // sec = 5*105 (525) + 8*250*0.01 (20) = 545 -> value = 1065; gain = -136.
    // Mar 15 (partial month from latest held quote!): invested = 1201;
    // cash = 520; sec = 5*110 (550) + 8*275*0.01 (22) = 572 -> value = 1092; gain = -109.
    expect(result.points).toStrictEqual([
      {
        date: "2024-01-31",
        gain: -225,
        invested: 1350,
        isPartialMonth: false,
        month: { month: 0, year: 2024 },
        value: 1125,
      },
      {
        date: "2024-02-29",
        gain: -136,
        invested: 1201,
        isPartialMonth: false,
        month: { month: 1, year: 2024 },
        value: 1065,
      },
      {
        date: "2024-03-15",
        gain: -109,
        invested: 1201,
        isPartialMonth: true,
        month: { month: 2, year: 2024 },
        value: 1092,
      },
    ]);
    expect(result.summary).toStrictEqual({
      asOf: "2024-03-15",
      currentValue: 1092,
      returnRate: -109 / 1201,
      totalGrowth: -109,
      totalInvested: 1201,
    });
  });

  it("applies ECB FX and interpolated transaction FX accurately across foreign holdings, overdrafts, foreign transferals, and partial coverage", () => {
    const basis = buildPerformanceBasis({
      cashAccounts: new Map([
        ["cash-eur", "EUR"],
        ["cash-gbp", "GBP"],
        ["cash-twd", "TWD"],
        ["cash-usd", "usd"],
        ["cash-xyz", "XYZ"],
      ]),
      securities: new Map([
        [
          "sec-empty-prices",
          { currency: "GBP", name: "Empty Quote Fund", prices: [] },
        ],
        [
          "sec-nocur",
          {
            currency: "",
            name: "Currencyless Fund",
            prices: [[dayOf("2026-01-31"), 1_000_000_000]],
          },
        ],
        [
          "sec-unpriced",
          {
            currency: "GBP",
            name: "Late Quote Fund",
            // Quote starts in February, so January is unpriced (£0) and February is £50.
            prices: [[dayOf("2026-02-15"), 5_000_000_000]],
          },
        ],
        [
          "sec-usd",
          {
            currency: "usd",
            name: "US Equity ETF",
            prices: [
              [dayOf("2026-01-31"), 10_000_000_000],
              [dayOf("2026-02-28"), 12_000_000_000],
            ],
          },
        ],
      ]),
      transactions: [
        // Undated USD deposit ($100) folded onto first dated transaction day (2026-01-10).
        tx({
          accountId: "cash-usd",
          amountMinor: 10_000,
          currency: "usd",
          epochDay: null,
          index: 0,
          type: "deposit",
        }),
        // Same-day cancelling EUR deposit/removal ($0 net) must NOT leak EUR into foreignCurrencies.
        tx({
          accountId: "cash-eur",
          amountMinor: 5000,
          currency: "EUR",
          epochDay: dayOf("2026-01-10"),
          index: 1,
          timestamp: 50,
          type: "deposit",
        }),
        tx({
          accountId: "cash-eur",
          amountMinor: 5000,
          currency: "EUR",
          epochDay: dayOf("2026-01-10"),
          index: 2,
          timestamp: 60,
          type: "removal",
        }),
        // Jan 10: USD deposit $500 + buy 5 sh sec-usd ($500) with gross unit (0.8) winning over later non-gross unit (0.99).
        tx({
          accountId: "cash-usd",
          amountMinor: 50_000,
          currency: "USD",
          epochDay: dayOf("2026-01-10"),
          fxUnits: [{ currency: "usd", isGross: true, rate: 0.8 }],
          index: 3,
          timestamp: 100,
          type: "deposit",
        }),
        tx({
          accountId: "cash-usd",
          amountMinor: 50_000,
          currency: "USD",
          epochDay: dayOf("2026-01-10"),
          fxUnits: [
            { currency: "USD", isGross: false, rate: 0.99 },
            { currency: "AUD", isGross: true, rate: 0.5 },
          ],
          index: 4,
          securityId: "sec-usd",
          sharesScaled: 500_000_000,
          timestamp: 200,
          type: "purchase",
        }),
        // Jan 15: TWD deposit (1,000) and removal (100) -> net 900 TWD; later gross unit (0.025) overwrites earlier non-gross (0.02).
        tx({
          accountId: "cash-twd",
          amountMinor: 100_000,
          currency: "TWD",
          epochDay: dayOf("2026-01-15"),
          fxUnits: [{ currency: "TWD", isGross: false, rate: 0.02 }],
          index: 5,
          timestamp: 100,
          type: "deposit",
        }),
        tx({
          accountId: "cash-twd",
          amountMinor: 10_000,
          currency: "TWD",
          epochDay: dayOf("2026-01-15"),
          fxUnits: [{ currency: "TWD", isGross: true, rate: 0.025 }],
          index: 6,
          timestamp: 200,
          type: "removal",
        }),
        // Jan 20: cross-currency GBP -> USD cash transfer (£100 -> $125), leaving -£100 GBP overdraft and $225 USD cash.
        tx({
          accountId: "cash-gbp",
          amountMinor: 10_000,
          currency: "GBP",
          epochDay: dayOf("2026-01-20"),
          index: 7,
          otherAccountId: "cash-usd",
          transferCreditMinor: 12_500,
          type: "cash-transfer",
        }),
        // Currency with zero FX observations anywhere (XYZ: 50 -> £0).
        tx({
          accountId: "cash-xyz",
          amountMinor: 5000,
          currency: "XYZ",
          epochDay: dayOf("2026-01-20"),
          index: 8,
          type: "deposit",
        }),
        // Holdings triggering unpriced & currencyless diagnostics in Jan.
        tx({
          amountMinor: 0,
          epochDay: dayOf("2026-01-20"),
          index: 9,
          securityId: "sec-nocur",
          sharesScaled: 100_000_000,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 0,
          epochDay: dayOf("2026-01-20"),
          index: 10,
          securityId: "sec-unpriced",
          sharesScaled: 100_000_000,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 0,
          epochDay: dayOf("2026-01-20"),
          index: 11,
          securityId: "sec-empty-prices",
          sharesScaled: 100_000_000,
          type: "inbound-delivery",
        }),
        // Feb 05: same-day cancelling USD deposit and removal ($100 in, $100 out -> net 0 coalesced out),
        // carrying a second USD tx FX observation (0.76) so Jan 31 interpolates linearly between Jan 10 (0.8) and Feb 05 (0.76).
        tx({
          accountId: "cash-usd",
          amountMinor: 10_000,
          currency: "USD",
          epochDay: dayOf("2026-02-05"),
          fxUnits: [{ currency: "USD", isGross: true, rate: 0.76 }],
          index: 12,
          type: "deposit",
        }),
        tx({
          accountId: "cash-usd",
          amountMinor: 10_000,
          currency: "USD",
          epochDay: dayOf("2026-02-05"),
          index: 13,
          type: "removal",
        }),
      ],
    });

    expect(basis.unpricedSecurities).toStrictEqual([
      "Currencyless Fund",
      "Empty Quote Fund",
      "Late Quote Fund",
    ]);
    expect(basis.foreignCurrencies).toStrictEqual(["TWD", "USD", "XYZ"]);
    expect(basis.txFxByCurrency).toStrictEqual(
      Object.fromEntries([
        ["TWD", [[dayOf("2026-01-15"), 0.025]]],
        [
          "USD",
          [
            [dayOf("2026-01-10"), 0.8],
            [dayOf("2026-02-05"), 0.76],
          ],
        ],
      ]),
    );
    expect(basis.foreignTransferals).toStrictEqual([
      { currency: "USD", epochDay: dayOf("2026-01-10"), signedMinor: 60_000 },
      { currency: "TWD", epochDay: dayOf("2026-01-15"), signedMinor: 90_000 },
      { currency: "XYZ", epochDay: dayOf("2026-01-20"), signedMinor: 5000 },
    ]);

    // Balances at Jan 31: GBP = -100, TWD = 900, USD = 5*100 + 225 = 725, XYZ = 50 (unconverted).
    // Balances at Feb 28: GBP = -100 + 50 (sec-unpriced) = -50, TWD = 900, USD = 5*120 + 225 = 825.
    // 1. ECB unavailable -> interpolated USD rate on Jan 31 = 0.8 + (0.76 - 0.8) * (21 / 26); Feb 28 carries 0.76 flat.
    const jan31UsdTxRate = 0.8 + ((0.76 - 0.8) * 21) / 26;
    const offlineJanValue =
      Math.round((-100 + 900 * 0.025 + 725 * jan31UsdTxRate) * 100) / 100;
    const offlineInvested = 600 * 0.8 + 900 * 0.025; // 480 + 22.5 = 502.5
    const offlineFebValue = -50 + 900 * 0.025 + 825 * 0.76; // -50 + 22.5 + 627 = 599.5

    const offline = evaluatePortfolioPerformance(basis, null);
    expect(offline.fxStatus).toStrictEqual({
      ecbAsOf: null,
      fallbackCurrencies: ["TWD", "USD"],
      isEcbUnavailable: true,
      kind: "fallback",
      latestTxFxDate: "2026-01-15",
      missingCurrencies: ["XYZ"],
    });
    expect(offline.points).toStrictEqual([
      {
        date: "2026-01-31",
        gain: Math.round((offlineJanValue - offlineInvested) * 100) / 100,
        invested: offlineInvested,
        isPartialMonth: false,
        month: { month: 0, year: 2026 },
        value: offlineJanValue,
      },
      {
        date: "2026-02-28",
        gain: Math.round((offlineFebValue - offlineInvested) * 100) / 100,
        invested: offlineInvested,
        isPartialMonth: false,
        month: { month: 1, year: 2026 },
        value: offlineFebValue,
      },
    ]);
    expect(offline.summary).toStrictEqual({
      asOf: "2026-02-28",
      currentValue: offlineFebValue,
      returnRate: (offlineFebValue - offlineInvested) / offlineInvested,
      totalGrowth: offlineFebValue - offlineInvested,
      totalInvested: offlineInvested,
    });

    // 2. Partial ECB (covers USD only: Jan 09=0.75, Feb 27=0.78; TWD uses tx FX 0.025; XYZ missing).
    const partialEcb: EcbFxTable = {
      byCurrency: Object.fromEntries([
        [
          "USD",
          [
            [dayOf("2026-01-09"), 0.75],
            [dayOf("2026-02-27"), 0.78],
          ] as const,
        ],
      ]),
    };
    const partialInvested = 600 * 0.75 + 900 * 0.025; // 450 + 22.5 = 472.5
    const partialJanValue = -100 + 900 * 0.025 + 725 * 0.75; // -100 + 22.5 + 543.75 = 466.25
    const partialFebValue = -50 + 900 * 0.025 + 825 * 0.78; // -50 + 22.5 + 643.5 = 616
    const partial = evaluatePortfolioPerformance(basis, partialEcb);
    expect(partial.fxStatus).toStrictEqual({
      ecbAsOf: "2026-02-27",
      fallbackCurrencies: ["TWD"],
      isEcbUnavailable: false,
      kind: "fallback",
      latestTxFxDate: "2026-01-15",
      missingCurrencies: ["XYZ"],
    });
    expect(partial.points).toStrictEqual([
      {
        date: "2026-01-31",
        gain: -6.25,
        invested: partialInvested,
        isPartialMonth: false,
        month: { month: 0, year: 2026 },
        value: partialJanValue,
      },
      {
        date: "2026-02-28",
        gain: 143.5,
        invested: partialInvested,
        isPartialMonth: false,
        month: { month: 1, year: 2026 },
        value: partialFebValue,
      },
    ]);
    expect(partial.summary).toStrictEqual({
      asOf: "2026-02-28",
      currentValue: 616,
      returnRate: 143.5 / 472.5,
      totalGrowth: 143.5,
      totalInvested: 472.5,
    });

    // 3. Full ECB coverage reports earliest last-observation date across covered currencies (catching discontinued series).
    const multiEcbBasis = buildPerformanceBasis({
      cashAccounts: new Map([
        ["cash-rub", "RUB"],
        ["cash-usd", "USD"],
      ]),
      securities: new Map(),
      transactions: [
        tx({
          accountId: "cash-usd",
          amountMinor: 100_000,
          currency: "USD",
          epochDay: dayOf("2026-02-15"),
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "cash-rub",
          amountMinor: 100_000,
          currency: "RUB",
          epochDay: dayOf("2026-02-15"),
          index: 1,
          type: "deposit",
        }),
      ],
    });
    const fullEcb = evaluatePortfolioPerformance(multiEcbBasis, {
      byCurrency: Object.fromEntries([
        ["RUB", [[dayOf("2022-03-01"), 0.01]] as const],
        [
          "USD",
          [
            [dayOf("2026-01-09"), 0.75],
            [dayOf("2026-02-27"), 0.78],
          ] as const,
        ],
      ]),
    });
    expect(fullEcb.fxStatus).toStrictEqual({
      ecbAsOf: "2022-03-01",
      kind: "ecb",
    });
    expect(fullEcb.points).toStrictEqual([
      {
        date: "2026-02-15",
        gain: 0,
        invested: 760,
        isPartialMonth: true,
        month: { month: 1, year: 2026 },
        value: 760,
      },
    ]);

    // 4. Zero-ECB-coverage portfolio (only non-ECB TWD) sets ecbAsOf: null while keeping isEcbUnavailable: false.
    const twdOnlyBasis = buildPerformanceBasis({
      cashAccounts: new Map([["cash-twd", "TWD"]]),
      securities: new Map(),
      transactions: [
        tx({
          accountId: "cash-twd",
          amountMinor: 100_000,
          currency: "TWD",
          epochDay: dayOf("2026-02-15"),
          fxUnits: [{ currency: "TWD", isGross: true, rate: 0.025 }],
          index: 0,
          type: "deposit",
        }),
      ],
    });
    const twdEvaluated = evaluatePortfolioPerformance(twdOnlyBasis, {
      byCurrency: {},
    });
    expect(twdEvaluated.fxStatus).toStrictEqual({
      ecbAsOf: null,
      fallbackCurrencies: ["TWD"],
      isEcbUnavailable: false,
      kind: "fallback",
      latestTxFxDate: "2026-02-15",
      missingCurrencies: [],
    });
  });

  it("truncates plotted history beyond a 1,200-month span while carrying pre-window balances and returns null returnRate when net invested <= 0", () => {
    const exactBoundary = buildPerformanceBasis({
      cashAccounts: new Map([["cash-gbp", "GBP"]]),
      securities: new Map(),
      transactions: [
        tx({
          accountId: "cash-gbp",
          amountMinor: 10_000,
          epochDay: dayOf("1926-06-30"),
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "cash-gbp",
          amountMinor: 10_000,
          epochDay: dayOf("2026-06-30"),
          index: 1,
          type: "removal",
        }),
      ],
    });
    expect(exactBoundary.isTruncatedHistory).toBe(false);
    expect(exactBoundary.points).toHaveLength(1201);
    const zeroInvested = evaluatePortfolioPerformance(exactBoundary, null);
    expect(zeroInvested.summary).toStrictEqual({
      asOf: "2026-06-30",
      currentValue: 0,
      returnRate: null,
      totalGrowth: 0,
      totalInvested: 0,
    });

    const basis = buildPerformanceBasis({
      cashAccounts: new Map([
        ["cash-gbp", "GBP"],
        ["cash-usd", "USD"],
      ]),
      securities: new Map([
        [
          "sec-old",
          {
            currency: "GBP",
            name: "Century Fund",
            prices: [[dayOf("1900-01-15"), 10_000_000_000]],
          },
        ],
      ]),
      transactions: [
        // 1900-01-15 USD deposit ($100) + GBP inbound delivery (2 sh @ £100 = £200) over 100 years before 2026-06-30.
        tx({
          accountId: "cash-usd",
          amountMinor: 10_000,
          currency: "USD",
          epochDay: dayOf("1900-01-15"),
          index: 0,
          type: "deposit",
        }),
        tx({
          amountMinor: 20_000,
          currency: "GBP",
          epochDay: dayOf("1900-01-15"),
          index: 1,
          securityId: "sec-old",
          sharesScaled: 200_000_000,
          type: "inbound-delivery",
        }),
        // 2026-06-30 large GBP removal leaving net invested negative.
        tx({
          accountId: "cash-gbp",
          amountMinor: 50_000,
          currency: "GBP",
          epochDay: dayOf("2026-06-30"),
          index: 2,
          type: "removal",
        }),
      ],
    });

    expect(basis.isTruncatedHistory).toBe(true);
    expect(basis.points).toHaveLength(1201);
    expect(basis.points[0]?.date).toBe("1926-06-30");
    expect(basis.points.at(-1)?.date).toBe("2026-06-30");
    expect(basis.foreignCurrencies).toStrictEqual(["USD"]);

    const result = evaluatePortfolioPerformance(basis, {
      byCurrency: Object.fromEntries([
        ["USD", [[dayOf("1999-01-04"), 0.8]] as const],
      ]),
    });

    expect(result.isTruncatedHistory).toBe(true);
    // Pre-window holdings (£200) and USD cash ($100 @ 0.8 = £80) carry cleanly into points[0].
    expect(result.points[0]).toStrictEqual({
      date: "1926-06-30",
      gain: 0,
      invested: 280,
      isPartialMonth: false,
      month: { month: 5, year: 1926 },
      value: 280,
    });
    expect(result.summary).toStrictEqual({
      asOf: "2026-06-30",
      currentValue: -220,
      returnRate: null,
      totalGrowth: 0,
      totalInvested: -220,
    });
  });

  it("sorts equal-day foreign transferals deterministically and handles fallback with no tx FX dates", () => {
    const basis = buildPerformanceBasis({
      cashAccounts: new Map([
        ["cash-a", "AAA"],
        ["cash-b", "BBB"],
      ]),
      securities: new Map(),
      transactions: [
        tx({
          accountId: "cash-b",
          amountMinor: 10_000,
          currency: "BBB",
          epochDay: dayOf("2026-05-15"),
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "cash-a",
          amountMinor: 10_000,
          currency: "AAA",
          epochDay: dayOf("2026-05-15"),
          index: 1,
          type: "deposit",
        }),
      ],
    });

    expect(basis.foreignTransferals.map((ft) => ft.currency)).toStrictEqual([
      "AAA",
      "BBB",
    ]);
    const evaluated = evaluatePortfolioPerformance(basis, null);
    expect(evaluated.fxStatus).toStrictEqual({
      ecbAsOf: null,
      fallbackCurrencies: [],
      isEcbUnavailable: true,
      kind: "fallback",
      latestTxFxDate: null,
      missingCurrencies: ["AAA", "BBB"],
    });
  });
});
