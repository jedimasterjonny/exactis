// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { PortfolioIrr } from "@/data/portfolio";
import type {
  IrrClient,
  IrrSecurity,
  IrrTransaction,
} from "@/lib/portfolio-irr";

import {
  calculateIrr,
  clientIrr,
  dayBefore,
  earliestTransactionDate,
  overallClientIrr,
} from "./portfolio-irr";

const shareScale = 1e8;

function handComputedClient(options?: {
  readonly hasTransfer?: boolean;
  readonly isSaleTaxAsFee?: boolean;
}): IrrClient {
  const isSaleTaxAsFee = options?.isSaleTaxAsFee ?? false;
  const hasTransfer = options?.hasTransfer ?? false;
  const security: IrrSecurity = {
    currency: "EUR",
    id: "sec-1",
    prices: [
      { closeScaled: 40 * shareScale, date: "2020-07-01" },
      { closeScaled: 50 * shareScale, date: "2020-12-31" },
      { closeScaled: 60 * shareScale, date: "2021-03-01" },
      { closeScaled: 70 * shareScale, date: "2021-09-01" },
      { closeScaled: 80 * shareScale, date: "2022-12-31" },
    ],
  };

  const transactions: IrrTransaction[] = [
    tx({
      accountId: "acc-1",
      amountMinor: 1_000_000,
      currency: "EUR",
      date: "2020-06-01",
      index: 0,
      type: "deposit",
    }),
    tx({
      accountId: "acc-1",
      amountMinor: 401_000,
      currency: "EUR",
      date: "2020-07-01",
      feesMinor: 1000,
      index: 1,
      portfolioId: "port-1",
      securityId: "sec-1",
      sharesScaled: 100 * shareScale,
      type: "purchase",
    }),
    tx({
      accountId: "acc-1",
      amountMinor: 301_200,
      currency: "EUR",
      date: "2021-03-01",
      feesMinor: 1200,
      index: 2,
      portfolioId: "port-1",
      securityId: "sec-1",
      sharesScaled: 50 * shareScale,
      type: "purchase",
    }),
    tx({
      accountId: "acc-1",
      amountMinor: 12_000,
      currency: "EUR",
      date: "2021-06-01",
      index: 3,
      securityId: "sec-1",
      taxesMinor: 3000,
      type: "dividend",
    }),
    tx({
      accountId: "acc-1",
      amountMinor: 830_000,
      currency: "EUR",
      date: "2021-09-01",
      feesMinor: isSaleTaxAsFee ? 10_000 : 2000,
      index: 4,
      portfolioId: "port-1",
      securityId: "sec-1",
      sharesScaled: 120 * shareScale,
      taxesMinor: isSaleTaxAsFee ? 0 : 8000,
      type: "sale",
    }),
    tx({
      accountId: "acc-1",
      amountMinor: 500_000,
      currency: "EUR",
      date: "2021-12-31",
      index: 5,
      type: "deposit",
    }),
    ...(hasTransfer
      ? [
          tx({
            amountMinor: 210_000,
            currency: "EUR",
            date: "2022-02-01",
            index: 6,
            otherPortfolioId: "port-2",
            portfolioId: "port-1",
            securityId: "sec-1",
            sharesScaled: 30 * shareScale,
            type: "security-transfer",
          }),
        ]
      : []),
    tx({
      accountId: "acc-1",
      amountMinor: 1500,
      currency: "EUR",
      date: "2022-06-01",
      index: 7,
      type: "fee",
    }),
  ];

  return {
    accounts: [{ currency: "EUR", id: "acc-1" }],
    baseCurrency: "EUR",
    portfolios: hasTransfer
      ? [{ id: "port-1" }, { id: "port-2" }]
      : [{ id: "port-1" }],
    securities: [security],
    transactions,
  };
}

function readyRate(
  result: PortfolioIrr,
  expected: { readonly currency: string; readonly since: string },
): number {
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") {
    return Number.NaN;
  }
  expect({ currency: result.currency, since: result.since }).toStrictEqual(
    expected,
  );
  return result.rate;
}

function tx(
  overrides: Partial<IrrTransaction> &
    Pick<IrrTransaction, "date" | "type"> & { readonly amountMinor?: number },
): IrrTransaction {
  const { date, type, ...rest } = overrides;
  return {
    amountMinor: 0,
    currency: "GBP",
    date,
    feesMinor: 0,
    fxUnits: [],
    index: 0,
    sharesScaled: 0,
    taxesMinor: 0,
    timestamp: Date.parse(`${date}T00:00:00Z`) / 1000,
    type,
    ...rest,
  };
}

describe("calculateIrr", () => {
  it("matches upstream IRRTest simple Excel XIRR case", () => {
    const rate = calculateIrr(["2010-01-01", "2010-12-31"], [-200, 210]);
    expect(rate).not.toBeNull();
    expect(rate).toBeCloseTo(0.050_140_75, 8);
  });

  it("matches upstream IRRTest complex slow-curve Excel XIRR case", () => {
    const rate = calculateIrr(
      [
        "2002-11-30",
        "2007-06-11",
        "2008-05-11",
        "2009-05-01",
        "2010-06-01",
        "2011-05-02",
        "2012-04-30",
        "2012-12-06",
      ],
      [-4398, 200, 270, 280, 280, 300, 330, 14_508],
    );
    expect(rate).not.toBeNull();
    expect(rate).toBeCloseTo(0.144_462_996_7, 4);
  });

  it("matches upstream IRRTest issue #1904 small convergence interval", () => {
    const rate = calculateIrr(
      ["2019-05-24", "2020-01-13", "2020-06-29"],
      [-1560.94, -1160, 42.8],
    );
    expect(rate).not.toBeNull();
    expect(rate).toBeCloseTo(-0.999_251_643, 6);
  });

  it("handles zero return, exact bisection midpoint hits, unsorted dates, duplicate terminal flows, leap years, and extreme short horizons", () => {
    expect(
      calculateIrr(["2021-01-01", "2022-01-01"], [-1000, 1000]),
    ).toBeCloseTo(0, 7);
    // Exact 50% loss over 365 days hits f(0.5) === 0 on the first bisection step.
    expect(calculateIrr(["2021-01-01", "2022-01-01"], [-100, 50])).toBeCloseTo(
      -0.5,
      7,
    );
    // Unsorted dates produce the same XIRR as sorted dates.
    expect(calculateIrr(["2026-01-01", "2025-01-01"], [110, -100])).toBeCloseTo(
      0.1,
      6,
    );
    // Duplicate flows on the final day sum together for fLeft's lim_{r->0+} sign.
    expect(
      calculateIrr(
        ["2025-01-01", "2025-07-01", "2026-01-01", "2026-01-01"],
        [-100, 150, -50, 20],
      ),
    ).toBeCloseTo(
      calculateIrr(
        ["2025-01-01", "2025-07-01", "2026-01-01"],
        [-100, 150, -30],
      ) ?? Number.NaN,
      6,
    );
    // Leap-year Actual/365: 366 days from 2024-01-01 to 2025-01-01 annualises 10% to 1.1^(365/366) - 1.
    expect(calculateIrr(["2024-01-01", "2025-01-01"], [-100, 110])).toBeCloseTo(
      1.1 ** (365 / 366) - 1,
      8,
    );
    // Short-horizon +5% over 2 days converges cleanly to ~7,361.87 (736,186.91% a year).
    expect(calculateIrr(["2025-01-01", "2025-01-03"], [-100, 105])).toBeCloseTo(
      1.05 ** (365 / 2) - 1,
      2,
    );
  });

  it("returns null for empty, mismatched, same-sign, or non-convergent cash flows", () => {
    expect(calculateIrr([], [])).toBeNull();
    expect(calculateIrr(["2021-01-01", "2022-01-01"], [-100])).toBeNull();
    expect(calculateIrr(["2021-01-01"], [-100, 110])).toBeNull();
    expect(calculateIrr(["2021-01-01"], [-100])).toBeNull();
    expect(calculateIrr(["2021-01-01", "2021-01-01"], [-100, 100])).toBeNull();
    expect(calculateIrr(["2021-01-01", "2022-01-01"], [-100, -50])).toBeNull();
    // Hits the 500-iteration limit without meeting newtonStop (matching upstream NewtonGoalSeek).
    expect(calculateIrr(["2025-01-01", "2025-01-02"], [-100, 110])).toBeNull();
  });
});

describe("dayBefore and earliestTransactionDate", () => {
  it("steps back one UTC calendar day across month, year, and leap boundaries", () => {
    expect(dayBefore("2024-03-01")).toBe("2024-02-29");
    expect(dayBefore("2024-02-29")).toBe("2024-02-28");
    expect(dayBefore("2025-01-01")).toBe("2024-12-31");
  });

  it("finds the earliest client-owned transaction on or before today across all reference fields", () => {
    const client: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [],
      transactions: [
        // Unrelated transaction referencing unknown accounts/portfolios is ignored.
        tx({
          accountId: "acc-other",
          amountMinor: 100,
          date: "2018-01-01",
          index: 0,
          type: "deposit",
        }),
        // Future transaction after today is ignored.
        tx({
          accountId: "acc-1",
          amountMinor: 100,
          date: "2026-12-01",
          index: 1,
          type: "deposit",
        }),
        tx({
          amountMinor: 100,
          date: "2023-05-10",
          index: 2,
          otherPortfolioId: "port-1",
          portfolioId: "port-ext",
          type: "security-transfer",
        }),
        tx({
          accountId: "acc-ext",
          amountMinor: 100,
          date: "2022-03-15",
          index: 3,
          otherAccountId: "acc-1",
          type: "cash-transfer",
        }),
        tx({
          amountMinor: 100,
          date: "2024-01-01",
          index: 4,
          portfolioId: "port-1",
          type: "inbound-delivery",
        }),
      ],
    };

    expect(earliestTransactionDate(client, "2026-09-25")).toBe("2022-03-15");
    expect(earliestTransactionDate(client, "2020-01-01")).toBeNull();
  });
});

describe("clientIrr and overallClientIrr", () => {
  it("matches upstream HandComputedPortfolioTest across full period, consecutive sub-period, portfolio transfers, and sale taxes", () => {
    const expectedIrr =
      (-5000 + Math.sqrt(5000 * 5000 + 4 * 10_990 * 18_783)) / (2 * 10_990) - 1;
    const base = clientIrr(
      handComputedClient(),
      { end: "2022-12-31", start: "2020-12-31" },
      "2023-06-01",
    );
    expect(
      readyRate(base, { currency: "EUR", since: "2020-12-31" }),
    ).toBeCloseTo(expectedIrr, 7);

    const secondYear = clientIrr(
      handComputedClient(),
      { end: "2022-12-31", start: "2021-12-31" },
      "2023-06-01",
    );
    expect(
      secondYear.kind === "ready" ? secondYear.rate : Number.NaN,
    ).toBeCloseTo(285 / 18_498, 7);

    const withTransfer = clientIrr(
      handComputedClient({ hasTransfer: true }),
      { end: "2022-12-31", start: "2020-12-31" },
      "2023-06-01",
    );
    expect(
      withTransfer.kind === "ready" ? withTransfer.rate : Number.NaN,
    ).toBeCloseTo(expectedIrr, 7);

    const withSaleTaxAsFee = clientIrr(
      handComputedClient({ isSaleTaxAsFee: true }),
      { end: "2022-12-31", start: "2020-12-31" },
      "2023-06-01",
    );
    expect(
      withSaleTaxAsFee.kind === "ready" ? withSaleTaxAsFee.rate : Number.NaN,
    ).toBeCloseTo(expectedIrr, 7);
  });

  it("caps future end dates to today matching upstream issue #463", () => {
    const client: IrrClient = {
      accounts: [{ currency: "EUR", id: "acc-1" }],
      baseCurrency: "EUR",
      portfolios: [{ id: "port-1" }],
      securities: [
        {
          currency: "EUR",
          id: "sec-1",
          prices: [
            { closeScaled: 100 * shareScale, date: "2024-03-11" },
            { closeScaled: 110 * shareScale, date: "2024-05-10" },
          ],
        },
      ],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          currency: "EUR",
          date: "2024-03-11",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          currency: "EUR",
          date: "2024-03-11",
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-1",
          sharesScaled: 10 * shareScale,
          type: "purchase",
        }),
      ],
    };

    const currentYear = clientIrr(
      client,
      { end: "2024-12-31", start: "2023-12-31" },
      "2024-05-10",
    );
    const untilToday = clientIrr(
      client,
      { end: "2024-05-10", start: "2023-12-31" },
      "2024-05-10",
    );

    expect(currentYear).toStrictEqual(untilToday);
    expect(
      currentYear.kind === "ready" ? currentYear.rate : Number.NaN,
    ).toBeCloseTo(1.1 ** (365 / 60) - 1, 6);
  });

  it("treats cross-currency cash transfers as internal FX gains matching ClientPerformanceSnapshotTest", () => {
    const client: IrrClient = {
      accounts: [
        { currency: "EUR", id: "acc-eur" },
        { currency: "USD", id: "acc-usd" },
      ],
      baseCurrency: "EUR",
      portfolios: [],
      securities: [
        // Security-based FX pair: 1 EUR = 1.1588 USD on 2015-01-16.
        {
          currency: "EUR",
          id: "fx-eur-usd",
          prices: [
            {
              closeScaled: Math.round(1.2043 * shareScale),
              date: "2015-01-02",
            },
            {
              closeScaled: Math.round(1.1588 * shareScale),
              date: "2015-01-16",
            },
          ],
          targetCurrency: "USD",
        },
      ],
      transactions: [
        tx({
          accountId: "acc-eur",
          amountMinor: 100_000,
          currency: "EUR",
          date: "2015-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-eur",
          amountMinor: 100_000,
          currency: "EUR",
          date: "2015-01-02",
          grossValueFx: {
            amountMinor: 100_000,
            currency: "EUR",
            fxAmountMinor: 130_000,
            fxCurrency: "USD",
          },
          index: 1,
          otherAccountId: "acc-usd",
          type: "cash-transfer",
        }),
      ],
    };

    const result = clientIrr(
      client,
      { end: "2015-01-16", start: "2015-01-01" },
      "2015-01-16",
    );
    const fin = Math.round(130_000 / 1.1588);
    expect(result.kind === "ready" ? result.rate : Number.NaN).toBeCloseTo(
      (fin / 100_000) ** (365 / 15) - 1,
      4,
    );
  });

  it("merges fractional shares into a joint portfolio, handles GBX subunits, latest quote precedence, and transaction price fallbacks", () => {
    const client: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-gbp" }],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-a" }, { id: "port-b" }],
      securities: [
        // Odd 251p latest quote distinguishes merged joint valuation (£2.51) from per-portfolio HALF_DOWN (£2.50).
        {
          currency: "GBX",
          id: "sec-gbx",
          latest: { closeScaled: 251 * shareScale, date: "2026-01-01" },
          prices: [{ closeScaled: 200 * shareScale, date: "2025-01-01" }],
        },
        // Unquoted security falls back to last transaction gross price per share (fees + taxes).
        { currency: "GBP", id: "sec-unquoted", prices: [] },
        // Security priced only via latest quote.
        {
          currency: "GBP",
          id: "sec-latest-only",
          latest: { closeScaled: 120 * shareScale, date: "2025-06-01" },
          prices: [],
        },
      ],
      transactions: [
        // Delivery carrying an accountId has no cash balance effect (accountCashSigns undefined).
        tx({
          accountId: "acc-gbp",
          amountMinor: 100,
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-a",
          securityId: "sec-gbx",
          sharesScaled: 0.5 * shareScale,
          type: "inbound-delivery",
        }),
        // Earlier transaction placed after a later one in input order exercises lastTx comparison false branch.
        tx({
          amountMinor: 100,
          date: "2024-12-31",
          index: 1,
          portfolioId: "port-b",
          securityId: "sec-gbx",
          sharesScaled: 0.5 * shareScale,
          type: "inbound-delivery",
        }),
        // Purchase of sec-unquoted and partial sale with fee + tax so fallback uses sale gross price (£20/share).
        tx({
          accountId: "acc-gbp",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 2,
          type: "deposit",
        }),
        tx({
          accountId: "acc-gbp",
          amountMinor: 10_000,
          date: "2025-01-01",
          feesMinor: 0,
          index: 3,
          portfolioId: "port-a",
          securityId: "sec-unquoted",
          sharesScaled: 10 * shareScale,
          type: "purchase",
        }),
        tx({
          accountId: "acc-gbp",
          amountMinor: 9900,
          date: "2025-07-01",
          feesMinor: 50,
          index: 4,
          portfolioId: "port-a",
          securityId: "sec-unquoted",
          sharesScaled: 5 * shareScale,
          taxesMinor: 50,
          type: "sale",
        }),
        // Inbound delivery of 1 share of sec-latest-only worth £100 -> £120.
        tx({
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 5,
          portfolioId: "port-a",
          securityId: "sec-latest-only",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
        // Internal cash transfer between same client account has no external cash flow effect.
        tx({
          accountId: "acc-gbp",
          amountMinor: 0,
          date: "2025-03-01",
          index: 6,
          otherAccountId: "acc-gbp",
          type: "cash-transfer",
        }),
      ],
    };

    const result = overallClientIrr(client, "2026-01-01");
    // Inflows: £1 on 2024-12-31 + £201 on 2025-01-01; end value £99 + £2.51 + £100 + £120 = £321.51.
    const expected = calculateIrr(
      ["2024-12-31", "2025-01-01", "2025-01-01", "2025-01-01", "2026-01-01"],
      [-1, -1, -100, -100, 321.51],
    );
    expect(
      readyRate(result, { currency: "GBP", since: "2024-12-31" }),
    ).toBeCloseTo(expected ?? Number.NaN, 6);

    // Historical valuation BEFORE latest.date uses the historic quote (200p), not latest (251p),
    // and latest.date === lastHistoric.date prefers latest.
    const beforeLatest = clientIrr(
      {
        accounts: [],
        baseCurrency: "GBP",
        portfolios: [{ id: "port-a" }],
        securities: [
          {
            currency: "GBX",
            id: "sec-gbx",
            latest: { closeScaled: 251 * shareScale, date: "2026-01-01" },
            prices: [{ closeScaled: 200 * shareScale, date: "2025-01-01" }],
          },
        ],
        transactions: [
          tx({
            amountMinor: 100,
            date: "2025-01-01",
            index: 0,
            portfolioId: "port-a",
            securityId: "sec-gbx",
            sharesScaled: 1 * shareScale,
            type: "inbound-delivery",
          }),
        ],
      },
      { end: "2025-07-01", start: "2024-12-31" },
      "2026-01-01",
    );
    expect(
      readyRate(beforeLatest, { currency: "GBP", since: "2025-01-01" }),
    ).toBeCloseTo(2 ** (365 / 181) - 1, 6);

    const tieLatest = clientIrr(
      {
        accounts: [],
        baseCurrency: "GBP",
        portfolios: [{ id: "port-a" }],
        securities: [
          {
            currency: "GBP",
            id: "sec-tie",
            latest: { closeScaled: 120 * shareScale, date: "2026-01-01" },
            prices: [{ closeScaled: 100 * shareScale, date: "2026-01-01" }],
          },
        ],
        transactions: [
          tx({
            amountMinor: 10_000,
            date: "2025-01-01",
            index: 0,
            portfolioId: "port-a",
            securityId: "sec-tie",
            sharesScaled: 1 * shareScale,
            type: "inbound-delivery",
          }),
        ],
      },
      { end: "2026-01-01", start: "2024-12-31" },
      "2026-01-01",
    );
    expect(
      readyRate(tieLatest, { currency: "GBP", since: "2025-01-01" }),
    ).toBeCloseTo(0.2, 6);
  });

  it("handles historical quote selection before first quote, intermediate dates, stale latest quotes, and chained FX rates", () => {
    const client: IrrClient = {
      accounts: [
        { currency: "GBP", id: "acc-gbp" },
        { currency: "CHF", id: "acc-empty-chf" },
      ],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [
        // Stale latest quote is ignored when lastHistoric is newer.
        {
          currency: "USD",
          id: "sec-usd",
          latest: { closeScaled: 999 * shareScale, date: "2025-02-01" },
          prices: [
            { closeScaled: 100 * shareScale, date: "2025-03-01" },
            { closeScaled: 120 * shareScale, date: "2025-06-01" },
            { closeScaled: 150 * shareScale, date: "2025-12-01" },
          ],
        },
        // Unpriced FX security with same base/term is ignored by graph builder.
        { currency: "GBP", id: "fx-noop", prices: [], targetCurrency: "GBP" },
      ],
      transactions: [
        tx({
          accountId: "acc-gbp",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        // Purchase USD security on 2025-01-10: fee FX unit overridden by gross FX unit on same day (0.80 GBP/USD).
        tx({
          accountId: "acc-gbp",
          amountMinor: 8000,
          date: "2025-01-10",
          fxUnits: [
            {
              amountMinor: 100,
              currency: "GBP",
              fxAmountMinor: 200,
              fxCurrency: "USD",
              isGross: false,
            },
            {
              amountMinor: 8000,
              currency: "GBP",
              fxAmountMinor: 10_000,
              fxCurrency: "USD",
              isGross: true,
            },
            // Invalid / same-currency units are skipped.
            {
              amountMinor: 0,
              currency: "GBP",
              fxAmountMinor: 100,
              fxCurrency: "USD",
              isGross: true,
            },
            {
              amountMinor: 100,
              currency: "GBP",
              fxAmountMinor: 100,
              fxCurrency: "GBP",
              isGross: true,
            },
          ],
          grossValueFx: {
            amountMinor: 8000,
            currency: "GBP",
            fxAmountMinor: 10_000,
            fxCurrency: "USD",
          },
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-usd",
          sharesScaled: 1 * shareScale,
          type: "purchase",
        }),
        // Later USD->GBP rate on 2025-09-01 (0.75 GBP/USD).
        tx({
          accountId: "acc-gbp",
          amountMinor: 750,
          date: "2025-09-01",
          fxUnits: [
            {
              amountMinor: 750,
              currency: "GBP",
              fxAmountMinor: 1000,
              fxCurrency: "USD",
              isGross: true,
            },
          ],
          index: 2,
          type: "dividend",
        }),
        // Earlier transaction placed later in input order to cover datedRateAt earliest update.
        tx({
          accountId: "acc-gbp",
          amountMinor: 100,
          date: "2024-12-01",
          fxUnits: [
            {
              amountMinor: 85,
              currency: "GBP",
              fxAmountMinor: 100,
              fxCurrency: "USD",
              isGross: true,
            },
          ],
          index: 3,
          type: "interest",
        }),
      ],
    };

    // Start 2025-02-01 precedes first quote (2025-03-01 -> $100) and uses 2025-01-10 FX (0.80 -> £80).
    // End 2025-08-01 picks intermediate quote (2025-06-01 -> $120) and 2025-01-10 FX (0.80 -> £96).
    const midYear = clientIrr(
      client,
      { end: "2025-08-01", start: "2025-02-01" },
      "2026-01-01",
    );
    // Start assets: cash £21 + sec £80 = £101; end assets: cash £21 + sec £96 = £117.
    expect(
      readyRate(midYear, { currency: "GBP", since: "2025-02-01" }),
    ).toBeCloseTo((117 / 101) ** (365 / 181) - 1, 6);

    // Valuation before all FX rates falls back to earliest rate (2024-12-01: 0.85 -> £85 start).
    const beforeAllFx = clientIrr(
      {
        ...client,
        transactions: [
          tx({
            accountId: "acc-gbp",
            amountMinor: 10_000,
            date: "2024-06-01",
            index: 0,
            portfolioId: "port-1",
            securityId: "sec-usd",
            sharesScaled: 1 * shareScale,
            type: "inbound-delivery",
          }),
          ...client.transactions,
        ],
      },
      { end: "2025-12-31", start: "2024-10-01" },
      "2026-01-01",
    );
    // Start 2024-10-01: 1 share @ $100 * 0.85 = £85; 2025-01-01 deposit £100; end 2025-12-31: £28.50 + 2 * $150 * 0.75 = £253.50.
    expect(
      readyRate(beforeAllFx, { currency: "GBP", since: "2024-10-01" }),
    ).toBeCloseTo(
      calculateIrr(
        ["2024-10-01", "2025-01-01", "2025-12-31"],
        [-85, -100, 253.5],
      ) ?? Number.NaN,
      6,
    );

    const lateYear = clientIrr(
      client,
      { end: "2025-12-31", start: "2025-08-01" },
      "2026-01-01",
    );
    // Start assets: cash £21 + sec ($120 * 0.80 = £96) = £117
    // End assets: cash £21 + £7.50 = £28.50 + sec ($150 * 0.75 = £112.50) = £141
    expect(
      readyRate(lateYear, { currency: "GBP", since: "2025-08-01" }),
    ).toBeCloseTo((141 / 117) ** (365 / 152) - 1, 6);
  });

  it("prefers fxRateToBase, keeps gross-over-fee precedence across same-day transactions, and updates earliest FX seed", () => {
    // 1) Small foreign dividend with exact fxRateToBase (0.7845) must not use rounded 1 / 2 = 0.50.
    const exactRateClient: IrrClient = {
      accounts: [{ currency: "USD", id: "acc-usd" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-usd",
          amountMinor: 100_000,
          currency: "USD",
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 80_000,
              currency: "GBP",
              fxAmountMinor: 100_000,
              fxCurrency: "USD",
              fxRateToBase: 0.8,
              isGross: true,
            },
          ],
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-usd",
          amountMinor: 2,
          currency: "USD",
          date: "2025-12-31",
          fxUnits: [
            {
              amountMinor: 1,
              currency: "GBP",
              fxAmountMinor: 2,
              fxCurrency: "USD",
              fxRateToBase: 0.7845,
              isGross: true,
            },
          ],
          index: 1,
          type: "dividend",
        }),
      ],
    };
    // Deposit £800.00 on 2025-01-01; end cash $1,000.02 * 0.7845 = 78451.569 -> HALF_DOWN 78452 (£784.52).
    expect(
      readyRate(overallClientIrr(exactRateClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(784.52 / 800 - 1, 6);

    // 2) Cross-transaction same-day gross-over-fee precedence AND earliest-date seed update:
    // tx0 (fee 0.50) + tx1 (gross 0.80) + tx2 (later same-day fee 1.20) all on 2025-01-10.
    // Earliest seed and 2025-01-10 lookup must both resolve to 0.80, giving 0% return on flat USD cash.
    const precedenceClient: IrrClient = {
      accounts: [{ currency: "USD", id: "acc-usd" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-usd",
          amountMinor: 10_000,
          currency: "USD",
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-usd",
          amountMinor: 0,
          currency: "USD",
          date: "2025-01-10",
          fxUnits: [
            {
              amountMinor: 1,
              currency: "GBP",
              fxAmountMinor: 2,
              fxCurrency: "USD",
              isGross: false,
            },
            {
              amountMinor: 8000,
              currency: "GBP",
              fxAmountMinor: 10_000,
              fxCurrency: "USD",
              isGross: true,
            },
          ],
          index: 1,
          timestamp: Date.parse("2025-01-10T09:00:00Z") / 1000,
          type: "fee",
        }),
        tx({
          accountId: "acc-usd",
          amountMinor: 0,
          currency: "USD",
          date: "2025-01-10",
          fxUnits: [
            {
              amountMinor: 120,
              currency: "GBP",
              fxAmountMinor: 100,
              fxCurrency: "USD",
              isGross: false,
            },
          ],
          index: 2,
          timestamp: Date.parse("2025-01-10T10:00:00Z") / 1000,
          type: "tax",
        }),
      ],
    };
    expect(
      readyRate(overallClientIrr(precedenceClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(0, 6);
  });

  it("handles deliveries, removals, single-sided security transfers, cross-currency fallback prices, and BigInt/HALF_DOWN rounding ties", () => {
    // 1) Outbound delivery, removal, and single-sided security transfers (in and out) + closed positions.
    const client: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [
        { currency: "USD", id: "sec-usd-gross", prices: [] },
        { currency: "USD", id: "sec-usd-conv", prices: [] },
        { currency: "GBP", id: "sec-closed", prices: [] },
      ],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        // Single-sided transfer IN (otherPortfolioId is in client, portfolioId is outside) -> inflow.
        tx({
          amountMinor: 50_000,
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 50_000,
              currency: "GBP",
              fxAmountMinor: 62_500,
              fxCurrency: "USD",
              isGross: true,
            },
          ],
          grossValueFx: {
            amountMinor: 50_000,
            currency: "GBP",
            fxAmountMinor: 62_500,
            fxCurrency: "USD",
          },
          index: 1,
          otherPortfolioId: "port-1",
          portfolioId: "external-port",
          securityId: "sec-usd-gross",
          sharesScaled: 5 * shareScale,
          type: "security-transfer",
        }),
        // Purchase of sec-usd-conv without grossValueFx (falls back to converter GBP -> USD).
        tx({
          accountId: "acc-1",
          amountMinor: 40_000,
          date: "2025-01-01",
          index: 2,
          portfolioId: "port-1",
          securityId: "sec-usd-conv",
          sharesScaled: 3 * shareScale,
          type: "purchase",
        }),
        // Deliver in and out sec-closed so net shares = 0 (skipped in valuation) and exercises outbound-delivery flow.
        tx({
          amountMinor: 10_000,
          date: "2025-02-01",
          index: 3,
          portfolioId: "port-1",
          securityId: "sec-closed",
          sharesScaled: 2 * shareScale,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 10_000,
          date: "2025-03-01",
          index: 4,
          portfolioId: "port-1",
          securityId: "sec-closed",
          sharesScaled: 2 * shareScale,
          type: "outbound-delivery",
        }),
        // Single-sided transfer OUT (portfolioId in client, otherPortfolioId outside) -> outflow, carrying grossValueFx.
        tx({
          amountMinor: 10_000,
          date: "2025-06-01",
          grossValueFx: {
            amountMinor: 10_000,
            currency: "GBP",
            fxAmountMinor: 12_500,
            fxCurrency: "USD",
          },
          index: 5,
          otherPortfolioId: "external-port",
          portfolioId: "port-1",
          securityId: "sec-usd-gross",
          sharesScaled: 1 * shareScale,
          type: "security-transfer",
        }),
        // Transfer between two external portfolios is ignored.
        tx({
          amountMinor: 99_999,
          date: "2025-06-01",
          index: 6,
          otherPortfolioId: "ext-2",
          portfolioId: "ext-1",
          securityId: "sec-usd-gross",
          sharesScaled: 1 * shareScale,
          type: "security-transfer",
        }),
        // Removal + refunds/charges.
        tx({
          accountId: "acc-1",
          amountMinor: 20_000,
          date: "2025-07-01",
          index: 7,
          type: "removal",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 500,
          date: "2025-08-01",
          index: 8,
          type: "fee-refund",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 200,
          date: "2025-08-02",
          index: 9,
          type: "interest-charge",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 300,
          date: "2025-08-03",
          index: 10,
          type: "tax",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 400,
          date: "2025-08-04",
          index: 11,
          type: "tax-refund",
        }),
        // External deposit/removal/delivery referencing unknown accounts are ignored.
        tx({
          accountId: "unknown-acc",
          amountMinor: 99_999,
          date: "2025-08-05",
          index: 12,
          type: "deposit",
        }),
        tx({
          accountId: "unknown-acc",
          amountMinor: 99_999,
          date: "2025-08-05",
          index: 13,
          type: "removal",
        }),
        tx({
          amountMinor: 99_999,
          date: "2025-08-05",
          index: 14,
          portfolioId: "unknown-port",
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 99_999,
          date: "2025-08-05",
          index: 15,
          portfolioId: "unknown-port",
          type: "outbound-delivery",
        }),
      ],
    };

    const res = overallClientIrr(client, "2026-01-01");
    // Flows: -1000, -500 (2025-01-01), -100 (02-01), +100 (03-01), +100 (06-01), +200 (07-01).
    // End assets: cash £404 + sec-usd-gross £400 + sec-usd-conv £400 = £1,204.
    const expectedAllTypes = calculateIrr(
      [
        "2025-01-01",
        "2025-01-01",
        "2025-02-01",
        "2025-03-01",
        "2025-06-01",
        "2025-07-01",
        "2026-01-01",
      ],
      [-1000, -500, -100, 100, 100, 200, 1204],
    );
    expect(
      readyRate(res, { currency: "GBP", since: "2025-01-01" }),
    ).toBeCloseTo(expectedAllTypes ?? Number.NaN, 6);

    // 2) Short position (negative shares -> negative HALF_UP and HALF_DOWN rounding) + HALF_EVEN odd/even ties + 0-share fallback.
    const roundingClient: IrrClient = {
      accounts: [{ currency: "GBX", id: "acc-gbx" }],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [
        {
          currency: "GBX",
          id: "sec-short",
          prices: [{ closeScaled: 150.5 * shareScale, date: "2025-01-01" }],
        },
        { currency: "GBP", id: "sec-tie-odd", prices: [] },
        { currency: "GBP", id: "sec-tie-even", prices: [] },
        { currency: "GBX", id: "sec-gbx-fallback", prices: [] },
        { currency: "GBP", id: "sec-zero-shares", prices: [] },
      ],
      transactions: [
        tx({
          accountId: "acc-gbx",
          amountMinor: 1_000_000,
          currency: "GBX",
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        // Negative balance on a withdrawal tests negative HALF_DOWN rounding (-175 GBX -> -2p, -150.5 -> -150p).
        tx({
          accountId: "acc-gbx",
          amountMinor: 1_000_175,
          currency: "GBX",
          date: "2025-01-02",
          index: 1,
          type: "removal",
        }),
        // Short 1 share at 150.5p (-15050 GBX minor -> -150.5 GBP minor -> -150p HALF_DOWN).
        tx({
          amountMinor: 150,
          date: "2025-01-02",
          index: 2,
          portfolioId: "port-1",
          securityId: "sec-short",
          sharesScaled: 1 * shareScale,
          type: "outbound-delivery",
        }),
        // HALF_EVEN tie on negative numerator & odd quotient (-3 / 2 = -1.5 -> -2) and even quotient (1 / 2 = 0.5 -> 0).
        tx({
          amountMinor: 100,
          date: "2025-01-02",
          feesMinor: 103,
          index: 3,
          portfolioId: "port-1",
          securityId: "sec-tie-odd",
          sharesScaled: 2 * 100_000_000_000_000,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 1,
          date: "2025-01-02",
          index: 4,
          portfolioId: "port-1",
          securityId: "sec-tie-even",
          sharesScaled: 2 * 100_000_000_000_000,
          type: "inbound-delivery",
        }),
        // Unquoted GBX security bought in GBP exercises parent->subunit (GBP->GBX = 100) and HALF_UP >= 0.5 rounding up.
        tx({
          amountMinor: 250,
          currency: "GBP",
          date: "2025-01-02",
          index: 5,
          portfolioId: "port-1",
          securityId: "sec-gbx-fallback",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 1,
          date: "2025-01-02",
          index: 6,
          portfolioId: "port-1",
          securityId: "sec-short",
          sharesScaled: 1,
          type: "inbound-delivery",
        }),
        // 0-share delivery followed by real shares so lastTx has sharesScaled === 0 -> fallback price 0.
        tx({
          amountMinor: 100,
          date: "2025-01-02",
          index: 7,
          portfolioId: "port-1",
          securityId: "sec-zero-shares",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 0,
          date: "2025-01-03",
          index: 8,
          portfolioId: "port-1",
          securityId: "sec-zero-shares",
          sharesScaled: 0,
          type: "inbound-delivery",
        }),
      ],
    };

    // End value = -£0.02 (cash) - £1.50 (sec-short) - £0.04 (sec-tie-odd) + £0 (sec-tie-even) + £2.50 (sec-gbx-fallback) = £0.94.
    const expectedRounding = calculateIrr(
      [
        "2025-01-01",
        "2025-01-02",
        "2025-01-02",
        "2025-01-02",
        "2025-01-02",
        "2025-01-02",
        "2025-01-02",
        "2025-01-02",
        "2025-01-03",
        "2026-01-01",
      ],
      [-100, 100.02, 1.5, -1, -0.01, -2.5, -0.01, -1, 0, 0.94],
    );
    expect(
      readyRate(overallClientIrr(roundingClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(expectedRounding ?? Number.NaN, 6);

    // Negative half-down to zero (-50 GBX = -0.5 GBP minor -> 0, not -0) and ILA/ZAC subunits.
    const halfDownZeroClient: IrrClient = {
      accounts: [
        { currency: "GBX", id: "acc-gbx" },
        { currency: "ILA", id: "acc-ila" },
        { currency: "ZAC", id: "acc-zac" },
      ],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [
        {
          currency: "ILS",
          id: "fx-ils-gbp",
          prices: [{ closeScaled: 0.2 * shareScale, date: "2025-01-01" }],
          targetCurrency: "GBP",
        },
        {
          currency: "ZAR",
          id: "fx-zar-gbp",
          prices: [{ closeScaled: 0.05 * shareScale, date: "2025-01-01" }],
          targetCurrency: "GBP",
        },
      ],
      transactions: [
        tx({
          accountId: "acc-gbx",
          amountMinor: 50,
          currency: "GBX",
          date: "2025-01-01",
          index: 0,
          type: "removal",
        }),
        tx({
          accountId: "acc-ila",
          amountMinor: 100_000,
          currency: "ILA",
          date: "2025-01-01",
          index: 1,
          type: "deposit",
        }),
        tx({
          accountId: "acc-zac",
          amountMinor: 100_000,
          currency: "ZAC",
          date: "2025-01-01",
          index: 2,
          type: "deposit",
        }),
      ],
    };
    // -50 GBX -> -0.5p HALF_DOWN = 0p; 1000 ILS * 0.2 = £200; 1000 ZAR * 0.05 = £50; flat cash -> 0%.
    expect(
      readyRate(overallClientIrr(halfDownZeroClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(0, 6);
  });

  it("preserves unquoted valuation across zero-amount internal security transfers, handles single-sided cash transfers, excludes future flows, and supports fully liquidated portfolios", () => {
    // 1) Internal zero-amount security-transfer must not wipe out unquoted fallback price; future flows are excluded.
    const internalTransferClient: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }, { id: "port-2" }],
      securities: [{ currency: "GBP", id: "sec-unquoted", prices: [] }],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          date: "2025-01-01",
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-unquoted",
          sharesScaled: 10 * shareScale,
          type: "purchase",
        }),
        tx({
          amountMinor: 0,
          date: "2025-06-01",
          index: 2,
          otherPortfolioId: "port-2",
          portfolioId: "port-1",
          securityId: "sec-unquoted",
          sharesScaled: 10 * shareScale,
          type: "security-transfer",
        }),
        // Future deposit beyond today must be ignored completely.
        tx({
          accountId: "acc-1",
          amountMinor: 500_000,
          date: "2026-06-01",
          index: 3,
          type: "deposit",
        }),
      ],
    };
    expect(
      readyRate(overallClientIrr(internalTransferClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(0, 6);

    // 2) Single-sided cash transfers (incoming cross-currency and outgoing) act as external flows, matching balances.
    const singleSidedCashClient: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-gbp" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-gbp",
          amountMinor: 100_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        // Incoming from unknown external USD account -> £500 credit via grossValueFx.
        tx({
          accountId: "ext-usd",
          amountMinor: 62_500,
          currency: "USD",
          date: "2025-06-01",
          grossValueFx: {
            amountMinor: 62_500,
            currency: "USD",
            fxAmountMinor: 50_000,
            fxCurrency: "GBP",
          },
          index: 1,
          otherAccountId: "acc-gbp",
          type: "cash-transfer",
        }),
        // Incoming same-currency from unknown external account without grossValueFx.
        tx({
          accountId: "ext-gbp",
          amountMinor: 10_000,
          currency: "GBP",
          date: "2025-07-01",
          index: 2,
          otherAccountId: "acc-gbp",
          type: "cash-transfer",
        }),
        // Outgoing to unknown external account -> £200 removal.
        tx({
          accountId: "acc-gbp",
          amountMinor: 20_000,
          currency: "GBP",
          date: "2025-09-01",
          index: 3,
          otherAccountId: "ext-out",
          type: "cash-transfer",
        }),
        // Outgoing transfer with otherAccountId omitted -> £100 removal.
        tx({
          accountId: "acc-gbp",
          amountMinor: 10_000,
          currency: "GBP",
          date: "2025-09-01",
          index: 4,
          type: "cash-transfer",
        }),
        // Unrelated external-to-external transfer is ignored.
        tx({
          accountId: "ext-a",
          amountMinor: 99_999,
          currency: "GBP",
          date: "2025-09-02",
          index: 5,
          otherAccountId: "ext-b",
          type: "cash-transfer",
        }),
      ],
    };
    expect(
      readyRate(overallClientIrr(singleSidedCashClient, "2026-01-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(0, 6);

    // 3) Fully liquidated multi-day portfolio (endAssets === 0) still computes ready IRR; same-day close-out needs > 1 day.
    const liquidated: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 100_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-12-31",
          index: 1,
          type: "interest",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 110_000,
          date: "2026-01-01",
          index: 2,
          type: "removal",
        }),
      ],
    };
    expect(
      readyRate(overallClientIrr(liquidated, "2026-06-01"), {
        currency: "GBP",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(0.1, 6);

    const sameDayClosed: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 1,
          type: "removal",
        }),
      ],
    };
    expect(overallClientIrr(sameDayClosed, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "no-rate-fits",
    });

    // 4) Negative terminal balance (overdrawn cash account) without positive withdrawals cannot fit a rate.
    const overdrawn: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 15_000,
          date: "2025-06-01",
          index: 1,
          type: "fee",
        }),
      ],
    };
    expect(overallClientIrr(overdrawn, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "no-rate-fits",
    });
  });

  it("chains multi-hop FX paths via Dijkstra and returns explicit unavailable reasons", () => {
    // 1) Multi-hop FX with distinct competing path rates proving upstream weights:
    // direct security (1) beats inverse security (3); 2-hop direct (2) beats inverse (3) and tx FX (5);
    // unpriced FX security does not shadow valid tx FX.
    const multiHop: IrrClient = {
      accounts: [{ currency: "EUR", id: "acc-eur" }],
      baseCurrency: "EUR",
      portfolios: [{ id: "port-1" }],
      securities: [
        {
          currency: "GBX",
          id: "sec-gbx",
          prices: [{ closeScaled: 100 * shareScale, date: "2025-01-01" }],
        },
        // Inverse EUR->USD (listed first, weight 3 for USD->EUR = 0.80) loses to direct USD->EUR (weight 1 = 0.90).
        {
          currency: "EUR",
          id: "fx-eur-usd",
          prices: [{ closeScaled: 1.25 * shareScale, date: "2025-01-01" }],
          targetCurrency: "USD",
        },
        {
          currency: "USD",
          id: "fx-usd-eur",
          prices: [{ closeScaled: 0.9 * shareScale, date: "2025-01-01" }],
          targetCurrency: "EUR",
        },
        // GBP -> USD (1, 1.25) -> EUR (1, 0.90) gives GBX -> GBP (2) -> USD (1) -> EUR (1) = weight 4, rate 0.01 * 1.25 * 0.90 = 0.01125.
        {
          currency: "GBP",
          id: "fx-gbp-usd",
          prices: [{ closeScaled: 1.25 * shareScale, date: "2025-01-01" }],
          targetCurrency: "USD",
        },
        // CAD -> USD (1, 0.80) -> EUR (1, 0.90) = weight 2 (0.72), beating tx CAD -> EUR (weight 5, 0.50) and inverse EUR -> CAD (weight 3, 0.60).
        {
          currency: "EUR",
          id: "fx-eur-cad",
          prices: [{ closeScaled: (1 / 0.6) * shareScale, date: "2025-01-01" }],
          targetCurrency: "CAD",
        },
        {
          currency: "CAD",
          id: "fx-cad-usd",
          prices: [{ closeScaled: 0.8 * shareScale, date: "2025-01-01" }],
          targetCurrency: "USD",
        },
        // Unpriced JPY -> EUR security must be skipped so tx FX (weight 5, 0.01) still works.
        {
          currency: "JPY",
          id: "fx-jpy-eur-empty",
          prices: [],
          targetCurrency: "EUR",
        },
        {
          currency: "CAD",
          id: "sec-cad",
          prices: [{ closeScaled: 100 * shareScale, date: "2025-01-01" }],
        },
        {
          currency: "JPY",
          id: "sec-jpy",
          prices: [{ closeScaled: 10_000 * shareScale, date: "2025-01-01" }],
        },
      ],
      transactions: [
        tx({
          accountId: "acc-eur",
          amountMinor: 10_000,
          currency: "EUR",
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 5000,
              currency: "EUR",
              fxAmountMinor: 10_000,
              fxCurrency: "CAD",
              isGross: true,
            },
            {
              amountMinor: 100,
              currency: "EUR",
              fxAmountMinor: 10_000,
              fxCurrency: "JPY",
              isGross: true,
            },
          ],
          index: 0,
          type: "deposit",
        }),
        // 100 shares @ 100p = £100 -> $125 -> €112.50
        tx({
          amountMinor: 10_000,
          currency: "EUR",
          date: "2025-01-01",
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-gbx",
          sharesScaled: 100 * shareScale,
          type: "inbound-delivery",
        }),
        // 1 share @ CAD 100 -> USD 80 -> EUR 72.00 (proves weight 2 beats weight 3 = €60 and weight 5 = €50)
        tx({
          amountMinor: 10_000,
          currency: "EUR",
          date: "2025-01-01",
          index: 2,
          portfolioId: "port-1",
          securityId: "sec-cad",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
        // 1 share @ JPY 10,000 -> EUR 100.00 (proves unpriced FX security did not shadow tx FX)
        tx({
          amountMinor: 10_000,
          currency: "EUR",
          date: "2025-01-01",
          index: 3,
          portfolioId: "port-1",
          securityId: "sec-jpy",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
      ],
    };
    // Total inflow: €400 on 2025-01-01; end value: €100 + €112.50 + €72 + €100 = €384.50.
    expect(
      readyRate(overallClientIrr(multiHop, "2026-01-01"), {
        currency: "EUR",
        since: "2025-01-01",
      }),
    ).toBeCloseTo(384.5 / 400 - 1, 6);

    // 2) no-transactions
    expect(
      overallClientIrr(
        {
          accounts: [],
          baseCurrency: "GBP",
          portfolios: [],
          securities: [],
          transactions: [],
        },
        "2026-09-25",
      ),
    ).toStrictEqual({ kind: "unavailable", reason: "no-transactions" });

    // 3) needs-more-than-one-day (start >= end and same-day deposit on today)
    const sameDay: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2026-09-25",
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(overallClientIrr(sameDay, "2026-09-25")).toStrictEqual({
      kind: "unavailable",
      reason: "needs-more-than-one-day",
    });
    expect(
      clientIrr(
        sameDay,
        { end: "2026-09-25", start: "2026-09-26" },
        "2026-09-25",
      ),
    ).toStrictEqual({ kind: "unavailable", reason: "needs-more-than-one-day" });

    // 4) no-cash-flows (only internal dividend with 0 opening balance)
    const dividendOnly: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 5000,
          date: "2025-01-01",
          index: 0,
          type: "dividend",
        }),
      ],
    };
    expect(overallClientIrr(dividendOnly, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "no-cash-flows",
    });

    // 5) no-rate-fits (total loss to £0 with no outflows)
    const totalLoss: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-06-01",
          index: 1,
          type: "fee",
        }),
      ],
    };
    expect(overallClientIrr(totalLoss, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "no-rate-fits",
    });

    // 6) missing-fx on cash account, external flow, unpriced FX security (forward + inverse), uncurrencied security, and unconvertible fallback price
    const missingCashFx: IrrClient = {
      accounts: [{ currency: "JPY", id: "acc-jpy" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-jpy",
          amountMinor: 10_000,
          currency: "JPY",
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(overallClientIrr(missingCashFx, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    // Missing FX on external flow (cash ends at 0 via GBP deposit + JPY deposit & removal? Better: JPY delivery in then out so endAssets = 0).
    const missingFlowFx: IrrClient = {
      accounts: [],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [
        {
          currency: "GBP",
          id: "sec-gbp",
          prices: [{ closeScaled: 100 * shareScale, date: "2025-01-01" }],
        },
      ],
      transactions: [
        tx({
          amountMinor: 10_000,
          currency: "JPY",
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-1",
          securityId: "sec-gbp",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 10_000,
          currency: "JPY",
          date: "2025-06-01",
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-gbp",
          sharesScaled: 1 * shareScale,
          type: "outbound-delivery",
        }),
      ],
    };
    expect(overallClientIrr(missingFlowFx, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    // FX security with a zero-close quote on the queried date (plus a positive later quote) returns missing-fx instead of dividing by zero.
    const zeroOnQueriedDateForward: IrrClient = {
      accounts: [{ currency: "JPY", id: "acc-jpy" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [
        {
          currency: "JPY",
          id: "fx-jpy-gbp",
          prices: [
            { closeScaled: 0, date: "2025-01-01" },
            { closeScaled: 500_000, date: "2025-06-01" },
          ],
          targetCurrency: "GBP",
        },
      ],
      transactions: [
        tx({
          accountId: "acc-jpy",
          amountMinor: 10_000,
          currency: "JPY",
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(
      overallClientIrr(zeroOnQueriedDateForward, "2026-01-01"),
    ).toStrictEqual({ kind: "unavailable", reason: "missing-fx" });

    const zeroOnQueriedDateInverse: IrrClient = {
      accounts: [{ currency: "JPY", id: "acc-jpy" }],
      baseCurrency: "GBP",
      portfolios: [],
      securities: [
        {
          currency: "GBP",
          id: "fx-gbp-jpy",
          latest: { closeScaled: 0, date: "2026-01-01" },
          prices: [{ closeScaled: 20_000_000_000, date: "2025-01-01" }],
          targetCurrency: "JPY",
        },
      ],
      transactions: [
        tx({
          accountId: "acc-jpy",
          amountMinor: 10_000,
          currency: "JPY",
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(
      overallClientIrr(zeroOnQueriedDateInverse, "2026-01-01"),
    ).toStrictEqual({ kind: "unavailable", reason: "missing-fx" });

    // Multi-hop FX overflow, product overflow, and BigInt position overflow fail cleanly with missing-fx (never throw RangeError).
    const fxOverflowChain: IrrClient = {
      accounts: [{ currency: "C00", id: "acc-chain" }],
      baseCurrency: "C03",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-chain",
          amountMinor: 10_000,
          currency: "C00",
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 1,
              currency: "C01",
              fxAmountMinor: 1,
              fxCurrency: "C00",
              fxRateToBase: 1e150,
              isGross: true,
            },
            {
              amountMinor: 1,
              currency: "C02",
              fxAmountMinor: 1,
              fxCurrency: "C01",
              fxRateToBase: 1e150,
              isGross: true,
            },
            {
              amountMinor: 1,
              currency: "C03",
              fxAmountMinor: 1,
              fxCurrency: "C02",
              fxRateToBase: 1e150,
              isGross: true,
            },
          ],
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(overallClientIrr(fxOverflowChain, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    const convertedOverflow: IrrClient = {
      accounts: [{ currency: "C00", id: "acc-big" }],
      baseCurrency: "C01",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-big",
          amountMinor: 1e15,
          currency: "C00",
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 1,
              currency: "C01",
              fxAmountMinor: 1,
              fxCurrency: "C00",
              fxRateToBase: 1e300,
              isGross: true,
            },
          ],
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(overallClientIrr(convertedOverflow, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    const hugePositionOverflow: IrrClient = {
      accounts: [],
      baseCurrency: "C01",
      portfolios: [{ id: "port-1" }],
      securities: [{ currency: "C01", id: "sec-huge", prices: [] }],
      transactions: [
        tx({
          amountMinor: 1,
          currency: "C01",
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-1",
          securityId: "sec-huge",
          sharesScaled: 1e15,
          type: "inbound-delivery",
        }),
        tx({
          amountMinor: 1e9,
          currency: "C00",
          date: "2025-01-01",
          fxUnits: [
            {
              amountMinor: 1,
              currency: "C01",
              fxAmountMinor: 1,
              fxCurrency: "C00",
              fxRateToBase: 1e295,
              isGross: true,
            },
          ],
          index: 1,
          portfolioId: "port-1",
          securityId: "sec-huge",
          sharesScaled: 1,
          type: "inbound-delivery",
        }),
      ],
    };
    expect(overallClientIrr(hugePositionOverflow, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    // Uncurrencied held security -> missing-fx.
    const uncurrenciedSec: IrrClient = {
      accounts: [],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [{ currency: "", id: "sec-none", prices: [] }],
      transactions: [
        tx({
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-1",
          securityId: "sec-none",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
      ],
    };
    expect(overallClientIrr(uncurrenciedSec, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    // Unquoted foreign security whose fallback price conversion has no rate -> missing-fx.
    const unconvertibleFallback: IrrClient = {
      accounts: [],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [{ currency: "JPY", id: "sec-jpy", prices: [] }],
      transactions: [
        tx({
          amountMinor: 10_000,
          currency: "GBP",
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-1",
          securityId: "sec-jpy",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
      ],
    };
    expect(overallClientIrr(unconvertibleFallback, "2026-01-01")).toStrictEqual(
      { kind: "unavailable", reason: "missing-fx" },
    );

    // Quoted foreign security with no FX rate to baseCurrency -> missing-fx.
    const quotedNoFx: IrrClient = {
      accounts: [],
      baseCurrency: "GBP",
      portfolios: [{ id: "port-1" }],
      securities: [
        {
          currency: "JPY",
          id: "sec-jpy",
          prices: [{ closeScaled: 100 * shareScale, date: "2025-01-01" }],
        },
      ],
      transactions: [
        tx({
          amountMinor: 10_000,
          currency: "GBP",
          date: "2025-01-01",
          index: 0,
          portfolioId: "port-1",
          securityId: "sec-jpy",
          sharesScaled: 1 * shareScale,
          type: "inbound-delivery",
        }),
      ],
    };
    expect(overallClientIrr(quotedNoFx, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });

    // Empty baseCurrency with non-zero cash -> missing-fx.
    const emptyBase: IrrClient = {
      accounts: [{ currency: "GBP", id: "acc-1" }],
      baseCurrency: "",
      portfolios: [],
      securities: [],
      transactions: [
        tx({
          accountId: "acc-1",
          amountMinor: 10_000,
          date: "2025-01-01",
          index: 0,
          type: "deposit",
        }),
      ],
    };
    expect(overallClientIrr(emptyBase, "2026-01-01")).toStrictEqual({
      kind: "unavailable",
      reason: "missing-fx",
    });
  });
});
