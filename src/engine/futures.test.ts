// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Account } from "@/data/accounts";
import type { Condition, Measured, Milestone } from "@/data/milestones";
import type { Plan, Spread } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";

import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { atAge, retiringAt } from "@/data/milestones";
import { milestones } from "@/data/milestones.fixture";
import { owners, working } from "@/data/owners.fixture";
import { statePensionLines } from "@/data/state-pension";
import { monthsOn, project } from "@/engine/projection";
import { chancePoints } from "@/lib/money";
import { normalsFrom } from "@/lib/random";

import type { Breaks, FactorSpec, Future, Sensitivity, Trial } from "./futures";

import {
  breaksIn,
  deepestCut,
  factorsOf,
  futureOf,
  futuresOf,
  gradingOf,
  lastingAt,
  lastingOn,
  lastsTried,
  markersIn,
  marketsOf,
  monthsAlong,
  monthsOver,
  outcomeOf,
  outcomesOf,
  pathOf,
  reachedBy,
  reachedIn,
  readingOf,
  sensitivityIn,
  yearBy,
  yearsIn,
} from "./futures";

// A plan at 7% and 3% over the years these tests draw.
const plan = { inflation: 0.03, rate: 0.07, years: 40 };

// How far values stray from their mean.
function deviationOf(values: readonly number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length,
  );
}

// What a year's figure is as the draw makes it: the logarithm of one
// plus it, which is normal about the logarithm of one plus the plan's.
function logOf(rate: number): number {
  return Math.log1p(rate);
}

function middleOf(values: readonly number[]): number {
  const sorted = values.toSorted((first, second) => first - second);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

// Years measured as worth what is given, from 34, holding no property,
// owing nothing and spending nothing, so each is as liquid as it is
// worth.
function worthOf(pounds: readonly number[]): Measured[] {
  return pounds.map((worth, offset) => ({
    age: 34 + offset,
    debt: 0,
    expenses: 0,
    liquid: worth,
    loans: 0,
    worth,
  }));
}

describe("pathOf", () => {
  it("draws a return and an inflation for every year the plan carries", () => {
    const path = pathOf(plan, { inflation: 0.02, rate: 0.14 }, normalsFrom(1));

    expect(path.rate).toHaveLength(40);
    expect(path.inflation).toHaveLength(40);
  });

  it("draws the plan's own rates every year where nothing strays", () => {
    const path = pathOf(plan, { inflation: 0, rate: 0 }, normalsFrom(1));

    for (const rate of path.rate) {
      expect(rate).toBeCloseTo(0.07, 15);
    }
    for (const inflation of path.inflation) {
      expect(inflation).toBeCloseTo(0.03, 15);
    }
  });

  // 500 paths of 40 years, 20,000 years each. The middle year's return is
  // the plan's 7% and its inflation the plan's 3%, to within half a
  // point and a tenth of one, some four standard errors of each median;
  // the logarithms stray by the spreads to within about four of theirs;
  // and the average year's return sits above the plan's by about half
  // the spread squared, 1.07 times e to the 0.0098 less one, 8.05%.
  it("draws each year log-normal about the plan's rates, the middle year growing at them", () => {
    const normal = normalsFrom(2026);
    const paths = Array.from({ length: 500 }, () =>
      pathOf(plan, { inflation: 0.02, rate: 0.14 }, normal),
    );
    const rates = paths.flatMap(({ rate }) => rate);
    const inflations = paths.flatMap(({ inflation }) => inflation);
    const spreadOf = (values: readonly number[]): number => {
      const logs = values.map(logOf);
      const mean = logs.reduce((sum, log) => sum + log, 0) / logs.length;
      return Math.sqrt(
        logs.reduce((sum, log) => sum + (log - mean) ** 2, 0) / logs.length,
      );
    };
    const average = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;

    expect(Math.abs(middleOf(rates) - 0.07)).toBeLessThan(0.005);
    expect(Math.abs(middleOf(inflations) - 0.03)).toBeLessThan(0.001);
    expect(Math.abs(spreadOf(rates) - 0.14)).toBeLessThan(0.003);
    expect(Math.abs(spreadOf(inflations) - 0.02)).toBeLessThan(0.0005);
    expect(Math.abs(average - (1.07 * Math.exp(0.0098) - 1))).toBeLessThan(
      0.005,
    );
  });

  // Along a glide path stepping from 7% to 5%, a year where nothing
  // strays is the glide path's own.
  it("draws each year about the glide path's rate for it", () => {
    const path = pathOf(
      { ...plan, byYear: [0.07, 0.06, 0.05], years: 3 },
      { inflation: 0, rate: 0 },
      normalsFrom(1),
    );

    expect(path.rate[0]).toBeCloseTo(0.07, 15);
    expect(path.rate[1]).toBeCloseTo(0.06, 15);
    expect(path.rate[2]).toBeCloseTo(0.05, 15);
  });

  // Along a glide path, each year strays by its own spread: the first
  // by none, so it is the plan's 7% exactly, and the second by 14%.
  it("draws each year by the glide path's spread for it", () => {
    const draws = Array.from({ length: 20 }, (_, seed) =>
      pathOf(
        { ...plan, years: 2 },
        { byYear: [0, 0.14], inflation: 0, rate: 0.5 },
        normalsFrom(seed),
      ),
    );

    for (const { rate } of draws) {
      expect(rate[0]).toBeCloseTo(0.07, 15);
    }
    expect(new Set(draws.map(({ rate }) => rate[1])).size).toBe(20);
  });

  it("never draws a year losing everything, however far it strays", () => {
    const path = pathOf(plan, { inflation: 1, rate: 3 }, normalsFrom(7));

    expect(Math.min(...path.rate)).toBeGreaterThan(-1);
    expect(Math.min(...path.inflation)).toBeGreaterThan(-1);
  });

  // Adding accountRates must not alter the global path bit-for-bit, and
  // each bespoke account shares the same market shock scaled by its own
  // spread (or falls back to the plan's glide/flat spread when absent).
  it("draws bespoke account paths along the shared market shocks without altering the global path", () => {
    const spread: Spread = {
      accountSpreads: { 1: { byYear: [0, 0.2], rate: 0.1 }, 2: { rate: 0.08 } },
      byYear: [0.12, 0.16],
      inflation: 0.02,
      rate: 0.14,
    };
    const base = pathOf({ ...plan, years: 3 }, spread, normalsFrom(42));
    const withAccounts = pathOf(
      {
        ...plan,
        accountRates: {
          1: { byYear: [0.09, 0.08], rate: 0.06 },
          2: { rate: 0.04 },
          3: { rate: 0.05 },
        },
        years: 3,
      },
      spread,
      normalsFrom(42),
    );

    expect(withAccounts.inflation).toStrictEqual(base.inflation);
    expect(withAccounts.rate).toStrictEqual(base.rate);
    expect(withAccounts.accounts?.[1]?.rate[0]).toBeCloseTo(0.09, 15);
    expect(withAccounts.accounts?.[1]?.rate).toHaveLength(3);
    expect(withAccounts.accounts?.[2]?.rate).toHaveLength(3);
    expect(withAccounts.accounts?.[3]?.rate).toHaveLength(3);

    const globalSpreads = [0.12, 0.16, 0.14] as const;
    const globalShocks = globalSpreads.map(
      (globSpread, offset) =>
        (logOf(withAccounts.rate[offset] ?? Number.NaN) - logOf(plan.rate)) /
        globSpread,
    );
    const inflationShock0 =
      (logOf(withAccounts.inflation[0] ?? Number.NaN) - logOf(plan.inflation)) /
      spread.inflation;
    expect(globalShocks[0]).not.toBeCloseTo(inflationShock0, 2);

    const expectedChecks: readonly (readonly [
      number,
      number,
      number,
      number,
    ])[] = [
      // [accountId, offset, expectedMean, expectedSpread]
      [1, 1, 0.08, 0.2],
      [1, 2, 0.06, 0.1],
      [2, 0, 0.04, 0.08],
      [2, 1, 0.04, 0.08],
      [2, 2, 0.04, 0.08],
      [3, 0, 0.05, 0.12],
      [3, 1, 0.05, 0.16],
      [3, 2, 0.05, 0.14],
    ];
    for (const [id, offset, accMean, accSpread] of expectedChecks) {
      const drawn = withAccounts.accounts?.[id]?.rate[offset] ?? Number.NaN;
      const shock = (logOf(drawn) - logOf(accMean)) / accSpread;
      expect(shock).toBeCloseTo(globalShocks[offset] ?? Number.NaN, 12);
    }

    const normal = normalsFrom(2026);
    const paths = Array.from({ length: 500 }, () =>
      pathOf(
        { ...plan, accountRates: { 1: { rate: 0.09 } }, years: 10 },
        { accountSpreads: { 1: { rate: 0.18 } }, inflation: 0.02, rate: 0.14 },
        normal,
      ),
    );
    const bespokeRates = paths.flatMap(
      ({ accounts }) => accounts?.[1]?.rate ?? [],
    );
    expect(Math.abs(middleOf(bespokeRates) - 0.09)).toBeLessThan(0.008);
  });
});

describe("monthsAlong", () => {
  // Born in 1992, so 34 when the plan opens in July 2026, and an ISA of
  // an invented £30,000 on the plan rate that no line pays; no inflation,
  // and the plan rate 5%, straying by 15% a year.
  const plan = {
    born: 1992,
    from: 2026,
    inflation: 0,
    month: 6,
    owners: [working],
    rate: 0.05,
    retires: 92,
    years: 5,
  };
  const spread = { inflation: 0, rate: 0.15 };
  const nothing = { expenses: [], income: [] };
  const isa: Account = {
    balance: 30000,
    growth: { kind: "plan" },
    id: 1,
    kind: "tax-free",
    name: "ISA",
    owner: 1,
  };

  // Twelve months from July reach into 2027, so the path is drawn over
  // two of the plan's five years.
  it("carries each future's months along the path futuresOf draws over the whole plan, from the place given", () => {
    expect(
      monthsAlong([isa], nothing, { from: 2, months: 12, plan, spread })
        .take(3)
        .toArray(),
    ).toStrictEqual(
      Array.from({ length: 3 }, (_, offset) => {
        const years = 2026 + (2 + offset) * 0x9e3779b9;
        const path = monthsOver(
          pathOf(plan, spread, normalsFrom(years)),
          spread,
          normalsFrom(years + 2 ** 31),
        );
        return monthsOn([isa], nothing, {
          months: 12,
          plan: { ...plan, path },
        });
      }),
    );
  });

  // 2,000 futures: in logs one month along a future strays by 15% over
  // the root of twelve, to within 5%, some three standard errors. This
  // guards against an engine without the monthly bridge, whose months
  // each grow at the twelfth root of their year's draw and so stray a
  // twelfth of 15%, which fails it.
  it("carries one month along a future straying by the year's spread over the root of twelve", () => {
    const logs = monthsAlong([isa], nothing, { months: 1, plan, spread })
      .take(2000)
      .map(([reached]) => Math.log((reached?.balance ?? 0) / isa.balance))
      .toArray();

    expect(
      Math.abs(deviationOf(logs) / (0.15 / Math.sqrt(12)) - 1),
    ).toBeLessThan(0.05);
  });
});

describe("monthsOver", () => {
  const spread = { inflation: 0.02, rate: 0.14 };

  // The months of a path drawn over the years given, its years and its
  // months from the streams given, or from streams of 1 and 2.
  function monthsFor(
    years: number,
    { months = normalsFrom(2), yearly = normalsFrom(1) } = {},
  ): readonly number[] {
    return (
      monthsOver(pathOf({ ...plan, years }, spread, yearly), spread, months)
        .months ?? []
    );
  }

  it("leaves the years as pathOf drew them, and holds twelve months for each", () => {
    const path = pathOf(plan, spread, normalsFrom(1));
    const { months, ...years } = monthsOver(path, spread, normalsFrom(2));

    expect(years).toStrictEqual(path);
    expect(months).toHaveLength(480);
  });

  it("shares each year's figure out over its twelve months, which compound to it", () => {
    const path = pathOf(plan, spread, normalsFrom(1));
    const months = monthsFor(40);

    for (const [offset, rate] of path.rate.entries()) {
      const grown = months
        .slice(12 * offset, 12 * offset + 12)
        .reduce((product, month) => product * (1 + month), 1);
      expect(Math.abs(grown / (1 + rate) - 1)).toBeLessThan(1e-12);
    }
  });

  // 2,000 paths of two years straying 14% a year: in logs a month
  // strays by 14% over the root of twelve, the three months across the
  // January between the years by half of 14%, and the twelve from July
  // to June by 14%, each to within 5%, some three standard errors.
  it("draws any months straying by the root of their share of a year's spread, whichever January they cross", () => {
    const yearly = normalsFrom(1);
    const months = normalsFrom(2);
    const drawn = Array.from({ length: 2000 }, () =>
      monthsFor(2, { months, yearly }),
    );

    for (const [from, count] of [
      [17, 1],
      [11, 3],
      [6, 12],
    ] as const) {
      const logs = drawn.map((each) =>
        each
          .slice(from, from + count)
          .reduce((sum, month) => sum + logOf(month), 0),
      );
      expect(
        Math.abs(deviationOf(logs) / (0.14 * Math.sqrt(count / 12)) - 1),
      ).toBeLessThan(0.05);
    }
  });

  // Along a glide path whose first year strays by nothing and second by
  // 14%, each month of the first grows at the twelfth root of its 7%,
  // and the second's are the months a spread of 14% every year shares
  // its figure out over, the spread's own 50% taking no part.
  it("draws each year's months by that year's spread, at the twelfth root of its figure where nothing strays", () => {
    const glided = { byYear: [0, 0.14], inflation: 0, rate: 0.5 };
    const path = pathOf({ ...plan, years: 2 }, glided, normalsFrom(1));
    const { months = [] } = monthsOver(path, glided, normalsFrom(2));
    const { months: flat = [] } = monthsOver(
      path,
      { inflation: 0, rate: 0.14 },
      normalsFrom(2),
    );

    for (const month of months.slice(0, 12)) {
      expect(month).toBeCloseTo(1.07 ** (1 / 12) - 1, 15);
    }
    expect(months.slice(12)).toStrictEqual(flat.slice(12));
  });

  it("draws a year's months the same however long the plan runs", () => {
    expect(monthsFor(40).slice(0, 120)).toStrictEqual(monthsFor(10));
  });

  // Sharing the same twelve monthly draws across global and bespoke
  // accounts preserves global months bit-for-bit, compounds each bespoke
  // account's twelve months to its yearly return, and skips years absent
  // from a shorter account path.
  it("shares each year's monthly draws across bespoke accounts without altering global months", () => {
    const bespokeSpread: Spread = {
      accountSpreads: { 1: { rate: 0.18 } },
      inflation: 0.02,
      rate: 0.14,
    };
    const basePath = pathOf(
      { ...plan, years: 3 },
      bespokeSpread,
      normalsFrom(1),
    );
    const bespokePath = pathOf(
      { ...plan, accountRates: { 1: { rate: 0.09 } }, years: 3 },
      bespokeSpread,
      normalsFrom(1),
    );
    const baseMonths = monthsOver(basePath, bespokeSpread, normalsFrom(2));
    const withAccounts = monthsOver(bespokePath, bespokeSpread, normalsFrom(2));

    expect(withAccounts.months).toStrictEqual(baseMonths.months);
    const globalMonths = withAccounts.months ?? [];
    const accountRates = withAccounts.accounts?.[1]?.rate ?? [];
    const accountMonths = withAccounts.accounts?.[1]?.months ?? [];
    expect(accountMonths).toHaveLength(36);
    for (const [offset, rate] of accountRates.entries()) {
      const yearGlobal = withAccounts.rate[offset] ?? Number.NaN;
      const slice = accountMonths.slice(12 * offset, 12 * offset + 12);
      const grown = slice.reduce((product, month) => product * (1 + month), 1);
      expect(Math.abs(grown / (1 + rate) - 1)).toBeLessThan(1e-12);
      for (const [monthIndex, accMonth] of slice.entries()) {
        const globMonth = globalMonths[12 * offset + monthIndex] ?? Number.NaN;
        const accShock = (logOf(accMonth) - logOf(rate) / 12) / 0.18;
        const globShock = (logOf(globMonth) - logOf(yearGlobal) / 12) / 0.14;
        expect(accShock).toBeCloseTo(globShock, 12);
      }
    }

    const shorter = monthsOver(
      {
        accounts: { 1: { rate: [0.08] } },
        inflation: [0, 0],
        rate: [0.05, 0.05],
      },
      { inflation: 0, rate: 0.14 },
      normalsFrom(2),
    );
    expect(shorter.accounts?.[1]?.months).toHaveLength(12);
  });
});

describe("futuresOf", () => {
  // Born in 1992, so 34 when the plan opens in January 2026 and short of
  // the pension age throughout; no inflation, so every figure is the
  // pounds it states.
  const planned = {
    born: 1992,
    from: 2026,
    inflation: 0,
    month: 0,
    owners: [working],
    rate: 0,
    retires: 92,
    years: 5,
  };

  // £1,000 a month going out and nothing coming in.
  const short = {
    expenses: [
      { ...expenseLines[0], amount: 1000, growth: "nominal" as const },
    ],
    income: [],
  };

  const isa: Account = {
    balance: 30000,
    growth: { kind: "plan" },
    id: 1,
    kind: "tax-free",
    name: "ISA",
    owner: 1,
  };

  const home: Account = {
    balance: 400000,
    growth: { kind: "fixed", rate: 0 },
    id: 2,
    kind: "house",
    name: "Home",
  };

  const nothingStrays = { inflation: 0, rate: 0 };

  function taken(
    accounts: readonly Account[],
    run: Parameters<typeof futuresOf>[2],
    count: number,
  ): readonly Future[] {
    return futuresOf(accounts, short, run).take(count).toArray();
  }

  // £30,000 drawn £12,000 a year holds £18,000 entering 2027 and £6,000
  // entering 2028, which runs out that year; the home is no saving, but
  // it is worth £400,000 throughout, so the plan is worth that much
  // more than it is liquid. Nothing is owed, the £1,000 a month going
  // out is £12,000 a year, and the owner is 34 as the plan opens.
  it("runs every future as the plan at its rates where nothing strays", () => {
    const futures = taken(
      [isa, home],
      { plan: planned, spread: nothingStrays },
      3,
    );

    expect(futures).toStrictEqual(
      Array.from({ length: 3 }, () => ({
        fell: 2028,
        measured: [430000, 418000, 406000, 400000, 400000, 400000].map(
          (worth, offset) => ({
            age: 34 + offset,
            debt: 0,
            expenses: 12000,
            liquid: worth - 400000,
            loans: 0,
            worth,
          }),
        ),
        ranOut: 2028,
        retired: 2084,
      })),
    );
  });

  // Owing £100,000 on a loan nothing pays, charged nothing, the plan is
  // worth £100,000 less than its ISA and its home and the loan is
  // counted as owed; opening in July, the first year's expenses are
  // still a year's, twelve of July's.
  it("measures each year by what is owed and what a year of the lines costs, the first from the plan's month", () => {
    const loan: Account = {
      balance: -100000,
      growth: { kind: "fixed", rate: 0 },
      id: 3,
      kind: "debt",
      name: "Loan",
    };

    const [future] = taken(
      [isa, home, loan],
      { plan: { ...planned, month: 6 }, spread: nothingStrays },
      1,
    );

    expect(future?.measured[0]).toStrictEqual({
      age: 34,
      debt: 100000,
      expenses: 12000,
      liquid: -70000,
      loans: 0,
      worth: 330000,
    });
  });

  it("tells a future kept going only by drawing a pension early from one that ran out", () => {
    const pension: Account = { ...isa, balance: 1000000, kind: "tax-deferred" };

    const [future] = taken(
      [pension],
      { plan: planned, spread: nothingStrays },
      1,
    );

    expect(future).toMatchObject({ fell: 2026, ranOut: null });
  });

  it("draws each future from a stream of its own, the same on every run", () => {
    const run = { plan: planned, spread: { inflation: 0.02, rate: 0.15 } };
    const first = taken([isa], run, 3);

    expect(taken([isa], run, 3)).toStrictEqual(first);
    expect(taken([isa], run, 1)).toStrictEqual(first.slice(0, 1));
    expect(new Set(first.map(({ measured }) => measured[2]?.worth)).size).toBe(
      3,
    );
  });

  it("draws other futures from another seed, the same on every run from it", () => {
    const run = { plan: planned, spread: { inflation: 0.02, rate: 0.15 } };
    const unseeded = taken([isa], run, 3);
    const reseeded = taken([isa], { ...run, seed: 7 }, 3);

    expect(taken([isa], { ...run, seed: 7 }, 3)).toStrictEqual(reseeded);
    expect(taken([isa], { ...run, seed: 2026 }, 3)).toStrictEqual(unseeded);
    for (const [index, future] of reseeded.entries()) {
      expect(future).not.toStrictEqual(unseeded[index]);
    }
  });

  // Each future's years are drawn from the seed stepped on by the golden
  // ratio's share of 2^32 for each future before it, as they were before
  // the months were, and its months from half of 2^32 on from that.
  it("draws each future's years from a stream of its own and shares them over its months from another", () => {
    const run = {
      plan: { ...planned, rate: 0.05 },
      spread: { inflation: 0.02, rate: 0.15 },
    };

    expect(taken([isa], run, 3)).toStrictEqual(
      Array.from({ length: 3 }, (_, future) => {
        const years = 2026 + future * 0x9e3779b9;
        const path = monthsOver(
          pathOf(run.plan, run.spread, normalsFrom(years)),
          run.spread,
          normalsFrom(years + 2 ** 31),
        );
        const along = { ...run.plan, path };
        return futureOf(project([isa], short, along), {
          accounts: [isa],
          plan: along,
          schedule: short,
        });
      }),
    );
  });

  // mulberry32 steps its state by 0x6d2b79f5 through a single cycle of
  // 2^32, two steps to a normal, so a stream draws a stretch of that
  // cycle from where its seed falls on it, the seed times the step's
  // inverse. Where two streams' stretches fall apart is set by their
  // seeds' difference alone, so the seed every run starts from stands
  // for any. Over ten thousand futures two hundred years long, no
  // stretch reaches the next along the cycle.
  it("draws no future's years or months where another stream draws, over a run of ten thousand futures each two hundred years long", () => {
    const increment = 0x6d2b79f5;
    const long = { ...plan, years: 200 };
    const spread = { inflation: 0.02, rate: 0.15 };
    const stepsOf = (draw: (normal: () => number) => unknown): number => {
      let normals = 0;
      draw(() => {
        normals += 1;
        return 0;
      });
      return 2 * normals;
    };
    const yearly = stepsOf((normal) => pathOf(long, spread, normal));
    const monthly = stepsOf((normal) =>
      monthsOver(pathOf(long, spread, normalsFrom(1)), spread, normal),
    );
    let inverse = BigInt(increment);
    for (let bits = 3; bits < 32; bits *= 2) {
      inverse = BigInt.asUintN(
        32,
        inverse * (2n - BigInt(increment) * inverse),
      );
    }
    const placeOf = (seed: number): number =>
      Number(BigInt.asUintN(32, BigInt(seed) * inverse));
    const stretches = Array.from({ length: 10000 }, (_, future) => [
      { start: placeOf(2026 + future * 0x9e3779b9), steps: yearly },
      { start: placeOf(2026 + future * 0x9e3779b9 + 2 ** 31), steps: monthly },
    ])
      .flat()
      .toSorted((first, second) => first.start - second.start);
    const gaps = stretches.map(
      ({ start, steps }, index) =>
        (stretches[index + 1]?.start ?? 2 ** 32 + (stretches[0]?.start ?? 0)) -
        start -
        steps,
    );
    const stream = normalsFrom(0);
    stream();

    expect(normalsFrom(2 * increment)()).toBe(stream());
    expect(BigInt.asUintN(32, BigInt(increment) * inverse)).toBe(1n);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
  });

  it("draws from any place in the run the futures the run holds there", () => {
    const run = { plan: planned, spread: { inflation: 0.02, rate: 0.15 } };

    expect(
      futuresOf([isa], short, { ...run, from: 2 })
        .take(3)
        .toArray(),
    ).toStrictEqual(taken([isa], run, 5).slice(2));
  });

  // £100,000 at 5% drawn £12,000 a year lasts ten years at its rates with
  // some £12,000 to spare, so some futures straying 15% a year last and
  // some run out.
  it("lasts in some futures and falls short in others where the plan only just lasts", () => {
    const thin = { ...planned, rate: 0.05, years: 10 };
    const saved = { ...isa, balance: 100000 };
    const futures = taken(
      [saved],
      { plan: thin, spread: { inflation: 0.02, rate: 0.15 } },
      40,
    );
    const lasted = futures.filter(({ fell }) => fell === null).length;

    expect(
      project([saved], short, thin).every(({ uncovered }) => uncovered === 0),
    ).toBe(true);
    expect(lasted).toBeGreaterThan(0);
    expect(lasted).toBeLessThan(40);
  });

  // £30,000 at 7% straying 15% a year is worth £45,000 in some futures
  // before 2030, the year the owner reaches 38, and in others later or
  // never in the ten years. Retiring by 38 retires each of those others
  // in 2030 and leaves the rest as they were, a future spending nothing
  // being measured the same however it retires, so none never retires,
  // and the futures place Retirement by the year half of them retired.
  it("retires each future by the age the owner retires by where the conditions hold no sooner", () => {
    const worth = { measure: "worth", of: "pounds", times: 45000 } as const;
    const retiringOn = (conditions: readonly Condition[]): Plan => ({
      ...planned,
      owners: [{ ...working, retirement: conditions }],
      rate: 0.07,
      years: 10,
    });
    const run = (on: Plan): readonly Future[] =>
      futuresOf(
        [isa],
        { expenses: [], income: [] },
        { plan: on, spread: { inflation: 0.02, rate: 0.15 } },
      )
        .take(40)
        .toArray();
    const capped = run(retiringOn([worth, ...atAge(38)]));
    const uncapped = run(retiringOn([worth]));

    expect(capped).toStrictEqual(
      uncapped.map((future) => ({
        ...future,
        retired: Math.min(future.retired ?? 2030, 2030),
      })),
    );
    expect(readingOf(capped).unretired).toBe(0);
    expect(readingOf(uncapped).unretired).toBeGreaterThan(0);
    expect(capped.some(({ retired }) => (retired ?? 2030) < 2030)).toBe(true);
    expect(capped.some(({ retired }) => retired === 2030)).toBe(true);
    expect(
      markersIn(capped, [], retiringOn([worth, ...atAge(38)])),
    ).toStrictEqual([
      {
        id: "retirement",
        name: "Retirement",
        year: yearBy(
          capped.map(({ retired }) => retired),
          0.5,
        ),
      },
    ]);
  });

  // Where a run of the futures breaks, the count given of them, nothing
  // straying unless told otherwise, searched as many tries at once as the
  // lanes given, a lane at a time unless told otherwise; and every future
  // tried, at its place in the run, in the order tried.
  async function breaksOver(
    accounts: readonly Account[],
    {
      count = 1,
      lanes = 1,
      plan: on = planned,
      schedule = short,
      spread = nothingStrays,
    }: {
      readonly count?: number;
      readonly lanes?: number;
      readonly plan?: Plan;
      readonly schedule?: Schedule;
      readonly spread?: Spread;
    } = {},
  ): Promise<{ readonly breaks: Breaks; readonly tries: readonly number[] }> {
    const run = { plan: on, spread };
    const tries: number[] = [];
    const breaks = await breaksIn(
      futuresOf(accounts, schedule, run).take(count).toArray(),
      on,
      {
        lanes,
        tried: async (trial, future) => {
          tries.push(future);
          return Promise.resolve(
            lastsTried(accounts, schedule, { ...run, future, trial }),
          );
        },
      },
    );
    return { breaks, tries };
  }

  // How many of a run's futures last retiring at the age given, as
  // lastingAt counts them off the brackets given, a lane at a time; and
  // every future tried, at its place in the run, in the order tried.
  async function countedAt(
    accounts: readonly Account[],
    ages: NonNullable<Breaks["ages"]>,
    {
      age,
      plan: on,
      schedule,
      spread,
    }: {
      readonly age: number;
      readonly plan: Plan;
      readonly schedule: Schedule;
      readonly spread: Spread;
    },
  ): Promise<{
    readonly ages: NonNullable<Breaks["ages"]>;
    readonly lasted: number;
    readonly tries: readonly number[];
  }> {
    const tries: number[] = [];
    const counted = await lastingAt(ages, age, {
      lanes: 1,
      tried: async (trial, future) => {
        tries.push(future);
        return Promise.resolve(
          lastsTried(accounts, schedule, { future, plan: on, spread, trial }),
        );
      },
    });
    return { ...counted, tries };
  }

  // The figures a search finds, without the brackets it left the futures
  // in, which hang on the order the futures were tried in.
  function figuresOf({ age, cut }: Breaks): {
    readonly age: null | number | undefined;
    readonly cut: null | number;
  } {
    return { age, cut };
  }

  // £1,000 a month over the plan's five years is £60,000: £40,000 lasts
  // on 66% of it, £39,600, and not on 67%, £40,200; £70,000 lasts on
  // 116%, £69,600, and not on 117%; £20,000 falls short even on half of
  // it; and £100,000 lasts even on half as much again, £90,000.
  it("searches the run for the least cut to its spending nine in ten futures last with, from half the spending to half as much again", async () => {
    const cutFor = async (balance: number): Promise<null | number> =>
      (await breaksOver([{ ...isa, balance }])).breaks.cut;

    expect(await cutFor(40000)).toBe(34);
    expect(await cutFor(70000)).toBe(-16);
    expect(await cutFor(20000)).toBeNull();
    expect(await cutFor(100000)).toBe(-50);
  });

  // Ten futures alike, none lasting with no cut: halving from there tries
  // 25, 38, 31, 34, 32 and 33. Two falling short at 25 leave too few to
  // make nine, and nine lasting at 38 make them, so each value is settled
  // after two tries where it falls short and nine where it lasts, 26 in
  // all rather than six for each of the ten; and none is tried with no
  // cut, which the run has read already.
  it("tries only the futures the tries before leave open, until they settle whether nine in ten last", async () => {
    const { breaks, tries } = await breaksOver([{ ...isa, balance: 40000 }], {
      count: 10,
    });

    expect(breaks.cut).toBe(34);
    expect(tries).toHaveLength(2 + 9 + 2 + 9 + 2 + 2);
  });

  // £200 a month pays off a £12,000 loan over the five years whatever
  // the cut, so £52,000 lasts on 66% of the rest, £39,600 beside the
  // £12,000, where scaling the loan's line as well would last on 72%.
  it("leaves a line paying a debt as it is", async () => {
    const loan: Account = {
      balance: -12000,
      growth: { kind: "fixed", rate: 0 },
      id: 3,
      kind: "debt",
      name: "Loan",
    };
    const paying = {
      ...short,
      expenses: [
        ...short.expenses,
        {
          ...expenseLines[0],
          amount: 200,
          growth: "nominal" as const,
          id: 12,
          lastYear: null,
          pays: loan.id,
        },
      ],
    };

    expect(
      (
        await breaksOver([{ ...isa, balance: 52000 }, loan], {
          schedule: paying,
        })
      ).breaks.cut,
    ).toBe(34);
  });

  // Retiring on any net worth at all, the owner retires as the plan
  // opens, and the spending is cut as it is for one retiring at an age.
  it("searches the spending of a plan retiring on conditions", async () => {
    const onConditions = {
      ...planned,
      owners: [
        {
          ...working,
          retirement: [{ measure: "worth", of: "pounds", times: 0 } as const],
        },
      ],
    };

    expect(
      (await breaksOver([{ ...isa, balance: 40000 }], { plan: onConditions }))
        .breaks.cut,
    ).toBe(34);
  });

  // £100,000 at 5% straying 15% a year, drawn £12,000 a year over ten
  // years, lasts with no cut in some futures and needs one in others:
  // nine in ten of 40 is 36, which £100,000 falls short of with no cut
  // and £155,000 makes. £150,000 made it while each year's months grew
  // alike and falls a future short with them shared out unevenly, as
  // money drawn costs a little more of where a year ends.
  it("finds a cut nine in ten futures last with and fewer do a point under, nothing or less exactly where nine in ten last as the run counts them", async () => {
    const run = {
      plan: { ...planned, rate: 0.05, years: 10 },
      spread: { inflation: 0.02, rate: 0.15 },
    };
    for (const [balance, isNine] of [
      [100000, false],
      [155000, true],
    ] as const) {
      const saved = [{ ...isa, balance }];
      const lasting = (cut: number): number =>
        Array.from({ length: 40 }, (_, future) =>
          lastsTried(saved, short, { ...run, future, trial: { cut } }),
        ).filter(Boolean).length;
      const { breaks } = await breaksOver(saved, { ...run, count: 40 });
      const { lasted } = readingOf(
        futuresOf(saved, short, run).take(40).toArray(),
      );

      expect(breaks.cut).not.toBeNull();
      const cut = breaks.cut ?? 0;
      expect(lasted >= 36).toBe(isNine);
      expect(cut <= 0).toBe(isNine);
      expect(lasting(cut)).toBeGreaterThanOrEqual(36);
      expect(lasting(cut - 1)).toBeLessThan(36);
      expect(
        figuresOf(
          (await breaksOver(saved, { ...run, count: 40, lanes: 4 })).breaks,
        ),
      ).toStrictEqual(figuresOf(breaks));
    }
  });

  // £12,000 a year earned, under the personal allowance and the National
  // Insurance threshold alike, against the £12,000 a year spent, so a
  // year worked costs the savings nothing.
  const earning = {
    ...short,
    income: [
      {
        ...incomeLines[0],
        amount: 12000,
        bonus: 0,
        feeds: null,
        growth: "nominal" as const,
        lastYear: null,
        rsu: 0,
        sacrifice: 0,
      },
    ],
  };

  // Ten years from 34, so the plan ends at 44, retiring at 40.
  const tenYears = retiringAt({ ...planned, years: 10 }, 40);

  // £30,000 lasts two years retired, from 42, and not three, from 41;
  // the search finds 42 from the plan's own age where that lasts and
  // where it falls short.
  it("searches the run for the earliest age nine in ten futures last retiring at, spending as planned", async () => {
    const ageFor = async (
      retires: number,
    ): Promise<null | number | undefined> =>
      (
        await breaksOver([{ ...isa, balance: 30000 }], {
          plan: retiringAt(tenYears, retires),
          schedule: earning,
        })
      ).breaks.age;

    expect([await ageFor(43), await ageFor(40)]).toStrictEqual([42, 42]);
  });

  // £200,000 lasts all ten years retired; with nothing earned, £30,000
  // falls short at every age.
  it("reads the age the plan opens at where retiring then lasts, and null where working to the end falls short", async () => {
    expect(
      (
        await breaksOver([{ ...isa, balance: 200000 }], {
          plan: tenYears,
          schedule: earning,
        })
      ).breaks.age,
    ).toBe(34);
    expect(
      (await breaksOver([{ ...isa, balance: 30000 }], { plan: tenYears }))
        .breaks.age,
    ).toBeNull();
  });

  // Retiring on any net worth at all, or at 30, before the plan opens.
  it("searches the spending alone of an owner retiring on conditions or already retired", async () => {
    const onConditions = {
      ...planned,
      owners: [
        {
          ...working,
          retirement: [{ measure: "worth", of: "pounds", times: 0 } as const],
        },
      ],
    };
    const saved = [{ ...isa, balance: 40000 }];

    for (const on of [onConditions, retiringAt(planned, 30)]) {
      const { breaks } = await breaksOver(saved, { plan: on });

      expect(figuresOf(breaks)).toStrictEqual({ age: undefined, cut: 34 });
      expect(breaks).not.toHaveProperty("ages");
      expect(breaks.cuts).toHaveLength(1);
    }
  });

  // £35,000 at 5% straying 15% a year, earning as it spends until the
  // owner retires at 40, lasts in some futures and falls short in others,
  // fewer than nine in ten of 40 retiring then; £70,000 lasts in more.
  // Searched on one lane and on four, the search leaves the futures in
  // brackets that hang on the order they were tried in, and counted off
  // either, at every age from the plan's opening to its end, the count is
  // what trying every future at that age gives.
  it("finds an age nine in ten futures last retiring at and fewer do a year sooner, the plan's own or sooner exactly where nine in ten last as the run counts them, and counts every age off its brackets as trying each future there does", async () => {
    const run = {
      plan: { ...tenYears, rate: 0.05 },
      spread: { inflation: 0.02, rate: 0.15 },
    };
    for (const [balance, isNine] of [
      [35000, false],
      [70000, true],
    ] as const) {
      const saved = [{ ...isa, balance }];
      // Each future tried once at each age however often it is asked, so
      // the counts below cost no tries of their own.
      const verdicts = new Map<string, boolean>();
      const lastsAt = (trial: Trial, future: number): boolean => {
        const key = JSON.stringify([trial, future]);
        const hasLasted =
          verdicts.get(key) ??
          lastsTried(saved, earning, { ...run, future, trial });
        verdicts.set(key, hasLasted);
        return hasLasted;
      };
      const lasting = (age: number): number =>
        Array.from({ length: 40 }, (_, future) =>
          lastsAt({ age }, future),
        ).filter(Boolean).length;
      const { breaks } = await breaksOver(saved, {
        ...run,
        count: 40,
        schedule: earning,
      });
      const { lasted } = readingOf(
        futuresOf(saved, earning, run).take(40).toArray(),
      );

      expect(breaks.age).not.toBeNull();
      const age = breaks.age ?? 0;
      expect(lasted >= 36).toBe(isNine);
      expect(age <= 40).toBe(isNine);
      expect(lasting(age)).toBeGreaterThanOrEqual(36);
      expect(age === 34 || lasting(age - 1) < 36).toBe(true);
      const { breaks: fourLanes } = await breaksOver(saved, {
        ...run,
        count: 40,
        lanes: 4,
        schedule: earning,
      });
      const countAt = async (
        ages: Breaks["ages"],
        tried: number,
        lanes: number,
      ): Promise<number> => {
        expect(ages).toHaveLength(40);
        return (
          await lastingAt(ages ?? [], tried, {
            lanes,
            tried: async (trial, future) =>
              Promise.resolve(lastsAt(trial, future)),
          })
        ).lasted;
      };
      expect(figuresOf(fourLanes)).toStrictEqual(figuresOf(breaks));
      for (let tried = 34; tried <= 44; tried += 1) {
        expect(await countAt(breaks.ages, tried, 1)).toBe(lasting(tried));
        expect(await countAt(fourLanes.ages, tried, 4)).toBe(lasting(tried));
      }
      expect(await countAt(breaks.ages, age, 1)).toBeGreaterThanOrEqual(36);
      expect(age === 34 || (await countAt(breaks.ages, age - 1, 1)) < 36).toBe(
        true,
      );
    }
  });

  // £35,000 as above, where fewer than nine in ten last retiring at 40,
  // so the search tries later ages alone: each future lasting at 40
  // holds there or sooner and each falling short fails there or later,
  // all between the ends past the plan's ages, so the count at 40 tries
  // nothing and is the chance's own. At 38 it tries exactly the futures
  // lasting at 40, which no try has settled there, leaving the brackets
  // it was given as they were; asked again at 38 with the ones it hands
  // back, it tries none.
  it("reads the count at the plan's own age off the brackets, and tries only the futures they leave open at another, narrowing a copy", async () => {
    const run = {
      plan: { ...tenYears, rate: 0.05 },
      schedule: earning,
      spread: { inflation: 0.02, rate: 0.15 },
    };
    const saved = [{ ...isa, balance: 35000 }];
    const futures = futuresOf(saved, earning, run).take(40).toArray();
    const isLastingAt40 = futures.map(
      ({ fell, retired }) => fell === null && retired !== null,
    );
    const { breaks } = await breaksOver(saved, { ...run, count: 40 });
    const ages = breaks.ages ?? [];
    const before = structuredClone(ages);

    expect(ages.map(({ future }) => future)).toStrictEqual(
      futures.map((_, future) => future),
    );
    expect(
      ages.every(
        ({ fails, holds }) => fails >= 33 && fails < holds && holds <= 45,
      ),
    ).toBe(true);
    expect(ages.map(({ holds }) => holds <= 40)).toStrictEqual(isLastingAt40);
    expect(ages.map(({ fails }) => fails < 40)).toStrictEqual(isLastingAt40);
    expect(await countedAt(saved, ages, { ...run, age: 40 })).toStrictEqual({
      ages,
      lasted: readingOf(futures).lasted,
      tries: [],
    });
    const counted = await countedAt(saved, ages, { ...run, age: 38 });
    expect(counted.tries).toStrictEqual(
      isLastingAt40.flatMap((isLasting, future) => (isLasting ? [future] : [])),
    );
    expect(counted.tries.length).toBeGreaterThan(0);
    expect(ages).toStrictEqual(before);
    expect(counted.ages).not.toStrictEqual(before);
    expect(
      await countedAt(saved, counted.ages, { ...run, age: 38 }),
    ).toStrictEqual({ ...counted, tries: [] });
  });

  // Twelve futures as the search leaves them on the plan's spending,
  // each lasting with any cut from a least cut of its own, ten points
  // apart: the six lasting as planned needing from -55, past the range,
  // to -5, and the six falling short from 5 to 55, past it. So every cut
  // sampled but the plan's own leaves one open when it comes to be
  // counted, and so does a share nine in ten last on of 66%, and the
  // cuts tried, a lane at a time, run in the order they are counted.
  it("counts the plan's spending first, trying nothing there, then the dearer end and the cheaper, each side halved breadth first, and the share nine in ten last on last, between the shares sampled", async () => {
    const least = [-55, -45, -35, -25, -15, -5, 5, 15, 25, 35, 45, 55];
    const cuts = least.map((needed, future) => ({
      fails: needed <= 0 ? -51 : 0,
      future,
      holds: needed <= 0 ? 0 : 51,
    }));
    const before = structuredClone(cuts);
    const tries: number[] = [];
    const points = await lastingOn(
      { cut: 34, cuts },
      {
        lanes: 1,
        tried: async (trial, future) => {
          const at = "cut" in trial ? trial.cut : Number.NaN;
          tries.push(at);
          return Promise.resolve(at >= (least[future] ?? 0));
        },
      },
    );

    expect(tries.filter((at, index) => at !== tries[index - 1])).toStrictEqual([
      -50, 50, -30, -40, -20, -10, 20, 10, 30, 40, 34,
    ]);
    expect(points).toStrictEqual(
      [50, 40, 34, 30, 20, 10, 0, -10, -20, -30, -40, -50].map((cut) => ({
        cut,
        lasted: least.filter((needed) => needed <= cut).length,
      })),
    );
    expect(cuts).toStrictEqual(before);
  });

  // The same twelve futures, counted on one lane and on four, each told
  // after its try how much of the count is done, beside how many tries
  // have been asked by then: on one lane only its own, and on four some
  // with others still on their way.
  it("tells the count after every try how much of it is done, rising each time, the whole after the last try and at no other", async () => {
    const least = [-55, -45, -35, -25, -15, -5, 5, 15, 25, 35, 45, 55];
    const cuts = least.map((needed, future) => ({
      fails: needed <= 0 ? -51 : 0,
      future,
      holds: needed <= 0 ? 0 : 51,
    }));
    for (const lanes of [1, 4]) {
      let tries = 0;
      const told: { readonly done: number; readonly tries: number }[] = [];
      await lastingOn(
        { cut: 34, cuts },
        {
          lanes,
          onCounting: (done) => {
            told.push({ done, tries });
          },
          tried: async (trial, future) => {
            tries += 1;
            return Promise.resolve(
              "cut" in trial && trial.cut >= (least[future] ?? 0),
            );
          },
        },
      );
      const dones = told.map(({ done }) => done);

      expect(told).toHaveLength(tries);
      expect(told.every((each, index) => each.tries > index)).toBe(true);
      expect(told.some((each, index) => each.tries > index + 1)).toBe(
        lanes > 1,
      );
      expect(
        dones.slice(1).every((done, index) => done > (dones[index] ?? 1)),
      ).toBe(true);
      expect(dones.at(-1)).toBe(1);
      expect(dones.slice(0, -1).every((done) => done < 1)).toBe(true);
    }
  });

  // The ten-year plan retiring at 40, at 5% straying 15% a year on the
  // £12,000 a year spent, over 40 futures.
  const lastingRun = {
    plan: { ...tenYears, rate: 0.05 },
    spread: { inflation: 0.02, rate: 0.15 },
  };

  // The run's 40 futures and where they break, over the balance given in
  // the ISA, searched on the lanes given, one unless told otherwise; and
  // how one of them is tried, each future tried once at each value
  // however often it is asked, so a second search or count off the same
  // run costs no tries of its own.
  async function searchedOver(
    balance: number,
    lanes = 1,
  ): Promise<{
    readonly breaks: Breaks;
    readonly futures: readonly Future[];
    readonly lastsAt: (trial: Trial, future: number) => boolean;
  }> {
    const saved = [{ ...isa, balance }];
    const verdicts = new Map<string, boolean>();
    const lastsAt = (trial: Trial, future: number): boolean => {
      const key = JSON.stringify([trial, future]);
      const hasLasted =
        verdicts.get(key) ??
        lastsTried(saved, short, { ...lastingRun, future, trial });
      verdicts.set(key, hasLasted);
      return hasLasted;
    };
    const futures = futuresOf(saved, short, lastingRun).take(40).toArray();
    const breaks = await breaksIn(futures, lastingRun.plan, {
      lanes,
      tried: async (trial, future) => Promise.resolve(lastsAt(trial, future)),
    });
    return { breaks, futures, lastsAt };
  }

  // £100,000 lasts on 66% of the spending, between the shares sampled.
  // Counted off the brackets the cut search leaves, searched and counted
  // on one lane and on four, every share reads what trying every future
  // there gives.
  it("counts the futures lasting on each share of the spending off the cut search's brackets as trying each future there does, the plan's own trying none, and nine in ten or more on the share nine in ten last on", async () => {
    const { breaks, futures, lastsAt } = await searchedOver(100000);
    const before = structuredClone(breaks.cuts);
    const tries: Trial[] = [];
    const countOn = async (
      searched: Breaks,
      lanes: number,
    ): Promise<Awaited<ReturnType<typeof lastingOn>>> =>
      lastingOn(searched, {
        lanes,
        tried: async (trial, future) => {
          tries.push(trial);
          return Promise.resolve(lastsAt(trial, future));
        },
      });
    const lasting = (cut: number): number =>
      futures.filter((_, future) => lastsAt({ cut }, future)).length;

    const points = await countOn(breaks, 1);

    expect(breaks.cut).toBe(34);
    expect(breaks.cuts).toHaveLength(40);
    expect(points.map(({ cut }) => cut)).toStrictEqual([
      50, 40, 34, 30, 20, 10, 0, -10, -20, -30, -40, -50,
    ]);
    for (const { cut, lasted } of points) {
      expect(lasted).toBe(lasting(cut));
    }
    expect(points.find(({ cut }) => cut === 0)?.lasted).toBe(
      readingOf(futures).lasted,
    );
    expect(points.find(({ cut }) => cut === 34)?.lasted).toBeGreaterThanOrEqual(
      36,
    );
    expect(tries).not.toContainEqual({ cut: 0 });
    expect(tries.every((trial) => "cut" in trial)).toBe(true);
    expect(breaks.cuts).toStrictEqual(before);
    const { breaks: fourLanes } = await searchedOver(100000, 4);
    expect(await countOn(fourLanes, 4)).toStrictEqual(points);
  });

  // £40,000 falls short even on half the spending, and £250,000 lasts
  // even on half as much again, the dearest share sampled: neither adds
  // a share to the ones sampled, every ten points from 50% to 150%.
  it("adds no share to the ones sampled where nine in ten fall short even on half the spending, or last on a share sampled", async () => {
    for (const [balance, cut] of [
      [40000, null],
      [250000, -deepestCut],
    ] as const) {
      const { breaks, futures, lastsAt } = await searchedOver(balance);
      const points = await lastingOn(breaks, {
        lanes: 1,
        tried: async (trial, future) => Promise.resolve(lastsAt(trial, future)),
      });

      expect(breaks.cut).toBe(cut);
      expect(points.map((point) => point.cut)).toStrictEqual(
        Array.from({ length: 11 }, (_, step) => deepestCut - 10 * step),
      );
      expect(points.find((point) => point.cut === 0)?.lasted).toBe(
        readingOf(futures).lasted,
      );
    }
  });

  // Born in 1962, 64 as the plan opens and paid the State Pension from
  // 67, in 2029, on eight years through 2024/25 and one more for each
  // year worked before retiring: retiring at 64 counts nine, which earn
  // nothing, at 65 ten, £3,585 a year, at 66 eleven, £3,944, and from 67
  // twelve, £4,302. Spending £12,000 a year for ten years with nothing
  // else coming in, the seven years paid decide it: £100,000 lasts
  // retiring at 65 on a line retiring at 64 does not pay, and £91,000
  // lasts at 67 and not at 66, on less than 67 pays.
  it("makes each owner's State Pension again at every age it tries", async () => {
    const older = {
      ...tenYears,
      born: 1962,
      owners: [
        { ...working, born: 1962, qualifiedThrough: 2024, qualifyingYears: 8 },
      ],
    };
    const ageFor = async (
      retires: number,
      balance: number,
    ): Promise<null | number | undefined> => {
      const plan = retiringAt(older, retires);
      return (
        await breaksOver([{ ...isa, balance }], {
          plan,
          schedule: {
            ...short,
            income: plan.owners.flatMap((owner) =>
              statePensionLines(owner, plan),
            ),
          },
        })
      ).breaks.age;
    };

    expect(await ageFor(64, 100000)).toBe(65);
    expect(await ageFor(67, 91000)).toBe(67);
  });
});

describe("futureOf", () => {
  // From 34 in 2026 over two years, at no growth and no inflation, with
  // £100,000 in an ISA and nothing coming in: £2,000 a month spent
  // until retirement and £1,000 after it, each line tied there.
  const plan = {
    born: 1992,
    from: 2026,
    inflation: 0,
    month: 0,
    owners: [working],
    rate: 0,
    retires: 37,
    years: 2,
  };
  const isa: Account = {
    balance: 100000,
    growth: { kind: "fixed", rate: 0 },
    id: 1,
    kind: "tax-free",
    name: "ISA",
    owner: 1,
  };
  const [line] = expenseLines;
  const lines = {
    expenses: [
      { ...line, amount: 2000, endsAt: "retirement", lastYear: 2028 },
      {
        ...line,
        amount: 1000,
        firstYear: 2029,
        id: 2,
        lastYear: null,
        startsAt: "retirement",
      },
    ],
    income: [],
  } as const;

  // The owner retiring on the plan's net worth.
  function retiringOn(pounds: number): typeof plan {
    return {
      ...plan,
      owners: [
        {
          ...working,
          retirement: [{ measure: "worth", of: "pounds", times: pounds }],
        },
      ],
    };
  }

  function futureFor(planned: typeof plan): Future {
    const run = { accounts: [isa], plan: planned, schedule: lines };
    return futureOf(project([isa], lines, planned), run);
  }

  // Any net worth at all is reached as the plan opens, so the owner
  // retires at once and every year spends what retirement does; ten
  // million never is, and every year spends what work does.
  it("reads the year the owner retired in and measures each year by the lines as the run carried them", () => {
    const retired = futureFor(retiringOn(0));
    const toTheEnd = futureFor(retiringOn(10000000));

    expect(retired.retired).toBe(2026);
    expect(retired.measured.map(({ expenses }) => expenses)).toStrictEqual([
      12000, 12000, 12000,
    ]);
    expect(toTheEnd.retired).toBeNull();
    expect(toTheEnd.measured.map(({ expenses }) => expenses)).toStrictEqual([
      24000, 24000, 24000,
    ]);
    expect(futureFor(plan).retired).toBe(2029);
  });

  // A home worth £400,000 owing £108,000 as 2027 opens moves to one
  // costing £500,000 and £15,000 of duty, borrowing the £223,000 the
  // sale leaves short at £1,858.33 a month: a year's expenses are the
  // old mortgage's £12,000 until then and the new one's £22,300 from
  // the year it is taken out.
  it("measures each year from a move over the mortgage it took out", () => {
    const house: Account = {
      balance: 400000,
      bought: { month: { month: 9, year: 2021 }, price: 380000 },
      growth: { kind: "fixed", rate: 0 },
      id: 2,
      kind: "house",
      move: {
        at: 1,
        mortgage: { loanToValue: 0.9, rate: 0, term: 10 },
        price: 500000,
        year: 2027,
      },
      name: "Home",
    };
    const loan: Account = {
      balance: -120000,
      growth: { kind: "fixed", rate: 0 },
      id: 3,
      kind: "debt",
      name: "Home mortgage",
      secures: house.id,
    };
    const accounts = [isa, house, loan];
    const paying = {
      expenses: [{ ...line, amount: 1000, lastYear: null, pays: loan.id }],
      income: [],
    };
    const future = futureOf(project(accounts, paying, plan), {
      accounts,
      plan,
      schedule: paying,
    });

    expect(future.measured.map(({ expenses }) => expenses)).toStrictEqual([
      12000, 22300, 22300,
    ]);
  });
});

describe("gradingOf", () => {
  // Born in 1970 and retiring at 60, in 2030, the fifth of the plan's
  // years; the plan ends in 2036, so retirement runs six years, its two
  // fifths to 2032.4 and its four to 2034.8.
  const plan = {
    born: 1970,
    from: 2026,
    inflation: 0,
    month: 0,
    owners: [{ ...working, born: 1970, retires: 60 }],
    rate: 0,
    retires: 60,
    years: 10,
  };

  // The plan at its own rates, worth £100,000 as its owner retires and
  // less either side of it.
  const projected: Future = {
    fell: null,
    measured: worthOf([
      50000, 60000, 70000, 80000, 100000, 90000, 80000, 70000, 60000, 50000,
      40000,
    ]),
    ranOut: null,
    retired: 2030,
  };

  // Over fifteen years of retirement the fifths land on whole years, six
  // and twelve in, which fifths taken in fractions of a year would
  // round a year late.
  it("draws the lines at the plan's worth as its owner retires and at fifths of retirement", () => {
    expect(gradingOf(projected, plan)).toStrictEqual({
      almost: 2035,
      comfortable: 50000,
      middle: 2033,
      surplus: 300000,
    });
    expect(gradingOf(projected, { ...plan, years: 19 })).toMatchObject({
      almost: 2042,
      middle: 2036,
    });
  });

  // Retiring at 80, in 2050, is past the plan's end, so its own ten years
  // are divided, two fifths in by 2030 and four by 2034, and its worth
  // read at its last year, £40,000, as they are where its retirement on
  // conditions is never reached at its own rates. Retiring in 2010 is
  // before its start, so retirement counts from 2026, with the same
  // fifths, and its worth is read at its first year, £50,000.
  it("divides the plan's own years where it ends before retiring or never retires, and counts a retirement begun from its start", () => {
    const pastTheEnd = {
      almost: 2034,
      comfortable: 20000,
      middle: 2030,
      surplus: 120000,
    };

    expect(gradingOf({ ...projected, retired: 2050 }, plan)).toStrictEqual(
      pastTheEnd,
    );
    expect(gradingOf({ ...projected, retired: null }, plan)).toStrictEqual(
      pastTheEnd,
    );
    expect(gradingOf({ ...projected, retired: 2010 }, plan)).toStrictEqual({
      almost: 2034,
      comfortable: 25000,
      middle: 2030,
      surplus: 150000,
    });
  });

  // Owing £100,000 at retirement, the plan is graded against the £50,000
  // it is worth today; worth nothing at retirement and owing today, it is
  // graded against nothing rather than the debt, so the lines meet
  // rather than cross.
  it("grades against today's worth where the plan is worth nothing at retirement, and never against less than nothing", () => {
    const owing = (today: number, retiring: number): Future => ({
      ...projected,
      measured: projected.measured.map((each, year) => {
        if (year === 0) {
          return { ...each, worth: today };
        }
        return year === 4 ? { ...each, worth: retiring } : each;
      }),
    });

    expect(gradingOf(owing(50000, -100000), plan)).toMatchObject({
      comfortable: 25000,
      surplus: 150000,
    });
    expect(gradingOf(owing(-10000, 0), plan)).toMatchObject({
      comfortable: 0,
      surplus: 0,
    });
  });

  it("reads a plan holding no years as worth nothing", () => {
    expect(gradingOf({ ...projected, measured: [] }, plan)).toMatchObject({
      comfortable: 0,
      surplus: 0,
    });
  });
});

describe("marketsOf", () => {
  // Born in 1992, 34 as the plan opens in January 2026, with prices
  // still and nothing coming in or going out, so an ISA on the plan
  // rate is worth each year what the year before left it, grown by the
  // year's return alone, to the pound a balance is kept to.
  const planned = {
    born: 1992,
    from: 2026,
    inflation: 0,
    month: 0,
    owners: [working],
    rate: 0.05,
    retires: 92,
    years: 4,
  };

  const isa: Account = {
    balance: 30000,
    growth: { kind: "plan" },
    id: 1,
    kind: "tax-free",
    name: "ISA",
    owner: 1,
  };

  const nothing: Schedule = { expenses: [], income: [] };

  const spread = { inflation: 0, rate: 0.14 };

  // What each year of a future grew the ISA by, read off what it is
  // worth entering that year and the next.
  function grownIn({ measured }: Future): number[] {
    return measured
      .slice(1)
      .map(({ worth }, year) => worth / (measured[year]?.worth ?? 0) - 1);
  }

  // What the months given compound to.
  function compounded(months: readonly number[]): number {
    return months.reduce((grown, month) => grown * (1 + month), 1) - 1;
  }

  it.each([{ seed: undefined }, { seed: 7 }])(
    "reads back the years a future at each place in the run was carried along, from the seed $seed",
    ({ seed }) => {
      const run = {
        plan: planned,
        spread,
        ...(seed !== undefined && { seed }),
      };
      const futures = futuresOf([isa], nothing, run).take(3).toArray();

      const read = futures.map((_, future) => marketsOf({ ...run, future }));

      expect(read.map(({ rate }) => rate.length)).toStrictEqual([4, 4, 4]);
      expect(new Set(read.map(({ rate }) => rate[0])).size).toBe(3);

      futures.forEach((future, place) => {
        grownIn(future).forEach((grown, year) => {
          expect(grown).toBeCloseTo(read[place]?.rate[year] ?? Number.NaN, 4);
        });
      });
    },
  );

  // Opening in September, the plan holds the first year's last four
  // months alone, so the ISA grows by those four entering 2027, and by
  // each later year's twelve after.
  it("reads back the months the run carried a future along, twelve a year from January", () => {
    const september = { ...planned, month: 8 };
    const [future] = futuresOf([isa], nothing, { plan: september, spread })
      .take(1)
      .toArray();

    const { months } = marketsOf({ future: 0, plan: september, spread });

    expect(months).toHaveLength(48);
    expect(future === undefined ? [] : grownIn(future)).toStrictEqual(
      [
        months.slice(8, 12),
        months.slice(12, 24),
        months.slice(24, 36),
        months.slice(36, 48),
      ].map((year): unknown => expect.closeTo(compounded(year), 4)),
    );
  });

  it("draws other years from another seed", () => {
    expect(
      marketsOf({ future: 0, plan: planned, seed: 7, spread }).rate,
    ).not.toStrictEqual(marketsOf({ future: 0, plan: planned, spread }).rate);
  });

  // marketsOf preserves bespoke per-account annual and monthly returns,
  // and monthsAlong carries bespoke accounts along their own monthly draws.
  it("preserves bespoke per-account annual and monthly returns in marketsOf and monthsAlong", () => {
    const bespokePlan = { ...planned, accountRates: { 1: { rate: 0.09 } } };
    const bespokeSpread = {
      accountSpreads: { 1: { rate: 0.2 } },
      inflation: 0,
      rate: 0.14,
    };
    const markets = marketsOf({
      future: 0,
      plan: bespokePlan,
      spread: bespokeSpread,
    });
    const accountPath = markets.accounts?.[1];

    expect(accountPath?.rate).toHaveLength(4);
    expect(accountPath?.months).toHaveLength(48);
    expect(compounded((accountPath?.months ?? []).slice(0, 12))).toBeCloseTo(
      accountPath?.rate[0] ?? Number.NaN,
      10,
    );

    const [reached] = monthsAlong([isa], nothing, {
      months: 3,
      plan: bespokePlan,
      spread: bespokeSpread,
    })
      .take(1)
      .toArray();
    const expected =
      isa.balance * (1 + compounded((accountPath?.months ?? []).slice(0, 3)));
    expect(reached?.[0]?.balance).toBeCloseTo(expected, 8);
  });
});

describe("outcomeOf", () => {
  // More than £300,000 left is a large surplus, £50,000 and on
  // comfortable, and under that barely; falling short in 2035 and on
  // almost made it, in 2033 and 2034 the middle, and before that early.
  const grading = {
    almost: 2035,
    comfortable: 50000,
    middle: 2033,
    surplus: 300000,
  };

  it.each([
    { fell: null, left: 300001, outcome: "surplus" },
    { fell: null, left: 50000, outcome: "comfortable" },
    { fell: null, left: 49999, outcome: "barely" },
    { fell: 2035, left: 0, outcome: "almost" },
    { fell: 2033, left: 0, outcome: "middle" },
    { fell: 2032, left: 0, outcome: "early" },
  ] as const)(
    "grades a future falling short in $fell and leaving £$left as $outcome",
    ({ fell, left, outcome }) => {
      expect(
        outcomeOf(
          { fell, measured: worthOf([0, left]), ranOut: fell, retired: 2030 },
          grading,
        ),
      ).toBe(outcome);
    },
  );
});

describe("outcomesOf", () => {
  const grading = {
    almost: 2035,
    comfortable: 50000,
    middle: 2033,
    surplus: 300000,
  };

  function lasting(left: number): Future {
    return {
      fell: null,
      measured: worthOf([0, left]),
      ranOut: null,
      retired: 2030,
    };
  }

  function short(fell: number, ranOut: null | number = fell): Future {
    return { fell, measured: worthOf([0, 0]), ranOut, retired: 2030 };
  }

  // More than £300,000 is a large surplus, £300,000 itself and down to
  // £50,000 comfortable, and under that barely. 2035 and on almost made
  // it, 2033 and 2034 the middle, and before that early. Drawing a
  // pension early in 2035 is graded as falling short then.
  it("grades what lasted by what it leaves and what fell short by when", () => {
    expect(
      outcomesOf(
        [
          lasting(300001),
          lasting(300000),
          lasting(50000),
          lasting(49999),
          short(2035),
          short(2035, null),
          short(2034),
          short(2033),
          short(2032),
          short(2028),
        ],
        grading,
      ),
    ).toStrictEqual({
      almost: 2,
      barely: 1,
      comfortable: 2,
      early: 2,
      middle: 2,
      surplus: 1,
    });
  });

  it("reads a future holding no years as holding nothing", () => {
    expect(
      outcomesOf([{ ...lasting(0), measured: [] }], grading),
    ).toMatchObject({ barely: 1 });
  });

  // Never retiring, a future leaving a large surplus fell short before
  // retirement all the same.
  it("grades a future whose owner never retired as falling short early", () => {
    expect(
      outcomesOf([{ ...lasting(1000000), retired: null }], grading),
    ).toMatchObject({ early: 1, surplus: 0 });
  });
});

describe("readingOf", () => {
  // A future falling short in the year given, running out in the year
  // given, and worth what is given entering the plan's last year.
  function future(
    fell: null | number,
    ranOut: null | number,
    end: number,
  ): Future {
    return { fell, measured: worthOf([100000, end]), ranOut, retired: 2030 };
  }

  // Ten futures: seven last; one runs out in 2060, one draws a pension
  // early in 2040 and then runs out in 2070, and one only draws early,
  // in 2045. The chance is 70%, give or take Wilson's 1.96 / (1 + 1.96²
  // / 10) × √(0.7 × 0.3 / 10 + 1.96² / 400), 24.8 points; the first ran
  // out in 2060, and so had
  // the lower half of the two; and the sixth of the ends in order, the
  // middle one, is £500,000.
  it("counts what lasted, ran out and drew early, and reads when the run turns and what the middle future holds", () => {
    const futures = [
      future(null, null, 500000),
      future(null, null, 300000),
      future(2060, 2060, 0),
      future(2040, 2070, 0),
      future(2045, null, 200000),
      future(null, null, 400000),
      future(null, null, 600000),
      future(null, null, 700000),
      future(null, null, 800000),
      future(null, null, 900000),
    ];

    expect(readingOf(futures)).toStrictEqual({
      chance: 0.7,
      early: 1,
      firstRanOut: 2060,
      halfRanOut: 2060,
      lasted: 7,
      margin:
        (1.96 / (1 + 1.96 ** 2 / 10)) *
        Math.sqrt((0.7 * 0.3) / 10 + 1.96 ** 2 / 400),
      middle: 500000,
      ranOut: 2,
      run: 10,
      unretired: 0,
    });
  });

  // Of four futures, one lasts, one runs out, and two never see their
  // owner retire: one of them working to the end, which is no lasting,
  // and one drawing a pension early first, which is counted as that.
  it("counts a future whose owner never retired apart, as falling short", () => {
    expect(
      readingOf([
        future(null, null, 100000),
        future(2040, 2040, 0),
        { ...future(null, null, 900000), retired: null },
        { ...future(2045, null, 0), retired: null },
      ]),
    ).toMatchObject({
      chance: 0.25,
      early: 1,
      lasted: 1,
      ranOut: 1,
      unretired: 1,
    });
  });

  // A thousand futures all lasting are not certain to: Wilson's range
  // still runs 0.19 of a point below them.
  it("gives a run that all lasted a range all the same", () => {
    const lasting = Array.from({ length: 1000 }, (): Future => ({
      fell: null,
      measured: worthOf([1]),
      ranOut: null,
      retired: 2030,
    }));

    expect(readingOf(lasting).margin).toBeCloseTo(0.0019134, 6);
  });

  it("reads a run of none as nothing at all, and a future holding no years as holding nothing", () => {
    expect(readingOf([])).toStrictEqual({
      chance: 0,
      early: 0,
      firstRanOut: null,
      halfRanOut: null,
      lasted: 0,
      margin: 0,
      middle: 0,
      ranOut: 0,
      run: 0,
      unretired: 0,
    });
    expect(
      readingOf([{ fell: null, measured: [], ranOut: null, retired: 2030 }])
        .middle,
    ).toBe(0);
  });
});

describe("reachedIn", () => {
  const [, , firstMillion, independence] = milestones;
  const plan = { from: 2026 };

  // Worth £900,000 entering 2026, a million entering 2027 and £1,100,000
  // entering 2028, the first million is reached in 2027; nothing is
  // spent or owed, so independence is reached at once.
  it("reads the first year the goal's conditions all hold, or null where they never do", () => {
    const future: Future = {
      fell: null,
      measured: worthOf([900000, 1000000, 1100000]),
      ranOut: null,
      retired: null,
    };

    expect(reachedIn(future, firstMillion, plan)).toBe(2027);
    expect(reachedIn(future, independence, plan)).toBe(2026);
    expect(
      reachedIn(
        { ...future, measured: worthOf([900000, 950000]) },
        firstMillion,
        plan,
      ),
    ).toBeNull();
  });

  it("reads the first year it holds, whatever the years after it do", () => {
    expect(
      reachedIn(
        {
          fell: null,
          measured: worthOf([0, 1000000, 0]),
          ranOut: null,
          retired: null,
        },
        firstMillion,
        plan,
      ),
    ).toBe(2027);
  });

  // From 34 in 2026, 36 is reached in 2028, whatever the future holds.
  it("reads the year an age is reached in off the future's ages", () => {
    const atAge = (times: number): Milestone => ({
      ...firstMillion,
      conditions: [{ measure: "age", of: "years", times }],
    });
    const future: Future = {
      fell: null,
      measured: worthOf([0, 0, 0]),
      ranOut: null,
      retired: null,
    };

    expect(reachedIn(future, atAge(36), plan)).toBe(2028);
    expect(reachedIn(future, atAge(37), plan)).toBeNull();
  });
});

// Ten futures over twelve years, the nth reaching a million entering
// 2030 + n for the first eight and the last two never: the earliest 5%
// and 10% have by 2030, the first of them; the earliest 25% by 2032,
// the third; half by 2034, the fifth; four in five by 2037, the eighth;
// and nine in ten never have.
const reaching = Array.from({ length: 10 }, (_, nth): Future => ({
  fell: null,
  measured: worthOf(
    Array.from({ length: 12 }, (_, offset) =>
      nth < 8 && offset >= 4 + nth ? 1000000 : 0,
    ),
  ),
  ranOut: null,
  retired: nth < 8 ? 2030 + nth : null,
}));

describe("reachedBy", () => {
  const [, , firstMillion] = milestones;
  const plan = { from: 2026 };

  it("reads the year by which the share of the run has reached the goal, or null where fewer ever do", () => {
    expect(
      [0.05, 0.1, 0.25, 0.5, 0.8, 0.9].map((share) =>
        reachedBy(reaching, firstMillion, { plan, share }),
      ),
    ).toStrictEqual([2030, 2030, 2032, 2034, 2037, null]);
  });

  it("reaches nothing over a run of none", () => {
    expect(reachedBy([], firstMillion, { plan, share: 0.5 })).toBeNull();
  });
});

describe("markersIn", () => {
  const [kidsLeave, , firstMillion] = milestones;
  // Born in 1992, from 2026 over eleven years and retiring at 61, in
  // 2053, past the plan's end; the children leave home at 48, in 2040,
  // past it too.
  const planned = {
    born: 1992,
    from: 2026,
    inflation: 0,
    month: 0,
    owners: [...owners],
    rate: 0,
    retires: 61,
    years: 11,
  };
  const retirement = { id: "retirement", name: "Retirement", year: 2053 };

  it("places a milestone reached at an age where the plan lays it, and one reached when conditions hold in the year by which half the futures have, in the order their years come", () => {
    expect(
      markersIn(reaching, [kidsLeave, firstMillion], planned),
    ).toStrictEqual([
      { id: 9, name: "First million", year: 2034 },
      { id: 7, name: "Kids leave home", year: 2040 },
      retirement,
    ]);
  });

  it("leaves out one fewer than half the futures ever reach, and every one reached when conditions hold over a run of none", () => {
    const twoMillion: Milestone = {
      ...firstMillion,
      conditions: [{ measure: "worth", of: "pounds", times: 2000000 }],
    };

    expect(markersIn(reaching, [twoMillion], planned)).toStrictEqual([
      retirement,
    ]);
    expect(markersIn([], [kidsLeave, firstMillion], planned)).toStrictEqual([
      { id: 7, name: "Kids leave home", year: 2040 },
      retirement,
    ]);
  });

  // Retiring on financial independence, the owner retires in 2030 + n
  // in the nth future for the first eight and never in the last two, so
  // half have by 2034; and over the same futures given another one, a
  // future in which they retire, fewer than half have by any year.
  it("places a retirement on conditions in the year by which half the futures retired, and leaves it out where fewer ever do", () => {
    const [, , , independence] = milestones;
    const onConditions = {
      ...planned,
      owners: [{ ...owners[0], retirement: independence.conditions }],
      retires: 51,
    };

    expect(markersIn(reaching, [kidsLeave], onConditions)).toStrictEqual([
      { ...retirement, year: 2034 },
      { id: 7, name: "Kids leave home", year: 2040 },
    ]);
    expect(
      markersIn(
        reaching.map((future, nth) =>
          nth < 6 ? { ...future, retired: null } : future,
        ),
        [],
        onConditions,
      ),
    ).toStrictEqual([]);
  });
});

describe("yearsIn", () => {
  const span = { from: 2026, years: 2 };

  // Ten futures, the nth worth n thousand pounds entering 2026, twice
  // that entering 2027 and three times entering 2028, whatever they
  // save; the first runs out in 2027 and the second in 2028, and the
  // third only draws a pension early in 2027. So the bottom tenth and
  // quarter are the second and third in order, the middle the sixth,
  // and the top quarter and tenth the eighth and ninth.
  it("lays a run on the plan's years, reading the spread of its worth and counting what has run out", () => {
    const futures = Array.from({ length: 10 }, (_, nth): Future => ({
      fell: [2027, 2028, 2027][nth] ?? null,
      measured: worthOf([1000 * nth, 2000 * nth, 3000 * nth]),
      ranOut: [2027, 2028][nth] ?? null,
      retired: 2084,
    }));

    expect(yearsIn(futures, span)).toStrictEqual([
      {
        bottomQuarter: 2000,
        bottomTenth: 1000,
        middle: 5000,
        outOfMoney: 0,
        topQuarter: 7000,
        topTenth: 8000,
        year: 2026,
      },
      {
        bottomQuarter: 4000,
        bottomTenth: 2000,
        middle: 10000,
        outOfMoney: 1,
        topQuarter: 14000,
        topTenth: 16000,
        year: 2027,
      },
      {
        bottomQuarter: 6000,
        bottomTenth: 3000,
        middle: 15000,
        outOfMoney: 2,
        topQuarter: 21000,
        topTenth: 24000,
        year: 2028,
      },
    ]);
  });

  it("reads a run of none as worth nothing in every year, and a future with no point for a year as worth nothing in it", () => {
    expect(
      yearsIn([], span).map(({ middle, year }) => [year, middle]),
    ).toStrictEqual([
      [2026, 0],
      [2027, 0],
      [2028, 0],
    ]);
    expect(
      yearsIn(
        [{ fell: null, measured: [], ranOut: null, retired: 2084 }],
        span,
      ).map(({ middle }) => middle),
    ).toStrictEqual([0, 0, 0]);
  });
});

describe("sensitivity trials and factors", () => {
  const owner = { ...owners[0], born: 1986, id: 1, retirement: atAge(60) };
  const partner = {
    ...owners[0],
    born: 1988,
    id: 2,
    name: "Alex",
    retirement: atAge(50),
  };
  const basePlan: Plan = {
    born: owner.born,
    from: 2026,
    inflation: 0.025,
    month: 0,
    owners: [owner],
    rate: 0.06,
    retires: 60,
    years: 45,
  };
  const zeroSpread: Spread = { inflation: 0, rate: 0 };
  const activeSpread: Spread = { inflation: 0.015, rate: 0.12 };
  const isa: Account = {
    balance: 200_000,
    growth: { kind: "plan" },
    id: 10,
    kind: "tax-free",
    name: "ISA",
    owner: owner.id,
  };
  const fixedCash: Account = {
    balance: 200_000,
    growth: { kind: "fixed", rate: 0.03 },
    id: 11,
    kind: "cash",
    name: "Cash",
  };
  const living = {
    ...expenseLines[0],
    amount: 20_000,
    cadence: "year" as const,
    endsAfter: 0,
    endsAt: null,
    firstYear: 2026,
    growth: "inflation" as const,
    id: 20,
    lastMonth: null,
    lastYear: null,
    name: "Living",
    startsAt: null,
  };
  const salary = {
    ...incomeLines[0],
    amount: 45_000,
    bonus: 5_000,
    cadence: "year" as const,
    endsAfter: 0,
    endsAt: null,
    feeds: null,
    firstYear: 2026,
    growth: "inflation" as const,
    id: 30,
    kind: "employment" as const,
    lastMonth: null,
    lastYear: null,
    match: 0,
    name: "Salary",
    owner: owner.id,
    rsu: 2_000,
    sacrifice: 0,
    startsAt: null,
  };

  describe("lastsTried sensitivity variants", () => {
    it("shifts portfolio return across plan, glide path and bespoke rates without changing plan-rate debt terms", () => {
      // Retired owner drawing £18k/yr from £255k over 20 years at 6%
      // vs 2.5% inflation: at +1pp it lasts, at -1pp it runs out across
      // plain plan.rate, plan.byYear, and bespoke accountRates (flat & glided).
      const plainPlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(40) }],
        rate: 0.06,
        retires: 40,
        years: 20,
      };
      const glidedPlan: Plan = {
        ...plainPlan,
        byYear: Array.from({ length: 20 }, () => 0.06),
      };
      const bespokeFlatPlan: Plan = {
        ...plainPlan,
        accountRates: { [isa.id]: { rate: 0.06 } },
        rate: 0.01,
      };
      const bespokeGlidedPlan: Plan = {
        ...plainPlan,
        accountRates: {
          [isa.id]: {
            byYear: Array.from({ length: 20 }, () => 0.06),
            rate: 0.01,
          },
        },
        rate: 0.01,
      };
      const schedule: Schedule = {
        expenses: [{ ...living, amount: 18_000 }],
        income: [],
      };
      const saved: Account[] = [{ ...isa, balance: 255_000 }];

      for (const variant of [
        plainPlan,
        glidedPlan,
        bespokeFlatPlan,
        bespokeGlidedPlan,
      ]) {
        expect(
          lastsTried(saved, schedule, {
            future: 0,
            plan: variant,
            spread: zeroSpread,
            trial: { rate: 0.01 },
          }),
        ).toBe(true);
        expect(
          lastsTried(saved, schedule, {
            future: 0,
            plan: variant,
            spread: zeroSpread,
            trial: { rate: -0.01 },
          }),
        ).toBe(false);
      }

      // A debt on the plan rate must keep run.plan.rate unchanged when
      // shifting portfolio returns: with a fixed-rate cash account and a
      // plan-rate loan, a +50pp portfolio return shift does not alter
      // debt interest or whether the cash covers repayments.
      const debt: Account = {
        balance: -10_000,
        contribution: { amount: 120, cadence: "month", kind: "fixed" },
        growth: { kind: "plan" },
        id: 12,
        kind: "debt",
        name: "Loan",
      };
      const shortPlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(40) }],
        retires: 40,
        years: 10,
      };
      const cashOnly: Account[] = [{ ...fixedCash, balance: 11_500 }, debt];
      const emptySchedule: Schedule = { expenses: [], income: [] };
      const hasBaseLasted = lastsTried(cashOnly, emptySchedule, {
        future: 0,
        plan: shortPlan,
        spread: zeroSpread,
        trial: { rate: 0 },
      });

      expect(hasBaseLasted).toBe(true);
      expect(
        lastsTried(cashOnly, emptySchedule, {
          future: 0,
          plan: shortPlan,
          spread: zeroSpread,
          trial: { rate: 0.5 },
        }),
      ).toBe(true);
      expect(
        lastsTried(cashOnly, emptySchedule, {
          future: 0,
          plan: shortPlan,
          spread: zeroSpread,
          trial: { rate: -2 },
        }),
      ).toBe(true);
    });

    it("holds real portfolio returns invariant under inflation shifts across stochastic futures while exposing nominal friction", () => {
      // Pure real plan: two plan-rate ISAs (one exercising plan.byYear,
      // one exercising bespoke accountRates) + inflation-linked expense,
      // no tax or nominal accounts. Under Fisher scaling, shifting
      // inflation by +3pp / -2pp keeps every future's verdict identical.
      const isaGlided: Account = { ...isa, balance: 107_500, id: 10 };
      const isaBespoke: Account = { ...isa, balance: 107_500, id: 14 };
      const retiredPlan: Plan = {
        ...basePlan,
        accountRates: { [isaBespoke.id]: { rate: 0.055 } },
        byYear: Array.from({ length: 15 }, () => 0.055),
        owners: [{ ...owner, retirement: atAge(40) }],
        rate: 0.055,
        retires: 40,
        years: 15,
      };
      const realSchedule: Schedule = {
        expenses: [{ ...living, amount: 17_000 }],
        income: [],
      };
      const saved: Account[] = [isaGlided, isaBespoke];
      let lastedCount = 0;

      for (let future = 0; future < 40; future += 1) {
        const hasBaselineLasted = lastsTried(saved, realSchedule, {
          future,
          plan: retiredPlan,
          spread: activeSpread,
          trial: { inflation: 0 },
        });
        if (hasBaselineLasted) {
          lastedCount += 1;
        }
        expect(
          lastsTried(saved, realSchedule, {
            future,
            plan: retiredPlan,
            spread: activeSpread,
            trial: { inflation: 0.03 },
          }),
        ).toBe(hasBaselineLasted);
        expect(
          lastsTried(saved, realSchedule, {
            future,
            plan: retiredPlan,
            spread: activeSpread,
            trial: { inflation: -0.02 },
          }),
        ).toBe(hasBaselineLasted);
      }

      // Confirm the fixture is genuinely borderline so an additive
      // inflation shift (instead of Fisher scaling) would flip verdicts.
      expect(lastedCount).toBeGreaterThan(8);
      expect(lastedCount).toBeLessThan(32);

      // Fixed nominal cash account vs inflation-linked spending: higher
      // inflation erodes real purchasing power and flips lasting to false.
      const cashSaved: Account[] = [{ ...fixedCash, balance: 235_000 }];

      expect(
        lastsTried(cashSaved, realSchedule, {
          future: 0,
          plan: retiredPlan,
          spread: zeroSpread,
          trial: { inflation: -0.01 },
        }),
      ).toBe(true);
      expect(
        lastsTried(cashSaved, realSchedule, {
          future: 0,
          plan: retiredPlan,
          spread: zeroSpread,
          trial: { inflation: 0.01 },
        }),
      ).toBe(false);

      // Extreme -100% inflation guard (1 + plan.inflation === 0) stays finite.
      expect(
        lastsTried(cashSaved, realSchedule, {
          future: 0,
          plan: { ...retiredPlan, inflation: -1 },
          spread: zeroSpread,
          trial: { inflation: 0.01 },
        }),
      ).toBe(true);
    });

    it("scales earned base, bonus, RSUs and sacrifice/match while leaving unearned income untouched", () => {
      // Unearned income (other + pension) covers expenses on its own, so
      // even cutting earned income by -100% still lasts.
      const workPlan: Plan = { ...retiringAt(basePlan, 50), years: 15 };
      const unearnedOther = {
        ...salary,
        amount: 12_000,
        bonus: 0,
        id: 31,
        kind: "other" as const,
        name: "Rent",
        rsu: 0,
      };
      const unearnedPension = {
        ...salary,
        amount: 10_000,
        bonus: 0,
        id: 32,
        kind: "pension" as const,
        name: "DB Pension",
        rsu: 0,
      };
      const unearnedSchedule: Schedule = {
        expenses: [{ ...living, amount: 18_000 }],
        income: [salary, unearnedOther, unearnedPension],
      };

      expect(
        lastsTried([{ ...fixedCash, balance: 5_000 }], unearnedSchedule, {
          future: 0,
          plan: workPlan,
          spread: zeroSpread,
          trial: { earnings: -100 },
        }),
      ).toBe(true);

      // Bonus (yearly cadence), RSUs, and salary sacrifice + employer match
      // all scale proportionally with earnings.
      const pension: Account = {
        balance: 0,
        growth: { kind: "plan" },
        id: 15,
        kind: "tax-deferred",
        name: "Pension",
        owner: owner.id,
      };
      const compPlan: Plan = { ...retiringAt(basePlan, 57), years: 20 };
      const compSalary = {
        ...salary,
        amount: 35_000,
        bonus: 15_000,
        bonusCadence: "year" as const,
        bonusMonth: 2,
        feeds: pension.id,
        match: 0.1,
        rsu: 10_000,
        sacrifice: 0.1,
      };
      const compSchedule: Schedule = {
        expenses: [{ ...living, amount: 46_000 }],
        income: [compSalary],
      };
      const compAccounts: Account[] = [
        { ...isa, balance: 10_000, contribution: { cap: null, kind: "spare" } },
        pension,
      ];

      expect(
        lastsTried(compAccounts, compSchedule, {
          future: 0,
          plan: compPlan,
          spread: zeroSpread,
          trial: { earnings: 15 },
        }),
      ).toBe(true);
      expect(
        lastsTried(compAccounts, compSchedule, {
          future: 0,
          plan: compPlan,
          spread: zeroSpread,
          trial: { earnings: -15 },
        }),
      ).toBe(false);
    });

    it("removes State Pension lines and owner NI records under both age-based and conditional retirement", () => {
      const ownerWithSp = {
        ...owner,
        born: 1960,
        qualifiedThrough: 2025,
        qualifyingYears: 35,
        retirement: atAge(66),
      };
      const spPlan: Plan = {
        ...basePlan,
        born: ownerWithSp.born,
        owners: [ownerWithSp],
        retires: 66,
        years: 20,
      };
      const spLines = statePensionLines(ownerWithSp, spPlan);
      const schedule: Schedule = {
        expenses: [{ ...living, amount: 22_000 }],
        income: spLines,
      };
      const saved: Account[] = [{ ...isa, balance: 210_000 }];

      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: spPlan,
          spread: zeroSpread,
          trial: { cut: 0 },
        }),
      ).toBe(true);
      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: spPlan,
          spread: zeroSpread,
          trial: { statePension: "none" },
        }),
      ).toBe(false);

      // Under conditional retirement, carriedBy calls retimed, which
      // would regenerate State Pension unless owner NI fields are stripped.
      const conditionalOwner = {
        ...ownerWithSp,
        retirement: [
          { measure: "worth" as const, of: "pounds" as const, times: 150_000 },
        ],
      };
      const conditionalPlan: Plan = {
        ...spPlan,
        owners: [conditionalOwner],
        retires: 87,
      };

      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: conditionalPlan,
          spread: zeroSpread,
          trial: { cut: 0 },
        }),
      ).toBe(true);
      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: conditionalPlan,
          spread: zeroSpread,
          trial: { statePension: "none" },
        }),
      ).toBe(false);
    });

    it("shifts horizon, pads full-length glide paths flat without altering short series, preserves empty series, and updates conditional retirement sentinel", () => {
      // Full-length glide path (byYear.length === plan.years): extending
      // pads the tail rate (0.10) flat rather than falling back to plan.rate (0.01).
      const fullGlidePlan: Plan = {
        ...basePlan,
        accountRates: {
          [isa.id]: {
            byYear: Array.from({ length: 12 }, () => 0.1),
            rate: 0.01,
          },
        },
        byYear: Array.from({ length: 12 }, () => 0.1),
        owners: [{ ...owner, retirement: atAge(40) }],
        rate: 0.01,
        retires: 40,
        years: 12,
      };
      const fullGlideSpread: Spread = {
        accountSpreads: {
          [isa.id]: { byYear: Array.from({ length: 12 }, () => 0), rate: 0 },
        },
        byYear: Array.from({ length: 12 }, () => 0),
        inflation: 0,
        rate: 0,
      };
      const schedule: Schedule = {
        expenses: [{ ...living, amount: 22_000 }],
        income: [],
      };
      const saved: Account[] = [{ ...isa, balance: 215_000 }];

      const glideSaved: Account[] = [{ ...isa, balance: 225_000 }];

      expect(
        lastsTried(glideSaved, schedule, {
          future: 0,
          plan: fullGlidePlan,
          spread: fullGlideSpread,
          trial: { years: 5 },
        }),
      ).toBe(true);
      expect(
        lastsTried(glideSaved, schedule, {
          future: 0,
          plan: {
            ...fullGlidePlan,
            accountRates: {
              [isa.id]: {
                byYear: [
                  ...Array.from({ length: 12 }, () => 0.1),
                  ...Array.from({ length: 5 }, () => 0.01),
                ],
                rate: 0.01,
              },
            },
            byYear: [
              ...Array.from({ length: 12 }, () => 0.1),
              ...Array.from({ length: 5 }, () => 0.01),
            ],
          },
          spread: fullGlideSpread,
          trial: { years: 5 },
        }),
      ).toBe(false);

      // Short byYear (length < plan.years): extending leaves it untouched
      // so baseline years keep falling back to plan.rate rather than being
      // overwritten by the short series's tail.
      const shortGlidePlan: Plan = {
        ...basePlan,
        accountRates: { [isa.id]: { byYear: [0.06, 0.05, 0.04], rate: 0.06 } },
        byYear: [0.06, 0.05, 0.04],
        owners: [{ ...owner, retirement: atAge(40) }],
        retires: 40,
        years: 12,
      };
      const shortGlideSpread: Spread = {
        accountSpreads: { [isa.id]: { byYear: [0.01, 0.01], rate: 0.01 } },
        byYear: [0.01, 0.01],
        inflation: 0,
        rate: 0.01,
      };

      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: shortGlidePlan,
          spread: shortGlideSpread,
          trial: { years: -5 },
        }),
      ).toBe(true);
      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: shortGlidePlan,
          spread: shortGlideSpread,
          trial: { years: 5 },
        }),
      ).toBe(false);

      // Series already longer than nextYears and empty byYear on a 0-year
      // plan both stay untouched when extending.
      const overshotSeriesPlan: Plan = {
        ...shortGlidePlan,
        accountRates: { [isa.id]: { rate: 0.05 } },
        byYear: Array.from({ length: 20 }, () => 0.05),
        years: 10,
      };
      const emptyZeroYearPlan: Plan = {
        ...shortGlidePlan,
        accountRates: { [isa.id]: { rate: 0.05 } },
        byYear: [],
        years: 0,
      };
      const emptySpread: Spread = {
        accountSpreads: { [isa.id]: { rate: 0 } },
        byYear: [],
        inflation: 0,
        rate: 0,
      };

      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: overshotSeriesPlan,
          spread: emptySpread,
          trial: { years: 5 },
        }),
      ).toBe(false);
      expect(
        lastsTried(saved, schedule, {
          future: 0,
          plan: emptyZeroYearPlan,
          spread: emptySpread,
          trial: { years: 5 },
        }),
      ).toBe(true);

      // Conditional retirement sentinel moves to endAge(next) + 1 when
      // extending so retirement-tied lines do not trigger prematurely.
      const condPlan: Plan = {
        ...basePlan,
        owners: [
          {
            ...owner,
            retirement: [
              {
                measure: "worth" as const,
                of: "pounds" as const,
                times: 100_000,
              },
            ],
          },
        ],
        retires: 56,
        years: 15,
      };

      expect(
        lastsTried([{ ...isa, balance: 195_000 }], schedule, {
          future: 0,
          plan: condPlan,
          spread: zeroSpread,
          trial: { years: -5 },
        }),
      ).toBe(true);
      expect(
        lastsTried([{ ...isa, balance: 195_000 }], schedule, {
          future: 0,
          plan: condPlan,
          spread: zeroSpread,
          trial: { years: 5 },
        }),
      ).toBe(false);
    });
  });

  describe("factorsOf", () => {
    it("lists all seven applicable factors in canonical order for a full household", () => {
      const ownerWithSp = { ...owner, qualifyingYears: 35 };
      const fullPlan: Plan = { ...basePlan, owners: [ownerWithSp] };
      const fullSchedule: Schedule = {
        expenses: [living],
        income: [salary, ...statePensionLines(ownerWithSp, fullPlan)],
      };
      const specs: readonly FactorSpec[] = factorsOf(
        [isa],
        fullSchedule,
        fullPlan,
      );

      expect(specs.map(({ group, id }) => [id, group])).toStrictEqual([
        ["return", "ranked"],
        ["inflation", "ranked"],
        ["spending", "ranked"],
        ["retirement", "ranked"],
        ["earnings", "ranked"],
        ["longevity", "ranked"],
        ["state-pension", "stress"],
      ]);
      expect(specs.find(({ id }) => id === "retirement")?.swing).toBe(
        "−2 / +2 yrs",
      );
      expect(specs.find(({ id }) => id === "longevity")?.swing).toBe(
        "+5 / −5 yrs",
      );
      expect(specs.find(({ id }) => id === "state-pension")).toStrictEqual({
        ends: [{ label: "Without", trial: { statePension: "none" } }],
        group: "stress",
        id: "state-pension",
        kind: "assumption",
        name: "State Pension",
        swing: "Removed",
      });
    });

    it("omits inapplicable factors and handles debts, inactive windows, and conditional-retirement lines", () => {
      const debtOnPlan: Account = {
        balance: -10_000,
        growth: { kind: "plan" },
        id: 13,
        kind: "debt",
        name: "Debt",
      };
      const closedPlan: Plan = {
        ...basePlan,
        born: 1906,
        owners: [{ ...owner, born: 1906, retirement: atAge(60) }],
        retires: 60,
        years: 0,
      };
      const specs = factorsOf(
        [isa, fixedCash, debtOnPlan],
        {
          expenses: [
            { ...living, pays: debtOnPlan.id },
            { ...living, amount: 0, id: 21 },
          ],
          income: [{ ...salary, amount: 0, bonus: 0, rsu: 0 }],
        },
        closedPlan,
      );

      expect(specs.map(({ id }) => id)).toStrictEqual(["inflation"]);

      // Inactive window checks: expense ended before plan.month, expense
      // starting after simulated window, inverted expense, and earned
      // income starting after partner's retirement.
      const multiPlan: Plan = {
        ...basePlan,
        month: 5,
        owners: [owner, partner],
        years: 20,
      };
      const spAfterPlan = {
        ...salary,
        firstYear: 2060,
        id: 35,
        kind: "state-pension" as const,
      };
      const inactive = factorsOf(
        [fixedCash],
        {
          expenses: [
            { ...living, firstYear: 2026, lastMonth: 3, lastYear: 2026 },
            {
              ...living,
              firstYear: 2024,
              id: 24,
              lastMonth: null,
              lastYear: 2025,
            },
            { ...living, firstYear: 2046, id: 22, lastYear: null },
            { ...living, firstYear: 2035, id: 23, lastYear: 2030 },
          ],
          income: [
            { ...salary, firstYear: 2038, owner: partner.id },
            { ...salary, id: 32, kind: "other" as const },
            spAfterPlan,
          ],
        },
        multiPlan,
      );

      expect(inactive.map(({ id }) => id)).toStrictEqual([
        "inflation",
        "retirement",
        "longevity",
      ]);

      // Conditional retirement: expense starting at retirement is active
      // unless its fixed lastYear already passed or endsAfter === 0.
      const condOwner = {
        ...owner,
        retirement: [
          { measure: "worth" as const, of: "pounds" as const, times: 100_000 },
        ],
      };
      const partnerWithOwner = {
        ...partner,
        id: 3,
        retirement: "retirement" as const,
      };
      const condPlan: Plan = {
        ...basePlan,
        owners: [condOwner, partner, partnerWithOwner],
        retires: 86,
      };
      const activeAtRetire = factorsOf(
        [fixedCash],
        {
          expenses: [
            {
              ...living,
              firstYear: 2072,
              lastYear: null,
              startsAt: "retirement",
            },
          ],
          income: [],
        },
        condPlan,
      );
      const endedAtRetire = factorsOf(
        [fixedCash],
        {
          expenses: [
            {
              ...living,
              endsAfter: 10,
              endsAt: "retirement",
              firstYear: 2072,
              lastYear: 2081,
              startsAt: "retirement",
            },
          ],
          income: [],
        },
        condPlan,
      );
      const zeroDurationAtRetire = factorsOf(
        [fixedCash],
        {
          expenses: [
            {
              ...living,
              endsAfter: 0,
              endsAt: "retirement",
              firstYear: 2072,
              lastYear: 2071,
              startsAt: "retirement",
            },
          ],
          income: [],
        },
        condPlan,
      );
      const expiredBeforeStart = factorsOf(
        [fixedCash],
        {
          expenses: [
            {
              ...living,
              firstYear: 2072,
              lastMonth: 0,
              lastYear: 2025,
              startsAt: "retirement",
            },
            {
              ...living,
              firstYear: 2072,
              id: 25,
              lastMonth: null,
              lastYear: 2025,
              startsAt: "retirement",
            },
          ],
          income: [],
        },
        condPlan,
      );

      expect(activeAtRetire.map(({ id }) => id)).toContain("spending");
      expect(endedAtRetire.map(({ id }) => id)).toContain("spending");
      expect(zeroDurationAtRetire.map(({ id }) => id)).not.toContain(
        "spending",
      );
      expect(expiredBeforeStart.map(({ id }) => id)).not.toContain("spending");

      // Conditional retirement: earned line starting at retirement is active
      // only for a partner with their own future retirement age, never for
      // the plan owner or a partner retiring with them.
      const partnerEarnedAtRetire = factorsOf(
        [fixedCash],
        {
          expenses: [],
          income: [
            {
              ...salary,
              firstYear: 2072,
              lastYear: null,
              owner: partner.id,
              startsAt: "retirement",
            },
          ],
        },
        condPlan,
      );
      const partnerZeroDurationEarned = factorsOf(
        [fixedCash],
        {
          expenses: [],
          income: [
            {
              ...salary,
              endsAfter: 0,
              endsAt: "retirement",
              firstYear: 2072,
              lastYear: 2071,
              owner: partner.id,
              startsAt: "retirement",
            },
          ],
        },
        condPlan,
      );
      const ownerAndCoRetiringEarned = factorsOf(
        [fixedCash],
        {
          expenses: [],
          income: [
            {
              ...salary,
              firstYear: 2072,
              lastYear: null,
              owner: condOwner.id,
              startsAt: "retirement",
            },
            {
              ...salary,
              firstYear: 2072,
              id: 36,
              lastYear: null,
              owner: partnerWithOwner.id,
              startsAt: "retirement",
            },
          ],
        },
        condPlan,
      );

      expect(partnerEarnedAtRetire.map(({ id }) => id)).toContain("earnings");
      expect(partnerZeroDurationEarned.map(({ id }) => id)).not.toContain(
        "earnings",
      );
      expect(ownerAndCoRetiringEarned.map(({ id }) => id)).not.toContain(
        "earnings",
      );
    });

    it("clamps retirement age and plan end age cleanly, including singular 1 yr and retires > endAge", () => {
      // Current age 40, retires 41, ends 42: ±1 yr singular swing.
      const tightPlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(41) }],
        retires: 41,
        years: 2,
      };
      const tight = factorsOf([], { expenses: [], income: [] }, tightPlan);

      expect(tight.find(({ id }) => id === "retirement")).toStrictEqual({
        ends: [
          { label: "−1 yr", trial: { age: 40 } },
          { label: "+1 yr", trial: { age: 42 } },
        ],
        group: "ranked",
        id: "retirement",
        kind: "choice",
        name: "Retirement age",
        swing: "−1 / +1 yr",
      });
      expect(tight.find(({ id }) => id === "longevity")?.swing).toBe(
        "+5 / −1 yrs",
      );

      // Retires at current age: only +2 yrs side exists; plan ends at 120:
      // only −5 yrs side exists.
      const edgePlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(40) }],
        retires: 40,
        years: 80,
      };
      const edge = factorsOf([], { expenses: [], income: [] }, edgePlan);

      expect(edge.find(({ id }) => id === "retirement")?.swing).toBe("+2 yrs");
      expect(edge.find(({ id }) => id === "longevity")?.swing).toBe("−5 yrs");

      // Fixture with retires > endAge(plan): retirement omitted, and
      // longevity floor uses min(endAge, retires) so shortening never inverts.
      const beyondEnd: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(70) }],
        retires: 70,
        years: 20,
      };
      const beyond = factorsOf([], { expenses: [], income: [] }, beyondEnd);

      expect(beyond.find(({ id }) => id === "retirement")).toBeUndefined();
      expect(beyond.find(({ id }) => id === "longevity")?.ends).toStrictEqual([
        { label: "+5 yrs", trial: { years: 5 } },
      ]);

      // Zero-room retirement (current === retires === endAge) is omitted.
      const pinnedRetire: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(40) }],
        retires: 40,
        years: 0,
      };

      expect(
        factorsOf([], { expenses: [], income: [] }, pinnedRetire).find(
          ({ id }) => id === "retirement",
        ),
      ).toBeUndefined();

      // Conditional retirement with retiresBy clamps longevity floor to retiresBy.
      const byAgePlan: Plan = {
        ...basePlan,
        owners: [
          {
            ...owner,
            retirement: [
              {
                measure: "worth" as const,
                of: "pounds" as const,
                times: 500_000,
              },
              { measure: "age" as const, of: "years" as const, times: 65 },
            ],
          },
        ],
        retires: 68,
        years: 27,
      };
      const byAge = factorsOf([], { expenses: [], income: [] }, byAgePlan);

      expect(byAge.find(({ id }) => id === "longevity")?.swing).toBe(
        "+5 / −2 yrs",
      );

      // Already-retired earner omits earnings even when line has open dates.
      const retiredOwner = { ...owner, retirement: atAge(35) };
      const alreadyRetired: Plan = {
        ...basePlan,
        owners: [retiredOwner],
        retires: 35,
      };

      expect(
        factorsOf([], { expenses: [], income: [salary] }, alreadyRetired).find(
          ({ id }) => id === "earnings",
        ),
      ).toBeUndefined();
    });
  });

  describe("sensitivityIn", () => {
    it("matches brute-force lastsTried across all factors while reusing lasting, breaks.ages and exact fast-paths", async () => {
      const spOwner = {
        ...working,
        born: 1978,
        id: 1,
        qualifyingYears: 30,
        retirement: atAge(56),
      };
      const runPlan: Plan = {
        born: spOwner.born,
        from: 2026,
        inflation: 0.025,
        month: 0,
        owners: [spOwner],
        rate: 0.065,
        retires: 56,
        years: 32,
      };
      const runSchedule: Schedule = {
        expenses: [{ ...living, amount: 30_000 }],
        income: [
          { ...salary, amount: 46_000, bonus: 4_000, owner: spOwner.id },
          ...statePensionLines(spOwner, runPlan),
        ],
      };
      const runAccounts: Account[] = [{ ...isa, balance: 210_000, owner: 1 }];
      const count = 25;
      const futures = futuresOf(runAccounts, runSchedule, {
        plan: runPlan,
        seed: 7,
        spread: activeSpread,
      })
        .take(count)
        .toArray();

      const memo = new Map<string, boolean>();
      const tryOnce = (trial: Trial, future: number): boolean => {
        const key = `${JSON.stringify(trial)}:${String(future)}`;
        const hasCached = memo.get(key);
        if (hasCached !== undefined) {
          return hasCached;
        }
        const hasLasted = lastsTried(runAccounts, runSchedule, {
          future,
          plan: runPlan,
          seed: 7,
          spread: activeSpread,
          trial,
        });
        memo.set(key, hasLasted);
        return hasLasted;
      };

      const brute = (trial: Trial): number =>
        Array.from({ length: count }, (_, future) =>
          tryOnce(trial, future),
        ).filter(Boolean).length;

      const breaks = await breaksIn(futures, runPlan, {
        lanes: 2,
        tried: async (trial, future) => Promise.resolve(tryOnce(trial, future)),
      });
      const agesSnapshot = structuredClone(breaks.ages);
      const lasting = await lastingOn(breaks, {
        lanes: 2,
        tried: async (trial, future) => Promise.resolve(tryOnce(trial, future)),
      });

      const calledTrials: {
        readonly futures: readonly number[];
        readonly trial: Trial;
      }[] = [];
      const progress: number[] = [];
      const result: Sensitivity = await sensitivityIn(
        futures,
        {
          accounts: runAccounts,
          breaks,
          lasting,
          plan: runPlan,
          schedule: runSchedule,
        },
        {
          batchSize: 10.7,
          lanes: 2,
          onCounting: (done) => {
            progress.push(done);
          },
          triedBatch: async (trial, indices) => {
            calledTrials.push({ futures: indices, trial });
            return Promise.resolve(
              indices.map((future) => tryOnce(trial, future)),
            );
          },
        },
      );

      expect(result.run).toBe(count);
      expect(result.baseline).toBe(readingOf(futures).chance);
      expect(progress.length).toBeGreaterThan(0);
      expect(progress.at(-1)).toBe(1);

      // Every evaluated factor end matches brute-force lastsTried exactly.
      const specs = factorsOf(runAccounts, runSchedule, runPlan);
      for (const factor of result.factors) {
        const spec = specs.find(({ id }) => id === factor.id);
        expect(factor.ends.map(({ lasted }) => lasted)).toStrictEqual(
          spec?.ends.map(({ trial }) => brute(trial)),
        );
      }

      // Fast-path & reuse guarantees:
      // 0 calls for cut and years < 0; years > 0 only visits fell === null;
      // breaks.ages is reused (fewer age trials than 2 * count) and unmutated;
      // statePension actually skips futures with fell < earliest SPA.
      expect(calledTrials.some(({ trial }) => "cut" in trial)).toBe(false);
      expect(
        calledTrials.some(({ trial }) => "years" in trial && trial.years < 0),
      ).toBe(false);
      const extendedCalled = calledTrials
        .filter(({ trial }) => "years" in trial && trial.years > 0)
        .flatMap(({ futures: batch }) => batch);
      expect(extendedCalled).toStrictEqual(
        futures.flatMap(({ fell }, index) => (fell === null ? [index] : [])),
      );
      const ageCalledCount = calledTrials
        .filter(({ trial }) => "age" in trial)
        .reduce((sum, { futures: batch }) => sum + batch.length, 0);
      expect(ageCalledCount).toBeLessThan(count * 2);
      expect(breaks.ages).toStrictEqual(agesSnapshot);

      const earliestSpa = Math.min(
        ...runSchedule.income
          .filter(({ kind }) => kind === "state-pension")
          .map(({ firstYear }) => firstYear),
      );
      const expectedSpOpen = futures.flatMap(({ fell }, index) =>
        fell === null || fell >= earliestSpa ? [index] : [],
      );
      expect(expectedSpOpen.length).toBeLessThan(count);
      const spCalled = calledTrials
        .filter(({ trial }) => "statePension" in trial)
        .flatMap(({ futures: batch }) => batch);
      expect(spCalled).toStrictEqual(expectedSpOpen);

      // Ranked factors precede stress tests and are sorted descending by
      // displayed floored-point span.
      const ranked = result.factors.filter(({ group }) => group === "ranked");
      const stress = result.factors.filter(({ group }) => group === "stress");
      expect(result.factors).toStrictEqual([...ranked, ...stress]);
      const displayedSpans = ranked.map(({ ends }) => {
        const values = [
          chancePoints(result.baseline),
          ...ends.map(({ chance }) => chancePoints(chance)),
        ];
        return Math.max(...values) - Math.min(...values);
      });
      expect(displayedSpans).toStrictEqual(
        displayedSpans.toSorted((a, b) => b - a),
      );
    });

    const parityFor = async (scenario: {
      readonly accounts: readonly Account[];
      readonly plan: Plan;
      readonly schedule: Schedule;
      readonly spread: Spread;
    }): Promise<{
      readonly actual: readonly (readonly number[])[];
      readonly expected: readonly (readonly number[] | undefined)[];
    }> => {
      const count = 12;
      const futures = futuresOf(scenario.accounts, scenario.schedule, {
        plan: scenario.plan,
        seed: 19,
        spread: scenario.spread,
      })
        .take(count)
        .toArray();

      const memo = new Map<string, boolean>();
      const tryOnce = (trial: Trial, future: number): boolean => {
        const key = `${JSON.stringify(trial)}:${String(future)}`;
        const hasCached = memo.get(key);
        if (hasCached !== undefined) {
          return hasCached;
        }
        const hasLasted = lastsTried(scenario.accounts, scenario.schedule, {
          future,
          plan: scenario.plan,
          seed: 19,
          spread: scenario.spread,
          trial,
        });
        memo.set(key, hasLasted);
        return hasLasted;
      };

      const result = await sensitivityIn(
        futures,
        {
          accounts: scenario.accounts,
          breaks: {},
          lasting: [],
          plan: scenario.plan,
          schedule: scenario.schedule,
        },
        {
          lanes: 1,
          triedBatch: async (trial, indices) =>
            Promise.resolve(indices.map((future) => tryOnce(trial, future))),
        },
      );

      const specs = factorsOf(
        scenario.accounts,
        scenario.schedule,
        scenario.plan,
      );
      return {
        actual: result.factors.map(({ ends }) =>
          ends.map(({ lasted }) => lasted),
        ),
        expected: result.factors.map(({ id }) =>
          specs
            .find((spec) => spec.id === id)
            ?.ends.map(
              ({ trial }) =>
                Array.from({ length: count }, (_, future) =>
                  tryOnce(trial, future),
                ).filter(Boolean).length,
            ),
        ),
      };
    };

    it("matches brute-force lastsTried on a short byYear series", async () => {
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 215_000 }],
        plan: {
          ...basePlan,
          byYear: [0.09, 0.08, 0.07],
          owners: [{ ...owner, retirement: atAge(40) }],
          rate: 0.03,
          retires: 40,
          years: 12,
        },
        schedule: { expenses: [{ ...living, amount: 22_000 }], income: [] },
        spread: activeSpread,
      });

      expect(actual).toStrictEqual(expected);
    });

    it("matches brute-force lastsTried on a full-length glide path", async () => {
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 230_000 }],
        plan: {
          ...basePlan,
          byYear: Array.from(
            { length: 12 },
            (_, index) => 0.07 - index * 0.002,
          ),
          owners: [{ ...owner, retirement: atAge(40) }],
          rate: 0.07,
          retires: 40,
          years: 12,
        },
        schedule: { expenses: [{ ...living, amount: 22_000 }], income: [] },
        spread: {
          ...activeSpread,
          byYear: Array.from({ length: 12 }, () => 0.1),
        },
      });

      expect(actual).toStrictEqual(expected);
    });

    it("matches brute-force lastsTried on conditional retirement with retiresBy", async () => {
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 250_000 }],
        plan: {
          ...basePlan,
          born: 1978,
          owners: [
            {
              ...owner,
              born: 1978,
              retirement: [
                {
                  measure: "worth" as const,
                  of: "pounds" as const,
                  times: 420_000,
                },
                { measure: "age" as const, of: "years" as const, times: 64 },
              ],
            },
          ],
          retires: 79,
          years: 30,
        },
        schedule: {
          expenses: [{ ...living, amount: 24_000 }],
          income: [{ ...salary, amount: 48_000, owner: owner.id }],
        },
        spread: activeSpread,
      });

      expect(actual).toStrictEqual(expected);
    });

    it("matches brute-force lastsTried on conditional retirement with dated State Pension", async () => {
      const spCondOwner = {
        ...owner,
        born: 1970,
        qualifiedThrough: 2025,
        qualifyingYears: 20,
        retirement: [
          { measure: "worth" as const, of: "pounds" as const, times: 360_000 },
        ],
      };
      const spCondPlan: Plan = {
        ...basePlan,
        born: spCondOwner.born,
        owners: [spCondOwner],
        retires: 87,
        years: 30,
      };
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 230_000 }],
        plan: spCondPlan,
        schedule: {
          expenses: [{ ...living, amount: 26_000 }],
          income: [
            { ...salary, amount: 48_000, owner: spCondOwner.id },
            ...statePensionLines(spCondOwner, spCondPlan),
          ],
        },
        spread: activeSpread,
      });

      expect(actual).toStrictEqual(expected);
    });

    it("ranks factors by displayed floored-point span first and breaks ties by raw span", async () => {
      // 1,000 synthetic futures: 500 lasting -> baseline = 0.500 (50%).
      // - return:    0.509 (50%) & 0.491 (49%) -> displayed span 1, raw span 0.018
      // - inflation: 0.510 (51%) & 0.499 (49%) -> displayed span 2, raw span 0.011
      // - spending:  0.501 (50%) & 0.499 (49%) -> displayed span 1, raw span 0.002
      // Displayed span must rank inflation (2) ahead of return (1), and raw
      // span must break the 1-point tie in favour of return (0.018) over spending (0.002).
      const run = 1000;
      const syntheticFutures: Future[] = Array.from({ length: run }, (_, i) =>
        i < 500
          ? { fell: null, measured: [], ranOut: null, retired: 2046 }
          : { fell: 2040, measured: [], ranOut: 2040, retired: 2046 },
      );
      const rankPlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(35) }],
        retires: 35,
        years: 80,
      };
      const rankSchedule: Schedule = { expenses: [living], income: [] };
      const counts = (trial: Trial): number => {
        if ("rate" in trial) {
          return trial.rate > 0 ? 509 : 491;
        }
        if ("inflation" in trial) {
          return trial.inflation < 0 ? 510 : 499;
        }
        if ("cut" in trial) {
          return trial.cut > 0 ? 501 : 499;
        }
        return 500;
      };

      const result = await sensitivityIn(
        syntheticFutures,
        {
          accounts: [isa],
          breaks: {},
          lasting: [],
          plan: rankPlan,
          schedule: rankSchedule,
        },
        {
          batchSize: 1000,
          lanes: 1,
          triedBatch: async (trial, indices) => {
            const target = counts(trial);
            return Promise.resolve(indices.map((index) => index < target));
          },
        },
      );

      expect(result.factors.map(({ id }) => id)).toStrictEqual([
        "inflation",
        "return",
        "spending",
        "longevity",
      ]);
    });

    it("falls back when lasting or breaks.ages are omitted or mismatched and skips onCounting when there is no open work", async () => {
      const progress: number[] = [];
      const empty = await sensitivityIn(
        [],
        {
          accounts: [isa],
          breaks: {},
          lasting: [{ cut: 10, lasted: 5 }],
          plan: basePlan,
          schedule: { expenses: [living], income: [salary] },
        },
        {
          lanes: 2,
          onCounting: (done) => {
            progress.push(done);
          },
          triedBatch: async () => Promise.resolve([]),
        },
      );

      expect(empty.run).toBe(0);
      expect(empty.baseline).toBe(0);
      expect(
        empty.factors
          .find(({ id }) => id === "spending")
          ?.ends.map(({ lasted }) => lasted),
      ).toStrictEqual([0, 0]);
      expect(progress).toStrictEqual([]);

      // Non-empty futures with empty lasting and mismatched breaks.ages:
      // evaluates spending and retirement via triedBatch and preserves
      // factorsOf order on equal spans.
      const twoFutures: Future[] = [
        { fell: null, measured: [], ranOut: null, retired: 2046 },
        { fell: 2040, measured: [], ranOut: 2040, retired: 2046 },
      ];
      const spOwner = { ...owner, born: 1978, qualifyingYears: 35 };
      const tiePlan: Plan = {
        ...basePlan,
        born: 1978,
        owners: [spOwner],
        retires: 62,
        years: 30,
      };
      const tieSchedule: Schedule = {
        expenses: [living],
        income: [salary, ...statePensionLines(spOwner, tiePlan)],
      };
      const seen = new Set<string>();
      const tied = await sensitivityIn(
        twoFutures,
        {
          accounts: [isa],
          breaks: { ages: [] },
          lasting: [],
          plan: tiePlan,
          schedule: tieSchedule,
        },
        {
          lanes: 1,
          triedBatch: async (trial, indices) => {
            seen.add(Object.keys(trial).join(","));
            return Promise.resolve(indices.map(() => true));
          },
        },
      );

      expect(seen.has("cut")).toBe(true);
      expect(seen.has("age")).toBe(true);
      expect(tied.factors.map(({ id }) => id)).toStrictEqual(
        factorsOf([isa], tieSchedule, tiePlan).map(({ id }) => id),
      );
    });
  });
});
