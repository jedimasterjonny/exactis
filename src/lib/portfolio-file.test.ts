// @vitest-environment node
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import type { Written } from "@/lib/protobuf.fixture";

import { Refusal, refused, saved } from "@/lib/answer";
import {
  clientOf,
  portfolioFile,
  reference,
  samplePortfolioFile,
  taxonomyOf,
} from "@/lib/portfolio-file.fixture";
import {
  bytesAt,
  int32At,
  int64At,
  joined,
  messageOf,
  messagesAt,
  textAt,
} from "@/lib/protobuf";
import { protobufOf } from "@/lib/protobuf.fixture";

import {
  appendAccount,
  appendSecurity,
  appendTransaction,
  deleteAccount,
  deleteSecurity,
  deleteTransaction,
  readPortfolioFeed,
  readPortfolioIrr,
  readPortfolioSnapshot,
  readPortfolioTargets,
  readPortfolioView,
  readQuotableSecurities,
  readTargets,
  reweighted,
  updateAccount,
  updateQuotes,
  updateSecurity,
  updateTransaction,
} from "./portfolio-file";

// A transaction as a test writes it out: the security it is on, or
// none, the currency it was made in, sterling unless said, and when it
// has them, the day it was made and its gross value as a unit, as
// Portfolio Performance writes one: the amount in the transaction's
// currency, and for a security priced in another, the same in that
// currency beside it.
interface Made {
  readonly currency?: string;
  readonly day?: number;
  readonly on?: null | string;
  readonly unit?: Written;
}

// A file holding one category, Cash, the whole of the allocation, with
// the holdings given assigned to it by vehicle and weight, among the
// securities and transactions given.
function holding(
  assignments: readonly (readonly [vehicle: string, weight: number])[],
  securities: readonly Written[],
  transactions: readonly Written[],
): Uint8Array {
  return portfolioFile(holdingClient(assignments, securities, transactions));
}

// The client of a file holding, as holding gives it.
function holdingClient(
  assignments: readonly (readonly [vehicle: string, weight: number])[],
  securities: readonly Written[],
  transactions: readonly Written[],
): Written {
  return [
    ...securities.map((each) => [2, each] as const),
    ...transactions.map((each) => [5, each] as const),
    [
      8,
      [
        [2, "Asset Allocation"],
        [5, [[1, "root"]]],
        [
          5,
          [
            [1, "cash"],
            [2, "root"],
            [3, "Cash"],
            [6, 10_000],
            ...assignments.map(
              ([vehicle, weight]) =>
                [
                  9,
                  [
                    [1, vehicle],
                    [2, weight],
                  ],
                ] as const,
            ),
          ],
        ],
      ],
    ],
  ];
}

// A security as a test writes one: its id, a name from it, the
// currency it is priced in, or none, and a close a day, the last its
// price, in hundred-millionths as written.
function security(
  id: string,
  currency: null | string,
  ...closes: readonly number[]
): Written {
  return [
    [1, id],
    [3, `Fund ${id}`],
    ...(currency === null ? [] : [[4, currency] as const]),
    ...closes.map(
      (close, day) =>
        [
          13,
          [
            [1, 20_000 + day],
            [2, close],
          ],
        ] as const,
    ),
  ];
}

// A transaction as a test writes one: its type, its shares in
// hundred-millionths, and the security it is on, or none, or the
// transaction written out.
function transaction(
  kind: number,
  shares: number,
  on: Made | null | string,
): Written {
  const {
    currency = "GBP",
    day,
    on: security = null,
    unit,
  }: Made = on === null || typeof on === "string" ? { on } : on;
  return [
    [2, kind],
    ...(day === undefined ? [] : [[9, [[1, day * 86_400]]] as const]),
    [10, currency],
    [12, shares],
    ...(security === null ? [] : [[14, security] as const]),
    ...(unit === undefined ? [] : [[15, unit] as const]),
  ];
}

// The weight written on each class of a file's Asset Allocation
// taxonomy, by the class's id, read back off the file as Portfolio
// Performance would read it.
function weightsIn(file: Uint8Array): ReadonlyMap<string, number> {
  const client = messageOf(
    (unzipSync(file)["data.portfolio"] ?? new Uint8Array()).subarray(6),
  );
  const taxonomy = messagesAt(client, 8).find(
    (each) => textAt(each, 2) === "Asset Allocation",
  );
  return new Map(
    messagesAt(taxonomy ?? new Map(), 5).map((each) => [
      textAt(each, 1) ?? "",
      int32At(each, 6),
    ]),
  );
}

describe("readPortfolioTargets portfolios", () => {
  // A cash account as a test writes one: its id, a name from it, and
  // the currency it is kept in.
  const account = (id: string, currency: string): Written => [
    [1, id],
    [2, `Cash ${id}`],
    [3, currency],
  ];
  // A securities account: its id, its name and the cash account it
  // takes as its reference, or none.
  const portfolio = (id: string, name: string, reference?: string): Written => [
    [1, id],
    [2, name],
    ...(reference === undefined ? [] : [[5, reference] as const]),
  ];
  // A transaction moving cash: its type, the cash account it names, the
  // day it was made, its amount in pence, as Portfolio Performance
  // writes every amount above nothing, and the other account it moves
  // cash to, if any.
  const moving = (
    type: number,
    from: string,
    { day, pence, to }: { day: string; pence: number; to?: string },
  ): Written => [
    [2, type],
    [3, from],
    ...(to === undefined ? [] : [[5, to] as const]),
    [9, [[1, Date.parse(`${day}T09:30:00Z`) / 1000]]],
    [10, "GBP"],
    [11, pence],
  ];

  // The ISA pays in £1,500 on the 25th of August, buys £1,200 of a fund,
  // takes a dividend of £12.34, pays a fee of £2 and takes a delivery of
  // shares naming it, which moves no cash; on the 25th of
  // September it is paid £500 from a current account the file keeps,
  // and moves £100 to the GIA, which is paid into neither. The GIA has
  // £30 taken out on the 1st of October, and £50 paid in and taken out
  // again on the 2nd. A junior account sharing the ISA's name and
  // reference account is read with it, once. An account kept in
  // dollars, one taking no reference account and one with no name are
  // left out.
  it("reads each securities account's cash and what was paid into its reference account by the day", () => {
    const file = portfolioFile([
      ...[
        account("isa-cash", "GBP"),
        account("gia-cash", "GBP"),
        account("bank", "GBP"),
        account("usd-cash", "USD"),
      ].map((each) => [3, each] as const),
      ...[
        portfolio("isa", "ISA", "isa-cash"),
        portfolio("junior", "ISA", "isa-cash"),
        portfolio("gia", "GIA", "gia-cash"),
        portfolio("us", "US", "usd-cash"),
        portfolio("spare", "Spare"),
        portfolio("nameless", "", "gia-cash"),
      ].map((each) => [4, each] as const),
      ...[
        moving(6, "isa-cash", { day: "2026-08-25", pence: 150_000 }),
        [
          ...moving(0, "isa-cash", { day: "2026-08-26", pence: 120_000 }),
          [4, "isa"] as const,
        ],
        moving(8, "isa-cash", { day: "2026-09-01", pence: 1234 }),
        moving(13, "isa-cash", { day: "2026-09-01", pence: 200 }),
        moving(2, "isa-cash", { day: "2026-09-01", pence: 99_999 }),
        moving(5, "bank", { day: "2026-09-25", pence: 50_000, to: "isa-cash" }),
        moving(5, "isa-cash", {
          day: "2026-09-25",
          pence: 10_000,
          to: "gia-cash",
        }),
        moving(7, "gia-cash", { day: "2026-10-01", pence: 3000 }),
        moving(6, "gia-cash", { day: "2026-10-02", pence: 5000 }),
        moving(7, "gia-cash", { day: "2026-10-02", pence: 5000 }),
        moving(6, "usd-cash", { day: "2026-10-02", pence: 5000 }),
        transaction(2, 100_000_000, "security-1"),
      ].map((each) => [5, each] as const),
      [8, taxonomyOf("Asset Allocation", [{ name: "Cash", weight: 10_000 }])],
    ]);

    expect(readPortfolioTargets(file).portfolios).toStrictEqual([
      {
        cash: 710,
        name: "ISA",
        paid: [
          { amount: 1500, on: "2026-08-25" },
          { amount: 500, on: "2026-09-25" },
        ],
      },
      { cash: 70, name: "GIA", paid: [{ amount: -30, on: "2026-10-01" }] },
    ]);
  });

  it("refuses what it could not read, as reading the targets does", () => {
    expect(() =>
      readPortfolioTargets(strToU8("Account,Balance\nISA,1000")),
    ).toThrow(
      new Refusal(
        "The file is not a zip, as a Portfolio Performance file saved in binary is",
      ),
    );
  });
});

describe("readPortfolioSnapshot", () => {
  // Epoch day 20_718 is 2026-09-22; 20_720 is 2026-09-24; 20_721 is 2026-09-25.
  it("reads securities accounts, cash accounts, notes, retired flags, FX conversions, and latest quote date", () => {
    const file = portfolioFile([
      [1, 66],
      // Sterling fund priced via historical close on 2026-09-22, then a newer latest quote on 2026-09-25.
      [
        2,
        [
          [1, "sec-gbp"],
          [3, "Global Equity Index"],
          [4, "GBP"],
          [6, "  Core equity tracker  "],
          [7, "GB00TEST0001"],
          [8, "GEIDX"],
          [
            13,
            [
              [1, 20_718],
              [2, 10_000_000_000],
            ],
          ],
          [
            13,
            [
              [1, 20_719],
              [2, 0],
            ],
          ],
          [
            16,
            [
              [1, 20_721],
              [2, 12_550_000_000],
            ],
          ],
        ],
      ],
      // Pence fund where historical close on 2026-09-24 beats a stale latest quote on 2026-09-22.
      [
        2,
        [
          [1, "sec-gbx"],
          [3, "UK Gilts Fund"],
          [4, "GBX"],
          [
            13,
            [
              [1, 20_720],
              [2, 25_000_000_000],
            ],
          ],
          [
            16,
            [
              [1, 20_718],
              [2, 20_000_000_000],
            ],
          ],
        ],
      ],
      // USD fund priced via latest quote alone; FX rate comes from GBP purchase unit (£75 / $100 = 0.75).
      [
        2,
        [
          [1, "sec-usd"],
          [3, "North America ETF"],
          [4, "USD"],
          [
            16,
            [
              [1, 20_718],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // JPY fund with no GBP FX rate: counted in holdingsCount, valued at 0 without refusing the file.
      [
        2,
        [
          [1, "sec-jpy"],
          [3, "Tokyo Tracker"],
          [4, "JPY"],
          [
            13,
            [
              [1, 20_718],
              [2, 100_000_000_000],
            ],
          ],
        ],
      ],
      // Unpriced retired fund with a zero-close latest quote and omitted currency.
      [
        2,
        [
          [1, "sec-zero"],
          [3, "Pending Launch"],
          [
            16,
            [
              [1, 20_718],
              [2, 0],
            ],
          ],
          [20, 1],
        ],
      ],
      // Cash accounts: GBP reference, USD with known rate, EUR without rate, empty CHF, retired GBP.
      [
        3,
        [
          [1, "cash-isa"],
          [2, "Northstar ISA Cash"],
          [3, "GBP"],
          [4, "  Settled cash  "],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "Dollar Cash"],
          [3, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-eur"],
          [2, "Euro Cash"],
          [3, "EUR"],
        ],
      ],
      [
        3,
        [
          [1, "cash-chf"],
          [2, "Swiss Cash"],
          [3, "CHF"],
        ],
      ],
      [
        3,
        [
          [1, "cash-old"],
          [2, "Closed Cash"],
          [3, ""],
          [4, "   "],
          [5, 1],
        ],
      ],
      // Securities accounts: active ISA, retired GIA, empty unlinked.
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
          [3, "Tax wrapper"],
          [5, "cash-isa"],
        ],
      ],
      [
        4,
        [
          [1, "port-old"],
          [2, "Closed Dealing"],
          [4, 1],
          [5, "cash-old"],
        ],
      ],
      [
        4,
        [
          [1, "port-empty"],
          [2, "Unfunded"],
        ],
      ],
      // Transactions:
      // Deposit £2,000 into cash-isa.
      [
        5,
        [
          [2, 6],
          [3, "cash-isa"],
          [10, "GBP"],
          [11, 200_000],
        ],
      ],
      // Purchase 10 shares of sec-gbp (£125.50 each = £1,255.00) from cash-isa into port-isa for £1,255.00.
      [
        5,
        [
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [10, "GBP"],
          [11, 125_500],
          [12, 1_000_000_000],
          [14, "sec-gbp"],
        ],
      ],
      // Purchase 40 shares of sec-gbx (250p = £2.50 each = £100.00) from cash-isa into port-isa for £100.00.
      [
        5,
        [
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [10, "GBP"],
          [11, 10_000],
          [12, 4_000_000_000],
          [14, "sec-gbx"],
        ],
      ],
      // Purchase 2 shares of sec-usd ($100 each * 0.75 = £150.00) in GBP with FX unit into port-isa for £150.00.
      [
        5,
        [
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 15_000],
          [12, 200_000_000],
          [14, "sec-usd"],
          [
            15,
            [
              [2, 15_000],
              [4, 20_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Inbound delivery of 5 shares of sec-jpy naming cash-isa (no cash impact, counts as a transaction).
      [
        5,
        [
          [2, 2],
          [3, "cash-isa"],
          [4, "port-isa"],
          [10, "GBP"],
          [11, 50_000],
          [12, 500_000_000],
          [14, "sec-jpy"],
        ],
      ],
      // Buy and sell all shares of sec-zero in port-isa (net 0 shares, not counted in holdingsCount).
      [
        5,
        [
          [2, 2],
          [4, "port-isa"],
          [12, 100_000_000],
          [14, "sec-zero"],
        ],
      ],
      [
        5,
        [
          [2, 3],
          [4, "port-isa"],
          [12, 100_000_000],
          [14, "sec-zero"],
        ],
      ],
      // Delivery of an unlisted security and 1 share of sec-gbp (£125.50) into retired port-old
      // (excluded from active totalInvested).
      [
        5,
        [
          [2, 2],
          [4, "port-old"],
          [12, 100_000_000],
          [14, "sec-missing"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-old"],
          [12, 100_000_000],
          [14, "sec-gbp"],
        ],
      ],
      // Cash transfer of £100 from cash-isa to cash-old (counts on both accounts).
      [
        5,
        [
          [2, 5],
          [3, "cash-isa"],
          [5, "cash-old"],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      // Cash transfer with no destination account (outflow from cash-isa only).
      [
        5,
        [
          [2, 5],
          [3, "cash-isa"],
          [10, "GBP"],
          [11, 500],
        ],
      ],
      // Deposit $200 into cash-usd (£150 at 0.75) and €400 into cash-eur (no rate).
      [
        5,
        [
          [2, 6],
          [3, "cash-usd"],
          [10, "USD"],
          [11, 20_000],
        ],
      ],
      [
        5,
        [
          [2, 6],
          [3, "cash-eur"],
          [10, "EUR"],
          [11, 40_000],
        ],
      ],
      // Optional Asset Allocation taxonomy with nested leaves and multi-assigned security.
      [
        8,
        [
          [1, "tax-regions"],
          [2, "Regions"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Asset Allocation"],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "aa-root"],
              [3, "Equities"],
            ],
          ],
          [
            5,
            [
              [1, "aa-dev"],
              [2, "aa-eq"],
              [3, "  Global equity  "],
              [
                9,
                [
                  [1, "sec-gbp"],
                  [2, 5000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-usd"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-bonds"],
              [2, "aa-root"],
              [3, "UK gilts"],
              [
                9,
                [
                  [1, "sec-gbp"],
                  [2, 5000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-gbx"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-blank"],
              [2, "aa-root"],
              [3, "   "],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const { transactions, ...rest } = readPortfolioSnapshot(
      file,
      "household.portfolio",
    );

    expect(transactions).toHaveLength(13);
    expect(rest).toStrictEqual({
      baseCurrency: "GBP",
      cashAccounts: [
        {
          balance: 390,
          balanceGbp: 390,
          currency: "GBP",
          id: "cash-isa",
          isRetired: false,
          name: "Northstar ISA Cash",
          note: "Settled cash",
          transactionCount: 7,
        },
        {
          balance: 200,
          balanceGbp: 150,
          currency: "USD",
          id: "cash-usd",
          isRetired: false,
          name: "Dollar Cash",
          transactionCount: 1,
        },
        {
          balance: 400,
          balanceGbp: null,
          currency: "EUR",
          id: "cash-eur",
          isRetired: false,
          name: "Euro Cash",
          transactionCount: 1,
        },
        {
          balance: 0,
          balanceGbp: 0,
          currency: "CHF",
          id: "cash-chf",
          isRetired: false,
          name: "Swiss Cash",
          transactionCount: 0,
        },
        {
          balance: 100,
          balanceGbp: 100,
          currency: "GBP",
          id: "cash-old",
          isRetired: true,
          name: "Closed Cash",
          transactionCount: 1,
        },
      ],
      categories: [
        {
          id: "aa-dev",
          name: "Global equity",
          securityIds: ["sec-gbp", "sec-usd"],
        },
        {
          id: "aa-bonds",
          name: "UK gilts",
          securityIds: ["sec-gbp", "sec-gbx"],
        },
      ],
      fileName: "household.portfolio",
      gbpRates: Object.fromEntries([
        ["GBP", 1],
        ["GBX", 0.01],
        ["USD", 0.75],
      ]),
      holdings: [
        {
          category: "Global equity, UK gilts",
          currency: "GBP",
          gbpRate: 1,
          id: "sec-gbp",
          isin: "GB00TEST0001",
          isRetired: false,
          isSplitCategory: true,
          latestPrice: 125.5,
          latestPriceDate: "2026-09-25",
          name: "Global Equity Index",
          note: "Core equity tracker",
          shares: 10,
          sharesByAccount: [{ portfolioId: "port-isa", shares: 10 }],
          ticker: "GEIDX",
          transactionCount: 2,
        },
        {
          category: "UK gilts",
          categoryId: "aa-bonds",
          currency: "GBX",
          gbpRate: 0.01,
          id: "sec-gbx",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 250,
          latestPriceDate: "2026-09-24",
          name: "UK Gilts Fund",
          shares: 40,
          sharesByAccount: [{ portfolioId: "port-isa", shares: 40 }],
          transactionCount: 1,
        },
        {
          category: "Global equity",
          categoryId: "aa-dev",
          currency: "USD",
          gbpRate: 0.75,
          id: "sec-usd",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 100,
          latestPriceDate: "2026-09-22",
          name: "North America ETF",
          shares: 2,
          sharesByAccount: [{ portfolioId: "port-isa", shares: 2 }],
          transactionCount: 1,
        },
        {
          currency: "JPY",
          gbpRate: null,
          id: "sec-jpy",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 1000,
          latestPriceDate: "2026-09-22",
          name: "Tokyo Tracker",
          shares: 5,
          sharesByAccount: [{ portfolioId: "port-isa", shares: 5 }],
          transactionCount: 1,
        },
        {
          currency: "",
          gbpRate: null,
          id: "sec-zero",
          isRetired: true,
          isSplitCategory: false,
          latestPrice: null,
          latestPriceDate: null,
          name: "Pending Launch",
          shares: 0,
          sharesByAccount: [],
          transactionCount: 2,
        },
      ],
      latestQuoteDate: "2026-09-25",
      securitiesAccounts: [
        {
          holdingsCount: 4,
          id: "port-isa",
          isRetired: false,
          marketValue: 1505,
          name: "Northstar ISA",
          note: "Tax wrapper",
          referenceAccountId: "cash-isa",
          transactionCount: 6,
        },
        {
          holdingsCount: 1,
          id: "port-old",
          isRetired: true,
          marketValue: 125.5,
          name: "Closed Dealing",
          referenceAccountId: "cash-old",
          transactionCount: 2,
        },
        {
          holdingsCount: 0,
          id: "port-empty",
          isRetired: false,
          marketValue: 0,
          name: "Unfunded",
          transactionCount: 0,
        },
      ],
      totalCash: 540,
      totalInvested: 1505,
    });
  });

  it("defaults baseCurrency to GBP when omitted and handles undated or missing quotes", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-undated"],
          [3, "Undated Fund"],
          [4, "GBP"],
          [13, [[2, 5_000_000_000]]],
          [16, [[2, 6_000_000_000]]],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "Dealing"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-1"],
          [12, 200_000_000],
          [14, "sec-undated"],
        ],
      ],
    ]);

    expect(readPortfolioSnapshot(file, "plain.portfolio")).toStrictEqual({
      baseCurrency: "GBP",
      cashAccounts: [],
      categories: [],
      fileName: "plain.portfolio",
      gbpRates: Object.fromEntries([
        ["GBP", 1],
        ["GBX", 0.01],
      ]),
      holdings: [
        {
          currency: "GBP",
          gbpRate: 1,
          id: "sec-undated",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 60,
          latestPriceDate: null,
          name: "Undated Fund",
          shares: 2,
          sharesByAccount: [{ portfolioId: "port-1", shares: 2 }],
          transactionCount: 1,
        },
      ],
      latestQuoteDate: null,
      securitiesAccounts: [
        {
          holdingsCount: 1,
          id: "port-1",
          isRetired: false,
          marketValue: 120,
          name: "Dealing",
          transactionCount: 1,
        },
      ],
      totalCash: 0,
      totalInvested: 120,
      transactions: [
        {
          amount: 0,
          currency: "GBP",
          date: "1970-01-01",
          fees: 0,
          id: "tx-0",
          portfolioId: "port-1",
          portfolioName: "Dealing",
          securityId: "sec-undated",
          securityName: "Undated Fund",
          shares: 2,
          taxes: 0,
          timestamp: 0,
          type: "inbound-delivery",
        },
      ],
    });
  });

  it("preserves a non-GBP baseCurrency and keeps dated quotes ahead of undated ones", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-dated"],
          [3, "Dated Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_720],
              [2, 5_000_000_000],
            ],
          ],
          [16, [[2, 9_000_000_000]]],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "Dealing"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-1"],
          [12, 100_000_000],
          [14, "sec-dated"],
        ],
      ],
      [12, "USD"],
    ]);

    expect(readPortfolioSnapshot(file, "dollar.portfolio")).toStrictEqual({
      baseCurrency: "USD",
      cashAccounts: [],
      categories: [],
      fileName: "dollar.portfolio",
      gbpRates: Object.fromEntries([
        ["GBP", 1],
        ["GBX", 0.01],
      ]),
      holdings: [
        {
          currency: "GBP",
          gbpRate: 1,
          id: "sec-dated",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 50,
          latestPriceDate: "2026-09-24",
          name: "Dated Fund",
          shares: 1,
          sharesByAccount: [{ portfolioId: "port-1", shares: 1 }],
          transactionCount: 1,
        },
      ],
      latestQuoteDate: "2026-09-24",
      securitiesAccounts: [
        {
          holdingsCount: 1,
          id: "port-1",
          isRetired: false,
          marketValue: 50,
          name: "Dealing",
          transactionCount: 1,
        },
      ],
      totalCash: 0,
      totalInvested: 50,
      transactions: [
        {
          amount: 0,
          currency: "USD",
          date: "1970-01-01",
          fees: 0,
          id: "tx-0",
          portfolioId: "port-1",
          portfolioName: "Dealing",
          securityId: "sec-dated",
          securityName: "Dated Fund",
          shares: 1,
          taxes: 0,
          timestamp: 0,
          type: "inbound-delivery",
        },
      ],
    });
  });

  it("handles cross-currency and self cash transfers, skips unknown types, and prefers positive gross FX units", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-usd"],
          [3, "Dollar Tracker"],
          [4, "USD"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
          // Older price written after newer price proves sort-agnostic quote picking.
          [
            13,
            [
              [1, 20_700],
              [2, 9_000_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-eur"],
          [3, "Euro Tracker"],
          [4, "EUR"],
          [16, [[2, 10_000_000_000]]],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "Sterling Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "Dollar Cash"],
          [3, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-eur"],
          [2, "Euro Cash"],
          [3, "EUR"],
        ],
      ],
      [
        4,
        [
          [1, "port-main"],
          [2, "Dealing"],
        ],
      ],
      // Cross-currency cash transfer: £100 out of cash-gbp, $125 into cash-usd.
      // Includes a non-gross fee unit before the gross unit and a zero-fx gross unit.
      [
        5,
        [
          [2, 5],
          [3, "cash-gbp"],
          [5, "cash-usd"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 10_000],
          [
            15,
            [
              [1, 2],
              [2, 500],
              [4, 900],
              [5, "USD"],
            ],
          ],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [4, 12_500],
              [5, "USD"],
            ],
          ],
          // Noisy tax unit written AFTER gross unit must not overwrite gross FX rate (0.8).
          [
            15,
            [
              [1, 1],
              [2, 1],
              [4, 2],
              [5, "USD"],
            ],
          ],
          // 0p fee unit must never write a 0 FX rate.
          [
            15,
            [
              [1, 2],
              [2, 0],
              [4, 100],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Transaction with ONLY a tax unit giving EUR rate (0.85) falls back to non-gross unit.
      [
        5,
        [
          [2, 11],
          [3, "cash-gbp"],
          [9, [[1, 1_789_100_000]]],
          [10, "GBP"],
          [11, 850],
          [
            15,
            [
              [1, 1],
              [2, 850],
              [4, 1000],
              [5, "EUR"],
            ],
          ],
        ],
      ],
      // Self-transfer on cash-gbp counts once and leaves balance unchanged.
      [
        5,
        [
          [2, 5],
          [3, "cash-gbp"],
          [5, "cash-gbp"],
          [10, "GBP"],
          [11, 2500],
          [
            15,
            [
              [1, 0],
              [2, 2500],
              [4, 0],
            ],
          ],
        ],
      ],
      // Unknown future transaction enum values are skipped from cash balances
      // but still counted in raw transactionCount so delete guards agree.
      [
        5,
        [
          [2, 99],
          [3, "cash-gbp"],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      [
        5,
        [
          [2, -1],
          [3, "cash-gbp"],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      // Deposit €100 into cash-eur to verify tax-unit fallback rate (0.85 -> £85).
      [
        5,
        [
          [2, 6],
          [3, "cash-eur"],
          [10, "EUR"],
          [11, 10_000],
        ],
      ],
      // 1 share of sec-usd ($100 * 0.8 = £80) and 1 share of sec-eur (€100 * 0.85 = £85).
      [
        5,
        [
          [2, 2],
          [4, "port-main"],
          [12, 100_000_000],
          [14, "sec-usd"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-main"],
          [12, 100_000_000],
          [14, "sec-eur"],
        ],
      ],
      [12, "GBP"],
    ]);

    const snapshot = readPortfolioSnapshot(file, "fx.portfolio");

    expect(snapshot.latestQuoteDate).toBe("2026-09-24");
    expect(snapshot.securitiesAccounts).toStrictEqual([
      {
        holdingsCount: 2,
        id: "port-main",
        isRetired: false,
        marketValue: 165,
        name: "Dealing",
        transactionCount: 2,
      },
    ]);
    expect(snapshot.cashAccounts).toStrictEqual([
      {
        balance: -108.5,
        balanceGbp: -108.5,
        currency: "GBP",
        id: "cash-gbp",
        isRetired: false,
        name: "Sterling Cash",
        transactionCount: 5,
      },
      {
        balance: 125,
        balanceGbp: 100,
        currency: "USD",
        id: "cash-usd",
        isRetired: false,
        name: "Dollar Cash",
        transactionCount: 1,
      },
      {
        balance: 100,
        balanceGbp: 85,
        currency: "EUR",
        id: "cash-eur",
        isRetired: false,
        name: "Euro Cash",
        transactionCount: 1,
      },
    ]);
  });

  it("guards out-of-range quote epoch days, rounds each holding lot to the penny, falls back missing UUIDs, and defaults omitted account currency to baseCurrency", () => {
    const file = portfolioFile([
      // Two securities whose fractional lots each round down from £10.004 to £10.00 (total £20.00, not £20.01).
      [
        2,
        [
          [1, "sec-a"],
          [3, "Fund A"],
          [4, "GBP"],
          [
            13,
            [
              [1, 5_000_000],
              [2, 1_000_400_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-b"],
          [3, "Fund B"],
          [4, "GBP"],
          [
            13,
            [
              [1, -1_000_000],
              [2, 1_000_400_000],
            ],
          ],
        ],
      ],
      // Blank UUID and whitespace-only currency on a security.
      [
        2,
        [
          [1, "   "],
          [3, "Blank Id Fund"],
          [4, "   "],
        ],
      ],
      // Cash account with missing UUID and omitted currency (inherits baseCurrency "EUR").
      [3, [[2, "Unnamed Id Cash"]]],
      // Portfolio with missing UUID.
      [4, [[2, "Unnamed Id Portfolio"]]],
      // Portfolio holding the two fractional lots.
      [
        4,
        [
          [1, "port-lots"],
          [2, "Lots Account"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-lots"],
          [12, 100_000_000],
          [14, "sec-a"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-lots"],
          [12, 100_000_000],
          [14, "sec-b"],
        ],
      ],
      [12, "EUR"],
    ]);

    expect(readPortfolioSnapshot(file, "edge.portfolio")).toStrictEqual({
      baseCurrency: "EUR",
      cashAccounts: [
        {
          balance: 0,
          balanceGbp: 0,
          currency: "EUR",
          id: "account-0",
          isRetired: false,
          name: "Unnamed Id Cash",
          transactionCount: 0,
        },
      ],
      categories: [],
      fileName: "edge.portfolio",
      gbpRates: Object.fromEntries([
        ["GBP", 1],
        ["GBX", 0.01],
      ]),
      holdings: [
        {
          currency: "GBP",
          gbpRate: 1,
          id: "sec-a",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 10.004,
          latestPriceDate: null,
          name: "Fund A",
          shares: 1,
          sharesByAccount: [{ portfolioId: "port-lots", shares: 1 }],
          transactionCount: 1,
        },
        {
          currency: "GBP",
          gbpRate: 1,
          id: "sec-b",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 10.004,
          latestPriceDate: null,
          name: "Fund B",
          shares: 1,
          sharesByAccount: [{ portfolioId: "port-lots", shares: 1 }],
          transactionCount: 1,
        },
        {
          currency: "",
          gbpRate: null,
          id: "security-2",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: null,
          latestPriceDate: null,
          name: "Blank Id Fund",
          shares: 0,
          sharesByAccount: [],
          transactionCount: 0,
        },
      ],
      latestQuoteDate: null,
      securitiesAccounts: [
        {
          holdingsCount: 0,
          id: "portfolio-0",
          isRetired: false,
          marketValue: 0,
          name: "Unnamed Id Portfolio",
          transactionCount: 0,
        },
        {
          holdingsCount: 2,
          id: "port-lots",
          isRetired: false,
          marketValue: 20,
          name: "Lots Account",
          transactionCount: 2,
        },
      ],
      totalCash: 0,
      totalInvested: 20,
      transactions: [
        {
          amount: 0,
          currency: "EUR",
          date: "1970-01-01",
          fees: 0,
          id: "tx-0",
          portfolioId: "port-lots",
          portfolioName: "Lots Account",
          securityId: "sec-a",
          securityName: "Fund A",
          shares: 1,
          taxes: 0,
          timestamp: 0,
          type: "inbound-delivery",
        },
        {
          amount: 0,
          currency: "EUR",
          date: "1970-01-01",
          fees: 0,
          id: "tx-1",
          portfolioId: "port-lots",
          portfolioName: "Lots Account",
          securityId: "sec-b",
          securityName: "Fund B",
          shares: 1,
          taxes: 0,
          timestamp: 0,
          type: "inbound-delivery",
        },
      ],
    });
  });

  it("lists securities with no transactions at zero shares", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-watch"],
          [3, "Watchlist Tracker"],
          [4, "GBP"],
        ],
      ],
    ]);

    expect(
      readPortfolioSnapshot(file, "watch.portfolio").holdings,
    ).toStrictEqual([
      {
        currency: "GBP",
        gbpRate: 1,
        id: "sec-watch",
        isRetired: false,
        isSplitCategory: false,
        latestPrice: null,
        latestPriceDate: null,
        name: "Watchlist Tracker",
        shares: 0,
        sharesByAccount: [],
        transactionCount: 0,
      },
    ]);
  });

  it("sums integer shares across accounts without float drift and reads only root-reachable sorted taxonomy leaves", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-split"],
          [3, "Split Fund"],
          [4, "GBP"],
          [16, [[2, 10_000_000_000]]],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "First"],
        ],
      ],
      [
        4,
        [
          [1, "port-2"],
          [2, "Second"],
        ],
      ],
      // 0.1 + 0.2 shares across two accounts must equal exact 0.3, not 0.30000000000000004.
      [
        5,
        [
          [2, 2],
          [4, "port-1"],
          [12, 10_000_000],
          [14, "sec-split"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-2"],
          [12, 20_000_000],
          [14, "sec-split"],
        ],
      ],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
            ],
          ],
          // Reverse alphabetical assignment order must still join sorted ("Alpha, Zebra").
          [
            5,
            [
              [1, "z"],
              [2, "root"],
              [3, "Zebra"],
              [
                9,
                [
                  [1, "sec-split"],
                  [2, 5000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "a"],
              [2, "root"],
              [3, "Alpha"],
              [
                9,
                [
                  [1, "sec-split"],
                  [2, 5000],
                ],
              ],
            ],
          ],
          // Orphaned leaf beneath an unlisted parent is ignored.
          [
            5,
            [
              [1, "orphan"],
              [2, "missing-parent"],
              [3, "Orphan"],
              [
                9,
                [
                  [1, "sec-split"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          // Cyclic pointer back to root terminates cleanly.
          [
            5,
            [
              [1, "loop"],
              [2, "root"],
              [3, "Loop"],
            ],
          ],
          [
            5,
            [
              [1, "root"],
              [2, "loop"],
              [3, "Back"],
            ],
          ],
        ],
      ],
    ]);

    const snapshot = readPortfolioSnapshot(file, "tax.portfolio");
    expect(snapshot.categories).toStrictEqual([
      { id: "a", name: "Alpha", securityIds: ["sec-split"] },
      { id: "loop", name: "Loop", securityIds: [] },
      { id: "z", name: "Zebra", securityIds: ["sec-split"] },
    ]);
    expect(String(snapshot.holdings[0]?.shares)).toBe("0.3");
    expect(snapshot.holdings[0]?.category).toBe("Alpha, Zebra");

    // Duplicate leaf names disambiguate by full ancestor path beneath the root
    // (skipping blank intermediate names), blank or duplicate ids are ignored,
    // and identical display labels tie-break deterministically by id.
    const disambiguated = portfolioFile([
      [
        2,
        [
          [1, "sec-both"],
          [3, "Multi Index"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
            ],
          ],
          [
            5,
            [
              [1, "eq"],
              [2, "root"],
              [3, "Equity"],
            ],
          ],
          [
            5,
            [
              [1, "eq-unnamed"],
              [2, "eq"],
              [3, "   "],
            ],
          ],
          [
            5,
            [
              [1, "eq-dom"],
              [2, "eq-unnamed"],
              [3, "Domestic"],
              [
                9,
                [
                  [1, "sec-both"],
                  [2, 5000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "bd"],
              [2, "root"],
              [3, "Bonds"],
            ],
          ],
          [
            5,
            [
              [1, "bd-dom"],
              [2, "bd"],
              [3, "Domestic"],
              [
                9,
                [
                  [1, "sec-both"],
                  [2, 5000],
                ],
              ],
            ],
          ],
          // Duplicate leaf id is deduplicated cleanly.
          [
            5,
            [
              [1, "bd-dom"],
              [2, "bd"],
              [3, "Ignored duplicate id"],
            ],
          ],
          // Blank leaf id is ignored cleanly.
          [
            5,
            [
              [1, "   "],
              [2, "root"],
              [3, "No id"],
            ],
          ],
          // Two root-level leaves sharing the same name tie-break by id.
          [
            5,
            [
              [1, "tie-b"],
              [2, "root"],
              [3, "Cash"],
            ],
          ],
          [
            5,
            [
              [1, "tie-a"],
              [2, "root"],
              [3, "Cash"],
            ],
          ],
        ],
      ],
    ]);

    const disambiguatedSnapshot = readPortfolioSnapshot(
      disambiguated,
      "disambiguated.portfolio",
    );
    expect(disambiguatedSnapshot.categories).toStrictEqual([
      { id: "bd-dom", name: "Bonds · Domestic", securityIds: ["sec-both"] },
      { id: "tie-a", name: "Cash", securityIds: [] },
      { id: "tie-b", name: "Cash", securityIds: [] },
      { id: "eq-dom", name: "Equity · Domestic", securityIds: ["sec-both"] },
    ]);
    expect(disambiguatedSnapshot.holdings[0]?.category).toBe(
      "Bonds · Domestic, Equity · Domestic",
    );

    // Rootless and empty-root taxonomies return empty categories safely.
    const rootless = portfolioFile([
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "detached"],
              [2, "missing"],
              [3, "Detached"],
            ],
          ],
        ],
      ],
    ]);
    const emptyRoot = portfolioFile([
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
            ],
          ],
        ],
      ],
    ]);

    expect(
      readPortfolioSnapshot(rootless, "rootless.portfolio").categories,
    ).toStrictEqual([]);
    expect(
      readPortfolioSnapshot(emptyRoot, "empty-root.portfolio").categories,
    ).toStrictEqual([]);
  });

  it("decodes transactions newest first with fee/tax units, notes, transfer targets, tie-breaking, and skips unknown types", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-world"],
          [3, "Global Equity Index"],
          [4, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-isa"],
          [2, "Northstar ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-reserve"],
          [2, "Reserve Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
        ],
      ],
      [
        4,
        [
          [1, "port-gia"],
          [2, "Dealing Account"],
        ],
      ],
      // Earlier purchase with gross value, fee, tax units and note.
      [
        5,
        [
          [1, "tx-buy"],
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 125_775],
          [12, 1_000_000_000],
          [13, "Monthly invest"],
          [14, "sec-world"],
          [
            15,
            [
              [1, 0],
              [2, 125_000],
            ],
          ],
          [
            15,
            [
              [1, 2],
              [2, 150],
            ],
          ],
          [
            15,
            [
              [1, 1],
              [2, 625],
            ],
          ],
        ],
      ],
      // Same timestamp tie-break: first written stays ahead of second written.
      [
        5,
        [
          [1, "tx-sec-transfer"],
          [2, 4],
          [4, "port-isa"],
          [6, "port-gia"],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 50_000],
          [12, 400_000_000],
          [14, "sec-world"],
        ],
      ],
      [
        5,
        [
          [1, "tx-cash-transfer"],
          [2, 5],
          [3, "cash-isa"],
          [5, "cash-reserve"],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 30_000],
        ],
      ],
      // Unknown future transaction enum value is safely ignored.
      [
        5,
        [
          [1, "tx-unknown"],
          [2, 99],
          [9, [[1, 1_789_300_000]]],
          [10, "GBP"],
          [11, 100],
        ],
      ],
      [12, "GBP"],
    ]);

    expect(
      readPortfolioSnapshot(file, "tx.portfolio").transactions,
    ).toStrictEqual([
      {
        amount: 500,
        currency: "GBP",
        date: "2026-09-12",
        fees: 0,
        id: "tx-sec-transfer",
        otherPortfolioId: "port-gia",
        otherPortfolioName: "Dealing Account",
        portfolioId: "port-isa",
        portfolioName: "Northstar ISA",
        securityId: "sec-world",
        securityName: "Global Equity Index",
        shares: 4,
        taxes: 0,
        timestamp: 1_789_200_000,
        type: "security-transfer",
      },
      {
        accountId: "cash-isa",
        accountName: "Northstar ISA Cash",
        amount: 300,
        currency: "GBP",
        date: "2026-09-12",
        fees: 0,
        id: "tx-cash-transfer",
        otherAccountId: "cash-reserve",
        otherAccountName: "Reserve Cash",
        shares: 0,
        taxes: 0,
        timestamp: 1_789_200_000,
        type: "cash-transfer",
      },
      {
        accountId: "cash-isa",
        accountName: "Northstar ISA Cash",
        amount: 1257.75,
        currency: "GBP",
        date: "2026-09-10",
        fees: 1.5,
        id: "tx-buy",
        note: "Monthly invest",
        portfolioId: "port-isa",
        portfolioName: "Northstar ISA",
        securityId: "sec-world",
        securityName: "Global Equity Index",
        shares: 10,
        taxes: 6.25,
        timestamp: 1_789_000_000,
        type: "purchase",
      },
    ]);
  });

  it("refuses a transaction whose timestamp falls outside four-digit ISO years", () => {
    const tooLate = portfolioFile([
      [
        5,
        [
          [2, 6],
          [9, [[1, 300_000_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
    ]);
    const tooEarly = portfolioFile([
      [
        5,
        [
          [2, 6],
          [9, [[1, -40_000_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
    ]);

    expect(() => readPortfolioSnapshot(tooLate, "late.portfolio")).toThrow(
      new Refusal("A transaction carries an unreadable date"),
    );
    expect(() => readPortfolioSnapshot(tooEarly, "early.portfolio")).toThrow(
      new Refusal("A transaction carries an unreadable date"),
    );
  });

  it("refuses files that are not unencrypted binary Portfolio Performance files", () => {
    expect(() =>
      readPortfolioSnapshot(strToU8("<client></client>"), "bad.portfolio"),
    ).toThrow(
      new Refusal(
        "The file is saved as XML, and only a Portfolio Performance file saved in binary can be read",
      ),
    );
  });

  it("filters category securityIds to active catalogued deduplicated securities while keeping retired holding categories", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-active"],
          [3, "Active Tracker"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Retired Tracker"],
          [4, "GBP"],
          [20, 1],
        ],
      ],
      [
        3,
        [
          [1, "cash-isa"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "root"],
              [3, "Global equity"],
              [
                9,
                [
                  [1, "sec-active"],
                  [2, 5000],
                ],
              ],
              // Duplicate assignment to the same leaf is deduplicated.
              [
                9,
                [
                  [1, "sec-active"],
                  [2, 5000],
                ],
              ],
              // Retired security excluded from securityIds, kept on holding.category.
              [
                9,
                [
                  [1, "sec-retired"],
                  [2, 10_000],
                ],
              ],
              // Cash account and unlisted vehicles excluded from securityIds.
              [
                9,
                [
                  [1, "cash-isa"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-unlisted"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
    ]);

    const snapshot = readPortfolioSnapshot(file, "filtered.portfolio");
    expect(snapshot.categories).toStrictEqual([
      { id: "aa-eq", name: "Global equity", securityIds: ["sec-active"] },
    ]);
    expect(
      snapshot.holdings.map(({ category, id, isRetired }) => ({
        category,
        id,
        isRetired,
      })),
    ).toStrictEqual([
      { category: "Global equity", id: "sec-active", isRetired: false },
      { category: "Global equity", id: "sec-retired", isRetired: true },
    ]);
  });
});

describe("readTargets", () => {
  // Equities' categories come first, the largest first, the tie
  // between emerging markets and UK equity in the taxonomy's order, as
  // is the tie between the two asking for nothing; then bonds'.
  it("reads each category of the Asset Allocation taxonomy, the classes above it and its share of the whole", () => {
    const file = portfolioFile(clientOf([["Asset Allocation", reference]]));

    expect(readTargets(file)).toStrictEqual([
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity", "Developed"],
        id: "Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK",
        isImplemented: true,
        name: "FTSE Global All Cap ex-UK",
        share: 0.48,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity"],
        id: "Asset Allocation/Equity/Global emerging markets",
        isImplemented: true,
        name: "Global emerging markets",
        share: 0.12,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity", "UK"],
        id: "Asset Allocation/Equity/UK/UK equity",
        isImplemented: true,
        name: "UK equity",
        share: 0.12,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity"],
        id: "Asset Allocation/Equity/Global small cap",
        isImplemented: true,
        name: "Global small cap",
        share: 0.08,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity", "Developed"],
        id: "Asset Allocation/Equity/Developed/FTSE USA",
        isImplemented: true,
        name: "FTSE USA",
        share: 0,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Equity", "UK"],
        id: "Asset Allocation/Equity/UK/FTSE All-Share",
        isImplemented: true,
        name: "FTSE All-Share",
        share: 0,
        value: 21401,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Bonds"],
        id: "Asset Allocation/Bonds/Global bonds, hedged",
        isImplemented: true,
        name: "Global bonds, hedged",
        share: 0.14,
        value: 21401,
      },
      {
        accounts: [],
        classes: ["Bonds"],
        id: "Asset Allocation/Bonds/Index-linked gilts",
        isImplemented: false,
        name: "Index-linked gilts",
        share: 0.04,
        value: 0,
      },
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: ["Bonds"],
        id: "Asset Allocation/Bonds/Short-dated gilts",
        isImplemented: true,
        name: "Short-dated gilts",
        share: 0.02,
        value: 21401,
      },
    ]);
  });

  it("reads the Asset Allocation taxonomy wherever the file lists it among others", () => {
    const file = portfolioFile(
      clientOf([
        ["Asset Allocation", [{ assigned: 1, name: "Cash", weight: 10_000 }]],
        ["Regions", [{ assigned: 1, name: "Europe", weight: 10_000 }]],
      ]),
    );
    const reordered = portfolioFile(
      clientOf([
        ["Regions", [{ assigned: 1, name: "Europe", weight: 10_000 }]],
        ["Asset Allocation", [{ assigned: 1, name: "Cash", weight: 10_000 }]],
      ]),
    );

    expect(readTargets(file)).toStrictEqual(readTargets(reordered));
    expect(readTargets(file)).toStrictEqual([
      {
        accounts: [{ name: "Brokerage", value: 21401 }],
        classes: [],
        id: "Asset Allocation/Cash",
        isImplemented: true,
        name: "Cash",
        share: 1,
        value: 21401,
      },
    ]);
  });

  // Whether the shares add to the whole is the household's to hold.
  it("reads the shares as the weights make them, whatever they add to", () => {
    const file = portfolioFile(
      clientOf([
        [
          "Asset Allocation",
          [
            { name: "Equity", weight: 6000 },
            { name: "Bonds", weight: 3000 },
          ],
        ],
      ]),
    );

    expect(readTargets(file).map(({ share }) => share)).toStrictEqual([
      0.6, 0.3,
    ]);
  });

  // The root is the whole, whatever weight it was written with.
  it("takes no weight off the root", () => {
    const file = portfolioFile([
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [6, 5000],
            ],
          ],
          [
            5,
            [
              [1, "cash"],
              [2, "root"],
              [3, "Cash"],
              [6, 10_000],
            ],
          ],
        ],
      ],
    ]);

    expect(readTargets(file)).toStrictEqual([
      {
        accounts: [],
        classes: [],
        id: "cash",
        isImplemented: false,
        name: "Cash",
        share: 1,
        value: 0,
      },
    ]);
  });

  it("leaves out a class beneath none the taxonomy lists", () => {
    const file = portfolioFile([
      [
        8,
        [
          ...taxonomyOf("Asset Allocation", [{ name: "Cash", weight: 10_000 }]),
          [
            5,
            [
              [1, "stray"],
              [2, "gone"],
              [3, "Stray"],
              [6, 10_000],
            ],
          ],
        ],
      ],
    ]);

    expect(readTargets(file).map(({ name }) => name)).toStrictEqual(["Cash"]);
  });

  // A holds ten after a purchase, a delivery in, a sale and a delivery
  // out, a dividend moving none, at its last close of £250.46; B two at
  // 15,000p, the category taking half of it; C four of a security the
  // file does not price; and the account is no security. £2,504.60 and
  // £150, to the pound.
  it("reads what each category holds: each security assigned to it, at its last price in pounds, by what the transactions leave held", () => {
    const file = holding(
      [
        ["a", 10_000],
        ["b", 5000],
        ["c", 10_000],
        ["account", 10_000],
      ],
      [
        security("a", "GBP", 20_000_000_000, 25_046_000_000),
        security("b", "GBX", 1_500_000_000_000),
        security("c", "GBP"),
      ],
      [
        transaction(0, 1_000_000_000, "a"),
        transaction(2, 500_000_000, "a"),
        transaction(1, 300_000_000, "a"),
        transaction(3, 200_000_000, "a"),
        transaction(8, 100_000_000, "a"),
        transaction(0, 200_000_000, "b"),
        transaction(0, 400_000_000, "c"),
        transaction(6, 10_000_000_000, null),
      ],
    );

    expect(readTargets(file)).toStrictEqual([
      {
        accounts: [],
        classes: [],
        id: "cash",
        isImplemented: true,
        name: "Cash",
        share: 1,
        value: 2655,
      },
    ]);
  });

  // a is £10 a share and b £20. ISA buys 10 of a and moves 4 to GIA;
  // GIA buys 5 of b, of which the category takes half; Spare buys 3 of
  // a and sells them; Junior, a second account named ISA, buys 2 of a;
  // and a purchase naming no account, and one naming an account the
  // client does not list, buy 1 of a each. ISA holds £80, GIA £40 of a
  // and £50 of b, and Spare nothing; the whole is £190.
  it("reads what each securities account holds of a category, a transfer moving shares from one to the other", () => {
    const shares = 100_000_000;
    const inAccount = (
      written: Written,
      account: string,
      other?: string,
    ): Written => [
      ...written,
      [4, account],
      ...(other === undefined ? [] : [[6, other] as const]),
    ];
    const accounts = (
      [
        ["isa", "ISA"],
        ["gia", "GIA"],
        ["spare", "Spare"],
        ["junior", "ISA"],
      ] as const
    ).map(
      ([id, name]) =>
        [
          4,
          [
            [1, id],
            [2, name],
          ],
        ] as const,
    );
    const file = portfolioFile([
      ...accounts,
      ...holdingClient(
        [
          ["a", 10_000],
          ["b", 5000],
        ],
        [
          security("a", "GBP", 1_000_000_000),
          security("b", "GBP", 2_000_000_000),
        ],
        [
          inAccount(transaction(0, 10 * shares, "a"), "isa"),
          inAccount(transaction(4, 4 * shares, "a"), "isa", "gia"),
          inAccount(transaction(0, 5 * shares, "b"), "gia"),
          inAccount(transaction(0, 3 * shares, "a"), "spare"),
          inAccount(transaction(1, 3 * shares, "a"), "spare"),
          inAccount(transaction(0, 2 * shares, "a"), "junior"),
          transaction(0, shares, "a"),
          inAccount(transaction(0, shares, "a"), "unlisted"),
        ],
      ),
    ]);

    expect(readTargets(file)).toStrictEqual([
      expect.objectContaining({
        accounts: [
          { name: "ISA", value: 80 },
          { name: "GIA", value: 90 },
        ],
        value: 190,
      }),
    ]);
  });

  it("refuses a security held and assigned that is priced in a currency it has no pound for, by name", () => {
    const priced = (currency: null | string): Uint8Array =>
      holding(
        [["x", 10_000]],
        [security("x", currency, 10_000_000_000)],
        [transaction(0, 100_000_000, "x")],
      );

    expect(() => readTargets(priced("USD"))).toThrow(
      new Refusal(
        "The file holds Fund x, priced in USD, and no transaction in pounds gives a rate for it",
      ),
    );
    expect(() => readTargets(priced(null))).toThrow(
      new Refusal(
        "The file holds Fund x, priced in no currency, and no transaction in pounds gives a rate for it",
      ),
    );
  });

  // x is priced at $100 and ten are held: six bought on day 2 for £450,
  // $600, and four on day 1 for £320, $400, written in that order, so
  // the latest by date rather than the last written gives the rate,
  // £0.75 a dollar. A fee of £3.99 on day 3 in pounds alone, a tax of
  // £1 on day 3 naming dollars but with no figure in them, and a
  // dividend on day 3 of €900 that was $1,000, give none. £750.
  it("prices a security in another currency at the rate the latest transaction in pounds carrying that currency was made at", () => {
    const file = holding(
      [["x", 10_000]],
      [security("x", "USD", 10_000_000_000)],
      [
        transaction(0, 600_000_000, {
          day: 2,
          on: "x",
          unit: [
            [2, 45_000],
            [4, 60_000],
            [5, "USD"],
          ],
        }),
        transaction(0, 400_000_000, {
          day: 1,
          on: "x",
          unit: [
            [2, 32_000],
            [4, 40_000],
            [5, "USD"],
          ],
        }),
        transaction(13, 0, { day: 3, on: "x", unit: [[2, 399]] }),
        transaction(11, 0, {
          day: 3,
          on: "x",
          unit: [
            [2, 100],
            [5, "USD"],
          ],
        }),
        transaction(8, 0, {
          currency: "EUR",
          day: 3,
          on: "x",
          unit: [
            [2, 90_000],
            [4, 100_000],
            [5, "USD"],
          ],
        }),
      ],
    );

    expect(readTargets(file).map(({ value }) => value)).toStrictEqual([750]);
  });

  it("holds nothing of a security in another currency that nothing is held of, rather than refusing it", () => {
    const file = holding(
      [["x", 10_000]],
      [security("x", "USD", 10_000_000_000)],
      [transaction(0, 100_000_000, "x"), transaction(1, 100_000_000, "x")],
    );

    expect(readTargets(file).map(({ value }) => value)).toStrictEqual([0]);
  });

  it("refuses a file that is no zip", () => {
    expect(() => readTargets(strToU8("Account,Balance\nISA,1000"))).toThrow(
      new Refusal(
        "The file is not a zip, as a Portfolio Performance file saved in binary is",
      ),
    );
  });

  // Portfolio Performance writes PORTFOLIO, then the cipher and the
  // encrypted client.
  it("refuses a file saved with a password, saying so", () => {
    expect(() =>
      readTargets(
        new Uint8Array([...strToU8("PORTFOLIO"), 1, 0, 0, 0, 2, 0x8f, 0x3a]),
      ),
    ).toThrow(
      new Refusal(
        "The file is encrypted, and only a Portfolio Performance file saved in binary without a password can be read",
      ),
    );
  });

  it("refuses a file saved as XML, compressed or not, saying so", () => {
    const savedAsXml = new Refusal(
      "The file is saved as XML, and only a Portfolio Performance file saved in binary can be read",
    );

    expect(() =>
      readTargets(strToU8('<?xml version="1.0"?><client></client>')),
    ).toThrow(savedAsXml);
    expect(() =>
      readTargets(zipSync({ "data.xml": strToU8("<client></client>") })),
    ).toThrow(savedAsXml);
  });

  it("refuses a zip holding no data.portfolio", () => {
    expect(() =>
      readTargets(zipSync({ "other.portfolio": strToU8("PPPBV1") })),
    ).toThrow(new Refusal("The file holds no data.portfolio"));
  });

  it("refuses data that does not open with Portfolio Performance's signature", () => {
    expect(() =>
      readTargets(
        portfolioFile(clientOf([["Asset Allocation", reference]]), "PPPBV2"),
      ),
    ).toThrow(
      new Refusal("The file is not in Portfolio Performance's binary format"),
    );
  });

  it("refuses a file with no Asset Allocation taxonomy, naming those it has with a name", () => {
    expect(() =>
      readTargets(
        portfolioFile(
          clientOf([
            ["Regions", reference],
            ["Security Type", reference],
          ]),
        ),
      ),
    ).toThrow(
      new Refusal(
        "The file has no Asset Allocation taxonomy, only Regions, Security Type",
      ),
    );
    expect(() => readTargets(portfolioFile(clientOf([])))).toThrow(
      new Refusal("The file has no Asset Allocation taxonomy, only none"),
    );
    expect(() => readTargets(portfolioFile([[8, [[1, "unnamed"]]]]))).toThrow(
      new Refusal("The file has no Asset Allocation taxonomy, only none"),
    );
  });

  it("refuses a taxonomy listing a class twice", () => {
    const file = portfolioFile([
      [
        8,
        [
          ...taxonomyOf("Asset Allocation", reference),
          [
            5,
            [
              [1, "Asset Allocation/Bonds"],
              [3, "Bonds"],
            ],
          ],
        ],
      ],
    ]);

    expect(() => readTargets(file)).toThrow(
      new Refusal("The Asset Allocation taxonomy lists a class twice"),
    );
  });

  it("refuses a taxonomy with a class of no id", () => {
    const file = portfolioFile([
      [
        8,
        [
          ...taxonomyOf("Asset Allocation", reference),
          [
            5,
            [
              [2, "Asset Allocation"],
              [3, "Cash"],
              [6, 0],
            ],
          ],
        ],
      ],
    ]);

    expect(() => readTargets(file)).toThrow(
      new Refusal("The Asset Allocation taxonomy has a class with no id"),
    );
  });

  it("trims leading and trailing spaces from leaf category names", () => {
    const file = portfolioFile(
      clientOf([
        [
          "Asset Allocation",
          [
            {
              beneath: [{ name: "  Global equity  ", weight: 10_000 }],
              name: "Equity",
              weight: 10_000,
            },
          ],
        ],
      ]),
    );

    expect(readTargets(file).map(({ name }) => name)).toStrictEqual([
      "Global equity",
    ]);
    expect(
      readPortfolioTargets(file).categories.map(({ name }) => name),
    ).toStrictEqual(["Global equity"]);
  });

  // A name of nothing but space is no name to the household either,
  // which trims it.
  it("refuses a category with no name, saying where it sits", () => {
    const named = (name: string): Uint8Array =>
      portfolioFile(
        clientOf([
          [
            "Asset Allocation",
            [
              {
                beneath: [{ name, weight: 10_000 }],
                name: "Equity",
                weight: 10_000,
              },
            ],
          ],
        ]),
      );

    expect(() => readTargets(named(" "))).toThrow(
      new Refusal(
        "The Asset Allocation taxonomy has a category with no name beneath Equity",
      ),
    );
    expect(() =>
      readTargets(
        portfolioFile([
          [
            8,
            [
              [2, "Asset Allocation"],
              [5, [[1, "root"]]],
              [
                5,
                [
                  [1, "unnamed"],
                  [2, "root"],
                  [6, 10_000],
                ],
              ],
            ],
          ],
        ]),
      ),
    ).toThrow(
      new Refusal(
        "The Asset Allocation taxonomy has a category with no name beneath its root",
      ),
    );
  });

  it("refuses a taxonomy with no root", () => {
    const file = portfolioFile([
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "cash"],
              [2, "root"],
              [3, "Cash"],
            ],
          ],
        ],
      ],
    ]);

    expect(() => readTargets(file)).toThrow(
      new Refusal("The Asset Allocation taxonomy has no root"),
    );
  });

  it("refuses a taxonomy with nothing beneath its root", () => {
    expect(() =>
      readTargets(portfolioFile(clientOf([["Asset Allocation", []]]))),
    ).toThrow(new Refusal("The Asset Allocation taxonomy holds no classes"));
  });
});

describe("reweighted", () => {
  const file = portfolioFile(
    clientOf([
      ["Asset Allocation", reference],
      ["Regions", [{ assigned: 1, name: "Europe", weight: 10_000 }]],
    ]),
  );
  const idOf = (name: string): string =>
    readTargets(file).find((category) => category.name === name)?.id ?? "";

  // Developed is the two beneath it added up, 0.7875 of the 0.9 in
  // equities, and its two split five sevenths to two, which no
  // hundredth of a per cent holds: 7142.86 and 2857.14 are rounded to
  // 7143 and 2857, the hundredth left over going to the larger
  // remainder.
  it("weights each class by its share over its parent's, rounded to add up to the whole beneath each parent", () => {
    const shares = new Map([
      [idOf("FTSE All-Share"), 0],
      [idOf("FTSE Global All Cap ex-UK"), 0.5625],
      [idOf("FTSE USA"), 0.225],
      [idOf("Global bonds, hedged"), 0.075],
      [idOf("Global emerging markets"), 0.05625],
      [idOf("Global small cap"), 0],
      [idOf("Index-linked gilts"), 0.025],
      [idOf("Short-dated gilts"), 0],
      [idOf("UK equity"), 0.05625],
    ]);

    const written = reweighted(file, shares);

    expect(weightsIn(written)).toStrictEqual(
      new Map([
        ["Asset Allocation", 10_000],
        ["Asset Allocation/Bonds", 1000],
        ["Asset Allocation/Bonds/Global bonds, hedged", 7500],
        ["Asset Allocation/Bonds/Index-linked gilts", 2500],
        ["Asset Allocation/Bonds/Short-dated gilts", 0],
        ["Asset Allocation/Equity", 9000],
        ["Asset Allocation/Equity/Developed", 8750],
        ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 7143],
        ["Asset Allocation/Equity/Developed/FTSE USA", 2857],
        ["Asset Allocation/Equity/Global emerging markets", 625],
        ["Asset Allocation/Equity/Global small cap", 0],
        ["Asset Allocation/Equity/UK", 625],
        ["Asset Allocation/Equity/UK/FTSE All-Share", 0],
        ["Asset Allocation/Equity/UK/UK equity", 10_000],
      ]),
    );
    const read = readTargets(written);
    expect(read.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1, 12);
    expect(read.map(({ name, share }) => [name, share])).toStrictEqual([
      ["FTSE Global All Cap ex-UK", expect.closeTo(0.56251125, 12)],
      ["FTSE USA", expect.closeTo(0.22498875, 12)],
      ["Global emerging markets", expect.closeTo(0.05625, 12)],
      ["UK equity", expect.closeTo(0.05625, 12)],
      ["FTSE All-Share", 0],
      ["Global small cap", 0],
      ["Global bonds, hedged", expect.closeTo(0.075, 12)],
      ["Index-linked gilts", expect.closeTo(0.025, 12)],
      ["Short-dated gilts", 0],
    ]);
  });

  // Written back with the shares it already holds, the file is the file:
  // the weights land where they were written, a nought stays unwritten,
  // and the other taxonomy, the securities and the transactions are not
  // touched.
  it("keeps everything but the weights byte for byte, and the weights where they were written", () => {
    const shares = new Map(
      readTargets(file).map(({ id, share }) => [id, share] as const),
    );

    const written = reweighted(file, shares);

    expect(unzipSync(written)).toStrictEqual(unzipSync(file));
    expect(readTargets(written)).toStrictEqual(readTargets(file));
  });

  it("weighs every class beneath a parent holding nothing as nothing, and a category given no share as holding none", () => {
    const written = reweighted(
      file,
      new Map([
        [idOf("Global emerging markets"), 0.75],
        [idOf("UK equity"), 0.25],
      ]),
    );

    expect(weightsIn(written)).toStrictEqual(
      new Map([
        ["Asset Allocation", 10_000],
        ["Asset Allocation/Bonds", 0],
        ["Asset Allocation/Bonds/Global bonds, hedged", 0],
        ["Asset Allocation/Bonds/Index-linked gilts", 0],
        ["Asset Allocation/Bonds/Short-dated gilts", 0],
        ["Asset Allocation/Equity", 10_000],
        ["Asset Allocation/Equity/Developed", 0],
        ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0],
        ["Asset Allocation/Equity/Developed/FTSE USA", 0],
        ["Asset Allocation/Equity/Global emerging markets", 7500],
        ["Asset Allocation/Equity/Global small cap", 0],
        ["Asset Allocation/Equity/UK", 2500],
        ["Asset Allocation/Equity/UK/FTSE All-Share", 0],
        ["Asset Allocation/Equity/UK/UK equity", 10_000],
      ]),
    );
  });

  // Three equal shares are 3333.33 each; the hundredth left over goes to
  // the first, their remainders being equal.
  it("gives the hundredths left over to the largest remainders, the earlier first among equals", () => {
    const thirds = portfolioFile(
      clientOf([
        [
          "Asset Allocation",
          [
            { name: "One", weight: 5000 },
            { name: "Two", weight: 3000 },
            { name: "Three", weight: 2000 },
          ],
        ],
      ]),
    );

    expect(
      weightsIn(
        reweighted(
          thirds,
          new Map([
            ["Asset Allocation/One", 1 / 3],
            ["Asset Allocation/Three", 1 / 3],
            ["Asset Allocation/Two", 1 / 3],
          ]),
        ),
      ),
    ).toStrictEqual(
      new Map([
        ["Asset Allocation", 10_000],
        ["Asset Allocation/One", 3334],
        ["Asset Allocation/Three", 3333],
        ["Asset Allocation/Two", 3333],
      ]),
    );
  });

  // Weighted each by its parent's, nine tenths would scale to the
  // whole without a word.
  it("refuses shares that do not add up to the whole, saying what they add up to", () => {
    expect(() =>
      reweighted(
        file,
        new Map([
          [idOf("FTSE Global All Cap ex-UK"), 0.6],
          [idOf("Global bonds, hedged"), 0.3],
        ]),
      ),
    ).toThrow(
      new Refusal("The shares given add up to 90.00% rather than 100%"),
    );
    expect(() => reweighted(file, new Map())).toThrow(
      new Refusal("The shares given add up to 0.00% rather than 100%"),
    );
  });

  it("refuses what it could not read, as reading does", () => {
    const whole = new Map([["Asset Allocation/Cash", 1]]);

    expect(() => reweighted(strToU8("<?xml version='1.0'?>"), whole)).toThrow(
      new Refusal(
        "The file is saved as XML, and only a Portfolio Performance file saved in binary can be read",
      ),
    );
    expect(() =>
      reweighted(
        portfolioFile(clientOf([["Regions", [{ name: "UK", weight: 1 }]]])),
        whole,
      ),
    ).toThrow(
      new Refusal("The file has no Asset Allocation taxonomy, only Regions"),
    );
    expect(() =>
      reweighted(portfolioFile(clientOf([["Asset Allocation", []]])), whole),
    ).toThrow(new Refusal("The Asset Allocation taxonomy holds no classes"));
  });
});

function rawClientOf(file: Uint8Array): Uint8Array {
  const data = unzipSync(file)["data.portfolio"];
  if (data === undefined) {
    throw new Error("missing data.portfolio");
  }
  return data.subarray(6);
}

// Builds a zip holding data.portfolio with unknown fields (fixed64 field 101,
// fixed32 field 102, unknown varint field 98, extension bytes field 99) plus a
// sibling zip entry so tests verify byte-for-byte preservation across writers.
function richPortfolioFile(client: Written): Uint8Array<ArrayBuffer> {
  const unknownFields = new Uint8Array([
    0xa9, 0x06, 1, 2, 3, 4, 5, 6, 7, 8, 0xb5, 0x06, 9, 10, 11, 12,
  ]);
  const clientBytes = joined([
    protobufOf(client),
    protobufOf([
      [98, 42],
      [99, new Uint8Array([0xde, 0xad, 0xbe, 0xef])],
    ]),
    unknownFields,
  ]);
  return new Uint8Array(
    zipSync({
      "data.portfolio": joined([strToU8("PPPBV1"), clientBytes]),
      "sibling.txt": strToU8("keep me byte-for-byte"),
    }),
  );
}

describe("appendAccount", () => {
  it("appends cash and securities accounts while preserving existing bytes, unknown fields, and sibling zip parts", () => {
    const base = richPortfolioFile([
      [1, 66],
      [
        3,
        [
          [1, "cash-existing"],
          [2, "Existing Cash"],
          [3, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);
    const originalClient = rawClientOf(base);

    const cash = appendAccount(
      base,
      {
        currency: "USD",
        kind: "cash",
        name: "  Dollar Pot  ",
        note: "  FX reserve  ",
      },
      { now: new Date("2026-09-25T12:30:00.250Z"), uuid: () => "cash-new" },
    );

    expect(cash.id).toBe("cash-new");
    const afterCashParts = unzipSync(cash.content);
    expect(afterCashParts["sibling.txt"]).toStrictEqual(
      strToU8("keep me byte-for-byte"),
    );
    const afterCashClient = rawClientOf(cash.content);
    expect(afterCashClient.subarray(0, originalClient.length)).toStrictEqual(
      originalClient,
    );

    const cashMsg = messagesAt(messageOf(afterCashClient), 3).at(-1);
    expect(cashMsg).toBeDefined();
    const cashUpdated = messagesAt(cashMsg ?? new Map(), 7)[0];
    expect(int64At(cashUpdated ?? new Map(), 1)).toBe(1_790_339_400);
    expect(int32At(cashUpdated ?? new Map(), 2)).toBe(250_000_000);

    // Append a securities account linked to the newly added cash account, and
    // another unlinked securities account with default clock/uuid options.
    const linked = appendAccount(
      cash.content,
      {
        kind: "securities",
        name: "  Brokerage GIA  ",
        note: "  Core dealing  ",
        referenceAccountId: "cash-new",
      },
      { now: new Date(0), uuid: () => "port-new" },
    );
    expect(linked.id).toBe("port-new");

    const portMsg = messagesAt(messageOf(rawClientOf(linked.content)), 4).at(
      -1,
    );
    // Epoch-0 timestamp is still present on the wire as a zero-length submessage.
    expect(portMsg?.has(7)).toBe(true);
    expect(messagesAt(portMsg ?? new Map(), 7)).toStrictEqual([new Map()]);

    const unlinked = appendAccount(linked.content, {
      kind: "securities",
      name: "Direct Certs",
      note: "   ",
    });
    expect(unlinked.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );

    const snapshot = readPortfolioSnapshot(unlinked.content, "test.portfolio");
    expect(
      snapshot.cashAccounts.map((a) => [a.id, a.name, a.currency, a.note]),
    ).toStrictEqual([
      ["cash-existing", "Existing Cash", "GBP", undefined],
      ["cash-new", "Dollar Pot", "USD", "FX reserve"],
    ]);
    expect(
      snapshot.securitiesAccounts.map((a) => [
        a.id,
        a.name,
        a.referenceAccountId,
        a.note,
      ]),
    ).toStrictEqual([
      ["port-new", "Brokerage GIA", "cash-new", "Core dealing"],
      [unlinked.id, "Direct Certs", undefined, undefined],
    ]);

    // Default-level zip overflow retries at level 9 cleanly.
    const incompressible = new Uint8Array(4_010_000);
    let seed = 0x1234_5678;
    for (let i = 0; i < incompressible.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      incompressible[i] = seed & 0xff;
    }
    const largeZip = new Uint8Array(
      zipSync(
        {
          "blob.bin": incompressible,
          "data.portfolio": joined([strToU8("PPPBV1"), protobufOf([[1, 66]])]),
        },
        { level: 0 },
      ),
    );
    const rewrittenLarge = appendAccount(largeZip, {
      currency: "GBP",
      kind: "cash",
      name: "Large File Cash",
    });
    expect(
      readPortfolioSnapshot(rewrittenLarge.content, "large.portfolio")
        .cashAccounts[0]?.name,
    ).toBe("Large File Cash");
  });

  it("refuses blank names, unsupported currencies, and missing or synthetic reference accounts", () => {
    const fileWithSyntheticCash = portfolioFile([
      [1, 66],
      // Cash account without field 1 id gets synthetic "account-0" in snapshot.
      [
        3,
        [
          [2, "Nameless Id Cash"],
          [3, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);

    expect(() =>
      appendAccount(fileWithSyntheticCash, {
        currency: "GBP",
        kind: "cash",
        name: "   ",
      }),
    ).toThrow(new Refusal("Account name cannot be blank"));

    expect(() =>
      appendAccount(fileWithSyntheticCash, {
        currency: "GBX",
        kind: "cash",
        name: "Pence Cash",
      }),
    ).toThrow(new Refusal('Currency "GBX" is not supported'));

    expect(() =>
      appendAccount(fileWithSyntheticCash, {
        currency: "gbp",
        kind: "cash",
        name: "Lower Cash",
      }),
    ).toThrow(new Refusal('Currency "gbp" is not supported'));

    expect(() =>
      appendAccount(fileWithSyntheticCash, {
        kind: "securities",
        name: "Bad Link",
        referenceAccountId: "account-0",
      }),
    ).toThrow(new Refusal("The selected reference cash account was not found"));
  });

  it("refuses corrupted protobuf bytes even for cash or unlinked securities accounts", () => {
    const corrupt = new Uint8Array(
      zipSync({
        "data.portfolio": new Uint8Array([
          ...strToU8("PPPBV1"),
          0x12, // field 2, length-delimited
          0x10, // claims 16 bytes, truncated immediately
          0x01,
        ]),
      }),
    );

    expect(() =>
      appendAccount(corrupt, {
        currency: "GBP",
        kind: "cash",
        name: "Corrupt Cash",
      }),
    ).toThrow(new Refusal("The data is cut short partway through a field"));

    expect(() =>
      appendAccount(corrupt, {
        kind: "securities",
        name: "Corrupt Securities",
      }),
    ).toThrow(new Refusal("The data is cut short partway through a field"));
  });
});

describe("appendSecurity", () => {
  it("appends a security with optional dated initial price and Asset Allocation assignment while preserving other taxonomies and bytes", () => {
    const base = richPortfolioFile([
      [1, 66],
      [
        8,
        [
          [1, "tax-regions"],
          [2, "Regions"],
          [
            5,
            [
              [1, "reg-root"],
              [3, "Regions"],
            ],
          ],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "aa-equity"],
              [2, "aa-root"],
              [3, "Global equity"],
              [6, 7000],
              [
                9,
                [
                  [1, "existing-sec"],
                  [2, 10_000],
                  [3, 4],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-bonds"],
              [2, "aa-root"],
              [3, "UK gilts"],
              [6, 3000],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const added = appendSecurity(
      base,
      {
        categoryId: "aa-equity",
        currency: "GBX",
        isin: "  GB00TEST0002  ",
        latestPrice: 214.015,
        name: "  UK Gilts Tracker  ",
        note: "  Accumulating  ",
        ticker: "  UKGT  ",
      },
      {
        now: new Date("2026-09-25T10:00:00Z"),
        today: "2026-09-25",
        uuid: () => "sec-new",
      },
    );

    expect(added.id).toBe("sec-new");
    const snapshot = readPortfolioSnapshot(added.content, "sec.portfolio");
    expect(snapshot.holdings).toStrictEqual([
      {
        category: "Global equity",
        categoryId: "aa-equity",
        currency: "GBX",
        gbpRate: 0.01,
        id: "sec-new",
        isin: "GB00TEST0002",
        isRetired: false,
        isSplitCategory: false,
        latestPrice: 214.015,
        latestPriceDate: "2026-09-25",
        name: "UK Gilts Tracker",
        note: "Accumulating",
        shares: 0,
        sharesByAccount: [],
        ticker: "UKGT",
        transactionCount: 0,
      },
    ]);

    // Assignment rank increments past existing max rank (4 -> 5), and Regions taxonomy stays untouched.
    const client = messageOf(rawClientOf(added.content));
    const aaTax = messagesAt(client, 8)[1] ?? new Map();
    const eqClass = messagesAt(aaTax, 5)[1] ?? new Map();
    const assignments = messagesAt(eqClass, 9);
    expect(assignments).toHaveLength(2);
    expect(textAt(assignments[1] ?? new Map(), 1)).toBe("sec-new");
    expect(int32At(assignments[1] ?? new Map(), 2)).toBe(10_000);
    expect(int32At(assignments[1] ?? new Map(), 3)).toBe(5);

    // Minimal security with null price, explicit latestPriceDate=1970-01-01, and no category.
    const minimal = appendSecurity(
      added.content,
      { currency: "USD", latestPrice: null, name: "Minimal US ETF" },
      { uuid: () => "sec-min" },
    );
    const epochDated = appendSecurity(
      minimal.content,
      {
        categoryId: "aa-bonds",
        currency: "GBP",
        latestPrice: 100,
        latestPriceDate: "1970-01-01",
        name: "Epoch Fund",
      },
      { uuid: () => "sec-epoch" },
    );
    const finalSnapshot = readPortfolioSnapshot(
      epochDated.content,
      "sec.portfolio",
    );
    expect(
      finalSnapshot.holdings.find((h) => h.id === "sec-min")?.latestPrice,
    ).toBeNull();
    expect(
      finalSnapshot.holdings.find((h) => h.id === "sec-epoch"),
    ).toMatchObject({
      category: "UK gilts",
      latestPrice: 100,
      latestPriceDate: "1970-01-01",
    });

    // Empty class assignment list starts at rank 0.
    const bondClass = messagesAt(
      messagesAt(messageOf(rawClientOf(epochDated.content)), 8)[1] ?? new Map(),
      5,
    )[2];
    expect(
      int32At(messagesAt(bondClass ?? new Map(), 9)[0] ?? new Map(), 3),
    ).toBe(0);
  });

  it("refuses blank names, bad currencies, invalid dates or prices, and unknown or non-leaf Asset Allocation categories", () => {
    const file = samplePortfolioFile();
    expect(() =>
      appendSecurity(file, { currency: "GBP", latestPrice: null, name: "" }),
    ).toThrow(new Refusal("Security name cannot be blank"));

    expect(() =>
      appendSecurity(file, { currency: "123", latestPrice: null, name: "Bad" }),
    ).toThrow(new Refusal('Currency "123" is not supported'));

    expect(() =>
      appendSecurity(file, {
        currency: "GBP",
        latestPrice: 0,
        name: "Zero Price",
      }),
    ).toThrow(new Refusal("Latest price must be greater than zero"));

    expect(() =>
      appendSecurity(file, {
        currency: "GBP",
        latestPrice: 1e-10,
        name: "Sub-unit Price",
      }),
    ).toThrow(new Refusal("Latest price must be greater than zero"));

    expect(() =>
      appendSecurity(file, {
        currency: "GBP",
        latestPrice: 100_000_000,
        name: "Huge Price",
      }),
    ).toThrow(new Refusal("Latest price is out of range"));

    expect(() =>
      appendSecurity(file, {
        currency: "GBP",
        latestPrice: 10,
        latestPriceDate: "2026-02-31",
        name: "Bad Date",
      }),
    ).toThrow(new Refusal("Enter a valid calendar date"));

    // Rejects root (non-leaf) and unknown category ids.
    expect(() =>
      appendSecurity(file, {
        categoryId: "aa-root",
        currency: "GBP",
        latestPrice: null,
        name: "Root Assigned",
      }),
    ).toThrow(new Refusal("The selected asset class was not found"));

    expect(() =>
      appendSecurity(file, {
        categoryId: "missing",
        currency: "GBP",
        latestPrice: null,
        name: "Missing Assigned",
      }),
    ).toThrow(new Refusal("The selected asset class was not found"));
  });

  it("updates only the first Asset Allocation taxonomy when a duplicate taxonomy shares that name", () => {
    const duplicateTaxonomies = portfolioFile([
      [1, 66],
      [
        8,
        [
          [1, "tax-aa-first"],
          [2, "Asset Allocation"],
          [5, [[1, "aa-root-1"]]],
          [
            5,
            [
              [1, "aa-equity"],
              [2, "aa-root-1"],
              [3, "Global equity"],
              [6, 10_000],
            ],
          ],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa-second"],
          [2, "Asset Allocation"],
          [5, [[1, "aa-root-2"]]],
          [
            5,
            [
              [1, "aa-equity"],
              [2, "aa-root-2"],
              [3, "Duplicate equity"],
              [6, 10_000],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const added = appendSecurity(
      duplicateTaxonomies,
      {
        categoryId: "aa-equity",
        currency: "GBP",
        latestPrice: null,
        name: "First Only Fund",
      },
      { uuid: () => "sec-first-only" },
    );

    const taxonomies = messagesAt(messageOf(rawClientOf(added.content)), 8);
    const firstLeaf = messagesAt(taxonomies[0] ?? new Map(), 5)[1];
    const secondLeaf = messagesAt(taxonomies[1] ?? new Map(), 5)[1];
    expect(messagesAt(firstLeaf ?? new Map(), 9)).toHaveLength(1);
    expect(messagesAt(secondLeaf ?? new Map(), 9)).toHaveLength(0);
  });
});

describe("appendTransaction", () => {
  it("appends all 15 transaction types with cross-entry ids, fee/tax units, and clean round-trip through snapshot, targets, and portfolios", () => {
    const base = richPortfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-world"],
          [3, "Global Equity Index"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_718],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      [
        3,
        [
          [1, "cash-a"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      // Legacy cash account omitting field 3 resolves to baseCurrency (GBP).
      [
        3,
        [
          [1, "cash-b"],
          [2, "Reserve Cash"],
        ],
      ],
      [
        4,
        [
          [1, "port-a"],
          [2, "Northstar ISA"],
          [5, "cash-a"],
        ],
      ],
      [
        4,
        [
          [1, "port-b"],
          [2, "Harbour GIA"],
          [5, "cash-b"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "aa-root"],
              [3, "Equities"],
              [6, 10_000],
              [
                9,
                [
                  [1, "sec-world"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    let nextId = 0;
    const opts = {
      now: new Date("2026-09-25T15:00:00Z"),
      uuid: (): string => `gen-${String(++nextId)}`,
    };

    const cases = [
      {
        accountId: "cash-a",
        amount: 2000,
        currency: "GBP",
        date: "2026-09-01",
        fees: 0,
        note: "Initial funding",
        shares: 0,
        taxes: 0,
        type: "deposit" as const,
      },
      {
        accountId: "cash-a",
        amount: 1005.5,
        currency: "GBP",
        date: "2026-09-02",
        fees: 3.5,
        portfolioId: "port-a",
        securityId: "sec-world",
        shares: 10,
        taxes: 2,
        type: "purchase" as const,
      },
      {
        accountId: "cash-a",
        amount: 200,
        currency: "GBP",
        date: "2026-09-03",
        fees: 1.5,
        portfolioId: "port-a",
        securityId: "sec-world",
        shares: 2,
        taxes: 0,
        type: "sale" as const,
      },
      {
        amount: 500,
        currency: "GBP",
        date: "2026-09-04",
        fees: 2.5,
        portfolioId: "port-a",
        securityId: "sec-world",
        shares: 5,
        taxes: 0,
        type: "inbound-delivery" as const,
      },
      {
        amount: 100,
        currency: "GBP",
        date: "2026-09-05",
        fees: 0,
        portfolioId: "port-a",
        securityId: "sec-world",
        shares: 1,
        taxes: 1,
        type: "outbound-delivery" as const,
      },
      {
        amount: 0,
        currency: "GBP",
        date: "2026-09-06",
        fees: 0,
        otherPortfolioId: "port-b",
        portfolioId: "port-a",
        securityId: "sec-world",
        shares: 2,
        taxes: 0,
        type: "security-transfer" as const,
      },
      {
        accountId: "cash-a",
        amount: 100,
        currency: "GBP",
        date: "2026-09-07",
        fees: 0,
        otherAccountId: "cash-b",
        shares: 0,
        taxes: 0,
        type: "cash-transfer" as const,
      },
      {
        accountId: "cash-a",
        amount: 50,
        currency: "GBP",
        date: "2026-09-08",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "removal" as const,
      },
      {
        accountId: "cash-a",
        amount: 25,
        currency: "GBP",
        date: "2026-09-09",
        fees: 0.5,
        securityId: "sec-world",
        shares: 0,
        taxes: 3.75,
        type: "dividend" as const,
      },
      {
        accountId: "cash-a",
        amount: 4.2,
        currency: "GBP",
        date: "2026-09-10",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "interest" as const,
      },
      {
        accountId: "cash-a",
        amount: 1.1,
        currency: "GBP",
        date: "2026-09-11",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "interest-charge" as const,
      },
      {
        accountId: "cash-a",
        amount: 6,
        currency: "GBP",
        date: "2026-09-12",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "tax" as const,
      },
      {
        accountId: "cash-a",
        amount: 2,
        currency: "GBP",
        date: "2026-09-13",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "tax-refund" as const,
      },
      {
        accountId: "cash-a",
        amount: 3,
        currency: "GBP",
        date: "2026-09-14",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "fee" as const,
      },
      {
        accountId: "cash-a",
        amount: 1,
        currency: "GBP",
        date: "1970-01-01",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "fee-refund" as const,
      },
    ];

    let file = base;
    for (const input of cases) {
      file = appendTransaction(file, input, opts).content;
    }

    const rawTxs = messagesAt(messageOf(rawClientOf(file)), 5);
    expect(rawTxs).toHaveLength(15);

    // Cross-entry types (purchase, sale, security-transfer, cash-transfer) carry distinct otherUuid + otherUpdatedAt.
    const crossIndices = [1, 2, 5, 6];
    for (const idx of crossIndices) {
      const tx = rawTxs[idx] ?? new Map();
      const txId = textAt(tx, 1);
      const otherId = textAt(tx, 7);
      expect(otherId).toBeDefined();
      expect(otherId).not.toBe(txId);
      expect(tx.has(8)).toBe(true);
    }
    // Non-cross-entry deposit omits field 7 and 8.
    expect(rawTxs[0]?.has(7)).toBe(false);
    expect(rawTxs[0]?.has(8)).toBe(false);

    // Purchase fee & tax units carry matching field 3 currencyCode and never GROSS_VALUE.
    const purchaseUnits = messagesAt(rawTxs[1] ?? new Map(), 15);
    expect(
      purchaseUnits.map((u) => [int32At(u, 1), int64At(u, 2), textAt(u, 3)]),
    ).toStrictEqual([
      [2, 350, "GBP"],
      [1, 200, "GBP"],
    ]);

    // Round-trip through all three readers.
    const snapshot = readPortfolioSnapshot(file, "all15.portfolio");
    expect(snapshot.transactions).toHaveLength(15);
    expect(snapshot.transactions.at(-1)?.date).toBe("1970-01-01");
    expect(snapshot.holdings[0]?.shares).toBe(12);
    expect(snapshot.holdings[0]?.sharesByAccount).toStrictEqual([
      { portfolioId: "port-a", shares: 10 },
      { portfolioId: "port-b", shares: 2 },
    ]);
    expect(snapshot.cashAccounts.find((a) => a.id === "cash-b")?.balance).toBe(
      100,
    );
    expect(readTargets(file)[0]?.value).toBe(1200);
    expect(readPortfolioTargets(file).portfolios).toStrictEqual([
      {
        cash: 1067,
        name: "Northstar ISA",
        paid: [
          { amount: 2000, on: "2026-09-01" },
          { amount: -50, on: "2026-09-08" },
        ],
      },
      { cash: 100, name: "Harbour GIA", paid: [] },
    ]);
  });

  it("refuses mismatched currencies, missing cross-currency FX amounts, synthetic/missing ids, self-transfers, and invalid costs or shares", () => {
    const file = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-1"],
          [3, "Global Equity"],
          [4, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "GBP Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "USD Cash"],
          [3, "USD"],
        ],
      ],
      // Account with no field 1 id (synthetic fallback in snapshot) must be rejected.
      [
        3,
        [
          [2, "No Id Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "ISA"],
        ],
      ],
      [12, "GBP"],
    ]);

    const baseTx = {
      accountId: "cash-gbp",
      amount: 100,
      currency: "GBP",
      date: "2026-09-25",
      fees: 0,
      shares: 0,
      taxes: 0,
      type: "deposit" as const,
    };

    expect(() =>
      appendTransaction(file, { ...baseTx, currency: "USD" }),
    ).toThrow(
      new Refusal("Transaction currency must match the cash account currency"),
    );

    expect(() =>
      appendTransaction(file, { ...baseTx, accountId: "account-2" }),
    ).toThrow(new Refusal("The selected cash account was not found"));

    expect(() =>
      appendTransaction(file, {
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "deposit",
      }),
    ).toThrow(new Refusal("The selected cash account was not found"));

    expect(() =>
      appendTransaction(file, {
        ...baseTx,
        otherAccountId: "cash-usd",
        type: "cash-transfer",
      }),
    ).toThrow(new Refusal("Enter the foreign amount in USD"));

    expect(() =>
      appendTransaction(file, {
        ...baseTx,
        otherAccountId: "cash-gbp",
        type: "cash-transfer",
      }),
    ).toThrow(new Refusal("Source and destination accounts must differ"));

    expect(() =>
      appendTransaction(file, { ...baseTx, type: "cash-transfer" }),
    ).toThrow(new Refusal("The destination cash account was not found"));

    expect(() =>
      appendTransaction(file, {
        amount: 0,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        otherPortfolioId: "port-1",
        portfolioId: "port-1",
        securityId: "sec-1",
        shares: 1,
        taxes: 0,
        type: "security-transfer",
      }),
    ).toThrow(new Refusal("Source and destination accounts must differ"));

    expect(() =>
      appendTransaction(file, {
        amount: 0,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        otherPortfolioId: "missing",
        portfolioId: "port-1",
        securityId: "sec-1",
        shares: 1,
        taxes: 0,
        type: "security-transfer",
      }),
    ).toThrow(new Refusal("The destination securities account was not found"));

    expect(() =>
      appendTransaction(file, {
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        portfolioId: "missing",
        securityId: "sec-1",
        shares: 1,
        taxes: 0,
        type: "inbound-delivery",
      }),
    ).toThrow(new Refusal("The selected securities account was not found"));

    expect(() =>
      appendTransaction(file, {
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        portfolioId: "port-1",
        securityId: "missing",
        shares: 1,
        taxes: 0,
        type: "inbound-delivery",
      }),
    ).toThrow(new Refusal("The selected security was not found"));

    expect(() => appendTransaction(file, { ...baseTx, amount: 0.001 })).toThrow(
      new Refusal("Amount must be greater than zero"),
    );

    expect(() => appendTransaction(file, { ...baseTx, amount: -5 })).toThrow(
      new Refusal("Amount is out of range"),
    );

    expect(() => appendTransaction(file, { ...baseTx, fees: 1 })).toThrow(
      new Refusal("This transaction type does not take fees or taxes"),
    );

    expect(() => appendTransaction(file, { ...baseTx, taxes: 1 })).toThrow(
      new Refusal("This transaction type does not take fees or taxes"),
    );

    expect(() => appendTransaction(file, { ...baseTx, shares: 1 })).toThrow(
      new Refusal("This transaction type does not take shares"),
    );

    expect(() =>
      appendTransaction(file, {
        accountId: "cash-gbp",
        amount: 10,
        currency: "GBP",
        date: "2026-09-25",
        fees: 6,
        portfolioId: "port-1",
        securityId: "sec-1",
        shares: 1,
        taxes: 4.01,
        type: "purchase",
      }),
    ).toThrow(
      new Refusal("Fees and taxes cannot exceed the transaction amount"),
    );

    // A file omitting baseCurrency falls back to GBP for legacy cash accounts.
    const noBase = portfolioFile([
      [
        3,
        [
          [1, "legacy-cash"],
          [2, "Legacy Cash"],
        ],
      ],
    ]);
    const legacyRes = appendTransaction(noBase, {
      ...baseTx,
      accountId: "legacy-cash",
    });
    expect(
      readPortfolioSnapshot(legacyRes.content, "legacy.portfolio")
        .cashAccounts[0]?.balance,
    ).toBe(100);
  });
});

describe("updateQuotes", () => {
  it("upserts sorted prices, preserves undated and untouched entries byte for byte, handles date=0, and clears only shadowed latest quotes", () => {
    const undatedPrice = protobufOf([[2, 9_000_000_000]]);
    const olderWithExtra = protobufOf([
      [1, 20_700],
      [2, 11_000_000_000],
      [99, "preserve-me"],
    ]);
    const newerPrice = protobufOf([
      [1, 20_720],
      [2, 13_000_000_000],
    ]);
    const sameDayOld = protobufOf([
      [1, 20_710],
      [2, 11_500_000_000],
    ]);

    const base = richPortfolioFile([
      [1, 66],
      // sec-shadowed: unsorted prices, undated entry, duplicate target day, and same-day latest (must be stripped).
      [
        2,
        [
          [1, "sec-shadowed"],
          [3, "Shadowed Fund"],
          [4, "GBP"],
          [13, newerPrice],
          [13, undatedPrice],
          [13, sameDayOld],
          [13, olderWithExtra],
          [
            16,
            [
              [1, 20_710],
              [2, 11_600_000_000],
            ],
          ],
          [98, 777],
        ],
      ],
      // sec-newer-latest: latest is strictly newer than quote date -> preserved byte for byte.
      [
        2,
        [
          [1, "sec-newer-latest"],
          [3, "Newer Latest Fund"],
          [4, "GBP"],
          [
            16,
            [
              [1, 20_750],
              [2, 15_000_000_000],
            ],
          ],
        ],
      ],
      // sec-bad-latest: undated latest or zero latest -> stripped.
      [
        2,
        [
          [1, "sec-undated-latest"],
          [3, "Undated Latest"],
          [4, "GBP"],
          [16, [[2, 12_000_000_000]]],
        ],
      ],
      [
        2,
        [
          [1, "sec-zero-latest"],
          [3, "Zero Latest"],
          [4, "GBP"],
          [
            16,
            [
              [1, 20_750],
              [2, 0],
            ],
          ],
        ],
      ],
      // sec-untouched + sec-no-id: kept byte for byte.
      [
        2,
        [
          [1, "sec-untouched"],
          [3, "Untouched Fund"],
          [4, "GBP"],
          [99, "still-here"],
        ],
      ],
      [2, [[3, "No Id Security"]]],
      [12, "GBP"],
    ]);

    const updated = updateQuotes(
      base,
      {
        date: "2026-09-17", // epoch day 20_713
        quotes: [
          { price: 120.25, securityId: "sec-shadowed" },
          { price: 140, securityId: "sec-newer-latest" },
          { price: 50, securityId: "sec-undated-latest" },
          { price: 60, securityId: "sec-zero-latest" },
        ],
      },
      { now: new Date("2026-09-17T18:00:00Z") },
    );

    expect(updated.updatedCount).toBe(4);
    expect(unzipSync(updated.content)["sibling.txt"]).toStrictEqual(
      strToU8("keep me byte-for-byte"),
    );

    // Replace existing same day (20_710 -> 2026-09-14) AND test date = 0 (1970-01-01).
    const replaceSameDay = updateQuotes(updated.content, {
      date: "2026-09-14",
      quotes: [{ price: 118, securityId: "sec-shadowed" }],
    });
    const withEpochZero = updateQuotes(replaceSameDay.content, {
      date: "1970-01-01",
      quotes: [{ price: 10, securityId: "sec-shadowed" }],
    });

    const client = messageOf(rawClientOf(withEpochZero.content));
    const securities = messagesAt(client, 2);

    // sec-shadowed: undated entry preserved first, dated entries strictly ascending [0, 20700, 20710, 20713, 20720],
    // unknown field 98 preserved, latest (field 16) stripped, updatedAt (field 21) written.
    const shadowed = securities[0] ?? new Map();
    expect(int32At(shadowed, 98)).toBe(777);
    expect(shadowed.has(16)).toBe(false);
    expect(shadowed.has(21)).toBe(true);
    const shadowedPrices = messagesAt(shadowed, 13);
    expect(
      shadowedPrices.map((p) => [
        p.has(1) ? int64At(p, 1) : null,
        int64At(p, 2),
      ]),
    ).toStrictEqual([
      [null, 9_000_000_000],
      [0, 1_000_000_000],
      [20_700, 11_000_000_000],
      [20_710, 11_800_000_000],
      [20_713, 12_025_000_000],
      [20_720, 13_000_000_000],
    ]);
    // Untouched older entry kept its unknown field 99 byte for byte.
    expect(textAt(shadowedPrices[2] ?? new Map(), 99)).toBe("preserve-me");

    // sec-newer-latest kept its strictly newer latest (field 16).
    expect(securities[1]?.has(16)).toBe(true);
    // sec-undated-latest and sec-zero-latest had their shadowed latest stripped.
    expect(securities[2]?.has(16)).toBe(false);
    expect(securities[3]?.has(16)).toBe(false);
    // sec-untouched preserved its unknown field 99 and had no updatedAt added.
    expect(textAt(securities[4] ?? new Map(), 99)).toBe("still-here");
    expect(securities[4]?.has(21)).toBe(false);

    const snapshot = readPortfolioSnapshot(
      withEpochZero.content,
      "q.portfolio",
    );
    expect(
      snapshot.holdings.find((h) => h.id === "sec-newer-latest")?.latestPrice,
    ).toBe(150);
    expect(
      snapshot.holdings.find((h) => h.id === "sec-undated-latest")?.latestPrice,
    ).toBe(50);
  });

  it("refuses empty batches, duplicate security ids, unknown or synthetic security ids, bad dates, and invalid prices", () => {
    const file = samplePortfolioFile();
    expect(() =>
      updateQuotes(file, { date: "2026-09-25", quotes: [] }),
    ).toThrow(new Refusal("Enter at least one security price"));

    expect(() =>
      updateQuotes(file, {
        date: "2026-09-25",
        quotes: [
          { price: 100, securityId: "sec-world" },
          { price: 101, securityId: "sec-world" },
        ],
      }),
    ).toThrow(new Refusal("Each security can only be updated once per batch"));

    expect(() =>
      updateQuotes(file, {
        date: "2026-09-25",
        quotes: [{ price: 100, securityId: "missing" }],
      }),
    ).toThrow(new Refusal("A selected security was not found"));

    expect(() =>
      updateQuotes(file, {
        date: "2026-02-31",
        quotes: [{ price: 100, securityId: "sec-world" }],
      }),
    ).toThrow(new Refusal("Enter a valid calendar date"));

    expect(() =>
      updateQuotes(file, {
        date: "2026-09-25",
        quotes: [{ price: 0, securityId: "sec-world" }],
      }),
    ).toThrow(new Refusal("Quote price must be greater than zero"));
  });

  it("round-trips pre-1970 dates using 10-byte negative varints for transactions and quotes", () => {
    const base = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-historic"],
          [3, "Historic Index"],
          [4, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "Historic Cash"],
          [3, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);

    const withPreEpochTx = appendTransaction(
      base,
      {
        accountId: "cash-gbp",
        amount: 250,
        currency: "GBP",
        date: "1969-12-31",
        fees: 0,
        shares: 0,
        taxes: 0,
        type: "deposit",
      },
      { now: new Date("1969-12-31T00:00:00Z"), uuid: () => "tx-pre-1970" },
    );

    const withPreEpochQuote = updateQuotes(withPreEpochTx.content, {
      date: "1969-12-31",
      quotes: [{ price: 42.5, securityId: "sec-historic" }],
    });
    const withEpochZeroQuote = updateQuotes(withPreEpochQuote.content, {
      date: "1970-01-01",
      quotes: [{ price: 43, securityId: "sec-historic" }],
    });

    const client = messageOf(rawClientOf(withEpochZeroQuote.content));
    const tx = messagesAt(client, 5)[0] ?? new Map();
    const txTimestamp = messagesAt(tx, 9)[0] ?? new Map();
    expect(int64At(txTimestamp, 1)).toBe(-86_400);

    const sec = messagesAt(client, 2)[0] ?? new Map();
    expect(
      messagesAt(sec, 13).map((entry) => [
        int64At(entry, 1),
        int64At(entry, 2),
      ]),
    ).toStrictEqual([
      [-1, 4_250_000_000],
      [0, 4_300_000_000],
    ]);

    const preEpochSnapshot = readPortfolioSnapshot(
      withPreEpochQuote.content,
      "historic.portfolio",
    );
    expect(preEpochSnapshot.transactions[0]).toMatchObject({
      date: "1969-12-31",
      id: "tx-pre-1970",
      timestamp: -86_400,
    });
    expect(preEpochSnapshot.holdings[0]).toMatchObject({
      latestPrice: 42.5,
      latestPriceDate: "1969-12-31",
    });

    const epochZeroSnapshot = readPortfolioSnapshot(
      withEpochZeroQuote.content,
      "historic.portfolio",
    );
    expect(epochZeroSnapshot.holdings[0]).toMatchObject({
      latestPrice: 43,
      latestPriceDate: "1970-01-01",
    });
  });
});

describe("readPortfolioTargets", () => {
  it("reads categories, portfolios, and latest active quote and transaction dates in a single pass", () => {
    const file = samplePortfolioFile();

    expect(readPortfolioTargets(file)).toStrictEqual({
      categories: readTargets(file),
      latestQuoteDate: "2026-09-22",
      latestTransactionDate: "2026-09-12",
      portfolios: [
        {
          cash: 750,
          name: "Northstar ISA",
          paid: [{ amount: 2000, on: "2026-09-10" }],
        },
      ],
    });
  });

  it("prefers active held security quotes over retired, zero-share, and retired-account quotes, falling back to active securities then null", () => {
    // Epoch days: 20_710 = 2026-09-14, 20_715 = 2026-09-19, 20_718 = 2026-09-22, 20_720 = 2026-09-24, 20_725 = 2026-09-29.
    const taxonomyNode: readonly [number, Written] = [
      8,
      [
        [2, "Asset Allocation"],
        [5, [[1, "root"]]],
        [
          5,
          [
            [1, "cat-1"],
            [2, "root"],
            [3, "Core"],
            [6, 10_000],
          ],
        ],
      ],
    ];

    const withStaleHeld = portfolioFile([
      // Active held securities: older then newer to cover comparison in both directions.
      [
        2,
        [
          [1, "sec-held-old"],
          [3, "Held Old"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_710],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-held-new"],
          [3, "Held New"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_715],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Active zero-share security (no transactions) with a newer quote must not mask held quotes.
      [
        2,
        [
          [1, "sec-unheld"],
          [3, "Watchlist"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Active security sold down to zero shares with a newer quote must not mask held quotes.
      [
        2,
        [
          [1, "sec-sold"],
          [3, "Sold Out"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Active security held only in a retired portfolio must not mask active held quotes.
      [
        2,
        [
          [1, "sec-in-retired-port"],
          [3, "Retired Account Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Retired security held in an active portfolio with the newest quote must be ignored.
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Retired Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_725],
              [2, 10_000_000_000],
            ],
          ],
          [20, 1],
        ],
      ],
      [
        4,
        [
          [1, "port-active"],
          [2, "Active ISA"],
        ],
      ],
      [
        4,
        [
          [1, "port-retired"],
          [2, "Closed GIA"],
          [4, 1],
        ],
      ],
      // Portfolio without field-1 id is skipped by activePortfolioIdsOf.
      [4, [[2, "Idless Portfolio"]]],
      [
        5,
        [
          [2, 2],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-held-old"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-held-new"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-sold"],
        ],
      ],
      [
        5,
        [
          [2, 3],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-sold"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-retired"],
          [12, 100_000_000],
          [14, "sec-in-retired-port"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-retired"],
        ],
      ],
      taxonomyNode,
    ]);

    expect(
      readPortfolioSnapshot(withStaleHeld, "held.portfolio").latestQuoteDate,
    ).toBe("2026-09-19");
    expect(readPortfolioTargets(withStaleHeld).latestQuoteDate).toBe(
      "2026-09-19",
    );

    // When no active held security has a quote, fall back to active unheld securities.
    const fallbackToActive = portfolioFile([
      [
        2,
        [
          [1, "sec-held-unpriced"],
          [3, "Unpriced Held"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-active-watch"],
          [3, "Watchlist"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_718],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-retired-newer"],
          [3, "Retired"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_725],
              [2, 10_000_000_000],
            ],
          ],
          [20, 1],
        ],
      ],
      [
        4,
        [
          [1, "port-active"],
          [2, "Active ISA"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-active"],
          [12, 100_000_000],
          [14, "sec-held-unpriced"],
        ],
      ],
      taxonomyNode,
    ]);

    expect(
      readPortfolioSnapshot(fallbackToActive, "fallback.portfolio")
        .latestQuoteDate,
    ).toBe("2026-09-22");
    expect(readPortfolioTargets(fallbackToActive).latestQuoteDate).toBe(
      "2026-09-22",
    );

    // When only retired securities carry quotes, return null.
    const onlyRetiredQuoted = portfolioFile([
      [
        2,
        [
          [1, "sec-retired-only"],
          [3, "Retired Only"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_725],
              [2, 10_000_000_000],
            ],
          ],
          [20, 1],
        ],
      ],
      taxonomyNode,
    ]);

    expect(
      readPortfolioSnapshot(onlyRetiredQuoted, "retired.portfolio")
        .latestQuoteDate,
    ).toBeNull();
    expect(readPortfolioTargets(onlyRetiredQuoted).latestQuoteDate).toBeNull();
  });

  it("extracts latestTransactionDate across known dated in-range transactions while skipping unknown, undated, and out-of-range ones", () => {
    const taxonomyNode: readonly [number, Written] = [
      8,
      [
        [2, "Asset Allocation"],
        [5, [[1, "root"]]],
        [
          5,
          [
            [1, "cat-1"],
            [2, "root"],
            [3, "Core"],
            [6, 10_000],
          ],
        ],
      ],
    ];

    const mixedTransactions = portfolioFile([
      // Newer dated known transaction (2026-09-12) written before older one (2026-09-10).
      [
        5,
        [
          [2, 6],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      [
        5,
        [
          [2, 6],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      // Unknown future transaction type carrying a later date is ignored.
      [
        5,
        [
          [2, 99],
          [9, [[1, 1_795_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      // Undated known transaction (no field 9) is ignored.
      [
        5,
        [
          [2, 6],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      // Out-of-range timestamps (too early and too late) are ignored.
      [
        5,
        [
          [2, 6],
          [9, [[1, -40_000_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      [
        5,
        [
          [2, 6],
          [9, [[1, 300_000_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      taxonomyNode,
    ]);

    expect(readPortfolioTargets(mixedTransactions).latestTransactionDate).toBe(
      "2026-09-12",
    );

    const undatedOnly = portfolioFile([
      [
        5,
        [
          [2, 6],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
      taxonomyNode,
    ]);

    expect(readPortfolioTargets(undatedOnly).latestTransactionDate).toBeNull();
  });

  it("refuses out-of-range category shares and target totals that do not add up to 100%", () => {
    const withWeights = (weights: readonly number[]): Uint8Array =>
      portfolioFile([
        [
          8,
          [
            [2, "Asset Allocation"],
            [5, [[1, "root"]]],
            ...weights.map(
              (weight, index) =>
                [
                  5,
                  [
                    [1, `cat-${String(index)}`],
                    [2, "root"],
                    [3, `Category ${String(index)}`],
                    [6, weight],
                  ],
                ] as const,
            ),
          ],
        ],
      ]);

    expect(() => readPortfolioTargets(withWeights([-1000, 11_000]))).toThrow(
      new Refusal("Each target category share must be between 0% and 100%"),
    );
    expect(() => readPortfolioTargets(withWeights([15_000]))).toThrow(
      new Refusal("Each target category share must be between 0% and 100%"),
    );
    expect(() => readPortfolioTargets(withWeights([6000, 3000]))).toThrow(
      new Refusal("Target category shares must add up to 100%"),
    );
    expect(() => readPortfolioTargets(withWeights([6000, 6000]))).toThrow(
      new Refusal("Target category shares must add up to 100%"),
    );
  });

  it("refuses files missing the Asset Allocation taxonomy, holding unconvertible currencies, or not saved in binary", () => {
    const withoutTaxonomy = portfolioFile(clientOf([]));
    expect(() => readPortfolioTargets(withoutTaxonomy)).toThrow(
      new Refusal("The file has no Asset Allocation taxonomy, only none"),
    );

    const unconvertibleFx = holding(
      [["usd-fund", 10_000]],
      [security("usd-fund", "USD", 5_000_000_000)],
      [transaction(0, 100_000_000, "usd-fund")],
    );
    expect(() => readPortfolioTargets(unconvertibleFx)).toThrow(
      new Refusal(
        "The file holds Fund usd-fund, priced in USD, and no transaction in pounds gives a rate for it",
      ),
    );

    expect(() =>
      readPortfolioTargets(strToU8("Account,Balance\nISA,1000")),
    ).toThrow(
      new Refusal(
        "The file is not a zip, as a Portfolio Performance file saved in binary is",
      ),
    );
  });
});

describe("readPortfolioFeed", () => {
  it("reads freshness dates, validated targets, and active handoff accounts and holdings in a single pass", () => {
    const file = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-world"],
          [3, "Global Equity Index"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_721],
              [2, 12_500_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-watch"],
          [3, "Watchlist Equity"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-sold"],
          [3, "Sold Out Gilts"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Retired Equity"],
          [4, "GBP"],
          [20, 1],
        ],
      ],
      [
        3,
        [
          [1, "cash-isa"],
          [2, "Northstar ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
          [5, "cash-isa"],
        ],
      ],
      [
        4,
        [
          [1, "port-old"],
          [2, "Closed ISA"],
          [4, 1],
        ],
      ],
      // Active portfolios missing raw id or blank name are excluded from handoff.
      [4, [[2, "No Id Portfolio"]]],
      [
        4,
        [
          [1, "port-blank"],
          [2, "   "],
        ],
      ],
      // Deposit & purchases across active and retired accounts, plus a sold-out lot.
      [
        5,
        [
          [1, "tx-1"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 200_000],
        ],
      ],
      [
        5,
        [
          [1, "tx-2"],
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 125_000],
          [12, 1_000_000_000],
          [14, "sec-world"],
        ],
      ],
      [
        5,
        [
          [1, "tx-3"],
          [2, 2],
          [4, "port-old"],
          [9, [[1, 1_789_100_000]]],
          [12, 500_000_000],
          [14, "sec-world"],
        ],
      ],
      [
        5,
        [
          [1, "tx-4"],
          [2, 2],
          [4, "port-isa"],
          [12, 100_000_000],
          [14, "sec-sold"],
        ],
      ],
      [
        5,
        [
          [1, "tx-5"],
          [2, 3],
          [4, "port-isa"],
          [12, 100_000_000],
          [14, "sec-sold"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "aa-root"],
              [3, "Global equity"],
              [6, 8000],
              [
                9,
                [
                  [1, "sec-world"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-watch"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-retired"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-bonds"],
              [2, "aa-root"],
              [3, "UK gilts"],
              [6, 2000],
              [
                9,
                [
                  [1, "sec-sold"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const { categories, portfolios } = readPortfolioTargets(file);

    expect(readPortfolioFeed(file)).toStrictEqual({
      accounts: {
        cash: [
          {
            balance: 750,
            balanceGbp: 750,
            currency: "GBP",
            id: "cash-isa",
            inflows: [{ amountGbp: 2000, currency: "GBP", on: "2026-09-10" }],
            isRetired: false,
            lastTransactionDate: "2026-09-12",
            name: "Northstar ISA Cash",
            referencedBy: ["Northstar ISA"],
          },
        ],
        securities: [
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 1,
            id: "port-isa",
            isRetired: false,
            lastTransactionDate: "2026-09-12",
            marketValueGbp: 1250,
            name: "Northstar ISA",
            noFxCurrencies: [],
            oldestQuoteDate: "2026-09-25",
            referenceCash: {
              balance: 750,
              balanceGbp: 750,
              currency: "GBP",
              id: "cash-isa",
              isRetired: false,
              isShared: false,
              lastTransactionDate: "2026-09-12",
              name: "Northstar ISA Cash",
            },
            unpricedCount: 0,
          },
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 1,
            id: "port-old",
            isRetired: true,
            lastTransactionDate: "2026-09-11",
            marketValueGbp: 625,
            name: "Closed ISA",
            noFxCurrencies: [],
            oldestQuoteDate: "2026-09-25",
            referenceCash: null,
            unpricedCount: 0,
          },
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 0,
            id: "portfolio-2",
            isRetired: false,
            lastTransactionDate: null,
            marketValueGbp: 0,
            name: "No Id Portfolio",
            noFxCurrencies: [],
            oldestQuoteDate: null,
            referenceCash: null,
            unpricedCount: 0,
          },
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 0,
            id: "port-blank",
            isRetired: false,
            lastTransactionDate: null,
            marketValueGbp: 0,
            name: "   ",
            noFxCurrencies: [],
            oldestQuoteDate: null,
            referenceCash: null,
            unpricedCount: 0,
          },
        ],
      },
      handoff: {
        securitiesAccounts: [{ id: "port-isa", name: "Northstar ISA" }],
        securitiesByCategory: {
          "aa-bonds": [{ heldInAccountIds: [], id: "sec-sold" }],
          "aa-eq": [
            { heldInAccountIds: ["port-isa"], id: "sec-world" },
            { heldInAccountIds: [], id: "sec-watch" },
          ],
        },
      },
      latestQuoteDate: "2026-09-25",
      latestTransactionDate: "2026-09-12",
      targets: saved({ categories, portfolios }),
    });
  });

  it("wraps target taxonomy, share-bound, sum-to-100%, and FX refusals in targets without dropping freshness dates", () => {
    const withoutTaxonomy = portfolioFile(clientOf([]));
    expect(readPortfolioFeed(withoutTaxonomy)).toStrictEqual({
      accounts: {
        cash: [],
        securities: [
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 1,
            id: "portfolio-1",
            isRetired: false,
            lastTransactionDate: null,
            marketValueGbp: 21_401.2,
            name: "Brokerage",
            noFxCurrencies: [],
            oldestQuoteDate: "2024-10-05",
            referenceCash: null,
            unpricedCount: 0,
          },
        ],
      },
      handoff: {
        securitiesAccounts: [{ id: "portfolio-1", name: "Brokerage" }],
        securitiesByCategory: {},
      },
      latestQuoteDate: "2024-10-05",
      latestTransactionDate: null,
      targets: refused("The file has no Asset Allocation taxonomy, only none"),
    });

    const halfWeighted = portfolioFile([
      [1, 66],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "half"],
              [2, "root"],
              [3, "Half"],
              [6, 5000],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(readPortfolioFeed(halfWeighted).targets).toStrictEqual(
      refused("Target category shares must add up to 100%"),
    );

    const negativeWeight = portfolioFile([
      [1, 66],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "neg"],
              [2, "root"],
              [3, "Negative"],
              [6, -1000],
            ],
          ],
          [
            5,
            [
              [1, "pos"],
              [2, "root"],
              [3, "Positive"],
              [6, 11_000],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(readPortfolioFeed(negativeWeight).targets).toStrictEqual(
      refused("Each target category share must be between 0% and 100%"),
    );

    const overOneWeight = portfolioFile([
      [1, 66],
      [
        8,
        [
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "over"],
              [2, "root"],
              [3, "Over"],
              [6, 15_000],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(readPortfolioFeed(overOneWeight).targets).toStrictEqual(
      refused("Each target category share must be between 0% and 100%"),
    );

    const unconvertibleFx = holding(
      [["usd-fund", 10_000]],
      [security("usd-fund", "USD", 5_000_000_000)],
      [transaction(0, 100_000_000, "usd-fund")],
    );
    expect(readPortfolioFeed(unconvertibleFx).targets).toStrictEqual(
      refused(
        "The file holds Fund usd-fund, priced in USD, and no transaction in pounds gives a rate for it",
      ),
    );
  });

  it("refuses unreadable files and skips out-of-range transaction timestamps", () => {
    expect(() => readPortfolioFeed(strToU8("<client></client>"))).toThrow(
      new Refusal(
        "The file is saved as XML, and only a Portfolio Performance file saved in binary can be read",
      ),
    );

    const tooLate = portfolioFile([
      [
        5,
        [
          [2, 6],
          [9, [[1, 300_000_000_000]]],
          [10, "GBP"],
          [11, 1000],
        ],
      ],
    ]);
    expect(readPortfolioFeed(tooLate).latestTransactionDate).toBeNull();
  });

  it("computes per-account valuation diagnostics, shared/dangling reference cash, quote freshness, and penny reconciliation with readPortfolioSnapshot", () => {
    // Epoch days: 20_710 = 2026-09-14, 20_715 = 2026-09-19, 20_720 = 2026-09-24.
    const file = portfolioFile([
      [1, 66],
      // GBP security with newer quote.
      [
        2,
        [
          [1, "sec-gbp"],
          [3, "UK Core Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_010_000_000],
            ],
          ],
        ],
      ],
      // GBX security with older quote (should not count as foreign currency).
      [
        2,
        [
          [1, "sec-gbx"],
          [3, "UK Pence ETF"],
          [4, "GBX"],
          [
            13,
            [
              [1, 20_710],
              [2, 333_330_000_000],
            ],
          ],
        ],
      ],
      // USD & EUR securities with FX rates (sorted foreignCurrencies).
      [
        2,
        [
          [1, "sec-usd"],
          [3, "US Index"],
          [4, "USD"],
          [
            13,
            [
              [1, 20_715],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-eur"],
          [3, "Euro Index"],
          [4, "EUR"],
          [
            13,
            [
              [1, 20_720],
              [2, 5_000_000_000],
            ],
          ],
        ],
      ],
      // Priced holding with undated quote poisons oldestQuoteDate to null.
      [
        2,
        [
          [1, "sec-undated"],
          [3, "Undated Trust"],
          [4, "GBP"],
          [16, [[2, 5_000_000_000]]],
        ],
      ],
      // Priced holding with no currency sets hasUncurrenciedHoldings without leaking into noFxCurrencies.
      [
        2,
        [
          [1, "sec-nocur"],
          [3, "Currency Free Fund"],
          [
            13,
            [
              [1, 20_720],
              [2, 2_000_000_000],
            ],
          ],
        ],
      ],
      // Unpriced holding increments unpricedCount.
      [
        2,
        [
          [1, "sec-unpriced"],
          [3, "Unpriced Fund"],
          [4, "GBP"],
        ],
      ],
      // Missing FX holdings (JPY & CHF -> sorted noFxCurrencies).
      [
        2,
        [
          [1, "sec-jpy"],
          [3, "Tokyo Tracker"],
          [4, "JPY"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-chf"],
          [3, "Zurich Tracker"],
          [4, "CHF"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Cash accounts: shared GBP cash, standalone USD cash, retired GBP cash.
      [
        3,
        [
          [1, "cash-shared"],
          [2, "Shared Settlement"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-solo"],
          [2, "Dollar Reserve"],
          [3, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-retired"],
          [2, "Old Cash"],
          [3, "GBP"],
          [5, 1],
        ],
      ],
      // Securities accounts: two active sharing cash-shared, one with dangling ref, one retired referencing cash-shared.
      [
        4,
        [
          [1, "port-main"],
          [2, " Main ISA "],
          [5, "cash-shared"],
        ],
      ],
      [
        4,
        [
          [1, "port-diag"],
          [2, "Diagnostic GIA"],
          [5, "cash-shared"],
        ],
      ],
      [
        4,
        [
          [1, "port-dangling"],
          [2, "Dangling Ref Account"],
          [5, "cash-missing"],
        ],
      ],
      [
        4,
        [
          [1, "port-retired"],
          [2, "Retired Broker"],
          [4, 1],
          [5, "cash-shared"],
        ],
      ],
      // FX rate transactions (USD = 0.80 GBP, EUR = 0.85 GBP) and cash transfer (account + otherAccount).
      [
        5,
        [
          [1, "tx-usd-fx"],
          [2, 0],
          [3, "cash-shared"],
          [4, "port-main"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 80_000],
          [12, 1_000_000_000],
          [14, "sec-usd"],
          [
            15,
            [
              [1, 0],
              [2, 80_000],
              [3, "GBP"],
              [4, 100_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-eur-fx"],
          [2, 0],
          [3, "cash-shared"],
          [4, "port-main"],
          [9, [[1, 1_789_300_000]]],
          [10, "GBP"],
          [11, 42_500],
          [12, 1_000_000_000],
          [14, "sec-eur"],
          [
            15,
            [
              [1, 0],
              [2, 42_500],
              [3, "GBP"],
              [4, 50_000],
              [5, "EUR"],
            ],
          ],
        ],
      ],
      // Deliver GBP and GBX into port-main (older date after newer date to test date comparison both ways).
      [
        5,
        [
          [1, "tx-gbp"],
          [2, 2],
          [4, "port-main"],
          [9, [[1, 1_788_800_000]]],
          [12, 100_000_000],
          [14, "sec-gbp"],
        ],
      ],
      [
        5,
        [
          [1, "tx-gbx"],
          [2, 2],
          [4, "port-main"],
          [9, [[1, 1_789_100_000]]],
          [12, 30_000_000],
          [14, "sec-gbx"],
        ],
      ],
      // Cash transfer from cash-shared to cash-solo (updates otherAccount lastTransactionDate).
      [
        5,
        [
          [1, "tx-cash-xfer"],
          [2, 5],
          [3, "cash-shared"],
          [5, "cash-solo"],
          [9, [[1, 1_789_400_000]]],
          [10, "GBP"],
          [11, 200_000],
          [
            15,
            [
              [1, 0],
              [2, 200_000],
              [3, "GBP"],
              [4, 250_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Diagnostic holdings in port-diag: undated + uncurrencied + unpriced + missing FX (JPY & CHF).
      [
        5,
        [
          [1, "tx-diag-1"],
          [2, 2],
          [4, "port-diag"],
          [9, [[1, 1_789_000_000]]],
          [12, 100_000_000],
          [14, "sec-gbp"],
        ],
      ],
      [
        5,
        [
          [1, "tx-diag-2"],
          [2, 2],
          [4, "port-diag"],
          [12, 100_000_000],
          [14, "sec-undated"],
        ],
      ],
      [
        5,
        [
          [1, "tx-diag-3"],
          [2, 2],
          [4, "port-diag"],
          [12, 100_000_000],
          [14, "sec-nocur"],
        ],
      ],
      [
        5,
        [
          [1, "tx-diag-4"],
          [2, 2],
          [4, "port-diag"],
          [12, 100_000_000],
          [14, "sec-unpriced"],
        ],
      ],
      [
        5,
        [
          [1, "tx-diag-5"],
          [2, 2],
          [4, "port-diag"],
          [12, 100_000_000],
          [14, "sec-jpy"],
        ],
      ],
      [
        5,
        [
          [1, "tx-diag-6"],
          [2, 2],
          [4, "port-diag"],
          [12, 100_000_000],
          [14, "sec-chf"],
        ],
      ],
      // Security transfer into port-dangling updates otherPortfolio lastTransactionDate.
      [
        5,
        [
          [1, "tx-sec-xfer"],
          [2, 4],
          [4, "port-retired"],
          [6, "port-dangling"],
          [9, [[1, 1_789_500_000]]],
          [12, 100_000_000],
          [14, "sec-gbp"],
        ],
      ],
      // Deposit into cash-shared earlier than tx-cash-xfer.
      [
        5,
        [
          [1, "tx-deposit"],
          [2, 6],
          [3, "cash-shared"],
          [9, [[1, 1_788_500_000]]],
          [10, "GBP"],
          [11, 500_000],
        ],
      ],
      [12, "GBP"],
    ]);

    const feed = readPortfolioFeed(file);
    const snapshot = readPortfolioSnapshot(file, "diag.portfolio");

    // Targets are refused (no Asset Allocation taxonomy), yet accounts are populated in full.
    expect(feed.targets.kind).toBe("refused");

    // Every securities account marketValueGbp & holdingsCount reconciles penny-for-penny with readPortfolioSnapshot.
    expect(
      feed.accounts.securities.map((account) => ({
        holdingsCount: account.holdingsCount,
        id: account.id,
        marketValueGbp: account.marketValueGbp,
      })),
    ).toStrictEqual(
      snapshot.securitiesAccounts.map((account) => ({
        holdingsCount: account.holdingsCount,
        id: account.id,
        marketValueGbp: account.marketValue,
      })),
    );
    expect(
      feed.accounts.cash.map((account) => ({
        balance: account.balance,
        balanceGbp: account.balanceGbp,
        id: account.id,
      })),
    ).toStrictEqual(
      snapshot.cashAccounts.map((account) => ({
        balance: account.balance,
        balanceGbp: account.balanceGbp,
        id: account.id,
      })),
    );

    const bySecId = new Map(
      feed.accounts.securities.map((account) => [account.id, account]),
    );
    const byCashId = new Map(
      feed.accounts.cash.map((account) => [account.id, account]),
    );

    // Shared cash lists only active referencing portfolios (trimmed), excluding port-retired.
    expect(byCashId.get("cash-shared")).toMatchObject({
      isRetired: false,
      lastTransactionDate: "2026-09-14",
      referencedBy: ["Main ISA", "Diagnostic GIA"],
    });
    expect(byCashId.get("cash-solo")).toMatchObject({
      balance: 2500,
      balanceGbp: 2000,
      currency: "USD",
      isRetired: false,
      lastTransactionDate: "2026-09-14",
      referencedBy: [],
    });
    expect(byCashId.get("cash-retired")).toMatchObject({
      isRetired: true,
      lastTransactionDate: null,
      referencedBy: [],
    });

    expect(bySecId.get("port-main")).toMatchObject({
      foreignCurrencies: ["EUR", "USD"],
      hasUncurrenciedHoldings: false,
      holdingsCount: 4,
      lastTransactionDate: "2026-09-13",
      noFxCurrencies: [],
      oldestQuoteDate: "2026-09-14",
      referenceCash: {
        id: "cash-shared",
        isRetired: false,
        isShared: true,
        name: "Shared Settlement",
      },
      unpricedCount: 0,
    });
    expect(bySecId.get("port-diag")).toMatchObject({
      foreignCurrencies: [],
      hasUncurrenciedHoldings: true,
      holdingsCount: 6,
      lastTransactionDate: "2026-09-10",
      noFxCurrencies: ["CHF", "JPY"],
      oldestQuoteDate: null,
      referenceCash: { id: "cash-shared", isShared: true },
      unpricedCount: 1,
    });
    expect(bySecId.get("port-dangling")).toMatchObject({
      holdingsCount: 1,
      lastTransactionDate: "2026-09-15",
      oldestQuoteDate: "2026-09-24",
      referenceCash: null,
    });

    // Out-of-range transaction timestamps on cash accounts are ignored without throwing in readPortfolioFeed.
    const outOfRangeFeed = readPortfolioFeed(
      portfolioFile([
        [
          3,
          [
            [1, "cash-bad"],
            [2, "Bad Date Cash"],
            [3, "GBP"],
          ],
        ],
        [
          5,
          [
            [1, "tx-bad-date"],
            [2, 6],
            [3, "cash-bad"],
            [9, [[1, 300_000_000_000]]],
            [10, "GBP"],
            [11, 1000],
          ],
        ],
        [12, "GBP"],
      ]),
    );
    expect(outOfRangeFeed.accounts.cash[0]?.lastTransactionDate).toBeNull();
    expect(outOfRangeFeed.accounts.cash[0]?.inflows).toStrictEqual([]);

    // Blank-named referencing securities accounts fall back to "a securities account",
    // duplicate active referencing names are deduplicated while keeping isShared true,
    // and retired portfolios referencing an otherwise unreferenced cash account keep isShared false.
    const refEdgeFeed = readPortfolioFeed(
      portfolioFile([
        [
          3,
          [
            [1, "cash-dup"],
            [2, "Duplicate Pair Cash"],
            [3, "GBP"],
          ],
        ],
        [
          3,
          [
            [1, "cash-blank"],
            [2, "Blank Ref Cash"],
            [3, "GBP"],
          ],
        ],
        [
          3,
          [
            [1, "cash-retired-only"],
            [2, "Retired Ref Cash"],
            [3, "GBP"],
          ],
        ],
        [
          4,
          [
            [1, "port-dup-1"],
            [2, "Shared ISA"],
            [5, "cash-dup"],
          ],
        ],
        [
          4,
          [
            [1, "port-dup-2"],
            [2, " Shared ISA "],
            [5, "cash-dup"],
          ],
        ],
        [
          4,
          [
            [1, "port-blank"],
            [2, "   "],
            [5, "cash-blank"],
          ],
        ],
        [
          4,
          [
            [1, "port-ret-only"],
            [2, "Old ISA"],
            [4, 1],
            [5, "cash-retired-only"],
          ],
        ],
        [12, "GBP"],
      ]),
    );
    const refCashById = new Map(
      refEdgeFeed.accounts.cash.map((account) => [account.id, account]),
    );
    const refSecById = new Map(
      refEdgeFeed.accounts.securities.map((account) => [account.id, account]),
    );
    expect(refCashById.get("cash-dup")?.referencedBy).toStrictEqual([
      "Shared ISA",
    ]);
    expect(refSecById.get("port-dup-1")?.referenceCash?.isShared).toBe(true);
    expect(refCashById.get("cash-blank")?.referencedBy).toStrictEqual([
      "a securities account",
    ]);
    expect(refSecById.get("port-blank")?.referenceCash?.isShared).toBe(false);
    expect(refCashById.get("cash-retired-only")?.referencedBy).toStrictEqual(
      [],
    );
    expect(refSecById.get("port-ret-only")?.referenceCash?.isShared).toBe(
      false,
    );
  });

  it("extracts gross deposits and inbound cash transfers per cash account while skipping withdrawals, self-transfers, and invalid entries", () => {
    const day1 = Date.UTC(2026, 4, 10) / 1000; // 2026-05-10
    const day2 = Date.UTC(2026, 4, 12) / 1000; // 2026-05-12
    // GROSS_VALUE unit: type 0, amount/currency + fxAmount/fxCurrency + exchangeRate
    const file = portfolioFile([
      [
        3,
        [
          [1, "cash-isa"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-bank"],
          [2, "Current Account"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "USD Cash"],
          [3, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-jpy"],
          [2, "JPY Cash"],
          [3, "JPY"],
        ],
      ],
      // Two GBP deposits into cash-isa on day2 (one without tx currency) -> aggregated to £2,000.
      [
        5,
        [
          [1, "dep-1"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 150_000],
        ],
      ],
      [
        5,
        [
          [1, "dep-2"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [11, 50_000],
        ],
      ],
      // Foreign-currency deposit into cash-isa on day2 with missing FX (tests currency tie-breaker & null rate).
      [
        5,
        [
          [1, "dep-jpy-in-isa"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [10, "JPY"],
          [11, 10_000],
        ],
      ],
      // Earlier deposit on day1 -> sorted before day2.
      [
        5,
        [
          [1, "dep-early"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 100_000],
        ],
      ],
      // Two same-day inbound transfers from cash-bank into cash-isa on day2 (£750 + £250 = £1,000).
      [
        5,
        [
          [1, "xfer-bank-to-isa"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 75_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-bank-to-isa-2"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 25_000],
        ],
      ],
      // Inbound transfer without sending account field (tests omitted fromAccountId).
      [
        5,
        [
          [1, "xfer-no-from"],
          [2, 5],
          [5, "cash-bank"],
          [9, [[1, day1]]],
          [11, 25_000],
        ],
      ],
      // Withdrawal, dividend, and interest on cash-isa -> all ignored.
      [
        5,
        [
          [1, "rem-1"],
          [2, 7],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [
        5,
        [
          [1, "div-1"],
          [2, 8],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 12_000],
        ],
      ],
      [
        5,
        [
          [1, "int-1"],
          [2, 9],
          [3, "cash-isa"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 3000],
        ],
      ],
      // Skipped edge deposits: missing account, undeclared account, zero amount, undated.
      [
        5,
        [
          [1, "dep-no-acc"],
          [2, 6],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "dep-ghost"],
          [2, 6],
          [3, "cash-missing"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "dep-zero"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 0],
        ],
      ],
      [
        5,
        [
          [1, "dep-undated"],
          [2, 6],
          [3, "cash-isa"],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      // Skipped edge transfers: self-transfer, missing destination, undeclared destination, zero credit.
      [
        5,
        [
          [1, "xfer-self"],
          [2, 5],
          [3, "cash-isa"],
          [5, "cash-isa"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-no-dest"],
          [2, 5],
          [3, "cash-bank"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-ghost-dest"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-missing"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-zero"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-isa"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 0],
        ],
      ],
      // Cross-currency GBP -> USD transfer on day1 (£800 debited -> $1,000 credited).
      // Because day2's USD -> GBP transfer sets USD->GBP = 1.0, preserving £800 proves exact
      // GBP debit precedence over credit * latestRate ($1,000 * 1.0 = £1,000).
      [
        5,
        [
          [1, "xfer-gbp-to-usd"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-usd"],
          [9, [[1, day1]]],
          [11, 80_000],
          [
            15,
            [
              [1, 0],
              [2, 80_000],
              [3, "GBP"],
              [4, 100_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // USD deposit into cash-usd on day2 -> converted at latest USD->GBP rate 1.0 ($500 = £500).
      [
        5,
        [
          [1, "dep-usd"],
          [2, 6],
          [3, "cash-usd"],
          [9, [[1, day2]]],
          [10, "USD"],
          [11, 50_000],
        ],
      ],
      // USD -> GBP transfer on day2 ($250 debited -> £250 credited directly to cash-bank, setting USD->GBP = 1.0).
      [
        5,
        [
          [1, "xfer-usd-to-gbp"],
          [2, 5],
          [3, "cash-usd"],
          [5, "cash-bank"],
          [9, [[1, day2]]],
          [10, "USD"],
          [11, 25_000],
          [
            15,
            [
              [1, 0],
              [2, 25_000],
              [3, "USD"],
              [4, 25_000],
              [5, "GBP"],
            ],
          ],
        ],
      ],
      // Standalone GBP -> JPY transfer on day1 (£100 debited with no JPY FX rate -> preserved as £100).
      [
        5,
        [
          [1, "xfer-gbp-to-jpy"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-jpy"],
          [9, [[1, day1]]],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      // Same-day JPY transfers on day2 merging known + null (from cash-bank) and null + known (from cash-usd).
      [
        5,
        [
          [1, "xfer-jpy-known-first"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-jpy-no-fx"],
          [2, 5],
          [3, "cash-bank"],
          [5, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "EUR"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-jpy-null-first"],
          [2, 5],
          [3, "cash-usd"],
          [5, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "EUR"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "xfer-jpy-known-second"],
          [2, 5],
          [3, "cash-usd"],
          [5, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "GBP"],
          [11, 5000],
        ],
      ],
      [
        5,
        [
          [1, "dep-jpy-1"],
          [2, 6],
          [3, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "JPY"],
          [11, 10_000],
        ],
      ],
      [
        5,
        [
          [1, "dep-jpy-2"],
          [2, 6],
          [3, "cash-jpy"],
          [9, [[1, day2]]],
          [10, "JPY"],
          [11, 20_000],
        ],
      ],
      [12, "GBP"],
    ]);

    const feed = readPortfolioFeed(file);
    const byId = new Map(
      feed.accounts.cash.map((account) => [account.id, account]),
    );

    expect(byId.get("cash-isa")?.inflows).toStrictEqual([
      { amountGbp: 1000, currency: "GBP", on: "2026-05-10" },
      { amountGbp: 2000, currency: "GBP", on: "2026-05-12" },
      { amountGbp: null, currency: "JPY", on: "2026-05-12" },
      {
        amountGbp: 1000,
        currency: "GBP",
        fromAccountId: "cash-bank",
        on: "2026-05-12",
      },
    ]);
    expect(byId.get("cash-bank")?.inflows).toStrictEqual([
      { amountGbp: 250, currency: "GBP", on: "2026-05-10" },
      {
        amountGbp: 250,
        currency: "GBP",
        fromAccountId: "cash-usd",
        on: "2026-05-12",
      },
    ]);
    expect(byId.get("cash-usd")?.inflows).toStrictEqual([
      {
        amountGbp: 800,
        currency: "USD",
        fromAccountId: "cash-bank",
        on: "2026-05-10",
      },
      { amountGbp: 500, currency: "USD", on: "2026-05-12" },
    ]);
    expect(byId.get("cash-jpy")?.inflows).toStrictEqual([
      {
        amountGbp: 100,
        currency: "JPY",
        fromAccountId: "cash-bank",
        on: "2026-05-10",
      },
      { amountGbp: null, currency: "JPY", on: "2026-05-12" },
      {
        amountGbp: null,
        currency: "JPY",
        fromAccountId: "cash-bank",
        on: "2026-05-12",
      },
      {
        amountGbp: null,
        currency: "JPY",
        fromAccountId: "cash-usd",
        on: "2026-05-12",
      },
    ]);
  });
});

describe("GROSS_VALUE decoding and cross-currency bookkeeping", () => {
  it("decodes GROSS_VALUE units and valid PDecimalValue exchange rates while ignoring malformed rates", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-us"],
          [3, "US Equity"],
          [4, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "Cash GBP"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "Dealing"],
          [5, "cash-gbp"],
        ],
      ],
      [
        5,
        [
          [1, "tx-valid-rate"],
          [2, 0],
          [3, "cash-gbp"],
          [4, "port-1"],
          [9, [[1, 1_790_000_000]]],
          [10, "GBP"],
          [11, 78_740],
          [12, 1_000_000_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 78_740],
              [4, 100_000],
              [5, "USD"],
              [
                6,
                [
                  [1, 4],
                  [2, 4],
                  [3, new Uint8Array([0x1e, 0xc2])],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-high-bit-positive"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_900_000]]],
          [10, "GBP"],
          [11, 12_800],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 12_800],
              [3, "GBP"],
              [4, 10_000],
              [5, "CHF"],
              [
                6,
                [
                  [1, 2],
                  [2, 3],
                  [3, new Uint8Array([0x00, 0x80])],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-bad-rates"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_800_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          // Ignored: non-positive fxAmount
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 0],
              [5, "USD"],
            ],
          ],
          // Valid amounts, negative two's-complement PDecimalValue -> rate omitted
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, 2],
                  [3, new Uint8Array([0x80])],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-zero-rate"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_700_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, 2],
                  [3, new Uint8Array([0x00])],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-missing-bytes"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_600_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [6, [[1, 2]]],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-wide-scale"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_500_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, 19],
                  [3, new Uint8Array([0x01])],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-empty-bytes"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_400_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, 2],
                  [3, new Uint8Array()],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-too-many-bytes"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_300_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, 2],
                  [3, new Uint8Array(17).fill(0x01)],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-negative-scale"],
          [2, 8],
          [3, "cash-gbp"],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 10_000],
          [14, "sec-us"],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 12_500],
              [5, "USD"],
              [
                6,
                [
                  [1, -1],
                  [3, new Uint8Array([0x01])],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const { transactions } = readPortfolioSnapshot(file, "gross.portfolio");
    const byId = new Map(transactions.map((tx) => [tx.id, tx.grossValue]));

    expect(byId.get("tx-valid-rate")).toStrictEqual({
      amount: 787.4,
      currency: "GBP",
      exchangeRate: 0.7874,
      fxAmount: 1000,
      fxCurrency: "USD",
    });
    expect(byId.get("tx-high-bit-positive")).toStrictEqual({
      amount: 128,
      currency: "GBP",
      exchangeRate: 1.28,
      fxAmount: 100,
      fxCurrency: "CHF",
    });
    for (const id of [
      "tx-bad-rates",
      "tx-zero-rate",
      "tx-missing-bytes",
      "tx-wide-scale",
      "tx-empty-bytes",
      "tx-too-many-bytes",
      "tx-negative-scale",
    ]) {
      expect(byId.get(id)).toStrictEqual({
        amount: 100,
        currency: "GBP",
        fxAmount: 125,
        fxCurrency: "USD",
      });
    }
  });

  it("reads inverse foreign -> GBP FX rates symmetrically in poundsPer and credits inbound foreign transfers in GBP", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-us"],
          [3, "US Fund"],
          [4, "USD"],
          [
            13,
            [
              [1, 20_720],
              [2, 10_000_000_000],
            ],
          ],
        ],
      ],
      // Blank-id cash account is ignored safely by readPortfoliosFromClient
      [3, [[2, "Unnamed"]]],
      // Reference cash account omitting currency inherits GBP baseCurrency
      [
        3,
        [
          [1, "cash-ref"],
          [2, "ISA Cash"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "Dollar Cash"],
          [3, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-eur"],
          [2, "Euro Cash"],
          [3, "EUR"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "ISA"],
          [5, "cash-ref"],
        ],
      ],
      // Non-GBP-to-non-GBP transaction ignored by poundsPer
      [
        5,
        [
          [1, "tx-usd-eur"],
          [2, 5],
          [3, "cash-usd"],
          [5, "cash-eur"],
          [9, [[1, 1_788_000_000]]],
          [10, "USD"],
          [11, 10_000],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "USD"],
              [4, 9_000],
              [5, "EUR"],
            ],
          ],
        ],
      ],
      // Transaction omitting currency inherits baseCurrency (GBP) in poundsPer
      [
        5,
        [
          [1, "tx-default-base"],
          [2, 8],
          [3, "cash-ref"],
          [9, [[1, 1_788_500_000]]],
          [11, 9_000],
          [
            15,
            [
              [1, 0],
              [2, 9_000],
              [4, 10_000],
              [5, "CHF"],
            ],
          ],
        ],
      ],
      // Inbound USD -> GBP transfer: $1,250 debited from USD, £1,000 credited to ISA Cash -> USD rate 0.8
      [
        5,
        [
          [1, "tx-in-fx"],
          [2, 5],
          [3, "cash-usd"],
          [5, "cash-ref"],
          [9, [[1, 1_789_000_000]]],
          [10, "USD"],
          [11, 125_000],
          [
            15,
            [
              [1, 0],
              [2, 125_000],
              [3, "USD"],
              [4, 100_000],
              [5, "GBP"],
            ],
          ],
        ],
      ],
      // Outbound GBP -> USD transfer: £400 debited from ISA Cash, $500 credited to USD
      [
        5,
        [
          [1, "tx-out-fx"],
          [2, 5],
          [3, "cash-ref"],
          [5, "cash-usd"],
          [9, [[1, 1_789_100_000]]],
          [10, "GBP"],
          [11, 40_000],
          [
            15,
            [
              [1, 0],
              [2, 40_000],
              [3, "GBP"],
              [4, 50_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Purchase of 1 share of US Fund to keep targets happy
      [
        5,
        [
          [1, "tx-buy"],
          [2, 2],
          [4, "port-isa"],
          [9, [[1, 1_789_200_000]]],
          [10, "USD"],
          [11, 10_000],
          [12, 100_000_000],
          [14, "sec-us"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
              [6, 10_000],
            ],
          ],
          [
            5,
            [
              [1, "eq"],
              [2, "root"],
              [3, "Equity"],
              [6, 10_000],
              [
                9,
                [
                  [1, "sec-us"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const snapshot = readPortfolioSnapshot(file, "fx-transfers.portfolio");
    expect(snapshot.gbpRates).toStrictEqual(
      Object.fromEntries([
        ["CHF", 0.9],
        ["GBP", 1],
        ["GBX", 0.01],
        ["USD", 0.8],
      ]),
    );
    expect(
      snapshot.cashAccounts.find((account) => account.id === "cash-ref")
        ?.balance,
    ).toBe(690);

    const targets = readPortfolioTargets(file);
    expect(targets.portfolios).toStrictEqual([
      {
        cash: 690,
        name: "ISA",
        paid: [
          { amount: 1000, on: "2026-09-10" },
          { amount: -400, on: "2026-09-11" },
        ],
      },
    ]);
    // 1 share * $100 * 0.8 = £80
    expect(targets.categories[0]?.value).toBe(80);
  });

  it("writes GROSS_VALUE FX units with canonical PDecimalValue wire bytes across trades, deliveries, dividends, transfers, and GBP to GBX", () => {
    const base = portfolioFile([
      [1, 66],
      // Security missing field 1 id is skipped by securityCurrenciesOf
      [2, [[3, "No Id Security"]]],
      [
        2,
        [
          [1, "sec-gbp"],
          [3, "UK Equity"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-us"],
          [3, "US Equity"],
          [4, "USD"],
        ],
      ],
      [
        2,
        [
          [1, "sec-gbx"],
          [3, "UK Pence ETF"],
          [4, "GBX"],
        ],
      ],
      [
        2,
        [
          [1, "sec-nocur"],
          [3, "Currency-less Security"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "Cash GBP"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "Cash USD"],
          [3, "USD"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "Dealing"],
          [5, "cash-gbp"],
        ],
      ],
      [12, "GBP"],
    ]);

    let nextId = 0;
    const opts = {
      now: new Date("2026-09-25T12:00:00Z"),
      uuid: (): string => `fx-${String(++nextId)}`,
    };

    // 1. Cross-currency purchase (GBP cash, USD security) with fees/taxes: gross £787.40 = $1,000 -> 0.7874
    let file = appendTransaction(
      base,
      {
        accountId: "cash-gbp",
        amount: 800,
        currency: "GBP",
        date: "2026-09-20",
        fees: 10,
        fxAmount: 1000,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 10,
        taxes: 2.6,
        type: "purchase",
      },
      opts,
    ).content;

    // 2. Cross-currency sale (GBP cash, USD security): net £1,270 + £8 fee + £2 tax = gross £1,280 = $1,000 -> 1.28 (MSB 0x80 guard)
    file = appendTransaction(
      file,
      {
        accountId: "cash-gbp",
        amount: 1270,
        currency: "GBP",
        date: "2026-09-21",
        fees: 8,
        fxAmount: 1000,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 5,
        taxes: 2,
        type: "sale",
      },
      opts,
    ).content;

    // 3. Cross-currency dividend: net £18 + £2 tax = gross £20 = $10 -> 2 (scale 0 omitted on wire)
    file = appendTransaction(
      file,
      {
        accountId: "cash-gbp",
        amount: 18,
        currency: "GBP",
        date: "2026-09-22",
        fees: 0,
        fxAmount: 10,
        securityId: "sec-us",
        shares: 0,
        taxes: 2,
        type: "dividend",
      },
      opts,
    ).content;

    // 4. Automatic GBP -> GBX purchase: total £105, fee £5 -> gross £100 = 10,000p @ 0.01
    file = appendTransaction(
      file,
      {
        accountId: "cash-gbp",
        amount: 105,
        currency: "GBP",
        date: "2026-09-23",
        fees: 5,
        portfolioId: "port-1",
        securityId: "sec-gbx",
        shares: 100,
        taxes: 0,
        type: "purchase",
      },
      opts,
    ).content;

    // 5. Cross-currency cash transfer GBP -> USD (£400 -> $500 -> rate 0.8)
    file = appendTransaction(
      file,
      {
        accountId: "cash-gbp",
        amount: 400,
        currency: "GBP",
        date: "2026-09-24",
        fees: 0,
        fxAmount: 500,
        otherAccountId: "cash-usd",
        shares: 0,
        taxes: 0,
        type: "cash-transfer",
      },
      opts,
    ).content;

    // 6. Currency-less security purchase emits no GROSS_VALUE unit
    file = appendTransaction(
      file,
      {
        accountId: "cash-gbp",
        amount: 50,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        portfolioId: "port-1",
        securityId: "sec-nocur",
        shares: 1,
        taxes: 0,
        type: "purchase",
      },
      opts,
    ).content;

    // 7. Cross-currency inbound-delivery (GBP settlement, USD security): £105 - £5 fee = £100 = $125 -> 0.8
    file = appendTransaction(
      file,
      {
        amount: 105,
        currency: "GBP",
        date: "2026-09-26",
        fees: 5,
        fxAmount: 125,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 2,
        taxes: 0,
        type: "inbound-delivery",
      },
      opts,
    ).content;

    // 8. Cross-currency outbound-delivery (GBP settlement, USD security): £78 + £2 fee = £80 = $100 -> 0.8
    file = appendTransaction(
      file,
      {
        amount: 78,
        currency: "GBP",
        date: "2026-09-27",
        fees: 2,
        fxAmount: 100,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 1,
        taxes: 0,
        type: "outbound-delivery",
      },
      opts,
    ).content;

    // 9. Inverse cross-currency cash transfer USD -> GBP ($250 -> £200 -> rate 0.8)
    file = appendTransaction(
      file,
      {
        accountId: "cash-usd",
        amount: 250,
        currency: "USD",
        date: "2026-09-28",
        fees: 0,
        fxAmount: 200,
        otherAccountId: "cash-gbp",
        shares: 0,
        taxes: 0,
        type: "cash-transfer",
      },
      opts,
    ).content;

    // Verify raw wire PTransactionUnit & PDecimalValue fields directly.
    const rawTxs = new Map(
      messagesAt(messageOf(rawClientOf(file)), 5).map((tx) => [
        textAt(tx, 1),
        tx,
      ]),
    );
    const grossUnitOf = (txId: string): ReturnType<typeof messageOf> => {
      const tx = rawTxs.get(txId);
      const unit =
        tx === undefined
          ? undefined
          : messagesAt(tx, 15).find((entry) => int32At(entry, 1) === 0);
      expect(unit).toBeDefined();
      return unit ?? messageOf(new Uint8Array());
    };

    // 0.7874 -> scale 4, precision 4, value 7874 (0x1ec2) with GROSS_VALUE field 1 omitted.
    const purchaseGross = grossUnitOf("fx-1");
    expect(purchaseGross.has(1)).toBe(false);
    expect(int64At(purchaseGross, 2)).toBe(78_740);
    expect(textAt(purchaseGross, 3)).toBe("GBP");
    expect(int64At(purchaseGross, 4)).toBe(100_000);
    expect(textAt(purchaseGross, 5)).toBe("USD");
    const purchaseRate = messagesAt(purchaseGross, 6)[0];
    expect(purchaseRate).toBeDefined();
    expect(int32At(purchaseRate ?? purchaseGross, 1)).toBe(4);
    expect(int32At(purchaseRate ?? purchaseGross, 2)).toBe(4);
    expect([
      ...(bytesAt(purchaseRate ?? purchaseGross, 3) ?? []),
    ]).toStrictEqual([0x1e, 0xc2]);

    // 1.28 -> scale 2, precision 3, value 128 (0x80) prefixed with 0x00 for positive two's complement.
    const saleRate = messagesAt(grossUnitOf("fx-3"), 6)[0];
    expect(saleRate).toBeDefined();
    expect(int32At(saleRate ?? purchaseGross, 1)).toBe(2);
    expect(int32At(saleRate ?? purchaseGross, 2)).toBe(3);
    expect([...(bytesAt(saleRate ?? purchaseGross, 3) ?? [])]).toStrictEqual([
      0x00, 0x80,
    ]);

    // 2 -> scale 0 omitted on wire, precision 1, value [0x02].
    const dividendRate = messagesAt(grossUnitOf("fx-5"), 6)[0];
    expect(dividendRate).toBeDefined();
    expect(dividendRate?.has(1)).toBe(false);
    expect(int32At(dividendRate ?? purchaseGross, 2)).toBe(1);
    expect([
      ...(bytesAt(dividendRate ?? purchaseGross, 3) ?? []),
    ]).toStrictEqual([0x02]);

    const snapshot = readPortfolioSnapshot(file, "fx-write.portfolio");
    const byDate = new Map(snapshot.transactions.map((tx) => [tx.date, tx]));

    expect(byDate.get("2026-09-20")?.grossValue).toStrictEqual({
      amount: 787.4,
      currency: "GBP",
      exchangeRate: 0.7874,
      fxAmount: 1000,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-21")?.grossValue).toStrictEqual({
      amount: 1280,
      currency: "GBP",
      exchangeRate: 1.28,
      fxAmount: 1000,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-22")?.grossValue).toStrictEqual({
      amount: 20,
      currency: "GBP",
      exchangeRate: 2,
      fxAmount: 10,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-23")?.grossValue).toStrictEqual({
      amount: 100,
      currency: "GBP",
      exchangeRate: 0.01,
      fxAmount: 10_000,
      fxCurrency: "GBX",
    });
    expect(byDate.get("2026-09-24")?.grossValue).toStrictEqual({
      amount: 400,
      currency: "GBP",
      exchangeRate: 0.8,
      fxAmount: 500,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-25")?.grossValue).toBeUndefined();
    expect(byDate.get("2026-09-26")?.grossValue).toStrictEqual({
      amount: 100,
      currency: "GBP",
      exchangeRate: 0.8,
      fxAmount: 125,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-27")?.grossValue).toStrictEqual({
      amount: 80,
      currency: "GBP",
      exchangeRate: 0.8,
      fxAmount: 100,
      fxCurrency: "USD",
    });
    expect(byDate.get("2026-09-28")?.grossValue).toStrictEqual({
      amount: 250,
      currency: "USD",
      exchangeRate: 1.25,
      fxAmount: 200,
      fxCurrency: "GBP",
    });
    expect(
      snapshot.cashAccounts.find((account) => account.id === "cash-usd")
        ?.balance,
    ).toBe(250);
    expect(snapshot.gbpRates).toStrictEqual(
      Object.fromEntries([
        ["GBP", 1],
        ["GBX", 0.01],
        ["USD", 0.8],
      ]),
    );

    // Refusal paths for cross-currency validation and overflow bounds.
    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        fxAmount: 100,
        shares: 0,
        taxes: 0,
        type: "deposit",
      }),
    ).toThrow(
      new Refusal("Foreign amount only applies to cross-currency transactions"),
    );

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        fxAmount: 100,
        portfolioId: "port-1",
        securityId: "sec-gbp",
        shares: 1,
        taxes: 0,
        type: "purchase",
      }),
    ).toThrow(
      new Refusal("Foreign amount only applies to cross-currency transactions"),
    );

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        fxAmount: 10_000,
        portfolioId: "port-1",
        securityId: "sec-gbx",
        shares: 1,
        taxes: 0,
        type: "purchase",
      }),
    ).toThrow(
      new Refusal("GBP to GBX conversions are calculated automatically"),
    );

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 1_000_000_000_000,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        portfolioId: "port-1",
        securityId: "sec-gbx",
        shares: 1,
        taxes: 0,
        type: "purchase",
      }),
    ).toThrow(new Refusal("Gross amount is out of range"));

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-25",
        fees: 60,
        fxAmount: 10,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 1,
        taxes: 40,
        type: "purchase",
      }),
    ).toThrow(
      new Refusal(
        "Fees and taxes must be less than the transaction amount for cross-currency trades",
      ),
    );

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 1_000_000_000_000,
        currency: "GBP",
        date: "2026-09-25",
        fees: 100,
        fxAmount: 100,
        portfolioId: "port-1",
        securityId: "sec-us",
        shares: 1,
        taxes: 0,
        type: "sale",
      }),
    ).toThrow(new Refusal("Gross amount is out of range"));

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 0.01,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        fxAmount: 1_000_000_000,
        otherAccountId: "cash-usd",
        shares: 0,
        taxes: 0,
        type: "cash-transfer",
      }),
    ).toThrow(new Refusal("Exchange rate is out of range"));

    expect(() =>
      appendTransaction(base, {
        accountId: "cash-gbp",
        amount: 1_000_000_000_000,
        currency: "GBP",
        date: "2026-09-25",
        fees: 0,
        fxAmount: 0.01,
        otherAccountId: "cash-usd",
        shares: 0,
        taxes: 0,
        type: "cash-transfer",
      }),
    ).toThrow(new Refusal("Exchange rate is out of range"));
  });

  it("supports per-quote dates in updateQuotes falling back to the batch date", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-a"],
          [3, "Fund A"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-b"],
          [3, "Fund B"],
          [4, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);

    const updated = updateQuotes(file, {
      date: "2026-09-25",
      quotes: [
        { date: "2026-09-23", price: 101.5, securityId: "sec-a" },
        { price: 202.25, securityId: "sec-b" },
      ],
    });
    const snapshot = readPortfolioSnapshot(updated.content, "dates.portfolio");
    expect(
      snapshot.holdings.map((h) => ({
        date: h.latestPriceDate,
        id: h.id,
        price: h.latestPrice,
      })),
    ).toStrictEqual([
      { date: "2026-09-23", id: "sec-a", price: 101.5 },
      { date: "2026-09-25", id: "sec-b", price: 202.25 },
    ]);

    expect(() =>
      updateQuotes(file, {
        date: "2026-09-25",
        quotes: [{ date: "2026-02-31", price: 10, securityId: "sec-a" }],
      }),
    ).toThrow(new Refusal("Enter a valid calendar date"));
  });

  it("extracts stored quote-lookup metadata and resolves feed precedence in request order", () => {
    const file = portfolioFile([
      [2, [[3, "Missing Id"]]],
      [
        2,
        [
          [1, "sec-yahoo-nodata"],
          [3, "Yahoo EOD"],
          [4, "GBP"],
          [8, "TESTA.L"],
          [11, "YAHOO"],
          [14, "NO_DATA"],
          [
            13,
            [
              [1, 20_720],
              [2, 12_340_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-manual-yahoo"],
          [3, "Yahoo Latest"],
          [4, "GBP"],
          [8, "TESTB.L"],
          [11, "MANUAL"],
          [14, "YAHOO-ADJUSTEDCLOSE"],
        ],
      ],
      [
        2,
        [
          [1, "sec-ft"],
          [3, "FT Fund"],
          [4, "GBP"],
          [11, "FT"],
          [14, "NO_DATA"],
        ],
      ],
      [
        2,
        [
          [1, "sec-latest-manual"],
          [3, "Latest Manual"],
          [14, "MANUAL"],
        ],
      ],
      [
        2,
        [
          [1, "sec-none"],
          [3, "Plain Security"],
          [4, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);

    expect(
      readQuotableSecurities(file, [
        "sec-latest-manual",
        "sec-missing",
        "sec-yahoo-nodata",
        "sec-manual-yahoo",
        "sec-ft",
        "sec-none",
      ]),
    ).toStrictEqual([
      {
        currency: "",
        feed: "MANUAL",
        id: "sec-latest-manual",
        latestPrice: null,
        ticker: undefined,
      },
      {
        currency: "GBP",
        feed: "YAHOO",
        id: "sec-yahoo-nodata",
        latestPrice: 123.4,
        ticker: "TESTA.L",
      },
      {
        currency: "GBP",
        feed: "YAHOO-ADJUSTEDCLOSE",
        id: "sec-manual-yahoo",
        latestPrice: null,
        ticker: "TESTB.L",
      },
      {
        currency: "GBP",
        feed: "FT",
        id: "sec-ft",
        latestPrice: null,
        ticker: undefined,
      },
      {
        currency: "GBP",
        feed: undefined,
        id: "sec-none",
        latestPrice: null,
        ticker: undefined,
      },
    ]);
  });
});

describe("isSplitCategory and raw transaction counts", () => {
  it("detects clean single-leaf 100% assignments vs partial weights, non-leaves, orphans, missing roots, and duplicates", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-clean"],
          [3, "Clean Leaf"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-partial"],
          [3, "Partial Leaf"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-nonleaf"],
          [3, "Non Leaf"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-orphan"],
          [3, "Orphan Class"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-dup"],
          [3, "Dup Assignment"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-none"],
          [3, "Unassigned"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Root"],
              [
                9,
                [
                  [1, "sec-nonleaf"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-leaf"],
              [2, "aa-root"],
              [3, "Equities"],
              [
                9,
                [
                  [1, "sec-clean"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-partial"],
                  [2, 6000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-dup"],
                  [2, 5000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-dup"],
                  [2, 5000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-orphan"],
              [2, "missing-parent"],
              [3, "Orphan"],
              [
                9,
                [
                  [1, "sec-orphan"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const snapshot = readPortfolioSnapshot(file, "split.portfolio");
    expect(
      snapshot.holdings.map((h) => ({
        categoryId: h.categoryId,
        id: h.id,
        isSplitCategory: h.isSplitCategory,
      })),
    ).toStrictEqual([
      { categoryId: "aa-leaf", id: "sec-clean", isSplitCategory: false },
      { categoryId: undefined, id: "sec-partial", isSplitCategory: true },
      { categoryId: undefined, id: "sec-nonleaf", isSplitCategory: true },
      { categoryId: undefined, id: "sec-orphan", isSplitCategory: true },
      { categoryId: undefined, id: "sec-dup", isSplitCategory: true },
      { categoryId: undefined, id: "sec-none", isSplitCategory: false },
    ]);

    // A taxonomy with no root marks any assigned security as split.
    const rootless = portfolioFile([
      [
        2,
        [
          [1, "sec-rootless"],
          [3, "Rootless Security"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-stray"],
              [2, "missing-root"],
              [3, "Stray"],
              [
                9,
                [
                  [1, "sec-rootless"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    const rootlessHolding = readPortfolioSnapshot(
      rootless,
      "rootless.portfolio",
    ).holdings[0];
    expect(rootlessHolding?.isSplitCategory).toBe(true);
    expect(rootlessHolding?.categoryId).toBeUndefined();

    // Updating a security against a taxonomy with a duplicate orphan class.id assigns ONLY the root-reachable leaf (never self-locking into split).
    const dupClassFile = portfolioFile([
      [
        2,
        [
          [1, "sec-dup-cat"],
          [3, "Dup Cat Fund"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "cat-eq"],
              [2, "missing-parent"],
              [3, "Orphan Duplicate"],
            ],
          ],
          [
            5,
            [
              [1, "root"],
              [3, "Asset Allocation"],
            ],
          ],
          [
            5,
            [
              [1, "cat-eq"],
              [2, "root"],
              [3, "Equities"],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    const assigned = updateSecurity(dupClassFile, {
      categoryId: "cat-eq",
      id: "sec-dup-cat",
      isRetired: false,
      name: "Dup Cat Fund",
    });
    const assignedHolding = readPortfolioSnapshot(
      assigned.content,
      "dup.portfolio",
    ).holdings[0];
    expect(assignedHolding?.categoryId).toBe("cat-eq");
    expect(assignedHolding?.isSplitCategory).toBe(false);

    // Assigning a category when the Asset Allocation taxonomy has no root refuses cleanly.
    expect(() =>
      updateSecurity(rootless, {
        categoryId: "orphan",
        id: "sec-rootless",
        isRetired: false,
        name: "Rootless",
      }),
    ).toThrow("split asset allocation");

    const rootlessUnassigned = portfolioFile([
      [
        2,
        [
          [1, "sec-plain"],
          [3, "Plain Fund"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "cat-eq"],
              [2, "missing-root"],
              [3, "Stray"],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(() =>
      updateSecurity(rootlessUnassigned, {
        categoryId: "cat-eq",
        id: "sec-plain",
        isRetired: false,
        name: "Plain Fund",
      }),
    ).toThrow("The selected asset class was not found");

    const noTaxonomy = portfolioFile([
      [
        2,
        [
          [1, "sec-notax"],
          [3, "No Tax Fund"],
          [4, "GBP"],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(() =>
      updateSecurity(noTaxonomy, {
        categoryId: "cat-eq",
        id: "sec-notax",
        isRetired: false,
        name: "No Tax Fund",
      }),
    ).toThrow("The selected asset class was not found");
  });

  it("counts self-transfers once per transaction and includes otherPortfolio and unknown enum types", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-a"],
          [3, "Fund A"],
          [4, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "ISA"],
        ],
      ],
      [
        4,
        [
          [1, "port-2"],
          [2, "GIA"],
        ],
      ],
      // Self security-transfer counts once on port-1.
      [
        5,
        [
          [1, "tx-self-sec"],
          [2, 4],
          [4, "port-1"],
          [6, "port-1"],
          [12, 100_000_000],
          [14, "sec-a"],
        ],
      ],
      // Transfer from port-1 to port-2 counts once on each.
      [
        5,
        [
          [1, "tx-move-sec"],
          [2, 4],
          [4, "port-1"],
          [6, "port-2"],
          [12, 100_000_000],
          [14, "sec-a"],
        ],
      ],
      // Unknown enum type still counts on port-2 and sec-a.
      [
        5,
        [
          [1, "tx-unknown"],
          [2, 99],
          [4, "port-2"],
          [14, "sec-a"],
        ],
      ],
      [12, "GBP"],
    ]);

    const snapshot = readPortfolioSnapshot(file, "counts.portfolio");
    expect(
      snapshot.securitiesAccounts.map((a) => [a.id, a.transactionCount]),
    ).toStrictEqual([
      ["port-1", 2],
      ["port-2", 2],
    ]);
    expect(snapshot.holdings[0]?.transactionCount).toBe(3);
  });
});

describe("updateAccount and deleteAccount", () => {
  it("updates cash and securities accounts in place while preserving currency, untouched accounts, unknown fields, and sibling zip parts", () => {
    const base = richPortfolioFile([
      [1, 66],
      [
        3,
        [
          [1, "cash-1"],
          [2, "Old Cash"],
          [3, "USD"],
          [4, "Initial note"],
          [99, "keep-cash-unknown"],
        ],
      ],
      [
        3,
        [
          [1, "cash-2"],
          [2, "Untouched Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "Old ISA"],
          [3, "Old port note"],
          [5, "cash-1"],
          [99, "keep-port-unknown"],
        ],
      ],
      [
        4,
        [
          [1, "port-2"],
          [2, "Untouched GIA"],
        ],
      ],
      [12, "GBP"],
    ]);

    const baseClient = messageOf(rawClientOf(base));
    const untouchedCashBefore = baseClient.get(3)?.[1];
    const untouchedPortBefore = baseClient.get(4)?.[1];

    // Update cash account: rename, clear note, retire.
    const cashUpdated = updateAccount(
      base,
      {
        id: "cash-1",
        isRetired: true,
        kind: "cash",
        name: "  Dollar Settlement  ",
        note: "   ",
      },
      { now: new Date("2026-10-01T08:00:00Z") },
    );
    expect(cashUpdated.id).toBe("cash-1");
    expect(unzipSync(cashUpdated.content)["sibling.txt"]).toStrictEqual(
      strToU8("keep me byte-for-byte"),
    );

    // Unretire cash account and set note again.
    const cashUnretired = updateAccount(
      cashUpdated.content,
      {
        id: "cash-1",
        isRetired: false,
        kind: "cash",
        name: "Dollar Settlement",
        note: "Active again",
      },
      { now: new Date("2026-10-02T08:00:00Z") },
    );

    // Update securities account: rename, unlink reference cash, retire.
    const portUpdated = updateAccount(
      cashUnretired.content,
      {
        id: "port-1",
        isRetired: true,
        kind: "securities",
        name: "Northstar ISA",
        note: "Closed wrapper",
      },
      { now: new Date("2026-10-03T08:00:00Z") },
    );

    // Re-link securities account to cash-2 and unretire.
    const portRelinked = updateAccount(
      portUpdated.content,
      {
        id: "port-1",
        isRetired: false,
        kind: "securities",
        name: "Northstar ISA",
        referenceAccountId: "cash-2",
      },
      { now: new Date("2026-10-04T08:00:00Z") },
    );

    const afterClient = messageOf(rawClientOf(portRelinked.content));
    expect(afterClient.get(3)?.[1]).toStrictEqual(untouchedCashBefore);
    expect(afterClient.get(4)?.[1]).toStrictEqual(untouchedPortBefore);
    expect(textAt(messagesAt(afterClient, 3)[0] ?? new Map(), 99)).toBe(
      "keep-cash-unknown",
    );
    expect(textAt(messagesAt(afterClient, 4)[0] ?? new Map(), 99)).toBe(
      "keep-port-unknown",
    );

    const snapshot = readPortfolioSnapshot(portRelinked.content, "t.portfolio");
    expect(snapshot.cashAccounts[0]).toMatchObject({
      currency: "USD",
      id: "cash-1",
      isRetired: false,
      name: "Dollar Settlement",
      note: "Active again",
    });
    expect(snapshot.securitiesAccounts[0]).toMatchObject({
      id: "port-1",
      isRetired: false,
      name: "Northstar ISA",
      referenceAccountId: "cash-2",
    });
    expect(snapshot.securitiesAccounts[0]?.note).toBeUndefined();
  });

  it("refuses missing, duplicate, or invalid reference ids on updateAccount", () => {
    const dupFile = portfolioFile([
      [
        3,
        [
          [1, "dup-cash"],
          [2, "A"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "dup-cash"],
          [2, "B"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-1"],
          [2, "ISA"],
        ],
      ],
      [12, "GBP"],
    ]);

    expect(() =>
      updateAccount(dupFile, {
        id: "missing",
        isRetired: false,
        kind: "cash",
        name: "X",
      }),
    ).toThrow(new Refusal("The selected cash account was not found"));
    expect(() =>
      updateAccount(dupFile, {
        id: "dup-cash",
        isRetired: false,
        kind: "cash",
        name: "X",
      }),
    ).toThrow(
      new Refusal(
        "Multiple cash account entries share this id, so it cannot be changed safely",
      ),
    );
    expect(() =>
      updateAccount(dupFile, {
        id: "port-1",
        isRetired: false,
        kind: "securities",
        name: "ISA",
        referenceAccountId: "missing-cash",
      }),
    ).toThrow(new Refusal("The selected reference cash account was not found"));
  });

  it("deletes unreferenced zero-transaction accounts, strips taxonomy assignments across taxonomies, and enforces referential guards", () => {
    const base = richPortfolioFile([
      [
        3,
        [
          [1, "cash-free"],
          [2, "Free Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-linked"],
          [2, "Linked Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-used"],
          [2, "Used Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-free"],
          [2, "Free GIA"],
        ],
      ],
      [
        4,
        [
          [1, "port-linking"],
          [2, "Northstar ISA"],
          [4, 1],
          [5, "cash-linked"],
        ],
      ],
      [
        4,
        [
          [1, "port-nameless"],
          [5, "cash-linked"],
        ],
      ],
      [
        4,
        [
          [1, "port-used"],
          [2, "Used ISA"],
        ],
      ],
      [
        5,
        [
          [1, "tx-unknown"],
          [2, 99],
          [3, "cash-used"],
          [4, "port-used"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Root"],
            ],
          ],
          [
            5,
            [
              [1, "aa-cash"],
              [2, "aa-root"],
              [3, "Cash"],
              [
                9,
                [
                  [1, "cash-free"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "port-free"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "keep-me"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-untouched"],
              [2, "aa-root"],
              [3, "Bonds"],
            ],
          ],
        ],
      ],
      [
        8,
        [
          [1, "tax-regions"],
          [2, "Regions"],
          [
            5,
            [
              [1, "reg-uk"],
              [3, "UK"],
              [
                9,
                [
                  [1, "cash-free"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        8,
        [
          [1, "tax-untouched"],
          [2, "Untouched Tax"],
        ],
      ],
      [12, "GBP"],
    ]);

    const untouchedTaxBefore = messageOf(rawClientOf(base)).get(8)?.[2];

    // Guards refuse used cash, linked cash (even by retired/nameless securities account), and used portfolio.
    expect(() =>
      deleteAccount(base, { id: "cash-used", kind: "cash" }),
    ).toThrow(new Refusal("Used by 1 transaction — retire it instead"));
    expect(() =>
      deleteAccount(base, { id: "cash-linked", kind: "cash" }),
    ).toThrow(
      new Refusal(
        "Referenced by Northstar ISA and a securities account — unlink first to delete, or retire it instead",
      ),
    );
    expect(() =>
      deleteAccount(base, { id: "port-used", kind: "securities" }),
    ).toThrow(new Refusal("Used by 1 transaction — retire it instead"));

    // Deleting free cash account and free securities account strips their taxonomy assignments everywhere.
    const afterCash = deleteAccount(base, { id: "cash-free", kind: "cash" });
    const afterPort = deleteAccount(afterCash.content, {
      id: "port-free",
      kind: "securities",
    });

    const afterClient = messageOf(rawClientOf(afterPort.content));
    expect(afterClient.get(8)?.[2]).toStrictEqual(untouchedTaxBefore);
    const aaCashClass = messagesAt(
      messagesAt(afterClient, 8)[0] ?? new Map(),
      5,
    )[1];
    expect(
      messagesAt(aaCashClass ?? new Map(), 9).map((a) => textAt(a, 1)),
    ).toStrictEqual(["keep-me"]);
    const regClass = messagesAt(
      messagesAt(afterClient, 8)[1] ?? new Map(),
      5,
    )[0];
    expect(messagesAt(regClass ?? new Map(), 9)).toStrictEqual([]);
    const snap = readPortfolioSnapshot(afterPort.content, "del.portfolio");
    expect(snap.cashAccounts.map((a) => a.id)).toStrictEqual([
      "cash-linked",
      "cash-used",
    ]);
    expect(snap.securitiesAccounts.map((a) => a.id)).toStrictEqual([
      "port-linking",
      "port-nameless",
      "port-used",
    ]);
  });
});

describe("updateSecurity and deleteSecurity", () => {
  it("updates security metadata, preserves currency/prices/feeds/split taxonomies, and rewrites only affected Asset Allocation classes", () => {
    const base = richPortfolioFile([
      [
        2,
        [
          [1, "sec-1"],
          [3, "Old Fund"],
          [4, "GBX"],
          [6, "Old note"],
          [7, "GB00OLD00001"],
          [8, "OLD.L"],
          [11, "YAHOO"],
          [
            13,
            [
              [1, 20_720],
              [2, 21_400_000_000],
            ],
          ],
          [99, "keep-sec-unknown"],
        ],
      ],
      [
        2,
        [
          [1, "sec-split"],
          [3, "Split Fund"],
          [4, "GBP"],
        ],
      ],
      [
        8,
        [
          [1, "tax-regions"],
          [2, "Regions"],
          [
            5,
            [
              [1, "reg-uk"],
              [3, "UK"],
              [
                9,
                [
                  [1, "sec-1"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Root"],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "aa-root"],
              [3, "Equity"],
              [
                9,
                [
                  [1, "sec-1"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-split"],
                  [2, 6000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-bonds"],
              [2, "aa-root"],
              [3, "Bonds"],
              [
                9,
                [
                  [1, "sec-split"],
                  [2, 4000],
                ],
              ],
            ],
          ],
          [
            5,
            [
              [1, "aa-cash"],
              [2, "aa-root"],
              [3, "Cash"],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    const regionsTaxBefore = messageOf(rawClientOf(base)).get(8)?.[0];
    const aaTaxBefore = messageOf(rawClientOf(base)).get(8)?.[1];

    // Editing metadata with unchanged categoryId leaves taxonomy bytes untouched byte-for-byte.
    const unchangedCat = updateSecurity(
      base,
      {
        categoryId: "aa-eq",
        id: "sec-1",
        isin: "GB00NEW00001",
        isRetired: true,
        name: "Renamed Fund",
        note: "Updated note",
        ticker: "NEW.L",
      },
      { now: new Date("2026-10-05T00:00:00Z") },
    );
    expect(
      messageOf(rawClientOf(unchangedCat.content)).get(8)?.[1],
    ).toStrictEqual(aaTaxBefore);

    // Reassigning sec-1 from aa-eq to aa-bonds keeps Regions taxonomy and aa-cash untouched.
    const reassigned = updateSecurity(
      unchangedCat.content,
      {
        categoryId: "aa-bonds",
        id: "sec-1",
        isRetired: false,
        name: "Renamed Fund",
      },
      { now: new Date("2026-10-06T00:00:00Z") },
    );
    expect(
      messageOf(rawClientOf(reassigned.content)).get(8)?.[0],
    ).toStrictEqual(regionsTaxBefore);
    const snapReassigned = readPortfolioSnapshot(
      reassigned.content,
      "s.portfolio",
    );
    expect(snapReassigned.holdings[0]).toMatchObject({
      category: "Bonds",
      categoryId: "aa-bonds",
      currency: "GBX",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 214,
      name: "Renamed Fund",
    });
    expect(snapReassigned.holdings[0]?.isin).toBeUndefined();
    expect(snapReassigned.holdings[0]?.ticker).toBeUndefined();
    expect(snapReassigned.holdings[0]?.note).toBeUndefined();
    expect(
      textAt(
        messagesAt(messageOf(rawClientOf(reassigned.content)), 2)[0] ??
          new Map(),
        99,
      ),
    ).toBe("keep-sec-unknown");

    // Unassigning sec-1 clears only the first Asset Allocation taxonomy.
    const unassigned = updateSecurity(reassigned.content, {
      id: "sec-1",
      isRetired: false,
      name: "Renamed Fund",
    });
    expect(
      readPortfolioSnapshot(unassigned.content, "s.portfolio").holdings[0],
    ).toMatchObject({ isSplitCategory: false });
    expect(
      readPortfolioSnapshot(unassigned.content, "s.portfolio").holdings[0]
        ?.categoryId,
    ).toBeUndefined();
    expect(
      messageOf(rawClientOf(unassigned.content)).get(8)?.[0],
    ).toStrictEqual(regionsTaxBefore);

    // Split security refuses non-undefined categoryId and preserves taxonomy when categoryId is omitted.
    expect(() =>
      updateSecurity(unassigned.content, {
        categoryId: "aa-eq",
        id: "sec-split",
        isRetired: false,
        name: "Split Fund",
      }),
    ).toThrow(
      new Refusal(
        "This security has a split asset allocation that cannot be overwritten here",
      ),
    );
    const aaBeforeSplitEdit = messageOf(rawClientOf(unassigned.content)).get(
      8,
    )?.[1];
    const splitEdited = updateSecurity(unassigned.content, {
      id: "sec-split",
      isRetired: true,
      name: "Split Fund Renamed",
    });
    expect(
      messageOf(rawClientOf(splitEdited.content)).get(8)?.[1],
    ).toStrictEqual(aaBeforeSplitEdit);

    // Unknown categoryId is refused.
    expect(() =>
      updateSecurity(unassigned.content, {
        categoryId: "missing-cat",
        id: "sec-1",
        isRetired: false,
        name: "Renamed Fund",
      }),
    ).toThrow(new Refusal("The selected asset class was not found"));
  });

  it("deletes unreferenced securities while stripping taxonomy assignments and refuses securities with transactions", () => {
    const base = richPortfolioFile([
      [
        2,
        [
          [1, "sec-free"],
          [3, "Free Fund"],
          [4, "GBP"],
        ],
      ],
      [
        2,
        [
          [1, "sec-used"],
          [3, "Used Fund"],
          [4, "GBP"],
        ],
      ],
      [
        5,
        [
          [1, "tx-1"],
          [2, 99],
          [14, "sec-used"],
        ],
      ],
      [
        8,
        [
          [1, "tax-aa"],
          [2, "Asset Allocation"],
          [
            5,
            [
              [1, "aa-root"],
              [3, "Root"],
            ],
          ],
          [
            5,
            [
              [1, "aa-eq"],
              [2, "aa-root"],
              [3, "Equity"],
              [
                9,
                [
                  [1, "sec-free"],
                  [2, 10_000],
                ],
              ],
              [
                9,
                [
                  [1, "sec-used"],
                  [2, 10_000],
                ],
              ],
            ],
          ],
        ],
      ],
      [12, "GBP"],
    ]);

    expect(() => deleteSecurity(base, { id: "sec-used" })).toThrow(
      new Refusal("Used by 1 transaction — retire it instead"),
    );

    const deleted = deleteSecurity(base, { id: "sec-free" });
    expect(deleted.id).toBe("sec-free");
    const snap = readPortfolioSnapshot(deleted.content, "sec-del.portfolio");
    expect(snap.holdings.map((h) => h.id)).toStrictEqual(["sec-used"]);
    expect(snap.categories[0]?.securityIds).toStrictEqual(["sec-used"]);
  });
});

describe("updateTransaction and deleteTransaction", () => {
  it("patches transactions in place preserving unknown fields, unknown unit types, intra-day dates, otherUuid, and unchanged units", () => {
    const intraDayTimestamp = protobufOf([
      [1, 1_789_042_215],
      [2, 500_000_000],
    ]);
    const customGrossUnit = protobufOf([
      [2, 100_000],
      [4, 125_000],
      [5, "USD"],
      [
        6,
        [
          [1, 4],
          [2, 4],
          [3, new Uint8Array([0x1f, 0x40])],
        ],
      ],
      [99, "keep-gross-extra"],
    ]);
    const feeUnitA = protobufOf([
      [1, 2],
      [2, 300],
      [3, "GBP"],
      [99, "keep-fee-a"],
    ]);
    const feeUnitB = protobufOf([
      [1, 2],
      [2, 200],
      [3, "GBP"],
    ]);
    const taxUnitA = protobufOf([
      [1, 1],
      [2, 150],
      [3, "GBP"],
      [99, "keep-tax-a"],
    ]);
    const taxUnitB = protobufOf([
      [1, 1],
      [2, 50],
      [3, "GBP"],
    ]);
    const unknownUnit = protobufOf([
      [1, 9],
      [2, 777],
      [3, "GBP"],
    ]);

    const base = richPortfolioFile([
      [
        2,
        [
          [1, "sec-usd"],
          [3, "US Tracker"],
          [4, "USD"],
        ],
      ],
      [
        2,
        [
          [1, "sec-gbp"],
          [3, "UK Tracker"],
          [4, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "USD Cash"],
          [3, "USD"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
          [5, "cash-gbp"],
        ],
      ],
      // Cross-currency purchase with intra-day date, otherUuid, multi-unit fees/taxes, custom gross, unknown unit, unknown tx field.
      [
        5,
        [
          [1, "tx-buy"],
          [2, 0],
          [3, "cash-gbp"],
          [4, "port-isa"],
          [7, "existing-other-uuid"],
          [9, intraDayTimestamp],
          [10, "GBP"],
          [11, 100_700],
          [12, 1_000_000_000],
          [13, "Initial note"],
          [14, "sec-usd"],
          [15, customGrossUnit],
          [15, feeUnitA],
          [15, feeUnitB],
          [15, taxUnitA],
          [15, taxUnitB],
          [15, unknownUnit],
          [99, "keep-tx-unknown"],
        ],
      ],
      // Simple deposit (no cross-entry, no otherUpdatedAt).
      [
        5,
        [
          [1, "tx-dep"],
          [2, 6],
          [3, "cash-gbp"],
          [9, [[1, 1_789_000_000]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [12, "GBP"],
    ]);

    // 1. Edit only note on tx-buy: date bytes, otherUuid, all 6 units, and unknown tx field stay byte-for-byte identical.
    const noteOnly = updateTransaction(
      base,
      {
        accountId: "cash-gbp",
        amount: 1007,
        currency: "GBP",
        date: "2026-09-10",
        fees: 5,
        fxAmount: 1250,
        id: "tx-buy",
        note: "Updated note",
        portfolioId: "port-isa",
        securityId: "sec-usd",
        shares: 10,
        taxes: 2,
        type: "purchase",
      },
      { now: new Date("2026-10-05T10:00:00Z") },
    );
    const buyMsg = messagesAt(messageOf(rawClientOf(noteOnly.content)), 5)[0];
    expect(buyMsg).toBeDefined();
    expect(textAt(buyMsg ?? new Map(), 7)).toBe("existing-other-uuid");
    expect(buyMsg?.has(8)).toBe(true);
    expect(textAt(buyMsg ?? new Map(), 99)).toBe("keep-tx-unknown");
    expect(buyMsg?.get(9)?.[0]).toStrictEqual(intraDayTimestamp);
    expect(buyMsg?.get(15)).toStrictEqual([
      customGrossUnit,
      feeUnitA,
      feeUnitB,
      taxUnitA,
      taxUnitB,
      unknownUnit,
    ]);

    // 2. Edit date, fees, taxes, and fxAmount: rewrites those units while preserving unknownUnit and otherUuid.
    const changedAll = updateTransaction(
      noteOnly.content,
      {
        accountId: "cash-gbp",
        amount: 1015,
        currency: "GBP",
        date: "2026-09-12",
        fees: 10,
        fxAmount: 1300,
        id: "tx-buy",
        portfolioId: "port-isa",
        securityId: "sec-usd",
        shares: 10,
        taxes: 5,
        type: "purchase",
      },
      { now: new Date("2026-10-06T10:00:00Z") },
    );
    const changedBuy = messagesAt(
      messageOf(rawClientOf(changedAll.content)),
      5,
    )[0];
    expect(textAt(changedBuy ?? new Map(), 7)).toBe("existing-other-uuid");
    const changedUnits = changedBuy?.get(15) ?? [];
    expect(changedUnits).toHaveLength(4);
    expect(changedUnits[3]).toStrictEqual(unknownUnit);
    const changedSnap = readPortfolioSnapshot(
      changedAll.content,
      "tx.portfolio",
    );
    expect(changedSnap.transactions[0]).toMatchObject({
      amount: 1015,
      date: "2026-09-12",
      fees: 10,
      grossValue: {
        amount: 1000,
        currency: "GBP",
        fxAmount: 1300,
        fxCurrency: "USD",
      },
      id: "tx-buy",
      taxes: 5,
    });

    // 3. Switch tx-buy to same-currency security with zero fees/taxes: drops gross, fee, and tax units while keeping unknownUnit.
    const sameCurrency = updateTransaction(changedAll.content, {
      accountId: "cash-gbp",
      amount: 500,
      currency: "GBP",
      date: "2026-09-12",
      fees: 0,
      id: "tx-buy",
      portfolioId: "port-isa",
      securityId: "sec-gbp",
      shares: 5,
      taxes: 0,
      type: "purchase",
    });
    const sameUnits =
      messagesAt(messageOf(rawClientOf(sameCurrency.content)), 5)[0]?.get(15) ??
      [];
    expect(sameUnits).toStrictEqual([unknownUnit]);

    // 4. Add gross, fee, and tax units back when previously absent.
    const readded = updateTransaction(sameCurrency.content, {
      accountId: "cash-gbp",
      amount: 510,
      currency: "GBP",
      date: "2026-09-12",
      fees: 6,
      fxAmount: 650,
      id: "tx-buy",
      portfolioId: "port-isa",
      securityId: "sec-usd",
      shares: 5,
      taxes: 4,
      type: "purchase",
    });
    const readdedUnits =
      messagesAt(messageOf(rawClientOf(readded.content)), 5)[0]?.get(15) ?? [];
    expect(readdedUnits).toHaveLength(4);
    expect(readdedUnits[0]).toStrictEqual(unknownUnit);

    // 5. Non-cross-entry deposit does NOT write otherUpdatedAt (field 8).
    const depEdited = updateTransaction(readded.content, {
      accountId: "cash-gbp",
      amount: 750,
      currency: "GBP",
      date: "2026-09-10",
      fees: 0,
      id: "tx-dep",
      shares: 0,
      taxes: 0,
      type: "deposit",
    });
    const depMsg = messagesAt(messageOf(rawClientOf(depEdited.content)), 5)[1];
    expect(depMsg?.has(8)).toBe(false);
    expect(
      readPortfolioSnapshot(
        depEdited.content,
        "tx.portfolio",
      ).transactions.find((t) => t.id === "tx-dep")?.amount,
    ).toBe(750);
  });

  it("handles duplicate existing gross units, omitted baseCurrency, type immutability, unknown enum refusal, and deleteTransaction", () => {
    const file = portfolioFile([
      [
        2,
        [
          [1, "sec-usd"],
          [3, "US ETF"],
          [4, "USD"],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "ISA"],
          [5, "cash-gbp"],
        ],
      ],
      [
        5,
        [
          [1, "tx-dup-gross"],
          [2, 0],
          [3, "cash-gbp"],
          [4, "port-isa"],
          [11, 10_000],
          [12, 100_000_000],
          [14, "sec-usd"],
          [
            15,
            [
              [2, 10_000],
              [4, 12_500],
              [5, "USD"],
            ],
          ],
          [
            15,
            [
              [2, 10_000],
              [4, 12_500],
              [5, "USD"],
            ],
          ],
        ],
      ],
      [
        5,
        [
          [1, "tx-unknown-type"],
          [2, 99],
        ],
      ],
    ]);

    // Duplicate gross units collapse to a single freshly encoded gross unit.
    const collapsed = updateTransaction(file, {
      accountId: "cash-gbp",
      amount: 100,
      currency: "GBP",
      date: "2026-09-20",
      fees: 0,
      fxAmount: 125,
      id: "tx-dup-gross",
      portfolioId: "port-isa",
      securityId: "sec-usd",
      shares: 1,
      taxes: 0,
      type: "purchase",
    });
    expect(
      messagesAt(messageOf(rawClientOf(collapsed.content)), 5)[0]?.get(15),
    ).toHaveLength(1);

    // Type mismatch is refused.
    expect(() =>
      updateTransaction(collapsed.content, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-20",
        fees: 0,
        fxAmount: 125,
        id: "tx-dup-gross",
        portfolioId: "port-isa",
        securityId: "sec-usd",
        shares: 1,
        taxes: 0,
        type: "sale",
      }),
    ).toThrow(new Refusal("Transaction type cannot be changed"));

    // Unknown enum type is refused on edit, but still deletable by raw ID.
    expect(() =>
      updateTransaction(collapsed.content, {
        accountId: "cash-gbp",
        amount: 100,
        currency: "GBP",
        date: "2026-09-20",
        fees: 0,
        id: "tx-unknown-type",
        shares: 0,
        taxes: 0,
        type: "deposit",
      }),
    ).toThrow(new Refusal("This transaction type cannot be edited"));

    const deleted = deleteTransaction(collapsed.content, {
      id: "tx-unknown-type",
    });
    expect(deleted.id).toBe("tx-unknown-type");
    expect(messagesAt(messageOf(rawClientOf(deleted.content)), 5)).toHaveLength(
      1,
    );

    expect(() =>
      deleteTransaction(deleted.content, { id: "missing-tx" }),
    ).toThrow(new Refusal("The selected transaction was not found"));
  });
});

describe("readPortfolioView", () => {
  it("extracts snapshot and performance basis in one pass with date-general latest>=prices, fx units, and unknown/blank fallbacks", () => {
    // 2026-08-31 = epochDay 20696; 2026-09-01 = 20697; 2026-09-15 = 20711; 2026-09-25 = 20721.
    const file = portfolioFile([
      [1, 66],
      // Security with both prices and latest on the same date (latest wins) + undated & non-positive closes ignored for history.
      [
        2,
        [
          [1, "sec-gbp"],
          [3, "Sterling Tracker"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_696],
              [2, 10_000_000_000],
            ],
          ],
          [
            13,
            [
              [1, 20_697],
              [2, 10_200_000_000],
            ],
          ],
          // Non-positive close ignored.
          [
            13,
            [
              [1, 20_700],
              [2, 0],
            ],
          ],
          // Undated quote contributes to snapshot fallback only, never historical dates.
          [13, [[2, 9_900_000_000]]],
          // Same-date latest (20697) overrides 102.00 -> 105.00 on 2026-09-01 and any date after it!
          [
            16,
            [
              [1, 20_697],
              [2, 10_500_000_000],
            ],
          ],
        ],
      ],
      // Blank-named security with omitted id & omitted currency falls back to synthetic id and empty currency.
      [2, [[3, "   "]]],
      // USD security priced via latest only on a historical date (20696).
      [
        2,
        [
          [1, "sec-usd"],
          [3, "US Fund"],
          [4, "USD"],
          [
            16,
            [
              [1, 20_696],
              [2, 20_000_000_000],
            ],
          ],
        ],
      ],
      [
        3,
        [
          [1, "cash-gbp"],
          [2, "Main Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-usd"],
          [2, "USD Cash"],
          [3, "USD"],
        ],
      ],
      [
        4,
        [
          [1, "port-main"],
          [2, "Main Portfolio"],
          [5, "cash-gbp"],
        ],
      ],
      // Aug 15 deposit £2,000 into cash-gbp (2026-08-15 = 1786752000).
      [
        5,
        [
          [1, "tx-dep"],
          [2, 6],
          [3, "cash-gbp"],
          [9, [[1, 1_786_752_000]]],
          [10, "GBP"],
          [11, 200_000],
        ],
      ],
      // Aug 15 purchase 10 sh sec-gbp for £1,000.
      [
        5,
        [
          [1, "tx-buy-gbp"],
          [2, 0],
          [3, "cash-gbp"],
          [4, "port-main"],
          [9, [[1, 1_786_752_000]]],
          [10, "GBP"],
          [11, 100_000],
          [12, 1_000_000_000],
          [14, "sec-gbp"],
        ],
      ],
      // Aug 20 purchase 5 sh sec-usd for £750 with GBP->USD gross unit ($1,000 -> rate 0.75),
      // plus ignored GBX unit, ignored non-positive unit, and inverse EUR->GBP fee unit.
      [
        5,
        [
          [1, "tx-buy-usd"],
          [2, 0],
          [3, "cash-gbp"],
          [4, "port-main"],
          [9, [[1, 1_787_184_000]]],
          [10, "GBP"],
          [11, 75_000],
          [12, 500_000_000],
          [14, "sec-usd"],
          [
            15,
            [
              [1, 0],
              [2, 75_000],
              [4, 100_000],
              [5, "USD"],
            ],
          ],
          [
            15,
            [
              [1, 2],
              [2, 100],
              [3, "GBP"],
              [4, 10_000],
              [5, "GBX"],
            ],
          ],
          [
            15,
            [
              [1, 2],
              [2, 0],
              [3, "GBP"],
              [4, 100],
              [5, "USD"],
            ],
          ],
          [
            15,
            [
              [1, 2],
              [2, 1000],
              [3, "EUR"],
              [4, 850],
              [5, "GBP"],
            ],
          ],
        ],
      ],
      // Sep 01 cross-currency cash transfer £100 -> $130 into cash-usd (2026-09-01 = 1788220800).
      [
        5,
        [
          [1, "tx-xfer"],
          [2, 5],
          [3, "cash-gbp"],
          [5, "cash-usd"],
          [9, [[1, 1_788_220_800]]],
          [10, "GBP"],
          [11, 10_000],
          [
            15,
            [
              [1, 0],
              [2, 10_000],
              [3, "GBP"],
              [4, 13_000],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Sep 01 inbound delivery of blank-named security-1 (triggers unpriced fallback name "security-1").
      [
        5,
        [
          [1, "tx-blank"],
          [2, 2],
          [4, "port-main"],
          [9, [[1, 1_788_220_800]]],
          [11, 0],
          [12, 100_000_000],
          [14, "security-1"],
        ],
      ],
      // Undated transaction & unknown enum type (99) skipped cleanly.
      [
        5,
        [
          [1, "tx-undated"],
          [2, 8],
          [3, "cash-gbp"],
          [10, "GBP"],
          [11, 500],
        ],
      ],
      [
        5,
        [
          [1, "tx-future-enum"],
          [2, 99],
          [9, [[1, 1_788_220_800]]],
          [11, 500],
        ],
      ],
    ]);

    const view = readPortfolioView(file, "view.portfolio", "2026-09-01");

    expect(view.snapshot).toStrictEqual(
      readPortfolioSnapshot(file, "view.portfolio"),
    );
    expect(view.irr).toStrictEqual(readPortfolioIrr(file, "2026-09-01"));
    expect(view.basis.foreignCurrencies).toStrictEqual(["USD"]);
    expect(view.basis.unpricedSecurities).toStrictEqual(["security-1"]);
    // Aug 31: 10 sh sec-gbp @ £100 (£1000) + cash-gbp (£2005 - £1000 - £750 = £255) = £1255;
    // USD = 5 sh sec-usd @ $200 = $1000.
    // Sep 01 (same-date latest overrides 102 -> 105!): 10 sh sec-gbp @ £105 (£1050) + cash-gbp (£155) = £1205;
    // USD = 5 sh sec-usd @ $200 ($1000) + cash-usd ($130) = $1130.
    expect(view.basis.points).toStrictEqual([
      {
        date: "2026-08-31",
        epochDay: 20_696,
        foreignValueByCurrency: Object.fromEntries([["USD", 1000]]),
        gbpTransferals: 2000,
        gbpValue: 1255,
        isPartialMonth: false,
        month: { month: 7, year: 2026 },
      },
      {
        date: "2026-09-01",
        epochDay: 20_697,
        foreignValueByCurrency: Object.fromEntries([["USD", 1130]]),
        gbpTransferals: 2000,
        gbpValue: 1205,
        isPartialMonth: true,
        month: { month: 8, year: 2026 },
      },
    ]);
    expect(view.basis.txFxByCurrency).toStrictEqual(
      Object.fromEntries([
        [
          "USD",
          [
            [20_685, 0.75],
            [20_697, 10_000 / 13_000],
          ],
        ],
      ]),
    );
  });

  it("includes retired accounts and securities in performance basis while excluding them from snapshot totals, and handles older/newer latest quotes and undated-only securities", () => {
    // 2026-07-31 = 20665; 2026-08-31 = 20696; 2026-09-10 = 20706.
    const file = portfolioFile([
      [1, 66],
      // Retired security with older latest (20665 = £11) and newer historical price (20696 = £12):
      // snapshot keeps £12 (newer historical), while basis uses £11 on 20665 and £12 on 20696.
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Retired Fund"],
          [4, "GBP"],
          [20, 1],
          [
            13,
            [
              [1, 20_665],
              [2, 1_000_000_000],
            ],
          ],
          [
            13,
            [
              [1, 20_696],
              [2, 1_200_000_000],
            ],
          ],
          [
            16,
            [
              [1, 20_665],
              [2, 1_100_000_000],
            ],
          ],
        ],
      ],
      // Active security whose latest quote (20706 = £25) is strictly newer than prices (20696 = £20), extending asOf to 2026-09-10.
      [
        2,
        [
          [1, "sec-active"],
          [3, "Active Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_696],
              [2, 2_000_000_000],
            ],
          ],
          [
            16,
            [
              [1, 20_706],
              [2, 2_500_000_000],
            ],
          ],
        ],
      ],
      // Security carrying only an undated quote: priced in snapshot, unpriced in historical basis.
      [
        2,
        [
          [1, "sec-undated"],
          [3, "Undated Only Fund"],
          [4, "GBP"],
          [13, [[2, 500_000_000]]],
        ],
      ],
      // Retired cash account (£300 remaining) and active cash account (£100 remaining).
      [
        3,
        [
          [1, "cash-retired"],
          [2, "Old Cash"],
          [3, "GBP"],
          [5, 1],
        ],
      ],
      [
        3,
        [
          [1, "cash-active"],
          [2, "Current Cash"],
          [3, "GBP"],
        ],
      ],
      // Retired securities account and active securities account.
      [
        4,
        [
          [1, "port-retired"],
          [2, "Old ISA"],
          [4, 1],
          [5, "cash-retired"],
        ],
      ],
      [
        4,
        [
          [1, "port-active"],
          [2, "Current ISA"],
          [5, "cash-active"],
        ],
      ],
      // Jul 15 (2026-07-15 = 1784073600): deposit £400 into retired cash, buy 10 sh sec-retired for £100 into retired portfolio.
      [
        5,
        [
          [1, "tx-ret-dep"],
          [2, 6],
          [3, "cash-retired"],
          [9, [[1, 1_784_073_600]]],
          [10, "GBP"],
          [11, 40_000],
        ],
      ],
      [
        5,
        [
          [1, "tx-ret-buy"],
          [2, 0],
          [3, "cash-retired"],
          [4, "port-retired"],
          [9, [[1, 1_784_073_600]]],
          [10, "GBP"],
          [11, 10_000],
          [12, 1_000_000_000],
          [14, "sec-retired"],
        ],
      ],
      // Aug 15 (2026-08-15 = 1786752000): deposit £300 into active cash, buy 10 sh sec-active (£200), deliver 1 sh sec-undated.
      [
        5,
        [
          [1, "tx-act-dep"],
          [2, 6],
          [3, "cash-active"],
          [9, [[1, 1_786_752_000]]],
          [10, "GBP"],
          [11, 30_000],
        ],
      ],
      [
        5,
        [
          [1, "tx-act-buy"],
          [2, 0],
          [3, "cash-active"],
          [4, "port-active"],
          [9, [[1, 1_786_752_000]]],
          [10, "GBP"],
          [11, 20_000],
          [12, 1_000_000_000],
          [14, "sec-active"],
        ],
      ],
      [
        5,
        [
          [1, "tx-undated-in"],
          [2, 2],
          [4, "port-active"],
          [9, [[1, 1_786_752_000]]],
          [10, "GBP"],
          [11, 0],
          [12, 100_000_000],
          [14, "sec-undated"],
        ],
      ],
      [12, "GBP"],
    ]);

    const view = readPortfolioView(file, "retired.portfolio", "2026-09-10");

    expect(view.irr).toStrictEqual(readPortfolioIrr(file, "2026-09-10"));

    // Snapshot totals exclude retired accounts (active cash £100, active holdings = 10*£25 + 1*£5 = £255).
    expect(view.snapshot.totalCash).toBe(100);
    expect(view.snapshot.totalInvested).toBe(255);
    expect(
      view.snapshot.holdings.find((h) => h.id === "sec-retired")?.latestPrice,
    ).toBe(12);
    expect(view.basis.unpricedSecurities).toStrictEqual(["Undated Only Fund"]);
    // Basis includes retired cash (£300) and retired holdings (10 sh sec-retired: £110 on Jul 31 via older latest, £120 on Aug 31 / Sep 10).
    expect(view.basis.points).toStrictEqual([
      {
        date: "2026-07-31",
        epochDay: 20_665,
        foreignValueByCurrency: {},
        gbpTransferals: 400,
        gbpValue: 410,
        isPartialMonth: false,
        month: { month: 6, year: 2026 },
      },
      {
        date: "2026-08-31",
        epochDay: 20_696,
        foreignValueByCurrency: {},
        gbpTransferals: 700,
        gbpValue: 720,
        isPartialMonth: false,
        month: { month: 7, year: 2026 },
      },
      {
        date: "2026-09-10",
        epochDay: 20_706,
        foreignValueByCurrency: {},
        gbpTransferals: 700,
        gbpValue: 770,
        isPartialMonth: true,
        month: { month: 8, year: 2026 },
      },
    ]);
  });

  it("reads default base currency when client omits field 12", () => {
    const bare = portfolioFile([[1, 66]]);
    const view = readPortfolioView(bare, "bare.portfolio", "2026-09-25");
    expect(view.snapshot.baseCurrency).toBe("GBP");
    expect(view.basis.points).toStrictEqual([]);
    expect(view.irr).toStrictEqual({
      kind: "unavailable",
      reason: "no-transactions",
    });
  });
});

describe("readPortfolioIrr", () => {
  it("computes overall client IRR from binary .portfolio bytes including retired accounts/portfolios, quote sorting, zero-close filtering, FX securities, and unit fxRateToBase", () => {
    // 2025-01-01 = epoch day 20_089; 2025-06-01 = 20_240; 2026-01-01 = epoch day 20_454.
    const file = portfolioFile([
      [1, 66],
      // Active GBP security with unsorted historical quotes, a valid epoch-day 0 (1970-01-01) quote,
      // a zero-close stub with bad date wire type (must be ignored before reading date), an out-of-range date,
      // and a zero-close latest stub (must not shadow the positive historical quote!).
      [
        2,
        [
          [1, "sec-core"],
          [3, "Core Fund"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_240],
              [2, 11_000_000_000],
            ],
          ],
          [
            13,
            [
              [1, 20_089],
              [2, 10_000_000_000],
            ],
          ],
          // Proto3 omits field 1 for epochDay 0 (1970-01-01); positive close keeps it sorted before 2025-01-01.
          [13, [[2, 5_000_000_000]]],
          // Zero-close quote with non-varint field 1 is ignored cleanly (matching quoteOf).
          [
            13,
            [
              [1, "bad-date"],
              [2, 0],
            ],
          ],
          [
            13,
            [
              [1, 9_999_999],
              [2, 9_999_999_999],
            ],
          ],
          [
            16,
            [
              [1, 20_454],
              [2, 0],
            ],
          ],
        ],
      ],
      // Retired security with a newer latest quote held in a retired securities account.
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Retired Fund"],
          [4, "GBP"],
          [
            16,
            [
              [1, 20_454],
              [2, 12_000_000_000],
            ],
          ],
          [20, 1],
        ],
      ],
      // Security-based FX pair (USD -> GBP at 0.80) using field 5 targetCurrencyCode.
      [
        2,
        [
          [1, "fx-usd-gbp"],
          [3, "USD/GBP"],
          [4, "USD"],
          [5, "GBP"],
          [
            13,
            [
              [1, 20_089],
              [2, 80_000_000],
            ],
          ],
        ],
      ],
      // Unquoted CHF security valued via transaction unit fxRateToBase (no FX security for CHF).
      [
        2,
        [
          [1, "sec-chf"],
          [3, "Swiss Fund"],
          [4, "CHF"],
        ],
      ],
      // Nameless / id-less uncurrencied security covering synthetic fallbacks.
      [2, [[3, "Synthetic Sec"]]],
      // Active cash account + retired USD cash account + id-less cash account.
      [
        3,
        [
          [1, "cash-isa"],
          [2, "ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-retired"],
          [2, "Closed Cash"],
          [3, "USD"],
          [5, 1],
        ],
      ],
      [3, [[2, "Synthetic Cash"]]],
      // Active securities account + retired securities account + id-less portfolio.
      [
        4,
        [
          [1, "port-isa"],
          [2, "ISA"],
          [5, "cash-isa"],
        ],
      ],
      [
        4,
        [
          [1, "port-retired"],
          [2, "Closed GIA"],
          [4, 1],
        ],
      ],
      [4, [[2, "Synthetic Port"]]],
      // Deposit £1,000 into cash-isa on 2025-01-01 + internal cash transfer + internal security transfer.
      [
        5,
        [
          [1, "tx-dep"],
          [2, 6],
          [3, "cash-isa"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [11, 100_000],
        ],
      ],
      [
        5,
        [
          [1, "tx-cash-xfer"],
          [2, 5],
          [3, "cash-isa"],
          [5, "cash-isa"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [10, "GBP"],
          [11, 100],
        ],
      ],
      [
        5,
        [
          [1, "tx-sec-xfer"],
          [2, 4],
          [4, "port-isa"],
          [6, "port-retired"],
          [9, [[1, Date.parse("2025-06-01T00:00:00Z") / 1000]]],
          [10, "GBP"],
          [11, 0],
          [12, 100_000_000],
          [14, "sec-core"],
        ],
      ],
      // Purchase 10 shares of sec-core for £1,000 (fees + taxes + two gross units to prove first-gross capture).
      [
        5,
        [
          [1, "tx-buy"],
          [2, 0],
          [3, "cash-isa"],
          [4, "port-isa"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [10, "GBP"],
          [11, 100_000],
          [12, 1_000_000_000],
          [14, "sec-core"],
          [
            15,
            [
              [1, 2],
              [2, 1000],
              [3, "GBP"],
            ],
          ],
          [
            15,
            [
              [1, 1],
              [2, 500],
              [3, "GBP"],
            ],
          ],
          [
            15,
            [
              [2, 98_500],
              [4, 123_125],
              [5, "USD"],
            ],
          ],
          [
            15,
            [
              [2, 98_500],
              [3, "GBP"],
              [4, 123_125],
              [5, "USD"],
            ],
          ],
        ],
      ],
      // Inbound delivery of 1 share of retired security into retired portfolio (£100 -> £120 via latest quote).
      [
        5,
        [
          [1, "tx-ret-del"],
          [2, 2],
          [4, "port-retired"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [10, "GBP"],
          [11, 10_000],
          [12, 100_000_000],
          [14, "sec-retired"],
        ],
      ],
      // Inbound delivery of 10 shares of unquoted sec-chf (£100, gross CHF 100, exact fxRateToBase = 0.90 = 90/100).
      // Value at end = CHF 100 * 0.90 = £90 (distinct from 100 / 100 = 1.00 -> £100 if fxRateToBase were ignored!).
      [
        5,
        [
          [1, "tx-chf-del"],
          [2, 2],
          [4, "port-isa"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [10, "GBP"],
          [11, 10_000],
          [12, 1_000_000_000],
          [14, "sec-chf"],
          [
            15,
            [
              [2, 10_000],
              [3, "GBP"],
              [4, 10_000],
              [5, "CHF"],
              // PDecimalValue: scale = 2, value = 90 (0x5a) -> 0.90.
              [
                6,
                [
                  [1, 2],
                  [2, 2],
                  [3, new Uint8Array([0x5a])],
                ],
              ],
            ],
          ],
        ],
      ],
      // Retired USD account deposit $125 (= £100 at 0.80) on 2025-01-01, stays in USD cash (still £100 on 2026-01-01).
      [
        5,
        [
          [1, "tx-ret-dep"],
          [2, 6],
          [3, "cash-retired"],
          [9, [[1, Date.parse("2025-01-01T00:00:00Z") / 1000]]],
          [10, "USD"],
          [11, 12_500],
        ],
      ],
      // Unknown enum type is silently skipped.
      [
        5,
        [
          [1, "tx-future-enum"],
          [2, 99],
        ],
      ],
    ]);

    // Total inflow on 2025-01-01: £1,000 + £100 (retired sec) + £100 (CHF) + £100 (retired USD) = £1,300.
    // End value on 2026-01-01:
    //   sec-core: 10 * £110 (sorted historic 2025-06-01; zero-close latest ignored!) = £1,100
    //   sec-retired: 1 * £120 (latest) = £120
    //   sec-chf: CHF 100 * 0.90 (exact fxRateToBase) = £90
    //   cash-retired: $125 * 0.80 = £100
    // Total = £1,410 -> exact 365-day return = 1410 / 1300 - 1.
    const result = readPortfolioIrr(file, "2026-01-01");
    expect(result).toMatchObject({
      currency: "GBP",
      kind: "ready",
      since: "2025-01-01",
    });
    expect(result.kind === "ready" ? result.rate : Number.NaN).toBeCloseTo(
      1410 / 1300 - 1,
      6,
    );

    // Sample portfolio file evaluates cleanly too (0% return when bought at quote price with cash unchanged).
    const sampleIrr = readPortfolioIrr(samplePortfolioFile(), "2026-09-25");
    expect(sampleIrr).toMatchObject({
      currency: "GBP",
      kind: "ready",
      since: "2026-09-10",
    });
    expect(
      sampleIrr.kind === "ready" ? sampleIrr.rate : Number.NaN,
    ).toBeCloseTo(0, 5);
  });

  it("refuses transactions with out-of-range dates, rejects malformed targetCurrency wire types, and handles empty portfolios", () => {
    const empty = portfolioFile([[12, "GBP"]]);
    expect(readPortfolioIrr(empty, "2026-09-25")).toStrictEqual({
      kind: "unavailable",
      reason: "no-transactions",
    });

    const badDate = portfolioFile([
      [
        5,
        [
          [1, "tx-bad"],
          [2, 6],
          [9, [[1, 300_000_000_000]]],
          [11, 1000],
        ],
      ],
    ]);
    expect(() => readPortfolioIrr(badDate, "2026-09-25")).toThrow(
      new Refusal("A transaction carries an unreadable date"),
    );

    // Non-string wire type on PSecurity.targetCurrency (field 5) is refused cleanly.
    const badTargetCurrency = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-1"],
          [3, "Malformed FX"],
          [4, "GBP"],
          [5, 123],
        ],
      ],
      [12, "GBP"],
    ]);
    expect(() => readPortfolioIrr(badTargetCurrency, "2026-09-25")).toThrow(
      Refusal,
    );
  });
});
