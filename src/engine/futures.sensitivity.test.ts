// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Account } from "@/data/accounts";
import type { Plan, Spread } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";

import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { atAge, retiringAt } from "@/data/milestones";
import { owners, working } from "@/data/owners.fixture";
import { statePensionLines } from "@/data/state-pension";
import { chancePoints } from "@/lib/money";

import type { FactorSpec, Future, Sensitivity, Trial } from "./futures";

import {
  breaksIn,
  factorsOf,
  futuresOf,
  lastingOn,
  lastsTried,
  readingOf,
  sensitivityIn,
} from "./futures";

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
      // Retired owner drawing £18k/yr from £150k over 10 years at 6%
      // vs 2.5% inflation: at +1pp it lasts, at -1pp it runs out across
      // plain plan.rate, plan.byYear, and bespoke accountRates (flat & glided).
      const plainPlan: Plan = {
        ...basePlan,
        owners: [{ ...owner, retirement: atAge(40) }],
        rate: 0.06,
        retires: 40,
        years: 10,
      };
      const glidedPlan: Plan = {
        ...plainPlan,
        byYear: Array.from({ length: 10 }, () => 0.06),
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
            byYear: Array.from({ length: 10 }, () => 0.06),
            rate: 0.01,
          },
        },
        rate: 0.01,
      };
      const schedule: Schedule = {
        expenses: [{ ...living, amount: 18_000 }],
        income: [],
      };
      const saved: Account[] = [{ ...isa, balance: 150_000 }];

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
        years: 5,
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
      const isaGlided: Account = { ...isa, balance: 47_000, id: 10 };
      const isaBespoke: Account = { ...isa, balance: 47_000, id: 14 };
      const retiredPlan: Plan = {
        ...basePlan,
        accountRates: { [isaBespoke.id]: { rate: 0.055 } },
        byYear: Array.from({ length: 6 }, () => 0.055),
        owners: [{ ...owner, retirement: atAge(40) }],
        rate: 0.055,
        retires: 40,
        years: 6,
      };
      const realSchedule: Schedule = {
        expenses: [{ ...living, amount: 17_000 }],
        income: [],
      };
      const saved: Account[] = [isaGlided, isaBespoke];
      let lastedCount = 0;

      for (let future = 0; future < 20; future += 1) {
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
      expect(lastedCount).toBeGreaterThan(4);
      expect(lastedCount).toBeLessThan(16);

      // Fixed nominal cash account vs inflation-linked spending: higher
      // inflation erodes real purchasing power and flips lasting to false.
      const cashSaved: Account[] = [{ ...fixedCash, balance: 101_000 }];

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
      const workPlan: Plan = { ...retiringAt(basePlan, 44), years: 6 };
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
      const compOwner = { ...owner, born: 1972, retirement: atAge(57) };
      const compPlan: Plan = {
        ...basePlan,
        born: compOwner.born,
        owners: [compOwner],
        retires: 57,
        years: 6,
      };
      const compSalary = {
        ...salary,
        amount: 35_000,
        bonus: 15_000,
        bonusCadence: "year" as const,
        bonusMonth: 2,
        feeds: pension.id,
        match: 0.1,
        owner: compOwner.id,
        rsu: 10_000,
        sacrifice: 0.1,
      };
      const compSchedule: Schedule = {
        expenses: [{ ...living, amount: 40_000 }],
        income: [compSalary],
      };
      const compAccounts: Account[] = [
        { ...isa, balance: 85_000, contribution: { cap: null, kind: "spare" } },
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
        years: 10,
      };
      const spLines = statePensionLines(ownerWithSp, spPlan);
      const schedule: Schedule = {
        expenses: [{ ...living, amount: 22_000 }],
        income: spLines,
      };
      const saved: Account[] = [{ ...isa, balance: 130_000 }];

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
          { measure: "worth" as const, of: "pounds" as const, times: 100_000 },
        ],
      };
      const conditionalPlan: Plan = {
        ...spPlan,
        owners: [conditionalOwner],
        retires: 77,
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
        born: 1965,
        id: 1,
        qualifyingYears: 30,
        retirement: atAge(63),
      };
      const runPlan: Plan = {
        born: spOwner.born,
        from: 2026,
        inflation: 0.025,
        month: 0,
        owners: [spOwner],
        rate: 0.065,
        retires: 63,
        years: 8,
      };
      const runSchedule: Schedule = {
        expenses: [{ ...living, amount: 30_000 }],
        income: [
          { ...salary, amount: 40_000, bonus: 2_000, owner: spOwner.id },
          ...statePensionLines(spOwner, runPlan),
        ],
      };
      const runAccounts: Account[] = [{ ...isa, balance: 80_000, owner: 1 }];
      const count = 8;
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
          batchSize: 6.7,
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
      const count = 5;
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
        accounts: [{ ...isa, balance: 115_000 }],
        plan: {
          ...basePlan,
          byYear: [0.09, 0.08, 0.07],
          owners: [{ ...owner, retirement: atAge(40) }],
          rate: 0.03,
          retires: 40,
          years: 6,
        },
        schedule: { expenses: [{ ...living, amount: 22_000 }], income: [] },
        spread: activeSpread,
      });

      expect(actual).toStrictEqual(expected);
    });

    it("matches brute-force lastsTried on a full-length glide path", async () => {
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 120_000 }],
        plan: {
          ...basePlan,
          byYear: Array.from({ length: 6 }, (_, index) => 0.07 - index * 0.002),
          owners: [{ ...owner, retirement: atAge(40) }],
          rate: 0.07,
          retires: 40,
          years: 6,
        },
        schedule: { expenses: [{ ...living, amount: 22_000 }], income: [] },
        spread: {
          ...activeSpread,
          byYear: Array.from({ length: 6 }, () => 0.1),
        },
      });

      expect(actual).toStrictEqual(expected);
    });

    it("matches brute-force lastsTried on conditional retirement with retiresBy", async () => {
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 150_000 }],
        plan: {
          ...basePlan,
          born: 1968,
          owners: [
            {
              ...owner,
              born: 1968,
              retirement: [
                {
                  measure: "worth" as const,
                  of: "pounds" as const,
                  times: 200_000,
                },
                { measure: "age" as const, of: "years" as const, times: 60 },
              ],
            },
          ],
          retires: 65,
          years: 6,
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
        born: 1964,
        qualifiedThrough: 2025,
        qualifyingYears: 20,
        retirement: [
          { measure: "worth" as const, of: "pounds" as const, times: 220_000 },
        ],
      };
      const spCondPlan: Plan = {
        ...basePlan,
        born: spCondOwner.born,
        owners: [spCondOwner],
        retires: 71,
        years: 8,
      };
      const { actual, expected } = await parityFor({
        accounts: [{ ...isa, balance: 170_000 }],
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
