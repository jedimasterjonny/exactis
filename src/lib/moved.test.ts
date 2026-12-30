// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { Account } from "@/data/accounts";
import type { Kept } from "@/data/household";

import { accounts, sipp } from "@/data/accounts.fixture";
import { children } from "@/data/children.fixture";
import { bnyCma, bnyMappings, cma } from "@/data/cma.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { soundKept } from "@/data/household";
import { kept } from "@/data/household.fixture";
import { incomeLines } from "@/data/income.fixture";
import { curve } from "@/data/inflation.fixture";
import { atAge } from "@/data/milestones";
import { owners, sam } from "@/data/owners.fixture";
import { portfolios, targets, targetsUnder } from "@/data/targets.fixture";
import { endWorthOf, futureOf } from "@/engine/futures";
import { laidOut, monthsOn, project } from "@/engine/projection";
import { Refusal } from "@/lib/answer";

import {
  changedIn,
  investedIn,
  movedOver,
  movedSince,
  sideOf,
  standingOf,
} from "./moved";

// The accounts given with one of them, by its id, changed as given.
function changed(
  accounts: readonly Account[],
  id: number,
  change: Partial<Account>,
): readonly Account[] {
  return accounts.map((account) =>
    account.id === id ? { ...account, ...change } : account,
  );
}

// A household closed the months given after the one it was closed at
// before, each balance at what the plan expected of it and dated on the
// day of the close, with whatever a test gives in their place.
function closed(
  from: Kept,
  { months = 1, ...changes }: Partial<Kept> & { readonly months?: number } = {},
): Kept {
  const { accounts, plan, schedule } = soundKept(from).household;
  const run = laidOut(accounts, schedule, plan);
  const carried = new Map(
    monthsOn(run.accounts, run.schedule, { months, plan: run.plan }).map(
      ({ account, balance }) => [account.id, Math.round(balance)],
    ),
  );
  const month = from.asOf.month + months;
  return {
    ...from,
    accounts: from.accounts.map((account) => ({
      ...account,
      balance: carried.get(account.id) ?? account.balance,
      setOn: "2026-10-02",
    })),
    asOf: { month: month % 12, year: from.asOf.year + Math.floor(month / 12) },
    ...changes,
  };
}

// The reference household as the close of August 2026 left it, its
// owner retiring once the plan is worth an invented £1.6m, with
// whatever a test gives in its place.
function closing(changes: Partial<Kept> = {}): Kept {
  return {
    ...kept,
    owners: [
      {
        ...owners[0],
        retirement: [{ measure: "worth", of: "pounds", times: 1_600_000 }],
      },
    ],
    ...changes,
  };
}

// The liquid net worth a kept household's own projection holds in the
// first year at or after the age given, read directly rather than
// walked to.
function liquidAt(household: Kept, age: number): number | undefined {
  const { accounts: held, plan, schedule } = soundKept(household).household;
  return futureOf(project(held, schedule, plan), {
    accounts: held,
    plan,
    schedule,
  }).measured.find((year) => year.age >= age)?.liquid;
}

const before = closing();
const asPlanned = closed(before);
// Short horizon (2 years instead of 57) for tests that verify balances,
// rate sources, changes, or step groupings without 57-year pound snapshots.
const shortAges = { ends: 36 };
const shortBefore = closing({ ages: shortAges });
const shortPlanned = closed(shortBefore);

describe("movedSince", () => {
  it("moves nothing between a household and itself", () => {
    const moved = movedSince(shortBefore, shortBefore);

    expect(moved.months).toBe(0);
    expect(moved.steps).toStrictEqual([]);
    expect(moved.now).toStrictEqual(moved.expected);
    expect(moved.changes).toStrictEqual([]);
    expect(moved.rates).toStrictEqual([]);
  });

  // The month carries the fixture's £901,462 to £909,489: £5,330 paid
  // into the pension and off the mortgage, and £2,697 of growth and
  // interest besides. The owner retires once the plan is worth £1.6m,
  // in 2040, at 48, which is where the liquid worth is read.
  it("moves nothing where the month closed as the plan expected", () => {
    expect(movedSince(before, asPlanned)).toStrictEqual({
      age: 48,
      balances: {
        actual: [],
        expected: 909_489,
        moved: 2697,
        now: 909_489,
        paid: 5330,
        planned: 5330,
        stood: 901_462,
        unchecked: 0,
      },
      changes: [],
      expected: { liquid: 334_834, retired: 2040 },
      fixed: 48,
      invested: 0,
      months: 1,
      now: { liquid: 334_834, retired: 2040 },
      rates: [],
      steps: [],
    });
  });

  // An invented £10,000 more in the ISA than the plan expected lifts
  // the liquid worth at 48, keeping retirement in 2040.
  it("takes a balance the plan did not expect as the balances' step alone", () => {
    const moved = movedSince(before, {
      ...asPlanned,
      accounts: changed(asPlanned.accounts, 2, {
        balance: (asPlanned.accounts[1]?.balance ?? 0) + 10_000,
      }),
    });

    expect(moved.steps).toStrictEqual([
      { groups: ["balances"], standing: { liquid: 347_813, retired: 2040 } },
    ]);
    expect(moved.balances.now - moved.balances.expected).toBe(10_000);
    expect(moved.now).toStrictEqual(moved.steps[0]?.standing);
  });

  // The pension left as it stood: of the £5,330 the plan paid, only the
  // £980 off the mortgage is counted, and the pension reads as standing
  // still against the plan, £5,963 short of it.
  it("counts a balance left as it stood as unchecked, paid nothing", () => {
    const moved = movedSince(shortBefore, {
      ...shortPlanned,
      accounts: [accounts[0], ...shortPlanned.accounts.slice(1)],
    });

    expect(moved.balances).toStrictEqual({
      actual: [],
      expected: 909_489,
      moved: 1084,
      now: 903_526,
      paid: 980,
      planned: 980,
      stood: 901_462,
      unchecked: 1,
    });
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
  });

  // August is cut on Tuesday the 25th and September on Friday the 25th,
  // so of what the fixture's accounts were paid, the ISA's £1,500 and
  // the pension's £2,376 less £40 fall between the two, and the
  // payments on the 25th of August before them. They stand in for the
  // plan's £4,350 into the pension and nothing into the ISA, beside the
  // £980 the plan paid off the mortgage, and what is left of the
  // difference moved the balances. The brokerage account has no account
  // of its name.
  it("takes what Portfolio Performance says was paid into an account of its name between the two cuts", () => {
    const imported = (importedOn: string): Kept => ({
      ...shortPlanned,
      targets: { ...targets, importedOn, portfolios },
    });

    expect(
      movedSince(shortBefore, imported("2026-09-25")).balances,
    ).toStrictEqual({
      actual: ["Workplace pension", "Stocks & shares ISA"],
      expected: 909_489,
      moved: 3211,
      now: 909_489,
      paid: 4816,
      planned: 5330,
      stood: 901_462,
      unchecked: 0,
    });
  });

  // The current account named as the pension is, so which of the two
  // the pension's £2,336 was paid into cannot be told, and the plan's
  // £4,350 stands for the pension instead.
  it("takes the plan's paid in for a name two accounts carry", () => {
    const named = closing({
      accounts: changed(kept.accounts, 3, { name: "Workplace pension" }),
      ages: shortAges,
    });
    const now = closed(named, {
      targets: { ...targets, importedOn: "2026-09-25", portfolios },
    });

    expect(movedSince(named, now).balances).toMatchObject({
      actual: ["Stocks & shares ISA"],
      moved: 1197,
      paid: 6830,
    });
  });

  // The ISA renamed and explicitly linked to Portfolio Performance's
  // Brokerage account (with an invented £500 paid on 2026-09-12)
  // receives Brokerage's actual paid-in under its Exactis account name:
  // £2,336 pension + £500 ISA + £980 mortgage = £3,816.
  it("resolves paid-in history through an explicit portfolio link when names differ", () => {
    const linked = closing({
      accounts: changed(kept.accounts, 2, {
        name: "My renamed ISA",
        portfolio: "Brokerage",
      }),
      ages: shortAges,
    });
    const withBrokerage = portfolios.map((portfolio) =>
      portfolio.name === "Brokerage"
        ? { ...portfolio, paid: [{ amount: 500, on: "2026-09-12" }] }
        : portfolio,
    );
    const now = closed(linked, {
      targets: {
        ...targets,
        importedOn: "2026-09-25",
        portfolios: withBrokerage,
      },
    });

    expect(movedSince(linked, now).balances).toMatchObject({
      actual: ["Workplace pension", "My renamed ISA"],
      paid: 3816,
    });
  });

  // Two Exactis accounts linked to the same Portfolio Performance
  // account — or one linked and one unlinked resolving to the same key
  // — are both left out so inflows are never counted twice.
  it("excludes a portfolio key claimed by two accounts via links or name", () => {
    const twoLinked = closing({
      accounts: changed(
        changed(kept.accounts, 2, { portfolio: "Brokerage" }),
        6,
        { portfolio: "Brokerage" },
      ),
      ages: shortAges,
    });
    const twoLinkedNow = closed(twoLinked, {
      targets: { ...targets, importedOn: "2026-09-25", portfolios },
    });

    expect(movedSince(twoLinked, twoLinkedNow).balances).toMatchObject({
      actual: [],
      paid: 5330,
    });

    const mixed = closing({
      accounts: changed(kept.accounts, 3, { portfolio: "Workplace pension" }),
      ages: shortAges,
    });
    const mixedNow = closed(mixed, {
      targets: { ...targets, importedOn: "2026-09-25", portfolios },
    });

    expect(movedSince(mixed, mixedNow).balances).toMatchObject({
      actual: ["Stocks & shares ISA"],
      paid: 6830,
    });
  });

  // Whitespace-padded Portfolio names match linked savings, blank or
  // duplicate trimmed Portfolio names are excluded rather than silently
  // overwriting, and non-saving accounts (like a house or debt) sharing
  // a Portfolio name neither receive paid-in nor collide with a saving.
  it("trims portfolio names, excludes duplicate or blank portfolio entries, and ignores non-savings", () => {
    const withCollision = closing({
      accounts: changed(
        changed(kept.accounts, 2, { name: "My ISA", portfolio: "Brokerage" }),
        4,
        { name: "Brokerage" },
      ),
      ages: shortAges,
    });
    const baseNow = closed(withCollision);
    const trimmedNow: Kept = {
      ...baseNow,
      targets: {
        ...targets,
        importedOn: "2026-09-25",
        portfolios: [
          ...portfolios.filter(({ name }) => name !== "Brokerage"),
          {
            cash: 0,
            name: "  Brokerage  ",
            paid: [{ amount: 500, on: "2026-09-12" }],
          },
          { cash: 0, name: "   ", paid: [{ amount: 999, on: "2026-09-12" }] },
          {
            cash: 0,
            name: "Mortgage",
            paid: [{ amount: 777, on: "2026-09-12" }],
          },
        ],
      },
    };

    expect(movedSince(withCollision, trimmedNow).balances).toMatchObject({
      actual: ["Workplace pension", "My ISA"],
      paid: 3816,
    });

    const dupPortfolioNow: Kept = {
      ...baseNow,
      targets: {
        ...targets,
        importedOn: "2026-09-25",
        portfolios: [
          ...portfolios.filter(({ name }) => name !== "Brokerage"),
          {
            cash: 0,
            name: "Brokerage",
            paid: [{ amount: 500, on: "2026-09-12" }],
          },
          {
            cash: 0,
            name: " Brokerage ",
            paid: [{ amount: 900, on: "2026-09-12" }],
          },
        ],
      },
    };

    expect(movedSince(withCollision, dupPortfolioNow).balances).toMatchObject({
      actual: ["Workplace pension"],
      paid: 3316,
    });
  });

  // Imported on the 24th, the file need not hold all that was paid by
  // September's cut on the 25th, and with no target allocation there is
  // nothing it says.
  it("takes the plan's paid in where the file was imported before the cut, or none is", () => {
    for (const changes of [
      { targets: { ...targets, importedOn: "2026-09-24", portfolios } },
      { targets: null },
    ]) {
      expect(
        movedSince(shortBefore, { ...shortPlanned, ...changes }).balances,
      ).toMatchObject({ actual: [], paid: 5330 });
    }
  });

  // The month made short by an invented £9,000 a month of spending,
  // which the plan would draw out of the cash: the month end draws
  // nothing, so the £8,000 the statement shows drawn is the balances'.
  it("reads what a short month drew on the savings as the balances' move", () => {
    const short = closing({
      accounts: changed(kept.accounts, 6, { isDroppable: true }),
      ages: shortAges,
      next: 31,
      schedule: {
        ...kept.schedule,
        expenses: [
          ...kept.schedule.expenses,
          { ...expenseLines[0], amount: 9000, id: 30, name: "Invented" },
        ],
      },
    });
    const expected = closed(short);

    expect(expected.accounts[2]?.balance).toBe(short.accounts[2]?.balance);

    const moved = movedSince(short, {
      ...expected,
      accounts: changed(expected.accounts, 3, {
        balance: (short.accounts[2]?.balance ?? 0) - 8000,
      }),
    });

    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
    expect(moved.balances.now - moved.balances.expected).toBe(-8000);
  });

  // The stocks typed at 6% rather than 5%, and the fees at a quarter of
  // a point, are one step, naming the rates typed and the fees.
  it("takes the rates and their sources as a step of their own", () => {
    const moved = movedSince(before, {
      ...asPlanned,
      deductions: { ...before.deductions, fees: 0.0025 },
      rates: { ...before.rates, stocks: 0.06 },
    });

    expect(moved.rates).toStrictEqual(["rates", "deductions"]);
    expect(moved.changes).toStrictEqual([]);
    expect(moved.steps).toStrictEqual([
      { groups: ["rates"], standing: { liquid: 189_174, retired: 2038 } },
    ]);
  });

  // Under the CMA's rates, with the ISA an invented £10,000 over the
  // plan: the same allocation imported again on a new day, at invented
  // values and holdings, with what was paid in, one category renamed and
  // the categories in the other order; the mappings made in the other
  // order; and the fees confirmed still right. None moves a rate, so the
  // walk is the balances' step alone, and it ends where the household
  // now reads.
  it("takes no rates step for an import or a confirmation that moves no rate", () => {
    const live = closing({ ages: shortAges, rateSet: "cma" });
    const planned = closed(live);
    const isa = changed(planned.accounts, 2, {
      balance: (planned.accounts[1]?.balance ?? 0) + 10_000,
    });
    const now: Kept = {
      ...planned,
      accounts: isa,
      deductions: { ...live.deductions, setOn: "2026-09-26" },
      mappings: live.mappings.toReversed(),
      targets: {
        categories: targets.categories
          .map((category, index) => ({
            ...category,
            accounts: [{ name: "Stocks & shares ISA", value: 1000 + index }],
            isImplemented: true,
            name: index === 0 ? "Invented" : category.name,
            value: category.value + 777 + index,
          }))
          .toReversed(),
        importedOn: "2026-09-26",
        portfolios,
      },
    };
    const moved = movedSince(live, now);

    expect(moved.rates).toStrictEqual([]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
    expect(moved.now).toStrictEqual(
      movedSince(live, { ...planned, accounts: isa }).now,
    );
    expect(moved.now.liquid).toBe(liquidAt(now, moved.age));
  });

  // The same allocation imported again with an invented 5 points moved
  // from the first category asking for a share to the second, which are
  // mapped onto different classes: a source the rates read changed.
  it("takes a re-import that moves a share as a rates step", () => {
    const live = closing({ ages: shortAges, rateSet: "cma" });
    const planned = closed(live);
    const [from, to] = targets.categories.filter(({ share }) => share > 0);
    const by = new Map([
      [from?.id, -0.05],
      [to?.id, 0.05],
    ]);
    const moved = movedSince(live, {
      ...planned,
      accounts: changed(planned.accounts, 2, {
        balance: (planned.accounts[1]?.balance ?? 0) + 10_000,
      }),
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: category.share + (by.get(category.id) ?? 0),
        })),
        importedOn: "2026-09-26",
      },
    });

    expect(moved.rates).toStrictEqual(["targets"]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
      ["rates"],
    ]);
    expect(moved.steps[1]?.standing.liquid).not.toBe(
      moved.steps[0]?.standing.liquid,
    );
  });

  // The same allocation imported again beside an invented £300 a month
  // of spending: the spending is the household's change, and the import
  // is named nowhere.
  it("takes a re-import beside an expense as the expense's change alone", () => {
    const live = closing({ ages: shortAges, rateSet: "cma" });
    const planned = closed(live);
    const moved = movedSince(live, {
      ...planned,
      accounts: changed(planned.accounts, 2, {
        balance: (planned.accounts[1]?.balance ?? 0) + 10_000,
      }),
      next: 31,
      schedule: {
        ...live.schedule,
        expenses: [
          ...live.schedule.expenses,
          { ...expenseLines[0], amount: 300, id: 30, name: "Invented" },
        ],
      },
      targets: { ...targets, importedOn: "2026-09-26", portfolios },
    });

    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
      ["changes"],
    ]);
    expect([moved.changes, moved.rates]).toStrictEqual([["schedule"], []]);
  });

  // A linked plan-rate account whose per-account category mix shifts on
  // re-import triggers a "targets" rates step even when global target
  // shares are unchanged; proportional scaling of holdings does not, and
  // newly linking an account in now does not trigger a spurious targets
  // step.
  it("tracks normalized per-account holdings for linked plan-rate accounts in before", () => {
    const withHoldings = (uk: number, bonds: number): Kept["targets"] => ({
      ...targets,
      categories: targets.categories.map((category) => {
        if (category.name === "UK equity") {
          return {
            ...category,
            accounts: [{ name: "ISA Portfolio", value: uk }],
          };
        }
        if (category.name === "Global bonds, hedged") {
          return {
            ...category,
            accounts: [{ name: "ISA Portfolio", value: bonds }],
          };
        }
        return category;
      }),
    });
    const linkedBefore = closing({
      accounts: changed(
        changed(kept.accounts, 2, { portfolio: "ISA Portfolio" }),
        6,
        { portfolio: "Empty Portfolio" },
      ),
      ages: shortAges,
      rateSet: "cma",
      targets: withHoldings(80_000, 20_000),
    });
    const linkedPlanned = closed(linkedBefore);

    // Proportional doubling keeps normalized shares identical: no rates step.
    const scaled = movedSince(linkedBefore, {
      ...linkedPlanned,
      targets: withHoldings(160_000, 40_000),
    });
    expect(scaled.rates).toStrictEqual([]);

    // Shifting mix from 80/20 to 20/80 moves bespoke rate: triggers targets step.
    const shifted = movedSince(linkedBefore, {
      ...linkedPlanned,
      targets: withHoldings(20_000, 80_000),
    });
    expect(shifted.rates).toStrictEqual(["targets"]);
    expect(shifted.steps.map(({ groups }) => groups)).toStrictEqual([
      ["rates"],
    ]);

    // Newly linking in now does not trigger a targets step when global
    // target shares are unchanged; only changes ("accounts") triggers.
    const unlinkedBefore = closing({
      ages: shortAges,
      rateSet: "cma",
      targets: withHoldings(80_000, 20_000),
    });
    const unlinkedPlanned = closed(unlinkedBefore);
    const newlyLinked = movedSince(unlinkedBefore, {
      ...unlinkedPlanned,
      accounts: changed(unlinkedPlanned.accounts, 2, {
        portfolio: "ISA Portfolio",
      }),
      targets: withHoldings(20_000, 80_000),
    });
    expect(newlyLinked.rates).toStrictEqual([]);
    expect(newlyLinked.changes).toStrictEqual(["accounts"]);
  });

  // An invented line of £500 a month from 2026, a child and a plan
  // running to 95 are the household's own changes, named in the order
  // the screens hold them.
  it("takes every other change as the last step, naming what changed", () => {
    const moved = movedSince(before, {
      ...asPlanned,
      ages: { ends: 95 },
      children: [children[0]],
      next: 31,
      schedule: {
        ...before.schedule,
        expenses: [
          ...before.schedule.expenses,
          { ...expenseLines[0], amount: 500, id: 30, name: "Invented" },
        ],
      },
    });

    expect(moved.changes).toStrictEqual(["children", "schedule", "ages"]);
    expect(moved.rates).toStrictEqual([]);
    expect(moved.steps).toStrictEqual([
      { groups: ["changes"], standing: { liquid: 280_472, retired: 2042 } },
    ]);
  });

  // The SIPP opened and the current account closed since: neither is in
  // the balances' sums, which run over the accounts both hold, and both
  // are the household's changes.
  it("takes accounts added or removed as changes, and sums the balances both hold", () => {
    const moved = movedSince(shortBefore, {
      ...shortPlanned,
      accounts: [
        ...shortPlanned.accounts.filter(({ id }) => id !== 3),
        { ...sipp, balance: 4000, owner: 1 },
      ],
      next: 21,
    });

    expect(moved.changes).toStrictEqual(["accounts"]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["changes"],
    ]);
    expect(moved.balances.stood).toBe(901_462 - 16_900);
  });

  // The current account turned into a debt of £500: its balance below
  // nothing is refused on a current account, so the balances are taken
  // together with the change of kind, and the step names both.
  it("takes a group the rules refuse together with the groups after it", () => {
    const moved = movedSince(shortBefore, {
      ...shortPlanned,
      accounts: changed(shortPlanned.accounts, 3, {
        balance: -500,
        kind: "debt",
      }),
    });

    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances", "changes"],
    ]);
    expect(moved.changes).toStrictEqual(["accounts"]);
  });

  // The rules refusing the ISA's invented £10,000 over the plan on the
  // household as it stood, as a rule tightened since might, but not on
  // the household now, which differs from it only in its points: the
  // step carrying the balances there names them alone.
  it("names only the groups that changed in a step carried to the household now", async () => {
    const isa = (shortPlanned.accounts[1]?.balance ?? 0) + 10_000;
    const now: Kept = {
      ...shortPlanned,
      accounts: changed(shortPlanned.accounts, 2, { balance: isa }),
      points: [
        ...shortBefore.points,
        ...shortBefore.points
          .slice(-1)
          .map((point) => ({ ...point, month: shortPlanned.asOf })),
      ],
    };
    const { soundKept: rules } = await vi.importActual<{
      readonly soundKept: typeof soundKept;
    }>("@/data/household");
    vi.mocked(soundKept).mockImplementation((value) => {
      const kept = JSON.stringify(value);
      if (
        kept.includes(`"balance":${String(isa)}`) &&
        !kept.includes(JSON.stringify(now.points))
      ) {
        throw new Refusal("A rule since tightened");
      }
      return rules(value);
    });

    const moved = movedSince(shortBefore, now);

    expect(moved.changes).toStrictEqual([]);
    expect(moved.rates).toStrictEqual([]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
  });

  it("carries the plan's expectation over every month since the close", () => {
    const moved = movedSince(shortBefore, closed(shortBefore, { months: 3 }));

    expect(moved.months).toBe(3);
    expect(moved.steps).toStrictEqual([]);
  });

  // Worth an invented £100m is never reached, so there is no year, and
  // the liquid worth is read at 42, where this plan ends.
  const neverRetiring = closing({
    ages: { ends: 42 },
    owners: [
      {
        ...owners[0],
        retirement: [{ measure: "worth", of: "pounds", times: 100_000_000 }],
      },
    ],
  });
  const neverPlanned = closed(neverRetiring);

  it("says never where the plan's owner never retires, and reads the worth at the plan's end", () => {
    const moved = movedSince(neverRetiring, neverPlanned);

    expect(moved.age).toBe(42);
    expect(moved.expected.retired).toBeNull();
  });

  // Never retiring, with the ISA an invented £10,000 over the plan and
  // the plan cut to end at 38 rather than 42: every state is read at 38,
  // which every state reaches, and cutting the end moves nothing there.
  it("reads every row at the age the plan now ends at, where it ends before the age held", () => {
    const moved = movedSince(neverRetiring, {
      ...neverPlanned,
      accounts: changed(neverPlanned.accounts, 2, {
        balance: (neverPlanned.accounts[1]?.balance ?? 0) + 10_000,
      }),
      ages: { ends: 38 },
    });

    expect([moved.age, moved.fixed]).toStrictEqual([38, 42]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
      ["changes"],
    ]);
    expect(moved.steps[1]?.standing).toStrictEqual(moved.steps[0]?.standing);
  });

  // Never retiring, with the plan run on to 46: the worth is still read
  // at 42, the end the month end expected.
  it("holds the age where the plan now ends after it", () => {
    const moved = movedSince(neverRetiring, {
      ...neverPlanned,
      ages: { ends: 46 },
    });

    expect([moved.age, moved.fixed]).toStrictEqual([42, 42]);
  });

  // Retired at an invented 30, before the plan opens at 34, with the ISA
  // an invented £10,000 over the plan: every state is read in the plan's
  // first year, at 34, while the month end still expected retirement at
  // 30.
  const retiredEarly = closing({
    ages: { ends: 40 },
    owners: [{ ...owners[0], retirement: atAge(30) }],
  });
  const retiredPlanned = closed(retiredEarly);

  it("reads every row at the age the plan opens at, where its owner retired before it opens", () => {
    const now: Kept = {
      ...retiredPlanned,
      accounts: changed(retiredPlanned.accounts, 2, {
        balance: (retiredPlanned.accounts[1]?.balance ?? 0) + 10_000,
      }),
    };
    const moved = movedSince(retiredEarly, now);

    expect([moved.age, moved.fixed]).toStrictEqual([34, 30]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
    expect(moved.now.liquid).toBe(liquidAt(now, 34));
  });

  // Retired at 30 as the month end expected, then moved to an invented
  // 40 in the household's changes: the worth is still read at 34, the
  // age the month end's plan opens at, and retirement now falls in 2032,
  // the year the owner, born in 1992, turns 40.
  it("holds the age the month end's plan opens at where retirement has since moved past it", () => {
    const moved = movedSince(retiredEarly, {
      ...retiredPlanned,
      owners: [{ ...owners[0], retirement: atAge(40) }],
    });

    expect([moved.age, moved.fixed]).toStrictEqual([34, 30]);
    expect(moved.now.retired).toBe(2032);
  });

  // With none of the reference's spending the month pays the ISA a
  // twelfth of its £20,000.
  it("says what the plan paid into the ISAs and the GIAs over the months closed", () => {
    const spare = closing({
      ages: shortAges,
      schedule: { ...kept.schedule, expenses: [] },
    });

    expect(movedSince(spare, closed(spare)).invested).toBe(1667);
  });
});

describe("investedIn", () => {
  // The reference's pension, ISA and current account, and a GIA beside
  // them, each paid an invented sum: the ISA's £1,000.40 and the GIA's
  // £200.30 come to £1,200.70, the pension's and the cash's left out.
  it("sums what the months paid into the ISAs and the GIAs, in whole pounds", () => {
    const [pension, isa, current] = accounts;
    const paid = [
      { account: pension, paid: 500 },
      { account: isa, paid: 1000.4 },
      { account: current, paid: 300 },
      {
        account: { ...isa, id: 99, kind: "taxable" as const, name: "GIA" },
        paid: 200.3,
      },
    ].map(({ account, paid }) => ({ account, balance: 0, paid }));

    expect(investedIn(paid)).toBe(1201);
  });
});

describe("movedOver", () => {
  // The reference as the close of August left it, each balance set on
  // the day of that close, as a close sets them. Short horizon for tests
  // that do not depend on reaching retirement; 47 reaches retirement at
  // 46 when stocks move to 6%.
  const datedAccounts = kept.accounts.map((account) => ({
    ...account,
    setOn: "2026-08-25",
  }));
  const dated = closing({ accounts: datedAccounts, ages: { ends: 47 } });
  const datedPlanned = closed(dated);
  const shortDated = closing({ accounts: datedAccounts, ages: shortAges });
  const shortDatedPlanned = closed(shortDated);
  const set = { accounts: datedAccounts, asOf: dated.asOf };

  // Only the ISA's invented £10,000 over the plan since, so the
  // household now holds the plan August's close left.
  it("walks a close's balances laid over the household now as movedSince walks the household that close left", () => {
    const now: Kept = {
      ...shortDatedPlanned,
      accounts: changed(shortDatedPlanned.accounts, 2, {
        balance: (shortDatedPlanned.accounts[1]?.balance ?? 0) + 10_000,
      }),
    };

    expect(movedOver(set, now)).toStrictEqual(movedSince(shortDated, now));
  });

  // The stocks typed at 6% rather than 5% since: the month end expects
  // 6% of August's balances, so the step is the balances' alone, and it
  // ends on the year the household now retires in.
  it("takes the rates changed since into what the month end expected, rather than a step", () => {
    const now: Kept = {
      ...datedPlanned,
      rates: { ...dated.rates, stocks: 0.06 },
    };
    const moved = movedOver(set, now);

    expect(moved.rates).toStrictEqual([]);
    expect(moved.steps.map(({ groups }) => groups)).toStrictEqual([
      ["balances"],
    ]);
    expect(moved.now.retired).toBe(movedSince(dated, now).now.retired);
  });

  // The SIPP opened since at an invented £4,000, and the current account
  // closed: the SIPP opens where it stands now and the current account
  // is left out, so neither is in the balances' sums.
  it("holds an account opened since where it stands, and leaves out one closed", () => {
    const now: Kept = {
      ...shortDatedPlanned,
      accounts: [
        ...shortDatedPlanned.accounts.filter(({ id }) => id !== 3),
        { ...sipp, balance: 4000, owner: 1 },
      ],
      next: 21,
    };
    const moved = movedOver(set, now);

    expect(moved.balances).toMatchObject({
      stood: 901_462 - 16_900,
      unchecked: 0,
    });
    expect(moved.changes).toStrictEqual([]);
  });
});

describe("changedIn", () => {
  // The household's pension set to £420,000 on the tenth, and no CMA or
  // curve pulled in the scenario, which adopting fills from the
  // household's.
  it("finds no line between a household and itself, nor in its balances, their days or what was pulled", () => {
    expect(changedIn(kept, kept)).toStrictEqual([]);
    expect(
      changedIn(kept, {
        ...kept,
        accounts: changed(kept.accounts, 6, {
          balance: 420_000,
          setOn: "2026-09-10",
        }),
        cma: null,
        curve: null,
      }),
    ).toStrictEqual([]);
  });

  // The household on August's vintage and September's curve, and a
  // scenario that pulled an invented November vintage and a curve the
  // Bank gave on the first of October; the two the other way about; and
  // a scenario holding August's again, with an invented April vintage
  // before it, and a curve of September's day at other rates.
  it("lists the CMA and the curve where the scenario pulled a later one or the household holds none, and neither where its pull is earlier, the same or none", () => {
    const later: Kept = {
      ...kept,
      cma: {
        latest: {
          ...cma,
          asOf: "2026-10-30",
          vintage: { month: 10, year: 2026 },
        },
        previous: cma,
      },
      curve: {
        asOf: "2026-10-01",
        implied: { 5: 0.0331, 10: 0.0327, 20: 0.0322, 30: 0.0318 },
      },
    };
    const tied: Kept = {
      ...kept,
      cma: {
        latest: cma,
        previous: {
          ...cma,
          asOf: "2026-03-31",
          vintage: { month: 3, year: 2026 },
        },
      },
      curve: { ...curve, implied: { 5: 0.03, 10: 0.03, 20: 0.03, 30: 0.03 } },
    };
    const none: Kept = { ...kept, cma: null, curve: null };
    const labelled = (household: Kept, scenario: Kept): readonly string[] =>
      changedIn(household, scenario).map(({ label }) => label);

    expect(labelled(kept, later)).toStrictEqual(["BlackRock CMA", "BoE curve"]);
    expect(labelled(none, kept)).toStrictEqual(["BlackRock CMA", "BoE curve"]);
    expect(labelled(later, kept)).toStrictEqual([]);
    expect(labelled(kept, tied)).toStrictEqual([]);
    expect(labelled(later, none)).toStrictEqual([]);
  });

  // The household's allocation imported again since the scenario was
  // made, each category holding an invented £500 more and renamed, the
  // file listing them the other way up, with every account's cash and
  // paid in, and its mappings made in another order; and the scenario's
  // fees confirmed still right. None of it moves a rate.
  it("lists neither the target allocation nor the fees where the two differ only in an import and a confirmation", () => {
    expect(
      changedIn(
        {
          ...kept,
          mappings: kept.mappings.toReversed(),
          targets: {
            categories: targets.categories
              .map((category) => ({
                ...category,
                name: `${category.name} fund`,
                value: category.value + 500,
              }))
              .toReversed(),
            importedOn: "2026-09-26",
            portfolios,
          },
        },
        { ...kept, deductions: { ...kept.deductions, setOn: "2026-09-26" } },
      ),
    ).toStrictEqual([]);
  });

  // The household's allocation imported again since, and a scenario
  // asking for equity alone, mapping one category fewer, or charging
  // fees of an invented 0.15%.
  it("lists the target allocation where the scenario moves a share or a mapping, whatever was imported since, and the fees where it changes them", () => {
    const imported = {
      ...kept,
      targets: { ...targets, importedOn: "2026-09-26", portfolios },
    };
    const labelled = (scenario: Kept): readonly string[] =>
      changedIn(imported, scenario).map(({ label }) => label);

    expect(
      labelled({ ...kept, targets: targetsUnder("Equity") }),
    ).toStrictEqual(["Target allocation"]);
    expect(
      labelled({ ...kept, mappings: kept.mappings.slice(1) }),
    ).toStrictEqual(["Target allocation"]);
    expect(
      labelled({ ...kept, deductions: { ...kept.deductions, fees: 0.0015 } }),
    ).toStrictEqual(["Fees and yield"]);
  });

  // A scenario that adds Sam and Ada, retires its owner at 58, takes
  // away the pension, earns on the current account, opens premium
  // bonds, raises the salary, drops the childcare, renames Downsize,
  // runs the plan to 95, draws the pension first, sets a glide path,
  // raises the fees and runs on the CMA's rates.
  it("lists each record the scenario added, changed or removed by its kind and name, then each setting by its name", () => {
    const [me] = owners;
    const scenario: Kept = {
      ...kept,
      accounts: [
        ...changed(kept.accounts, 3, {
          growth: { kind: "fixed", rate: 0.03 },
        }).filter(({ id }) => id !== 6),
        {
          balance: 5000,
          growth: { kind: "fixed", rate: 0.04 },
          id: 20,
          kind: "cash",
          name: "Premium bonds",
        },
      ],
      ages: { ends: 95 },
      children: children.slice(0, 1),
      deductions: { ...kept.deductions, fees: 0.004 },
      drawdown: "pension-first",
      glide: [{ age: 60, bonds: 0.4 }],
      milestones: kept.milestones.map((milestone) =>
        milestone.id === 8
          ? { ...milestone, name: "Move to the coast" }
          : milestone,
      ),
      next: 21,
      owners: [
        { ...me, retirement: [{ measure: "age", of: "years", times: 58 }] },
        sam,
      ],
      rateSet: "cma",
      schedule: {
        expenses: kept.schedule.expenses.filter(({ id }) => id !== 12),
        income: kept.schedule.income.map((line) =>
          line.id === 16 ? { ...line, amount: line.amount + 1000 } : line,
        ),
      },
    };

    expect(changedIn(kept, scenario)).toStrictEqual([
      { change: "changed", key: "Owner:1", label: "Owner · Me" },
      { change: "added", key: "Owner:2", label: "Owner · Sam" },
      { change: "added", key: "Child:20", label: "Child · Ada" },
      {
        change: "changed",
        key: "Account:3",
        label: "Account · Current account",
      },
      { change: "added", key: "Account:20", label: "Account · Premium bonds" },
      {
        change: "removed",
        key: "Account:6",
        label: "Account · Workplace pension",
      },
      { change: "changed", key: "Income:16", label: "Income · Salary" },
      { change: "removed", key: "Expense:12", label: "Expense · Childcare" },
      {
        change: "changed",
        key: "Milestone:8",
        label: "Milestone · Move to the coast",
      },
      { change: "changed", key: "Plan end age", label: "Plan end age" },
      { change: "changed", key: "Drawdown", label: "Drawdown" },
      { change: "changed", key: "Set of rates", label: "Set of rates" },
      { change: "changed", key: "Fees and yield", label: "Fees and yield" },
      { change: "changed", key: "Glide path", label: "Glide path" },
    ]);
  });

  // The scenario lists the ISA before the pension, which moves the spare
  // money; then one that takes the pension away and opens premium bonds
  // ahead of the rest, which moves none of them.
  it("lists the order of the accounts where the scenario reorders those both hold, and not for one added or removed", () => {
    const [pension, isa, ...rest] = accounts;
    const bonds: Account = {
      balance: 5000,
      growth: { kind: "fixed", rate: 0.04 },
      id: 20,
      kind: "cash",
      name: "Premium bonds",
    };

    expect(
      changedIn(kept, { ...kept, accounts: [isa, pension, ...rest] }),
    ).toStrictEqual([
      {
        change: "changed",
        key: "Order of the accounts",
        label: "Order of the accounts",
      },
    ]);
    expect(
      changedIn(kept, { ...kept, accounts: [bonds, isa, ...rest], next: 21 }),
    ).toStrictEqual([
      { change: "added", key: "Account:20", label: "Account · Premium bonds" },
      {
        change: "removed",
        key: "Account:6",
        label: "Account · Workplace pension",
      },
    ]);
  });

  // An income line and an expense line both called Bonus, the expense
  // the scenario's alone.
  it("tells two records of one name apart by what they are", () => {
    const [salary] = incomeLines;
    const [household] = expenseLines;
    const bonuses: Kept = {
      ...kept,
      next: 22,
      schedule: {
        expenses: kept.schedule.expenses,
        income: [...kept.schedule.income, { ...salary, id: 20, name: "Bonus" }],
      },
    };

    expect(
      changedIn(bonuses, {
        ...bonuses,
        schedule: {
          ...bonuses.schedule,
          expenses: [
            ...kept.schedule.expenses,
            { ...household, id: 21, name: "Bonus" },
          ],
        },
      }),
    ).toStrictEqual([
      { change: "added", key: "Expense:21", label: "Expense · Bonus" },
    ]);
  });

  it("reports a line whose group changed as changed", () => {
    const [household, ...rest] = expenseLines;

    expect(
      changedIn(kept, {
        ...kept,
        schedule: {
          ...kept.schedule,
          expenses: [{ ...household, group: "Core" }, ...rest],
        },
      }),
    ).toStrictEqual([
      {
        change: "changed",
        key: `Expense:${String(household.id)}`,
        label: `Expense · ${household.name}`,
      },
    ]);
  });

  it("lists BNY CMA, CMA source, and BNY mapping changes when a scenario differs on them", () => {
    const withBny: Kept = {
      ...kept,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cmaMode: "bny",
    };
    const labelled = (household: Kept, scenario: Kept): readonly string[] =>
      changedIn(household, scenario).map(({ label }) => label);

    expect(labelled(kept, withBny)).toStrictEqual([
      "CMA source",
      "BNY CMA",
      "Target allocation",
    ]);
    expect(
      labelled(withBny, { ...withBny, bnyMappings: bnyMappings.toReversed() }),
    ).toStrictEqual([]);
  });

  // Stepping across rate changes when optional keys (bny, bnyMappings,
  // cmaMode, children, drawdown) are added and removed stays valid
  // under exactOptionalPropertyTypes (never writing undefined keys).
  it("walks BNY, CMA mode, and optional-field rate steps cleanly in movedSince", () => {
    const baseCma = closing({ ages: shortAges, rateSet: "cma" });
    const withAll = closing({
      ages: shortAges,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      children: children.slice(0, 1),
      cmaMode: "average",
      drawdown: "pension-first",
      next: 21,
      rateSet: "cma",
    });
    const added = movedSince(
      baseCma,
      closed(baseCma, {
        bny: { latest: bnyCma, previous: null },
        bnyMappings,
        cmaMode: "average",
      }),
    );
    expect(added.rates).toStrictEqual(["cmaMode", "bny", "targets"]);
    expect(added.steps.map(({ groups }) => groups)).toStrictEqual([["rates"]]);

    const closedAll = closed(withAll);
    const removed = movedSince(withAll, {
      ...baseCma,
      accounts: closedAll.accounts,
      asOf: closedAll.asOf,
      children: children.slice(0, 1),
      drawdown: "pension-first",
      next: 21,
    });
    expect(removed.rates).toStrictEqual(["cmaMode", "bny", "targets"]);
    expect(removed.steps.map(({ groups }) => groups)).toStrictEqual([
      ["rates"],
    ]);
  });
});

describe("sideOf", () => {
  // The reference household's owner, born in 1992, retires at 61 in a
  // plan running to 91.
  it("reads the age a plan's owner retires at and the net worth it holds entering its last year, at its own rates", () => {
    const { accounts: held, plan, schedule } = soundKept(kept).household;

    expect(sideOf(kept)).toStrictEqual({
      ends: 91,
      retires: 61,
      worth: endWorthOf(
        futureOf(project(held, schedule, plan), {
          accounts: held,
          plan,
          schedule,
        }),
      ),
    });
  });

  it("reads no retirement where its owner never retires by the plan's end", () => {
    expect(
      sideOf(
        closing({
          ages: shortAges,
          owners: [
            {
              ...owners[0],
              retirement: [{ measure: "worth", of: "pounds", times: 1e12 }],
            },
          ],
        }),
      ).retires,
    ).toBeNull();
  });
});

describe("standingOf", () => {
  // The reference household's owner, born in 1992, retires at 61, where
  // What moved reads the liquid worth of the household against itself.
  it("reads the age a plan's owner retires at and the liquid worth at it, to the pound, as What moved reads them", () => {
    const moved = movedSince(kept, kept);

    expect(moved.age).toBe(61);
    expect(standingOf(kept)).toStrictEqual({
      age: 61,
      liquid: Math.round(moved.expected.liquid),
      retires: 61,
    });
  });

  // Never retiring, the worth is read at 36, the age this plan runs to.
  it("reads the liquid worth at the age the plan runs to, and no retirement, where its owner never retires", () => {
    const never = closing({
      ages: shortAges,
      owners: [
        {
          ...owners[0],
          retirement: [{ measure: "worth", of: "pounds", times: 1e12 }],
        },
      ],
    });
    const moved = movedSince(never, never);

    expect(standingOf(never)).toStrictEqual({
      age: 36,
      liquid: Math.round(moved.expected.liquid),
      retires: null,
    });
  });

  // Retired at an invented 30, before the plan opens at 34: the worth is
  // read in the plan's first year, labelled with that year's age, and
  // the retirement is kept as the age it came at.
  it("reads the liquid worth at the age the plan opens at, and the age its owner retired at, where they retired before it opens", () => {
    const retired = closing({
      ages: shortAges,
      owners: [{ ...owners[0], retirement: atAge(30) }],
    });
    const { accounts: held, plan, schedule } = soundKept(retired).household;
    const [first] = futureOf(project(held, schedule, plan), {
      accounts: held,
      plan,
      schedule,
    }).measured;

    expect(first?.age).toBe(34);
    expect(standingOf(retired)).toStrictEqual({
      age: first?.age,
      liquid: Math.round(first?.liquid ?? 0),
      retires: 30,
    });
  });
});
