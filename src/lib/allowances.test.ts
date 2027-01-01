// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Account } from "@/data/accounts";
import type { ExpenseLine } from "@/data/expenses";
import type { IncomeLine } from "@/data/income";
import type { Plan } from "@/data/plan";
import type { PortfolioCashInflow, PortfolioFeed } from "@/data/portfolio";
import type { Schedule } from "@/engine/cash-flow";

import { accounts, sipp } from "@/data/accounts.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { sam, working } from "@/data/owners.fixture";
import { saved } from "@/lib/answer";

import type {
  AccountAllowance,
  PortfolioAllowanceInputs,
  TaxYearAllowances,
  WrapperAllowance,
} from "./allowances";

import {
  portfolioAllowanceInputs,
  taxYearAllowances,
  taxYearWindowOf,
} from "./allowances";

type FeedCash = PortfolioFeed["accounts"]["cash"][number];
type FeedSecurities = PortfolioFeed["accounts"]["securities"][number];

const [basePension, baseIsa, baseCash, baseHome, baseMortgage] = accounts;
const [baseSalary] = incomeLines;
const [baseHousehold, , baseMortgagePayment] = expenseLines;

const flatSalary: IncomeLine = {
  amount: baseSalary.amount,
  bonus: 0,
  cadence: baseSalary.cadence,
  endsAfter: baseSalary.endsAfter,
  endsAt: baseSalary.endsAt,
  feeds: baseSalary.feeds,
  firstYear: 2026,
  growth: "nominal",
  id: baseSalary.id,
  kind: baseSalary.kind,
  lastMonth: baseSalary.lastMonth,
  lastYear: baseSalary.lastYear,
  match: baseSalary.match,
  name: baseSalary.name,
  owner: baseSalary.owner,
  rsu: 0,
  sacrifice: baseSalary.sacrifice,
  startsAt: baseSalary.startsAt,
};

const flatHousehold: ExpenseLine = {
  ...baseHousehold,
  firstYear: 2026,
  growth: "nominal",
};

const basePlan: Plan = {
  born: 1992,
  from: 2027,
  inflation: 0,
  month: 0, // January 2027 (December 2026 closed)
  owners: [working, sam],
  rate: 0.05,
  retires: 92,
  years: 57,
};

function cashOf(
  id: string,
  name: string,
  {
    inflows = [],
    ...overrides
  }: Partial<FeedCash> & {
    readonly inflows?: readonly PortfolioCashInflow[];
  } = {},
): FeedCash {
  return {
    balance: 0,
    balanceGbp: 0,
    currency: "GBP",
    id,
    inflows,
    isRetired: false,
    lastTransactionDate: inflows.at(-1)?.on ?? null,
    name,
    referencedBy: [],
    ...overrides,
  };
}

function ownedOf({
  cash = [],
  latestQuoteDate = "2027-01-01",
  latestTransactionDate = "2027-01-01",
  savedOn = "2027-01-01",
  securities = [],
}: {
  readonly cash?: readonly FeedCash[];
  readonly latestQuoteDate?: null | string;
  readonly latestTransactionDate?: null | string;
  readonly savedOn?: string;
  readonly securities?: readonly FeedSecurities[];
} = {}): { readonly feed: PortfolioFeed; readonly savedOn: string } {
  return {
    feed: {
      accounts: { cash, securities },
      handoff: { securitiesAccounts: [], securitiesByCategory: {} },
      latestQuoteDate,
      latestTransactionDate,
      targets: saved({ categories: [], portfolios: [] }),
    },
    savedOn,
  };
}

function refOf(
  cash: FeedCash,
  overrides: Partial<NonNullable<FeedSecurities["referenceCash"]>> = {},
): NonNullable<FeedSecurities["referenceCash"]> {
  return {
    balance: cash.balance,
    balanceGbp: cash.balanceGbp,
    currency: cash.currency,
    id: cash.id,
    isRetired: cash.isRetired,
    isShared: false,
    lastTransactionDate: cash.lastTransactionDate,
    name: cash.name,
    ...overrides,
  };
}

function secOf(
  id: string,
  name: string,
  { referenceCash = null, ...overrides }: Partial<FeedSecurities> = {},
): FeedSecurities {
  return {
    foreignCurrencies: [],
    hasUncurrenciedHoldings: false,
    holdingsCount: 1,
    id,
    isRetired: false,
    lastTransactionDate: "2026-12-20",
    marketValueGbp: 25_000,
    name,
    noFxCurrencies: [],
    oldestQuoteDate: "2026-12-25",
    referenceCash,
    unpricedCount: 0,
    ...overrides,
  };
}

function wrapperByKind(
  summary: TaxYearAllowances,
  kind: WrapperAllowance["kind"],
): undefined | WrapperAllowance {
  return summary.wrappers.find((wrapper) => wrapper.kind === kind);
}

describe("taxYearWindowOf", () => {
  it("resolves exact 6 April to 5 April boundaries and days left", () => {
    expect(taxYearWindowOf("2026-04-06")).toStrictEqual({
      daysLeft: 364,
      ends: "2027-04-05",
      label: "2026/27",
      starts: "2026-04-06",
      year: 2026,
    });

    expect(taxYearWindowOf("2027-01-01")).toStrictEqual({
      daysLeft: 94,
      ends: "2027-04-05",
      label: "2026/27",
      starts: "2026-04-06",
      year: 2026,
    });

    expect(taxYearWindowOf("2027-04-05")).toStrictEqual({
      daysLeft: 0,
      ends: "2027-04-05",
      label: "2026/27",
      starts: "2026-04-06",
      year: 2026,
    });

    expect(taxYearWindowOf("2027-04-06")).toStrictEqual({
      daysLeft: 365,
      ends: "2028-04-05",
      label: "2027/28",
      starts: "2027-04-06",
      year: 2027,
    });
  });
});

describe("portfolioAllowanceInputs", () => {
  it("returns empty non-stale inputs when no portfolio file is uploaded", () => {
    expect(
      portfolioAllowanceInputs([baseIsa], null, "2027-01-01"),
    ).toStrictEqual({ byAccountId: {}, freshness: null, isStale: false });
  });

  it("extracts tax-year gross deposits and external transfers while excluding same-owner same-wrapper transfers and flagging retired sources", () => {
    const isa1Cash = cashOf("c-isa-1", "ISA 1 Cash", {
      inflows: [
        // Before 6 April -> excluded.
        { amountGbp: 5000, currency: "GBP", on: "2026-04-05" },
        // On 6 April -> included (before nowMonth).
        { amountGbp: 4000, currency: "GBP", on: "2026-04-06" },
        // External transfer from GIA/bank -> included (before nowMonth).
        {
          amountGbp: 2000,
          currency: "GBP",
          fromAccountId: "c-gia",
          on: "2026-09-10",
        },
        // Same-owner ISA -> ISA transfer -> excluded.
        {
          amountGbp: 3000,
          currency: "GBP",
          fromAccountId: "c-isa-2",
          on: "2026-10-01",
        },
        // Cross-owner ISA transfer (Sam's ISA -> Owner 1's ISA) -> included!
        {
          amountGbp: 1500,
          currency: "GBP",
          fromAccountId: "c-sam-isa",
          on: "2026-11-01",
        },
        // Same-owner cross-wrapper transfer (Owner 1's Pension -> Owner 1's ISA) -> included!
        {
          amountGbp: 400,
          currency: "GBP",
          fromAccountId: "c-sipp-1",
          on: "2026-11-15",
        },
        // Transfer from a retired cash account (named) -> included with warning.
        {
          amountGbp: 500,
          currency: "GBP",
          fromAccountId: "c-retired-named",
          on: "2026-12-01",
        },
        // Transfer from a blank-named retired cash account -> included with generic label.
        {
          amountGbp: 250,
          currency: "GBP",
          fromAccountId: "c-retired-blank",
          on: "2026-12-02",
        },
        // Current-month deposit -> counted in actualInNowMonth.
        { amountGbp: 1000, currency: "GBP", on: "2027-01-01" },
        // Future-dated deposit past today -> excluded.
        { amountGbp: 9000, currency: "GBP", on: "2027-02-01" },
      ],
      referencedBy: ["ISA One"],
    });
    const isa2Cash = cashOf("c-isa-2", "Cash ISA", {
      inflows: [
        // Out-of-tax-year missing-FX and retired-source entries must not pollute 2026/27.
        { amountGbp: null, currency: "CHF", on: "2026-04-05" },
        {
          amountGbp: 900,
          currency: "GBP",
          fromAccountId: "c-retired-named",
          on: "2026-04-05",
        },
        { amountGbp: 2500, currency: "GBP", on: "2026-06-01" },
      ],
    });
    const sipp1Cash = cashOf("c-sipp-1", "Owner 1 SIPP Cash");
    const samIsaCash = cashOf("c-sam-isa", "Sam Cash ISA", {
      inflows: [{ amountGbp: 6000, currency: "GBP", on: "2026-05-01" }],
    });
    const retiredNamed = cashOf("c-retired-named", "Old ISA Cash", {
      isRetired: true,
    });
    const retiredBlank = cashOf("c-retired-blank", "   ", { isRetired: true });
    const giaCash = cashOf("c-gia", "GIA Cash");

    const isa1: Account = {
      ...baseIsa,
      id: 10,
      name: "S&S ISA",
      owner: working.id,
      portfolio: "ISA One",
    };
    const isa2: Account = {
      ...baseIsa,
      id: 11,
      name: "Cash ISA",
      owner: working.id,
      portfolio: "Cash ISA",
    };
    const owner1Sipp: Account = {
      ...basePension,
      id: 13,
      name: "Owner 1 SIPP",
      owner: working.id,
      portfolio: "Owner 1 SIPP Cash",
    };
    const samIsa: Account = {
      ...baseIsa,
      id: 12,
      name: "Sam ISA",
      owner: sam.id,
      portfolio: "Sam Cash ISA",
    };

    const inputs = portfolioAllowanceInputs(
      [isa1, isa2, owner1Sipp, samIsa, baseHome],
      ownedOf({
        cash: [
          isa1Cash,
          isa2Cash,
          sipp1Cash,
          samIsaCash,
          retiredNamed,
          retiredBlank,
          giaCash,
        ],
        latestQuoteDate: "2026-12-24",
        latestTransactionDate: "2027-01-01",
        savedOn: "2027-01-01",
        securities: [
          secOf("p-isa-1", "ISA One", { referenceCash: refOf(isa1Cash) }),
        ],
      }),
      "2027-01-01",
    );

    expect(inputs.isStale).toBe(false);
    expect(inputs.freshness).toStrictEqual({
      latestQuoteDate: "2026-12-24",
      latestTransactionDate: "2027-01-01",
      savedOn: "2027-01-01",
    });

    expect(inputs.byAccountId[isa1.id]).toStrictEqual({
      actualBeforeNowMonth: 8650,
      actualInNowMonth: 1000,
      kind: "ready",
      warnings: [
        "Includes cash transfer from retired account Old ISA Cash and a retired account",
      ],
    });
    expect(inputs.byAccountId[isa2.id]).toStrictEqual({
      actualBeforeNowMonth: 2500,
      actualInNowMonth: 0,
      kind: "ready",
      warnings: [],
    });
    expect(inputs.byAccountId[samIsa.id]).toStrictEqual({
      actualBeforeNowMonth: 6000,
      actualInNowMonth: 0,
      kind: "ready",
      warnings: [],
    });

    // One day before the 24 Dec 2026 cut flips isStale to true.
    const oneDayBehind = portfolioAllowanceInputs(
      [isa2],
      ownedOf({
        cash: [isa2Cash],
        latestQuoteDate: "2026-12-23",
        latestTransactionDate: "2026-12-23",
        savedOn: "2026-12-23",
      }),
      "2027-01-01",
    );
    expect(oneDayBehind.isStale).toBe(true);
  });

  it("caps inflows at 5 April when evaluating on 5 April and flags staleness when quotes are behind last month-end cut", () => {
    const isaCash = cashOf("c-isa", "Cash ISA", {
      inflows: [
        { amountGbp: 3000, currency: "GBP", on: "2027-04-05" },
        { amountGbp: 9000, currency: "GBP", on: "2027-04-06" },
      ],
    });
    const isa: Account = { ...baseIsa, id: 20, portfolio: "Cash ISA" };
    const inputs = portfolioAllowanceInputs(
      [isa],
      ownedOf({
        cash: [isaCash],
        latestQuoteDate: "2027-02-01",
        latestTransactionDate: "2027-02-01",
        savedOn: "2027-02-01",
      }),
      "2027-04-05",
    );

    expect(inputs.isStale).toBe(true);
    expect(inputs.byAccountId[isa.id]).toStrictEqual({
      actualBeforeNowMonth: 0,
      actualInNowMonth: 3000,
      kind: "ready",
      warnings: [],
    });
  });

  it("falls back with explicit warnings for duplicate links, broken links, zero-balance shared/retired/missing-ref cash, and missing FX", () => {
    const sharedCash = cashOf("c-shared", "Shared Cash", {
      balance: 0,
      balanceGbp: 0,
      referencedBy: ["Sec Shared", "Sec Other"],
    });
    const retiredRefCash = cashOf("c-ret-ref", "Retired Ref", {
      balance: 0,
      balanceGbp: 0,
      isRetired: true,
    });
    const pairedCash = cashOf("c-paired", "Paired Cash", {
      referencedBy: ["Sec Paired"],
    });
    const retiredSoloCash = cashOf("c-ret-solo", "Retired Solo", {
      isRetired: true,
    });
    const noFxCash = cashOf("c-nofx", "Foreign ISA", {
      balance: 0,
      balanceGbp: 0,
      currency: "CHF",
      inflows: [{ amountGbp: null, currency: "CHF", on: "2026-06-01" }],
    });

    const accs: readonly Account[] = [
      { ...baseIsa, id: 1, name: "Dup A", portfolio: "Shared Link" },
      { ...baseCash, id: 2, name: "Dup B", portfolio: " Shared Link " },
      { ...baseIsa, id: 3, name: "Missing", portfolio: "No Such Portfolio" },
      { ...baseIsa, id: 4, name: "Multiple", portfolio: "Ambiguous" },
      { ...baseIsa, id: 5, name: "Paired", portfolio: "Paired Cash" },
      { ...baseIsa, id: 6, name: "Retired", portfolio: "Retired Solo" },
      { ...baseIsa, id: 7, name: "No Ref", portfolio: "Sec No Ref" },
      { ...baseIsa, id: 8, name: "Ref Retired", portfolio: "Sec Ref Retired" },
      { ...baseIsa, id: 9, name: "Ref Shared", portfolio: "Sec Shared" },
      { ...baseIsa, id: 10, name: "Ref Missing", portfolio: "Sec Ref Ghost" },
      { ...baseIsa, id: 11, name: "Missing FX", portfolio: "Foreign ISA" },
    ];

    const inputs = portfolioAllowanceInputs(
      accs,
      ownedOf({
        cash: [
          sharedCash,
          retiredRefCash,
          pairedCash,
          retiredSoloCash,
          noFxCash,
        ],
        securities: [
          secOf("p-amb-1", "Ambiguous"),
          secOf("p-amb-2", "Ambiguous"),
          secOf("p-paired", "Sec Paired", { referenceCash: refOf(pairedCash) }),
          secOf("p-no-ref", "Sec No Ref"),
          secOf("p-ref-ret", "Sec Ref Retired", {
            referenceCash: refOf(retiredRefCash, { isRetired: true }),
          }),
          secOf("p-shared", "Sec Shared", {
            referenceCash: refOf(sharedCash, { isShared: true }),
          }),
          secOf("p-ghost", "Sec Ref Ghost", {
            referenceCash: {
              balance: 0,
              balanceGbp: 0,
              currency: "GBP",
              id: "c-dangling",
              isRetired: false,
              isShared: false,
              lastTransactionDate: null,
              name: "Ghost",
            },
          }),
        ],
      }),
      "2027-01-01",
    );

    expect(inputs.byAccountId[1]).toStrictEqual({
      kind: "fallback",
      warning: "Also linked to another account",
    });
    expect(inputs.byAccountId[3]).toStrictEqual({
      kind: "fallback",
      warning: "Not found in Portfolio",
    });
    expect(inputs.byAccountId[4]).toStrictEqual({
      kind: "fallback",
      warning: "Multiple Portfolio accounts share this name",
    });
    expect(inputs.byAccountId[5]).toStrictEqual({
      kind: "fallback",
      warning: "Paired as reference cash for Sec Paired",
    });
    expect(inputs.byAccountId[6]).toStrictEqual({
      kind: "fallback",
      warning: "Retired in Portfolio",
    });
    expect(inputs.byAccountId[7]).toStrictEqual({
      kind: "fallback",
      warning: "No reference cash account in Portfolio",
    });
    expect(inputs.byAccountId[8]).toStrictEqual({
      kind: "fallback",
      warning: "Reference cash account is retired in Portfolio",
    });
    expect(inputs.byAccountId[9]).toStrictEqual({
      kind: "fallback",
      warning: "Shared reference cash account in Portfolio",
    });
    expect(inputs.byAccountId[10]).toStrictEqual({
      kind: "fallback",
      warning: "Reference cash account not found in Portfolio",
    });
    expect(inputs.byAccountId[11]).toStrictEqual({
      kind: "fallback",
      warning: "No GBP rate for CHF",
    });
  });
});

describe("taxYearAllowances", () => {
  const emptyInputs: PortfolioAllowanceInputs = {
    byAccountId: {},
    freshness: null,
    isStale: false,
  };

  it("returns no wrappers when the household holds no ISAs or pensions", () => {
    const result = taxYearAllowances(
      [baseCash, baseHome, baseMortgage],
      { expenses: [], income: [flatSalary] },
      { inputs: emptyInputs, plan: basePlan, today: "2027-01-01" },
    );

    expect(result).toStrictEqual({
      freshness: null,
      hasPortfolio: false,
      isStale: false,
      taxYear: taxYearWindowOf("2027-01-01"),
      wrappers: [],
    });
  });

  it("deduplicates a partial March ISA deposit without double-subtracting actualInNowMonth", () => {
    const spareIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 2,
      portfolio: "ISA",
    };
    const bigPay: IncomeLine = {
      ...flatSalary,
      amount: 10_000,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };
    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [spareIsa.id]: {
          actualBeforeNowMonth: 18_000,
          actualInNowMonth: 1000,
          kind: "ready",
          warnings: [],
        },
      },
      freshness: {
        latestQuoteDate: "2027-03-05",
        latestTransactionDate: "2027-03-05",
        savedOn: "2027-03-05",
      },
      isStale: false,
    };

    const result = taxYearAllowances(
      [spareIsa],
      { expenses: [], income: [bigPay] },
      {
        inputs,
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-05",
      },
    );

    const wrapper = wrapperByKind(result, "tax-free");
    expect(wrapper).toBeDefined();
    expect(wrapper?.used).toBe(19_000);
    expect(wrapper?.planned).toBe(1000);
    expect(wrapper?.total).toBe(20_000);
    expect(wrapper?.remainingNow).toBe(1000);
    expect(wrapper?.remainingByEnd).toBe(0);
    expect(wrapper?.excessNow).toBe(0);
    expect(wrapper?.excessByEnd).toBe(0);
    expect(wrapper?.source).toBe("portfolio");
  });

  it("deduplicates March payroll already landed without triggering a phantom Annual Allowance charge on ISA spare money", () => {
    const linkedPension: Account = {
      balance: basePension.balance,
      growth: basePension.growth,
      id: 1,
      kind: basePension.kind,
      name: basePension.name,
      owner: working.id,
      portfolio: "SIPP",
    };
    const spareIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 2,
      portfolio: "ISA",
    };
    // £10,000/mo, 40% sacrifice = £4,000 + 15% NI (£600) + 4% match (£400) = £5,000/mo (£60,000/yr).
    const payroll: IncomeLine = {
      ...flatSalary,
      amount: 10_000,
      cadence: "month",
      feeds: linkedPension.id,
      match: 0.04,
      sacrifice: 0.4,
    };
    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [linkedPension.id]: {
          actualBeforeNowMonth: 55_000,
          actualInNowMonth: 5000,
          kind: "ready",
          warnings: [],
        },
        [spareIsa.id]: {
          actualBeforeNowMonth: 15_000,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
      },
      freshness: {
        latestQuoteDate: "2027-03-28",
        latestTransactionDate: "2027-03-28",
        savedOn: "2027-03-28",
      },
      isStale: false,
    };

    const result = taxYearAllowances(
      [linkedPension, spareIsa],
      { expenses: [], income: [payroll] },
      {
        inputs,
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-20",
      },
    );

    const isaSummary = wrapperByKind(result, "tax-free");
    const pensionSummary = wrapperByKind(result, "tax-deferred");

    expect(pensionSummary?.used).toBe(60_000);
    expect(pensionSummary?.planned).toBe(0);
    expect(pensionSummary?.excessByEnd).toBe(0);
    // Without a phantom AA charge in March, after-tax pay (~£4,412) flows into the ISA cleanly.
    expect(isaSummary?.planned).toBeGreaterThan(4000);
  });

  it("handles multi-account linked + unlinked ISA priority without starving the unlinked ISA in nowMonth", () => {
    const linkedIsa: Account = {
      ...baseIsa,
      contribution: { amount: 1000, cadence: "month", kind: "fixed" },
      id: 2,
      name: "Linked ISA",
      portfolio: "Linked ISA",
    };
    const unlinkedIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 3,
      name: "Cash ISA",
    };
    // Regular pay covers expenses + Linked ISA's £1,000 fixed sum through Feb
    // (leaving £0 elapsed for Cash ISA); a March bonus leaves > £2,000 spare in March.
    const pay: IncomeLine = {
      ...flatSalary,
      amount: 3000,
      bonus: 6000,
      bonusCadence: "year",
      bonusMonth: 2, // March
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };
    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [linkedIsa.id]: {
          actualBeforeNowMonth: 17_000,
          actualInNowMonth: 2000,
          kind: "ready",
          warnings: [],
        },
      },
      freshness: {
        latestQuoteDate: "2027-03-10",
        latestTransactionDate: "2027-03-10",
        savedOn: "2027-03-10",
      },
      isStale: false,
    };

    const result = taxYearAllowances(
      [linkedIsa, unlinkedIsa],
      { expenses: [{ ...flatHousehold, amount: 2500 }], income: [pay] },
      {
        inputs,
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-10",
      },
    );

    const [wrapper] = result.wrappers;
    expect(wrapper?.source).toBe("mixed");
    const byName = new Map<string, AccountAllowance>(
      (wrapper?.accounts ?? []).map((entry) => [entry.name, entry]),
    );
    expect(byName.get("Linked ISA")?.used).toBe(19_000);
    expect(byName.get("Linked ISA")?.planned).toBe(0);
    expect(byName.get("Cash ISA")?.planned).toBe(1000);
    expect(wrapper?.total).toBe(20_000);
  });

  it("normalizes pre-planStart elapsed loans across both prior and same calendar years, including plain PCP balloons and unclosed months", () => {
    const activeMortgage: Account = {
      ...baseMortgage,
      balance: -200_000,
      id: 50,
    };
    const paidOffLoan: Account = {
      ...baseMortgage,
      balance: 0,
      id: 51,
      name: "Cleared car loan",
    };
    const clearedPlainDebt: Account = {
      ...baseMortgage,
      balance: 0,
      contribution: { amount: 500, cadence: "month", kind: "fixed" },
      id: 52,
      name: "Cleared credit card",
    };
    const balloonSettledPcp: Account = {
      ...baseMortgage,
      balance: -10_000,
      balloon: 10_000,
      contribution: { amount: 400, cadence: "month", kind: "fixed" },
      id: 53,
      name: "PCP at balloon",
    };
    const activePlainDebt: Account = {
      ...baseMortgage,
      balance: -15_000,
      balloon: 5000,
      contribution: { amount: 300, cadence: "month", kind: "fixed" },
      id: 54,
      name: "Active PCP",
    };
    const activeNoBalloonDebt: Account = {
      ...baseMortgage,
      balance: -4000,
      contribution: { amount: 200, cadence: "month", kind: "fixed" },
      id: 55,
      name: "Personal loan",
    };
    const spareIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 2,
    };
    const pay: IncomeLine = {
      ...flatSalary,
      amount: 6000,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };
    const activeMortgageLine: ExpenseLine = {
      ...baseMortgagePayment,
      amount: 1500,
      firstYear: 2027, // rewritten by paidOver to plan.from
      id: 60,
      pays: activeMortgage.id,
    };
    const paidOffLoanLine: ExpenseLine = {
      ...baseMortgagePayment,
      amount: 1000,
      firstYear: 2026,
      id: 61,
      lastMonth: 8,
      lastYear: 2026,
      pays: paidOffLoan.id,
    };
    const schedule: Schedule = {
      expenses: [
        { ...flatHousehold, amount: 1000 },
        activeMortgageLine,
        paidOffLoanLine,
      ],
      income: [pay],
    };

    // Prior-year elapsed months (Jan 2027 planStart): active debts charge, cleared debts do not.
    const withAllJan = taxYearAllowances(
      [
        spareIsa,
        activeMortgage,
        paidOffLoan,
        clearedPlainDebt,
        balloonSettledPcp,
        activePlainDebt,
        activeNoBalloonDebt,
      ],
      schedule,
      { inputs: emptyInputs, plan: basePlan, today: "2027-01-01" },
    );
    const activeOnlyJan = taxYearAllowances(
      [spareIsa, activeMortgage, activePlainDebt, activeNoBalloonDebt],
      {
        expenses: [{ ...flatHousehold, amount: 1000 }, activeMortgageLine],
        income: [pay],
      },
      { inputs: emptyInputs, plan: basePlan, today: "2027-01-01" },
    );
    const withoutMortgageJan = taxYearAllowances(
      [spareIsa, activePlainDebt, activeNoBalloonDebt],
      { expenses: [{ ...flatHousehold, amount: 1000 }], income: [pay] },
      { inputs: emptyInputs, plan: basePlan, today: "2027-01-01" },
    );

    expect(withAllJan.wrappers[0]?.used).toBeGreaterThan(0);
    expect(withAllJan.wrappers[0]?.used).toBe(activeOnlyJan.wrappers[0]?.used);
    expect(withAllJan.wrappers[0]?.used).toBeLessThan(
      withoutMortgageJan.wrappers[0]?.used ?? 0,
    );

    // Same-year pre-planStart elapsed months (Oct 2026 planStart, Apr-Sep elapsed):
    // cleared £0 plain/expense-line debts and PCP at balloon must not revive in Apr-Sep.
    const sameYearPlan: Plan = { ...basePlan, from: 2026, month: 9 };
    const sameYearActiveLine: ExpenseLine = {
      ...activeMortgageLine,
      firstYear: 2026,
    };
    const sameYearWithCleared = taxYearAllowances(
      [
        spareIsa,
        activeMortgage,
        paidOffLoan,
        clearedPlainDebt,
        balloonSettledPcp,
      ],
      {
        expenses: [
          { ...flatHousehold, amount: 1000 },
          sameYearActiveLine,
          paidOffLoanLine,
        ],
        income: [pay],
      },
      { inputs: emptyInputs, plan: sameYearPlan, today: "2026-10-15" },
    );
    const sameYearActiveOnly = taxYearAllowances(
      [spareIsa, activeMortgage],
      {
        expenses: [{ ...flatHousehold, amount: 1000 }, sameYearActiveLine],
        income: [pay],
      },
      { inputs: emptyInputs, plan: sameYearPlan, today: "2026-10-15" },
    );

    expect(sameYearWithCleared.wrappers[0]?.used).toBeGreaterThan(0);
    expect(sameYearWithCleared.wrappers[0]?.used).toBe(
      sameYearActiveOnly.wrappers[0]?.used,
    );

    // Unclosed prior months (planStart Aug 2026, today Oct 2026): elapsed spans both
    // pre-planStart (Apr-Jul) and on-or-after-planStart (Aug-Sep) cleanly.
    const unclosedResult = taxYearAllowances(
      [spareIsa, activeMortgage, clearedPlainDebt],
      {
        expenses: [{ ...flatHousehold, amount: 1000 }, sameYearActiveLine],
        income: [pay],
      },
      {
        inputs: emptyInputs,
        plan: { ...basePlan, from: 2026, month: 7 },
        today: "2026-10-15",
      },
    );
    expect(unclosedResult.wrappers[0]?.used).toBe(
      sameYearActiveOnly.wrappers[0]?.used,
    );
  });

  it("enforces cashFlow 3-tier priority (kept-paid fixed, other fixed, spare) when nowMonth headroom binds", () => {
    const keptSpare: Account = {
      ...basePension,
      contribution: { cap: null, kind: "spare" },
      id: 10,
      name: "Kept Spare SIPP",
      portfolio: "Kept Spare",
    };
    const droppableFixed: Account = {
      ...basePension,
      contribution: { amount: 800, cadence: "month", kind: "fixed" },
      id: 11,
      isDroppable: true,
      name: "Droppable Fixed SIPP",
      portfolio: "Droppable Fixed",
    };
    const keptFixed: Account = {
      ...basePension,
      contribution: { amount: 600, cadence: "month", kind: "fixed" },
      id: 12,
      name: "Kept Fixed SIPP",
      portfolio: "Kept Fixed",
    };
    const spareIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 20,
      name: "Spare ISA",
      portfolio: "Spare ISA",
    };
    const fixedIsa: Account = {
      ...baseIsa,
      contribution: { amount: 700, cadence: "month", kind: "fixed" },
      id: 21,
      name: "Fixed ISA",
      portfolio: "Fixed ISA",
    };
    const pay: IncomeLine = {
      ...flatSalary,
      amount: 10_000,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };
    // Pension: £58,800 used -> £1,200 left in March.
    // Tier 0 keptFixed takes £750 gross (£600 + £150 relief), Tier 1 droppableFixed takes £450,
    // Tier 2 keptSpare takes £0 despite being listed first!
    // ISA: £19,000 used -> £1,000 left in March.
    // Tier 1 fixedIsa takes £700, Tier 2 spareIsa takes the remaining £300 despite being listed first!
    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [droppableFixed.id]: {
          actualBeforeNowMonth: 0,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
        [fixedIsa.id]: {
          actualBeforeNowMonth: 0,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
        [keptFixed.id]: {
          actualBeforeNowMonth: 58_800,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
        [keptSpare.id]: {
          actualBeforeNowMonth: 0,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
        [spareIsa.id]: {
          actualBeforeNowMonth: 19_000,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
      },
      freshness: {
        latestQuoteDate: "2027-03-10",
        latestTransactionDate: "2027-03-10",
        savedOn: "2027-03-10",
      },
      isStale: false,
    };

    const result = taxYearAllowances(
      [keptSpare, droppableFixed, keptFixed, spareIsa, fixedIsa],
      { expenses: [], income: [pay] },
      {
        inputs,
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-10",
      },
    );

    const pension = wrapperByKind(result, "tax-deferred");
    const pensionByName = new Map(
      (pension?.accounts ?? []).map((entry) => [entry.name, entry.planned]),
    );
    expect(pensionByName.get("Kept Fixed SIPP")).toBe(750);
    expect(pensionByName.get("Droppable Fixed SIPP")).toBe(450);
    expect(pensionByName.get("Kept Spare SIPP")).toBe(0);

    const isa = wrapperByKind(result, "tax-free");
    const isaByName = new Map(
      (isa?.accounts ?? []).map((entry) => [entry.name, entry.planned]),
    );
    expect(isaByName.get("Fixed ISA")).toBe(700);
    expect(isaByName.get("Spare ISA")).toBe(300);
  });

  it("carries nowMonth actuals and post-close seeds into later months, handles nowMonth over-contribution, and offsets fed before disc", () => {
    const fixedIsa: Account = {
      ...baseIsa,
      contribution: { amount: 2000, cadence: "month", kind: "fixed" },
      id: 2,
      portfolio: "ISA",
    };
    const pay: IncomeLine = {
      ...flatSalary,
      amount: 10_000,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };

    // Mid-year (January) with actualInNowMonth > 0: Jan incremental is £0, carry into Feb is £17,000,
    // so Feb plans £2,000 and Mar caps at £1,000 (total planned £3,000).
    const midYearCarry = taxYearAllowances(
      [fixedIsa],
      { expenses: [], income: [pay] },
      {
        inputs: {
          byAccountId: {
            [fixedIsa.id]: {
              actualBeforeNowMonth: 14_000,
              actualInNowMonth: 3000,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-01-10",
            latestTransactionDate: "2027-01-10",
            savedOn: "2027-01-10",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 0 },
        today: "2027-01-10",
      },
    );
    expect(midYearCarry.wrappers[0]?.used).toBe(17_000);
    expect(midYearCarry.wrappers[0]?.planned).toBe(3000);
    expect(midYearCarry.wrappers[0]?.total).toBe(20_000);

    // Post-close (today 26 Jan, plan starts Feb): seeds ytd.used (£18,000), NOT beforeNow (£15,000),
    // so Feb+Mar cap at £2,000 rather than £4,000.
    const postCloseIsa = taxYearAllowances(
      [fixedIsa],
      { expenses: [], income: [pay] },
      {
        inputs: {
          byAccountId: {
            [fixedIsa.id]: {
              actualBeforeNowMonth: 15_000,
              actualInNowMonth: 3000,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-01-26",
            latestTransactionDate: "2027-01-26",
            savedOn: "2027-01-26",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 1 },
        today: "2027-01-26",
      },
    );
    expect(postCloseIsa.wrappers[0]?.used).toBe(18_000);
    expect(postCloseIsa.wrappers[0]?.planned).toBe(2000);
    expect(postCloseIsa.wrappers[0]?.total).toBe(20_000);

    // Current-month over-contribution in January: excessNow = £2,000 and Jan/Feb/Mar all plan £0.
    const overInJan = taxYearAllowances(
      [fixedIsa],
      { expenses: [], income: [pay] },
      {
        inputs: {
          byAccountId: {
            [fixedIsa.id]: {
              actualBeforeNowMonth: 18_000,
              actualInNowMonth: 4000,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-01-10",
            latestTransactionDate: "2027-01-10",
            savedOn: "2027-01-10",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 0 },
        today: "2027-01-10",
      },
    );
    expect(overInJan.wrappers[0]?.excessNow).toBe(2000);
    expect(overInJan.wrappers[0]?.planned).toBe(0);

    // Single pension with both salary-fed (£1,000/mo via 10% employer floor) and fixed discretionary
    // (£800 + £200 relief = £1,000/mo). With £58,300 prior + £1,300 in March (£59,600 YTD, £400 left):
    // offsetting fed first covers all £1,000 fed and £300 of disc, capping the remaining £700 disc at
    // £400 headroom (total £60,000, £0 over). Offsetting disc first would leave £700 uncapped fed!
    const dualPension: Account = {
      ...basePension,
      contribution: { amount: 800, cadence: "month", kind: "fixed" },
      id: 30,
      portfolio: "Dual Pension",
    };
    const floorPay: IncomeLine = {
      ...flatSalary,
      amount: 10_000,
      cadence: "month",
      feeds: dualPension.id,
      floor: 0.1,
      match: 0,
      sacrifice: 0,
    };
    const dualResult = taxYearAllowances(
      [dualPension],
      { expenses: [], income: [floorPay] },
      {
        inputs: {
          byAccountId: {
            [dualPension.id]: {
              actualBeforeNowMonth: 58_300,
              actualInNowMonth: 1300,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-03-10",
            latestTransactionDate: "2027-03-10",
            savedOn: "2027-03-10",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-10",
      },
    );
    expect(dualResult.wrappers[0]?.used).toBe(59_600);
    expect(dualResult.wrappers[0]?.planned).toBe(400);
    expect(dualResult.wrappers[0]?.excessByEnd).toBe(0);
  });

  it("projects tapered pension allowance, salary-sacrifice overshoot, post-close remaining months, and 1-5 April edge cases", () => {
    const kept: Account = {
      ...basePension,
      contribution: { amount: 1000, cadence: "month", kind: "fixed" },
      id: 11,
      name: "Workplace Pension",
      portfolio: "Workplace",
    };
    // £260k/yr + 5% sacrifice (£13k) + 5% match (£13k) + 15% NI (£1,950) -> tapered to £52,525.
    // Monthly fed = £27,950 / 12 = £2,329.1667.
    const highPay: IncomeLine = {
      ...flatSalary,
      amount: 260_000,
      cadence: "year",
      feeds: kept.id,
      match: 0.05,
      sacrifice: 0.05,
    };

    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [kept.id]: {
          actualBeforeNowMonth: 48_000,
          actualInNowMonth: 0,
          kind: "ready",
          warnings: [],
        },
      },
      freshness: {
        latestQuoteDate: "2027-01-01",
        latestTransactionDate: "2027-01-01",
        savedOn: "2027-01-01",
      },
      isStale: false,
    };

    const postClose = taxYearAllowances(
      [kept],
      { expenses: [], income: [highPay] },
      {
        inputs: {
          ...inputs,
          byAccountId: {
            [kept.id]: {
              actualBeforeNowMonth: 50_000,
              actualInNowMonth: 5000,
              kind: "ready",
              warnings: [],
            },
          },
        },
        plan: { ...basePlan, from: 2027, month: 1 },
        today: "2027-01-26",
      },
    );

    expect(postClose.wrappers[0]?.isTapered).toBe(true);
    expect(postClose.wrappers[0]?.limit).toBe(52_525);
    expect(postClose.wrappers[0]?.used).toBe(55_000);
    expect(postClose.wrappers[0]?.excessNow).toBe(2475);
    expect(postClose.wrappers[0]?.remainingNow).toBe(0);
    // Feb + Mar fed = 2 * (£27,950 / 12) = £4,658.33 (discretionary fixed is capped at £0 since already over).
    expect(postClose.wrappers[0]?.planned).toBeCloseTo(4658.33, 5);
    expect(postClose.wrappers[0]?.excessByEnd).toBeCloseTo(7133.33, 5);

    // 1-5 April linked deposit in April 1-5 is still counted in used while remaining is empty.
    const earlyAprilLinked = taxYearAllowances(
      [kept],
      { expenses: [], income: [highPay] },
      {
        inputs: {
          ...inputs,
          byAccountId: {
            [kept.id]: {
              actualBeforeNowMonth: 48_000,
              actualInNowMonth: 1500,
              kind: "ready",
              warnings: [],
            },
          },
        },
        plan: { ...basePlan, from: 2027, month: 3 },
        today: "2027-04-02",
      },
    );

    expect(earlyAprilLinked.taxYear.label).toBe("2026/27");
    expect(earlyAprilLinked.taxYear.daysLeft).toBe(3);
    expect(earlyAprilLinked.wrappers[0]?.limit).toBe(52_525);
    expect(earlyAprilLinked.wrappers[0]?.used).toBe(49_500);
    expect(earlyAprilLinked.wrappers[0]?.planned).toBe(0);

    // 1-5 April unlinked account estimates all 12 elapsed months (Apr-Mar) with £0 remaining.
    const unlinkedIsa: Account = {
      ...baseIsa,
      contribution: { amount: 1000, cadence: "month", kind: "fixed" },
      id: 40,
    };
    const earlyAprilUnlinked = taxYearAllowances(
      [unlinkedIsa],
      { expenses: [], income: [highPay] },
      {
        inputs: emptyInputs,
        plan: { ...basePlan, from: 2027, month: 3 },
        today: "2027-04-02",
      },
    );
    expect(earlyAprilUnlinked.wrappers[0]?.used).toBe(12_000);
    expect(earlyAprilUnlinked.wrappers[0]?.planned).toBe(0);
  });

  it("groups interleaved multi-owner accounts in plan.owners order with ISA before pension and isolated tapers", () => {
    const workingIsa: Account = {
      ...baseIsa,
      contribution: { amount: 500, cadence: "month", kind: "fixed" },
      id: 1,
      owner: working.id,
    };
    const workingPension: Account = {
      ...basePension,
      contribution: { amount: 500, cadence: "month", kind: "fixed" },
      id: 2,
      owner: working.id,
    };
    const samIsa: Account = {
      ...baseIsa,
      contribution: { amount: 250, cadence: "month", kind: "fixed" },
      id: 3,
      owner: sam.id,
    };
    const samPension: Account = {
      ...basePension,
      contribution: { amount: 250, cadence: "month", kind: "fixed" },
      id: 4,
      owner: sam.id,
    };
    const workingPay: IncomeLine = {
      ...flatSalary,
      amount: 260_000,
      cadence: "year",
      feeds: workingPension.id,
      id: 100,
      match: 0.05,
      owner: working.id,
      sacrifice: 0.05,
    };
    const samPay: IncomeLine = {
      ...flatSalary,
      amount: 60_000,
      cadence: "year",
      feeds: null,
      id: 101,
      match: 0,
      owner: sam.id,
      sacrifice: 0,
    };

    const result = taxYearAllowances(
      [samPension, workingPension, samIsa, workingIsa],
      { expenses: [], income: [workingPay, samPay] },
      { inputs: emptyInputs, plan: basePlan, today: "2027-01-01" },
    );

    expect(
      result.wrappers.map((wrapper) => [
        wrapper.ownerId,
        wrapper.kind,
        wrapper.limit,
        wrapper.isTapered,
      ]),
    ).toStrictEqual([
      [working.id, "tax-free", 20_000, false],
      [working.id, "tax-deferred", 52_525, true],
      [sam.id, "tax-free", 20_000, false],
      [sam.id, "tax-deferred", 60_000, false],
    ]);
  });

  it("applies exact penny tolerance consistently across ISA and pension limits without IEEE-754 jitter", () => {
    const isa: Account = { ...baseIsa, id: 1, portfolio: "ISA" };
    const pension: Account = { ...basePension, id: 2, portfolio: "SIPP" };
    const atOnePennyOver = taxYearAllowances(
      [isa, pension],
      { expenses: [], income: [] },
      {
        inputs: {
          byAccountId: {
            [isa.id]: {
              actualBeforeNowMonth: 20_000.01,
              actualInNowMonth: 0,
              kind: "ready",
              warnings: [],
            },
            [pension.id]: {
              actualBeforeNowMonth: 60_000.01,
              actualInNowMonth: 0,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-03-20",
            latestTransactionDate: "2027-03-20",
            savedOn: "2027-03-20",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-20",
      },
    );
    expect(wrapperByKind(atOnePennyOver, "tax-free")?.excessNow).toBe(0);
    expect(wrapperByKind(atOnePennyOver, "tax-free")?.remainingNow).toBe(0);
    expect(wrapperByKind(atOnePennyOver, "tax-deferred")?.excessNow).toBe(0);
    expect(wrapperByKind(atOnePennyOver, "tax-deferred")?.remainingNow).toBe(0);

    const atTwoPenceOver = taxYearAllowances(
      [isa, pension],
      { expenses: [], income: [] },
      {
        inputs: {
          byAccountId: {
            [isa.id]: {
              actualBeforeNowMonth: 20_000.02,
              actualInNowMonth: 0,
              kind: "ready",
              warnings: [],
            },
            [pension.id]: {
              actualBeforeNowMonth: 60_000.02,
              actualInNowMonth: 0,
              kind: "ready",
              warnings: [],
            },
          },
          freshness: {
            latestQuoteDate: "2027-03-20",
            latestTransactionDate: "2027-03-20",
            savedOn: "2027-03-20",
          },
          isStale: false,
        },
        plan: { ...basePlan, from: 2027, month: 2 },
        today: "2027-03-20",
      },
    );
    expect(wrapperByKind(atTwoPenceOver, "tax-free")?.excessNow).toBeCloseTo(
      0.02,
      5,
    );
    expect(
      wrapperByKind(atTwoPenceOver, "tax-deferred")?.excessNow,
    ).toBeCloseTo(0.02, 5);
  });

  it("carries elapsed salary sacrifice into remaining months under the post-April-2029 £2,000 NI-exempt cap", () => {
    const pension: Account = {
      balance: basePension.balance,
      growth: basePension.growth,
      id: 1,
      kind: basePension.kind,
      name: basePension.name,
      owner: working.id,
    };
    // £60,000/yr with 10% sacrifice = £500/mo (£6,000/yr).
    // Apr-Jul 2029 (4 months) exhausts the £2,000 NI-exempt cap (£300 employer NI saved),
    // so Aug-Dec 2029 (5 months) and Jan-Mar 2030 (3 months) get £0 employer NI saving:
    // elapsed (9 mo) = £4,500 + £300 = £4,800; remaining (3 mo) = £1,500 (not £1,500 + £225).
    const post2029Pay: IncomeLine = {
      ...flatSalary,
      amount: 60_000,
      cadence: "year",
      feeds: pension.id,
      firstYear: 2029,
      match: 0,
      sacrifice: 0.1,
    };
    const result = taxYearAllowances(
      [pension],
      { expenses: [], income: [post2029Pay] },
      {
        inputs: emptyInputs,
        plan: { ...basePlan, from: 2030, month: 0 },
        today: "2030-01-01",
      },
    );

    expect(result.wrappers[0]?.used).toBe(4800);
    expect(result.wrappers[0]?.planned).toBe(1500);
  });

  it("handles 6 April new tax year (0 elapsed, 12 remaining), broken-link fallback warnings, and zero-contribution accounts", () => {
    const brokenIsa: Account = {
      ...baseIsa,
      contribution: { amount: 500, cadence: "month", kind: "fixed" },
      id: 2,
      portfolio: "Missing ISA",
    };
    const idleSipp: Account = {
      balance: sipp.balance,
      growth: sipp.growth,
      id: 3,
      kind: sipp.kind,
      name: sipp.name,
      owner: sam.id,
    };
    const pay: IncomeLine = {
      ...flatSalary,
      amount: 5000,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };
    const inputs: PortfolioAllowanceInputs = {
      byAccountId: {
        [brokenIsa.id]: { kind: "fallback", warning: "Not found in Portfolio" },
      },
      freshness: {
        latestQuoteDate: "2026-04-06",
        latestTransactionDate: "2026-04-06",
        savedOn: "2026-04-06",
      },
      isStale: false,
    };

    const result = taxYearAllowances(
      [brokenIsa, idleSipp],
      { expenses: [], income: [pay] },
      {
        inputs,
        plan: { ...basePlan, from: 2026, month: 3 },
        today: "2026-04-06",
      },
    );

    expect(result.taxYear.daysLeft).toBe(364);
    const [workingIsa, samPension] = result.wrappers;
    expect(workingIsa?.used).toBe(0);
    expect(workingIsa?.planned).toBe(6000);
    expect(workingIsa?.source).toBe("plan");
    expect(workingIsa?.accounts[0]?.warnings).toStrictEqual([
      "Not found in Portfolio",
    ]);
    expect(samPension?.ownerId).toBe(sam.id);
    expect(samPension?.used).toBe(0);
    expect(samPension?.planned).toBe(0);
    expect(samPension?.remainingByEnd).toBe(60_000);
  });

  it("handles elapsed bonus months with full-year carry beyond the pre-plan pro-rata room", () => {
    const spareIsa: Account = {
      ...baseIsa,
      contribution: { cap: null, kind: "spare" },
      id: 2,
    };
    // plan starts Oct 2026 (6 elapsed months Apr-Sep): without isSinceApril, pro-rata room
    // would cap ISA at £20,000 * 6/12 = £10,000. With £30,000 bonus in June, after-tax surplus
    // exceeds £12,000, proving elapsed months carry the full £20,000 allowance from April.
    const bonusPay: IncomeLine = {
      ...flatSalary,
      amount: 4000,
      bonus: 30_000,
      bonusCadence: "year",
      bonusMonth: 5,
      cadence: "month",
      feeds: null,
      match: 0,
      sacrifice: 0,
    };

    const result = taxYearAllowances(
      [spareIsa],
      { expenses: [{ ...flatHousehold, amount: 2200 }], income: [bonusPay] },
      {
        inputs: emptyInputs,
        plan: { ...basePlan, from: 2026, month: 9 },
        today: "2026-10-10",
      },
    );

    expect(result.wrappers[0]?.used).toBeGreaterThan(12_000);
    expect(result.wrappers[0]?.total).toBe(20_000);
  });
});
