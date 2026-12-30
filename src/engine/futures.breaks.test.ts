// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Account } from "@/data/accounts";
import type { Plan, Spread } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";

import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { retiringAt } from "@/data/milestones";
import { working } from "@/data/owners.fixture";
import { statePensionLines } from "@/data/state-pension";

import type { Breaks, Future, Trial } from "./futures";

import {
  breaksIn,
  deepestCut,
  futuresOf,
  lastingAt,
  lastingOn,
  lastsTried,
  readingOf,
} from "./futures";

describe("breaksIn, lastingAt and lastingOn", () => {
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

  const nothingStrays = { inflation: 0, rate: 0 };

  // Where a run of the futures breaks, the count given of them, nothing
  // straying unless told otherwise, searched as many tries at once as the
  // lanes given, a lane at a time unless told otherwise; and every future
  // tried, at its place in the run, in the order tried.
  async function breaksOver(
    accounts: readonly Account[],
    {
      count = 1,
      futures: precomputed,
      lanes = 1,
      plan: on = planned,
      schedule = short,
      spread = nothingStrays,
      tried: customTried,
    }: {
      readonly count?: number;
      readonly futures?: readonly Future[];
      readonly lanes?: number;
      readonly plan?: Plan;
      readonly schedule?: Schedule;
      readonly spread?: Spread;
      readonly tried?: (trial: Trial, future: number) => boolean;
    } = {},
  ): Promise<{ readonly breaks: Breaks; readonly tries: readonly number[] }> {
    const run = { plan: on, spread };
    const tries: number[] = [];
    const futures =
      precomputed ?? futuresOf(accounts, schedule, run).take(count).toArray();
    const breaks = await breaksIn(futures, on, {
      lanes,
      tried: async (trial, future) => {
        tries.push(future);
        return Promise.resolve(
          customTried === undefined
            ? lastsTried(accounts, schedule, { ...run, future, trial })
            : customTried(trial, future),
        );
      },
    });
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
      tried: customTried,
    }: {
      readonly age: number;
      readonly plan: Plan;
      readonly schedule: Schedule;
      readonly spread: Spread;
      readonly tried?: (trial: Trial, future: number) => boolean;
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
          customTried === undefined
            ? lastsTried(accounts, schedule, {
                future,
                plan: on,
                spread,
                trial,
              })
            : customTried(trial, future),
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

  // Six-year spending-only run at 5% straying 15% a year over 10 futures,
  // memoized by balance so cut-search and lastingOn tests share futures
  // and trial evaluations without re-running identical projections.
  const cutRun = {
    plan: { ...planned, rate: 0.05, years: 6 },
    spread: { inflation: 0.02, rate: 0.15 },
  };
  const stochasticCount = 10;
  const stochasticNineInTen = 9;
  const cutRuns = new Map<
    number,
    {
      readonly futures: readonly Future[];
      readonly lastsAt: (trial: Trial, future: number) => boolean;
      readonly saved: readonly Account[];
    }
  >();

  function cutFixture(balance: number): {
    readonly futures: readonly Future[];
    readonly lastsAt: (trial: Trial, future: number) => boolean;
    readonly saved: readonly Account[];
  } {
    const existing = cutRuns.get(balance);
    if (existing !== undefined) {
      return existing;
    }
    const saved = [{ ...isa, balance }];
    const futures = futuresOf(saved, short, cutRun)
      .take(stochasticCount)
      .toArray();
    const verdicts = new Map<string, boolean>();
    const lastsAt = (trial: Trial, future: number): boolean => {
      const key = `${JSON.stringify(trial)}:${String(future)}`;
      let hasLasted = verdicts.get(key);
      if (hasLasted === undefined) {
        hasLasted = lastsTried(saved, short, { ...cutRun, future, trial });
        verdicts.set(key, hasLasted);
      }
      return hasLasted;
    };
    const entry = { futures, lastsAt, saved };
    cutRuns.set(balance, entry);
    return entry;
  }

  // £65,000 at 5% straying 15% a year, drawn £12,000 a year over six
  // years, lasts with no cut in some futures and needs one in others:
  // nine in ten of 10 is 9, which £65,000 falls short of with no cut
  // and £105,000 makes.
  it("finds a cut nine in ten futures last with and fewer do a point under, nothing or less exactly where nine in ten last as the run counts them", async () => {
    for (const [balance, isNine] of [
      [65000, false],
      [105000, true],
    ] as const) {
      const { futures, lastsAt, saved } = cutFixture(balance);
      const lasting = (cut: number): number =>
        Array.from({ length: stochasticCount }, (_, future) =>
          lastsAt({ cut }, future),
        ).filter(Boolean).length;
      const { breaks } = await breaksOver(saved, {
        ...cutRun,
        count: stochasticCount,
        futures,
        tried: lastsAt,
      });
      const { lasted } = readingOf(futures);

      expect(breaks.cut).not.toBeNull();
      const cut = breaks.cut ?? 0;
      expect(lasted >= stochasticNineInTen).toBe(isNine);
      expect(cut <= 0).toBe(isNine);
      expect(lasting(cut)).toBeGreaterThanOrEqual(stochasticNineInTen);
      expect(lasting(cut - 1)).toBeLessThan(stochasticNineInTen);
      expect(
        figuresOf(
          (
            await breaksOver(saved, {
              ...cutRun,
              count: stochasticCount,
              futures,
              lanes: 4,
              tried: lastsAt,
            })
          ).breaks,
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

  // Six years from 34, so the plan ends at 40, retiring at 37.
  const sixYears = retiringAt({ ...planned, years: 6 }, 37);

  const ageRun = {
    plan: { ...sixYears, rate: 0.05 },
    spread: { inflation: 0.02, rate: 0.15 },
  };
  const ageRuns = new Map<
    number,
    {
      readonly futures: readonly Future[];
      readonly lastsAt: (trial: Trial, future: number) => boolean;
      readonly saved: readonly Account[];
    }
  >();

  function ageFixture(balance: number): {
    readonly futures: readonly Future[];
    readonly lastsAt: (trial: Trial, future: number) => boolean;
    readonly saved: readonly Account[];
  } {
    const existing = ageRuns.get(balance);
    if (existing !== undefined) {
      return existing;
    }
    const saved = [{ ...isa, balance }];
    const futures = futuresOf(saved, earning, ageRun)
      .take(stochasticCount)
      .toArray();
    const verdicts = new Map<string, boolean>();
    const lastsAt = (trial: Trial, future: number): boolean => {
      const key = `${JSON.stringify(trial)}:${String(future)}`;
      let hasLasted = verdicts.get(key);
      if (hasLasted === undefined) {
        hasLasted = lastsTried(saved, earning, { ...ageRun, future, trial });
        verdicts.set(key, hasLasted);
      }
      return hasLasted;
    };
    const entry = { futures, lastsAt, saved };
    ageRuns.set(balance, entry);
    return entry;
  }

  // £25,000 at 5% straying 15% a year, earning as it spends until the
  // owner retires at 37, lasts in some futures and falls short in others,
  // fewer than nine in ten of 10 retiring then; £60,000 lasts in more.
  // Searched on one lane and on four, the search leaves the futures in
  // brackets that hang on the order they were tried in, and counted off
  // either, at every age from the plan's opening to its end, the count is
  // what trying every future at that age gives.
  it("finds an age nine in ten futures last retiring at and fewer do a year sooner, the plan's own or sooner exactly where nine in ten last as the run counts them, and counts every age off its brackets as trying each future there does", async () => {
    for (const [balance, isNine] of [
      [25000, false],
      [60000, true],
    ] as const) {
      const { futures, lastsAt, saved } = ageFixture(balance);
      const lasting = (age: number): number =>
        Array.from({ length: stochasticCount }, (_, future) =>
          lastsAt({ age }, future),
        ).filter(Boolean).length;
      const { breaks } = await breaksOver(saved, {
        ...ageRun,
        count: stochasticCount,
        futures,
        schedule: earning,
        tried: lastsAt,
      });
      const { lasted } = readingOf(futures);

      expect(breaks.age).not.toBeNull();
      const age = breaks.age ?? 0;
      expect(lasted >= stochasticNineInTen).toBe(isNine);
      expect(age <= 37).toBe(isNine);
      expect(lasting(age)).toBeGreaterThanOrEqual(stochasticNineInTen);
      expect(age === 34 || lasting(age - 1) < stochasticNineInTen).toBe(true);
      const { breaks: fourLanes } = await breaksOver(saved, {
        ...ageRun,
        count: stochasticCount,
        futures,
        lanes: 4,
        schedule: earning,
        tried: lastsAt,
      });
      const countAt = async (
        ages: Breaks["ages"],
        tried: number,
        lanes: number,
      ): Promise<number> => {
        expect(ages).toHaveLength(stochasticCount);
        return (
          await lastingAt(ages ?? [], tried, {
            lanes,
            tried: async (trial, future) =>
              Promise.resolve(lastsAt(trial, future)),
          })
        ).lasted;
      };
      expect(figuresOf(fourLanes)).toStrictEqual(figuresOf(breaks));
      for (let tried = 34; tried <= 40; tried += 1) {
        expect(await countAt(breaks.ages, tried, 1)).toBe(lasting(tried));
        expect(await countAt(fourLanes.ages, tried, 4)).toBe(lasting(tried));
      }
      expect(await countAt(breaks.ages, age, 1)).toBeGreaterThanOrEqual(
        stochasticNineInTen,
      );
      expect(
        age === 34 ||
          (await countAt(breaks.ages, age - 1, 1)) < stochasticNineInTen,
      ).toBe(true);
    }
  });

  // £25,000 as above, where fewer than nine in ten last retiring at 37,
  // so the search tries later ages alone: each future lasting at 37
  // holds there or sooner and each falling short fails there or later,
  // all between the ends past the plan's ages, so the count at 37 tries
  // nothing and is the chance's own. At 35 it tries exactly the futures
  // lasting at 37, which no try has settled there, leaving the brackets
  // it was given as they were; asked again at 35 with the ones it hands
  // back, it tries none.
  it("reads the count at the plan's own age off the brackets, and tries only the futures they leave open at another, narrowing a copy", async () => {
    const run = { ...ageRun, schedule: earning };
    const { futures, lastsAt, saved } = ageFixture(25000);
    const isLastingAt37 = futures.map(
      ({ fell, retired }) => fell === null && retired !== null,
    );
    const { breaks } = await breaksOver(saved, {
      ...run,
      count: stochasticCount,
      futures,
      tried: lastsAt,
    });
    const ages = breaks.ages ?? [];
    const before = structuredClone(ages);

    expect(ages.map(({ future }) => future)).toStrictEqual(
      futures.map((_, future) => future),
    );
    expect(
      ages.every(
        ({ fails, holds }) => fails >= 33 && fails < holds && holds <= 41,
      ),
    ).toBe(true);
    expect(ages.map(({ holds }) => holds <= 37)).toStrictEqual(isLastingAt37);
    expect(ages.map(({ fails }) => fails < 37)).toStrictEqual(isLastingAt37);
    expect(
      await countedAt(saved, ages, { ...run, age: 37, tried: lastsAt }),
    ).toStrictEqual({ ages, lasted: readingOf(futures).lasted, tries: [] });
    const counted = await countedAt(saved, ages, {
      ...run,
      age: 35,
      tried: lastsAt,
    });
    expect(counted.tries).toStrictEqual(
      isLastingAt37.flatMap((isLasting, future) => (isLasting ? [future] : [])),
    );
    expect(counted.tries.length).toBeGreaterThan(0);
    expect(ages).toStrictEqual(before);
    expect(counted.ages).not.toStrictEqual(before);
    expect(
      await countedAt(saved, counted.ages, { ...run, age: 35, tried: lastsAt }),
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

  // The six-year plan at 5% straying 15% a year on the £12,000 a year
  // spent, over 20 futures, reusing cutFixture so cut-only searches skip
  // an unrelated age search and share the memoized 65,000 run.
  async function searchedOver(
    balance: number,
    lanes = 1,
  ): Promise<{
    readonly breaks: Breaks;
    readonly futures: readonly Future[];
    readonly lastsAt: (trial: Trial, future: number) => boolean;
  }> {
    const { futures, lastsAt } = cutFixture(balance);
    const breaks = await breaksIn(futures, cutRun.plan, {
      lanes,
      tried: async (trial, future) => Promise.resolve(lastsAt(trial, future)),
    });
    return { breaks, futures, lastsAt };
  }

  // £65,000 lasts on a share between the ten-point ticks sampled.
  // Counted off the brackets the cut search leaves, searched and counted
  // on one lane and on four, every share reads what trying every future
  // there gives.
  it("counts the futures lasting on each share of the spending off the cut search's brackets as trying each future there does, the plan's own trying none, and nine in ten or more on the share nine in ten last on", async () => {
    const { breaks, futures, lastsAt } = await searchedOver(65000);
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

    expect(breaks.cut).not.toBeNull();
    const cutNeeded = breaks.cut ?? 0;
    expect(cutNeeded % 10).not.toBe(0);
    expect(breaks.cuts).toHaveLength(stochasticCount);
    expect(points.map(({ cut }) => cut)).toStrictEqual(
      [50, 40, 30, 20, 10, 0, -10, -20, -30, -40, -50, cutNeeded].toSorted(
        (a, b) => b - a,
      ),
    );
    for (const { cut, lasted } of points) {
      expect(lasted).toBe(lasting(cut));
    }
    expect(points.find(({ cut }) => cut === 0)?.lasted).toBe(
      readingOf(futures).lasted,
    );
    expect(
      points.find(({ cut }) => cut === cutNeeded)?.lasted,
    ).toBeGreaterThanOrEqual(stochasticNineInTen);
    expect(tries).not.toContainEqual({ cut: 0 });
    expect(tries.every((trial) => "cut" in trial)).toBe(true);
    expect(breaks.cuts).toStrictEqual(before);
    const fourLanes = await breaksIn(futures, cutRun.plan, {
      lanes: 4,
      tried: async (trial, future) => Promise.resolve(lastsAt(trial, future)),
    });
    expect(await countOn(fourLanes, 4)).toStrictEqual(points);
  });

  // £25,000 falls short even on half the spending, and £180,000 lasts
  // even on half as much again, the dearest share sampled: neither adds
  // a share to the ones sampled, every ten points from 50% to 150%.
  it("adds no share to the ones sampled where nine in ten fall short even on half the spending, or last on a share sampled", async () => {
    for (const [balance, cut] of [
      [25000, null],
      [180000, -deepestCut],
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
