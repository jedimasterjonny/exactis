import type { Account, AccountKind } from "@/data/accounts";
import type { ExpenseLine } from "@/data/expenses";
import type { IncomeKind, IncomeLine } from "@/data/income";
import type { Plan } from "@/data/plan";
import type { LineValues, Month } from "@/data/schedule";
import type { Figures, Owed, PlanMonth } from "@/lib/loans";

import {
  allowanceOf,
  capOf,
  isaAllowance,
  isOwned,
  isPension,
  takesSpare,
} from "@/data/accounts";
import {
  contributionOf,
  incomeKinds,
  isEarned,
  matchOf,
  sacrificeOf,
  totalOf,
} from "@/data/income";
import { retirementYearOf } from "@/data/milestones";
import {
  ageIn,
  debtTermOf,
  earnerOf,
  marginOf,
  pricesIn,
  rateFrom,
  risenWith,
} from "@/data/plan";
import { rules } from "@/data/rules";
import { fixedMonthly, monthly } from "@/lib/cadence";
import { runsIn } from "@/lib/lines";
import { lastPaymentOf, paidUntil, termOf } from "@/lib/loans";
import { keptIn } from "@/lib/maps";
import { monthsBetween } from "@/lib/months";
import {
  april,
  employerNi,
  incomeTaxOn,
  insuranceOn,
  pensionAllowanceOf,
  reliefOf,
  relievableOn,
  sacrificeCapIn,
  taxYearOf,
  upratingIn,
} from "@/lib/tax";

// A month of a year's money, in the pounds of that month and unrounded,
// formatted where it is rendered: each owner's yearly ISA and pension
// allowances as the month reads them, what comes in, what goes out, in
// sum and line by line, what each pension is fed, the income tax and
// the National Insurance the month pays, what each account is paid,
// what each pension paid out of taxed money claims back on it, what is
// left after all of it, and what landed under each allowance, by the
// owner and the kind it is held for, which the projection adds to what
// the tax year has used.
export interface CashFlow extends Taxed {
  readonly allowances: ReadonlyMap<string, number>;
  readonly expenses: number;
  readonly fed: readonly Fed[];
  readonly fixed: readonly Paid[];
  readonly income: number;
  readonly landed: Used;
  readonly left: number;
  readonly relief: readonly Paid[];
  readonly spare: readonly Take[];
  readonly spent: readonly Spent[];
}

// What one owner's lines running in the month are taxed on: the income
// their income tax is charged on, what their lines pay with what lands
// in their pensions past the pension allowance on top, which a draw on
// a pension of theirs is taxed on top of, and the self-employed profit
// among it that their Class 4 is charged on; and whether they are
// working, a salary or a profit of theirs among the lines. The
// projection carries each owner's tax year from these, since a year is
// settled a person at a time, and a drawdown filling the bands passes
// over an owner who is working.
export interface Earned {
  readonly isWorking: boolean;
  readonly owner: number;
  readonly profit: number;
  readonly taxable: number;
}

// A pension a salary feeds: what lands in it a month, the sacrifice
// with the employer's NI saved on its NI-exempt portion and the
// employer's match, the line
// it is fed from, and what that line gives up a month, which comes off
// the month before the month is taxed, where the match comes off
// nothing. Both are the whole of the line's feed whatever room the
// pension's allowance has, since the sacrifice is the employer's
// contribution under the scheme and the scheme pays it in with its
// match; what lands past the allowance is charged as the owner's income.
// In a month that drops the sacrifice it is the employer's floor alone,
// and the line gives up nothing.
export interface Fed extends Paid {
  readonly line: IncomeLine;
  readonly sacrificed: number;
}

// An account and what the month actually pays it, which for a fixed sum
// is the sum it states or as much of it as the month had, and for a
// debt's is the sum it states, or what clears it in the month its last
// payment falls, which it is paid whether or not the month has it. The
// stated sum
// is not carried alongside what was paid, since nothing reads it yet and
// the account itself still holds it. A pension paid out of the month
// lands more than it is paid by the relief it claims, which the flow
// lists apart as a payment of its own rather than carrying it here
// beside what was paid, since what a payment claims depends on what
// the owner's payments before it claimed.
export interface Paid {
  readonly account: Account;
  readonly amount: number;
}

// The two schedules the plan screen holds, as the engine reads them.
export interface Schedule {
  readonly expenses: readonly ExpenseLine[];
  readonly income: readonly IncomeLine[];
}

// An expense line running in the year and what it costs a month.
export interface Spent {
  readonly amount: number;
  readonly line: ExpenseLine;
}

// An account paid the spare money, what it takes a month, and the most
// it takes a year from every source: its cap held beneath the allowance
// its kind has, or the allowance, or nothing at all for a GIA or cash.
export interface Take extends Paid {
  readonly cap: null | number;
}

// A month's money in four sums, as the plan screen's year book reads it:
// what came in; what went out for good, which is the income tax and the
// NI, the expenses, a debt's own fixed sum, and whatever no saving took,
// since the plan takes that as spent; what was put by, a salary's
// sacrifice, a saving's fixed sum and its take of the spare money; and
// what the month was short by, which the projection draws from the
// savings. What came in and was drawn is what went out and was put by.
export interface Totals {
  readonly drawn: number;
  readonly income: number;
  readonly out: number;
  readonly saved: number;
}

// A feed entry inside a month's calculation, carrying the NI-exempt
// slice of its sacrifice alongside the public Fed fields.
interface Allocated extends Fed {
  readonly exempt: number;
}

// A month fed one way, with or without the sacrifices into the pensions
// marked droppable: what the salaries feed, the tax on what is left of
// them, what the month then has, the purse the payments out of it are
// held to, and what each pension kept paid is paid of its fixed sum,
// which is the last thing to know before the month can say whether it
// is short. Fed the other sacrifices too, the month is asked
// for that sum whole rather than as far as the cash, the GIAs and the ISAs
// reach, since whether it can afford them is whether it pays that pension
// in full after them, and a month with nothing in any would otherwise
// keep them by paying the pension less.
interface Feeding {
  readonly fed: readonly Allocated[];
  readonly funded: readonly Paid[];
  readonly month: number;
  readonly purse: Purse;
  readonly taxed: Taxed;
}

// What a line pays in a month, as payIn reads it: its base and RSUs, its
// bonus as the line pays it, and a twelfth of its year.
interface Pay {
  readonly base: number;
  readonly bonus: number;
  readonly even: number;
}

// What the payments out of the month are held to as they are made:
// each owner's yearly ISA and pension allowance (tapered or money
// purchase), what is left of each allowance, in what lands, and what is
// left of each owner's relief, in what lands with it, which opens at
// what a twelfth of that owner's own earnings in a year relieves, by
// the owner's id, with the relief each pension has claimed so far, and
// what has landed under each allowance in the month.
interface Purse {
  readonly allowances: Rooms;
  readonly landed: Rooms;
  readonly relief: Paid[];
  readonly reliefs: Rooms;
  readonly relievable: Rooms;
  readonly rooms: Rooms;
}

// The flow is asked for a month of a plan: the month being worked out,
// and the plan it is a month of, which carries the rate an account on
// the plan rate is charged at and the month the plan starts in, from
// which a debt's payments are counted. A month that settles the tax
// year before it carries what that year is refunded, or what it still
// owes as a negative, which only the projection knows, having carried
// the year; a month read on its own settles nothing. Beside it is what
// the cash, the GIAs and the ISAs hold as the month opens, the savings a
// pension not marked droppable is kept paid out of, which the
// projection knows too; a month read on its own is taken to have enough
// of them. And
// beside them are the owners who have drawn on a pension as income
// before the month, by id, whose pension allowance is the money
// purchase one, which only the projection knows, having drawn; a month
// read on its own has none. Last is what has landed under each
// allowance since the tax year opened, by the owner and the kind it is
// held for, which only the projection knows, having carried the year: a
// month it carries opens each allowance at what the year has left of
// it, so a bonus month can fill what the months before it left. The
// months of the plan's first tax year before the plan opened are none
// it carries, and are taken to have used a twelfth each, since the
// household has part-spent that year already. A month read on its own
// carries nothing and opens each allowance at a twelfth of the year's:
// it knows nothing of the months either side of it, so it takes the
// year to be paid at an even pace on both sides, the months before it
// having used a twelfth each and the months after it keeping theirs,
// where the projection knows the pace behind it. Opened at what is left
// of the year instead, a month read on its own in April would open the
// whole year's room in one month. Beside `used` is `sacrificed`, what
// each owner has given up by salary sacrifice since April, for the
// April 2029 £2,000 National Insurance cap, opened the same way: what
// the tax year has left for a month the projection carries, and a
// twelfth of the cap for a month read on its own. Setting isSinceApril
// tells remainingIn that used and sacrificed already include every
// month since April, skipping the pro-rata deduction for months before
// the plan opened.
interface Reading {
  readonly at: Month;
  readonly drawn?: ReadonlySet<number>;
  readonly isSinceApril?: boolean;
  readonly plan: Plan;
  readonly reserve?: number;
  readonly sacrificed?: ReadonlyMap<number, number>;
  readonly settlement?: number;
  readonly used?: Used;
}

// What is left of each allowance in the month, by the owner and the
// kind it is held for, in what lands: what the month opens it at until
// something is paid under it, each owner's pension room opening at
// their own allowance for the month, tapered or whole, and nothing once
// the salaries' sacrifices alone have filled it. An account whose kind
// has no allowance has no room to run out of and is never entered.
type Rooms = Map<string, number>;

// What a month reads off the accounts and the schedule alone, the same
// in every month of a run: the debts no expense line pays, which pay
// their own fixed sums, and the savings no expense line pays, the
// pensions kept paid apart from the rest, each in the order listed; the
// account each income line feeds, none for one feeding nothing listed;
// and the plans the household has been found sound over.
interface Standing {
  readonly debts: readonly Account[];
  readonly feeds: ReadonlyMap<IncomeLine, Account | undefined>;
  readonly kept: readonly Account[];
  readonly plans: WeakSet<Plan>;
  readonly rest: readonly Account[];
}

// What the month's income pays in tax: the income tax on all of it,
// each owner's charged on their own, and the National Insurance on the
// kinds that pay it, and the income the tax is charged on, which is
// what a draw on a pension that month is taxed on top of. Beside them
// is the self-employed profit the month's Class 4 is charged on, since
// Class 4 is due on the year's profit as income tax is on the year's
// income, and the projection settles the one as it settles the other;
// and the two apart for each owner with a line running, since the
// projection taxes a draw and settles a year a person at a time.
interface Taxed {
  readonly earned: readonly Earned[];
  readonly incomeTax: number;
  readonly insurance: number;
  readonly profit: number;
  readonly taxable: number;
}

// What has landed under each allowance, by the owner and the kind it is
// held for, as the rooms are keyed.
type Used = ReadonlyMap<string, number>;

// The least a month may be short by and be short at all. Tenths of a
// pound do not add back to nothing in binary - £0.30 of income against
// £0.10 and £0.20 of expenses leaves −5.55e-17 - and the projection
// reads anything below nothing as a month the savings must cover, so
// the residue of adding the lines up would draw a fraction of a
// fraction of a penny out of a wrapper in every month of the plan. A
// nanopound is far beneath the penny every figure here is read at and
// far above the residue of any month's arithmetic. Both readers of what
// the month has left are held to it: the shortfall the flow reports,
// and the one the sacrifice is dropped for.
const nanopound = 1e-9;

// The owners who have drawn on a pension as income when a month is read
// on its own: none, since only the projection draws.
const nobody: ReadonlySet<number> = new Set();

// What each line pays in the month read last, as payIn works it out, by
// the line, and the reading it was worked out for.
let pays: null | {
  readonly lines: Map<IncomeLine, Pay>;
  readonly reading: Reading;
} = null;

// The name of each allowance, by its owner and the kind it is held for,
// made once each, so the maps a month reads its rooms from are handed
// the same string every time rather than a new one to hash.
const roomNames = new Map<number | undefined, Map<AccountKind, string>>();

// What standingOf has read off each accounts and schedule handed it
// together, by the objects themselves.
const standings = new WeakMap<
  readonly Account[],
  WeakMap<Schedule, Standing>
>();

// The map key used by CashFlow.allowances and CashFlow.landed for an
// owner's ISA or pension allowance.
export function allowanceKey(
  owner: number,
  kind: "tax-deferred" | "tax-free",
): string {
  return roomOf({ kind, owner });
}

// A month's money, from the accounts, the two schedules and the reading
// of the month. It first refuses what the store could not have handed
// it, once for the accounts, schedule and plan it is handed together:
// an account listed twice, an inflation no prices can be read
// against, a wrapper with no owner or an owner on anything else, a
// droppable mark on what is no pension, and any link the schedule holds
// to the wrong kind of account or to an owner the plan does not list,
// or a share of the base that is no share, read over every line whether
// or not it runs in the month; and, as the month reaches them, a real
// asset or a debt taking the spare money and a debt whose payments never
// end. Then, in order: the income lines running in the month, a salary
// or a profit only until its owner retires; what the salaries sacrifice
// into the pensions they feed, with employer NI on the NI-exempt
// portion (capped at £2,000 a tax year per owner from April 2029) and
// the employer's match and floor; the
// income tax and the National Insurance on the rest, owner by owner; the
// expense lines and each debt's own fixed sum; the fixed sums of the
// pensions kept paid; the other fixed sums, down the accounts in the
// order listed; and the spare money, down the accounts that take it. The
// sacrifices into the pensions kept paid are given up only while the
// cash, the GIAs and the ISAs the reading says the month opens with
// cover what the month is then short of, and those into the rest only
// while the month can still pay the spending, the debts and the pensions
// kept paid. What the month pays an ISA or a pension is held to its
// owner's allowance, what a salary feeds landing whole and charged past
// it, and a pension's relief to what its owner earns while under 75,
// nothing from age 75. It hands back the
// month in its own pounds, line by line and summed, with what each
// pension was fed and claims in relief, each owner's yearly ISA and
// pension allowance, what landed under each allowance and what each
// owner is taxed on and whether they work, for the projection to carry,
// and what is left, below nothing by what the month must draw. The rules, and
// why, are under The month, Lines and milestones, Salaries and what they
// feed, The tax on the month, Debts, Pensions kept paid, The allowances
// and relief, Today's money and What is refused, and where in README.md
// beside this file.
export function cashFlow(
  accounts: readonly Account[],
  schedule: Schedule,
  reading: Reading,
): CashFlow {
  const { at, settlement = 0 } = reading;
  const standing = standingOf(accounts, schedule, reading.plan);
  const running = schedule.income.filter(
    (line) =>
      runsIn(line, at) &&
      (!isEarned(line) ||
        at.year < retirementYearOf(earnerOf(line, reading.plan), reading.plan)),
  );
  const income = payOf(running, [], reading);
  // What each line feeding a listed pension lands in it, in the order
  // the lines are listed: the whole of its feed where the month gives up
  // the sacrifices into that account, with employer NI saved only on the
  // slice within the owner's remaining NI-exempt cap for the tax year,
  // and otherwise the employer's floor under its match alone, the line
  // giving up nothing; a line landing nothing lands no entry.
  const feedingInto = (
    isGiving: (account: Account) => boolean,
  ): readonly Allocated[] => {
    const fed: Allocated[] = [];
    const rooms = new Map<number, number>();
    for (const line of running) {
      const account = standing.feeds.get(line);
      if (account === undefined) {
        continue;
      }
      const isGiven = isGiving(account);
      const given = isGiven ? line : { ...line, sacrifice: 0 };
      const sacrificed = monthlyOf(line, sacrificeOf(given), reading);
      const room =
        rooms.get(line.owner) ?? sacrificeRoomIn(line.owner, reading);
      const exempt = Math.min(sacrificed, room);
      rooms.set(line.owner, room - exempt);
      const amount =
        exempt === sacrificed
          ? monthlyOf(line, contributionOf(given), reading)
          : sacrificed +
            exempt * employerNi +
            monthlyOf(line, matchOf(given), reading);
      if (amount > 0) {
        fed.push({ account, amount, exempt, line, sacrificed });
      }
    }
    return fed;
  };
  // The tax on the month fed as given, worked out once for each feeding
  // the month reads, entry for entry: whether it can keep the pensions
  // paid and what it then pays are read over the same feeding as often
  // as not.
  const taxes: { readonly fed: readonly Allocated[]; readonly taxed: Taxed }[] =
    [];
  const taxedWith = (fed: readonly Allocated[]): Taxed => {
    const known = taxes.find(
      (each) =>
        each.fed.length === fed.length &&
        each.fed.every(
          (entry, index) =>
            entry.line === fed[index]?.line &&
            entry.amount === fed[index].amount &&
            entry.sacrificed === fed[index].sacrificed &&
            entry.exempt === fed[index].exempt,
        ),
    );
    if (known !== undefined) {
      return known.taxed;
    }
    const taxed = taxOn(running, fed, reading);
    taxes.push({ fed, taxed });
    return taxed;
  };
  const spent = spentIn(accounts, schedule, reading);
  const expenses = total(spent);
  const owed: Paid[] = [];
  for (const account of standing.debts) {
    owed.push(...fixedSum(account, reading));
  }
  const outgoings = expenses + total(owed);
  const leftWith = (
    feeds: readonly Allocated[],
    taxed: Taxed = taxedWith(feeds),
  ): number =>
    income -
    feeds.reduce((sum, entry) => sum + entry.sacrificed, 0) -
    (taxed.incomeTax + taxed.insurance) +
    settlement -
    outgoings;
  const floor = -Math.max(
    Math.max(0, -leftWith([])),
    reading.reserve ?? Number.POSITIVE_INFINITY,
  );
  const kept = feedingInto(isKeptPaid);
  const isKeeping =
    kept.some(({ account }) => isKeptPaid(account)) &&
    leftWith(kept) >= floor - nanopound;
  const feeding = feedingInto((account) => isKeeping || !isKeptPaid(account));
  const others = feeding.filter(({ account }) => !isKeptPaid(account));
  const paidWith = (fed: readonly Allocated[], least: number): Feeding => {
    const taxed = taxedWith(fed);
    const month = leftWith(fed, taxed);
    const purse: Purse = {
      allowances: new Map(),
      landed: new Map(),
      relief: [],
      reliefs: new Map(),
      relievable: new Map(),
      rooms: new Map(),
    };
    for (const owner of reading.plan.owners) {
      const { id } = owner;
      const isa = roomOf({ kind: "tax-free", owner: id });
      const pension = roomOf({ kind: "tax-deferred", owner: id });
      const theirs = running.filter((line) => line.owner === id);
      const pensionLimit = allowanceIn(id, theirs, { fed, reading });
      purse.relievable.set(
        String(id),
        relievableOn(
          evenPayOf(theirs.filter(isEarned), fed, reading),
          ageIn(at.year, owner),
        ),
      );
      purse.allowances.set(isa, isaAllowance);
      purse.allowances.set(pension, pensionLimit);
      purse.rooms.set(isa, openedAt(isa, isaAllowance, reading));
      purse.rooms.set(pension, openedAt(pension, pensionLimit, reading));
    }
    for (const entry of fed) {
      landIn(purse, entry.account, entry.amount);
    }
    const { sums: funded } = fixedSums(standing.kept, month - least, {
      purse,
      reading,
    });
    return { fed, funded, month, purse, taxed };
  };
  const sacrificing =
    others.length > 0 ? paidWith(feeding, Number.NEGATIVE_INFINITY) : undefined;
  const { fed, funded, month, purse, taxed } =
    sacrificing !== undefined &&
    sacrificing.month - total(sacrificing.funded) >= -nanopound
      ? sacrificing
      : paidWith(
          feedingInto((account) => isKeeping && isKeptPaid(account)),
          floor,
        );
  const { left: rest, sums: saved } = fixedSums(
    standing.rest,
    month - total(funded),
    { purse, reading },
  );
  const { left, takes } = spareMoney(accounts, rest, { fed, purse });
  return {
    allowances: purse.allowances,
    earned: taxed.earned,
    expenses,
    fed: fed.map(({ account, amount, line, sacrificed }) => ({
      account,
      amount,
      line,
      sacrificed,
    })),
    fixed: [...owed, ...funded, ...saved],
    income,
    incomeTax: taxed.incomeTax,
    insurance: taxed.insurance,
    landed: purse.landed,
    left: Math.abs(left) < nanopound ? 0 : left,
    profit: taxed.profit,
    relief: purse.relief,
    spare: takes,
    spent,
    taxable: taxed.taxable,
  };
}

// A month's money read in today's money: every sum the flow worked out
// in the pounds of its month, divided by how far prices have risen by
// then from the month the plan starts in, so a line rising with
// inflation reads at what it states in every year of the plan and a sum
// fixed in nominal terms reads the smaller the further on it is paid.
// What each sum is paid to or by is kept as it is, and so is the cap a
// take of the spare money is held to, which is a limit as it is stated
// rather than a sum the month pays, as a line keeps the amount it
// states.
export function inTodaysMoney(
  flow: CashFlow,
  { at, plan }: Pick<Reading, "at" | "plan">,
): CashFlow {
  const prices = pricesIn(plan, at);
  const read = (amount: number): number => amount / prices;
  return {
    allowances: new Map(
      [...flow.allowances].map(([held, amount]) => [held, read(amount)]),
    ),
    earned: flow.earned.map((entry) => ({
      ...entry,
      profit: read(entry.profit),
      taxable: read(entry.taxable),
    })),
    expenses: read(flow.expenses),
    fed: flow.fed.map((entry) => ({
      ...entry,
      amount: read(entry.amount),
      sacrificed: read(entry.sacrificed),
    })),
    fixed: flow.fixed.map((entry) => ({
      ...entry,
      amount: read(entry.amount),
    })),
    income: read(flow.income),
    incomeTax: read(flow.incomeTax),
    insurance: read(flow.insurance),
    landed: new Map(
      [...flow.landed].map(([held, amount]) => [held, read(amount)]),
    ),
    left: read(flow.left),
    profit: read(flow.profit),
    relief: flow.relief.map((entry) => ({
      ...entry,
      amount: read(entry.amount),
    })),
    spare: flow.spare.map((take) => ({ ...take, amount: read(take.amount) })),
    spent: flow.spent.map((entry) => ({
      ...entry,
      amount: read(entry.amount),
    })),
    taxable: read(flow.taxable),
  };
}

// The expense lines running in the month and what each costs it, in
// its pounds: what the flow pays out, and what a goal reads a year's
// expenses off, twelve of the month the year opens with. A line paying
// a loan the plan lists is the loan's payment, so in the month the loan
// maths says its payments clear the loan it costs what clears it and no
// more, as a debt's own fixed sum does, worked out as the household
// works out where such a line ends: over the whole balance, a PCP's
// balloon refinanced on the same terms, from the month its payments
// start in. In every other month it runs in
// it costs what it states, and so does one paying a loan its payments
// never clear, which has no such month.
export function spentIn(
  accounts: readonly Account[],
  schedule: Schedule,
  reading: Pick<Reading, "at" | "plan">,
): Spent[] {
  return schedule.expenses
    .filter((line) => runsIn(line, reading.at))
    .map((line) => {
      const amount = monthlyOf(line, line.amount, reading);
      const loan = accountAt(accounts, line.pays);
      if (loan === undefined) {
        return { amount, line };
      }
      const owed = { balance: -loan.balance, balloon: 0 };
      const rate = rateFrom(loan, reading.plan);
      const term = termOf(owed, amount, rate);
      return {
        amount:
          term === null
            ? amount
            : (chargedIn(
                owed,
                { payment: amount, rate, term },
                { at: reading.at, plan: paidFrom(line, reading.plan) },
              ) ?? amount),
        line,
      };
    });
}

// The account a link names, or none, since a link may name an account
// the plan does not list and is sound when it does.
// A month's money in the four sums the year book lays out: see Totals.
// A debt's fixed sum is told from a saving's by the account it pays. The
// relief a pension claims lands on top of what the month paid it, and
// is no money the month had, so it is in none of them.
export function totalsOf(flow: CashFlow): Totals {
  const debts = flow.fixed.filter(({ account }) => account.kind === "debt");
  const savings = flow.fixed.filter(({ account }) => account.kind !== "debt");
  return {
    drawn: Math.max(0, -flow.left),
    income: flow.income,
    out:
      flow.incomeTax +
      flow.insurance +
      flow.expenses +
      total(debts) +
      Math.max(0, flow.left),
    saved:
      flow.fed.reduce((sum, entry) => sum + entry.sacrificed, 0) +
      total(savings) +
      total(flow.spare),
  };
}

function accountAt(
  accounts: readonly Account[],
  id: null | number | undefined,
): Account | undefined {
  return accounts.find((account) => account.id === id);
}

// An owner's pension allowance for the year as the month reads it, which
// the month opens their pension room at as the reading says: the money
// purchase allowance for an owner who has drawn on a pension as income
// before the month, whatever their incomes, and otherwise read off what
// the lines running in the month pay in a year, each its own year's at
// its cadence and risen to the month, a bonus paid in one month counted
// once rather than twelve times over, and a line starting in the year
// read at its own year's pay: the adjusted income is what the owner's
// lines pay after
// the sacrifice with what their sacrifices land on top, which is the
// employer's contributions, and the threshold income is that pay with
// the sacrifice added back, as the law adds back a sacrifice arranged
// since July 2015. What is paid into a pension out of taxed money,
// which the law takes off the threshold income, is left in it here,
// since the room it is paid under is set by the allowance this gives,
// so an owner within those payments of £200,000 is tapered a little
// early; and a draw on a pension in the month is in neither, since the
// flow does not see the draws.
function allowanceIn(
  owner: number,
  theirs: readonly IncomeLine[],
  {
    fed,
    reading,
  }: { readonly fed: readonly Allocated[]; readonly reading: Reading },
): number {
  const { drawn = nobody } = reading;
  const own = fed.filter((entry) => entry.line.owner === owner);
  const pay = evenPayOf(theirs, fed, reading);
  const sacrificed = own.reduce((sum, entry) => sum + entry.sacrificed, 0);
  const match = own.reduce(
    (sum, entry) =>
      sum + entry.amount - entry.sacrificed - entry.exempt * employerNi,
    0,
  );
  const annualEmployerNi =
    Math.min(12 * sacrificed, sacrificeCapIn(reading.at)) * employerNi;
  return pensionAllowanceOf({
    adjusted: 12 * (pay + sacrificed + match) + annualEmployerNi,
    hasDrawn: drawn.has(owner),
    threshold: 12 * (pay + sacrificed),
  });
}

// What a line's bonus pays in the month read, in that month's pounds:
// the year's bonus, the figure typed at the line's cadence, risen as
// the base is, and a twelfth of it every month for a line naming no
// cadence for it, as every line kept before one was asked names none; a
// quarter of it in each quarter's last month, March, June, September
// and December, for one paid every quarter; the whole of it in its
// month for one paid once a year; and nothing in any other month.
function bonusIn(line: IncomeLine, reading: Reading): number {
  const twelfth = monthlyOf(line, line.bonus, reading);
  const { month } = reading.at;
  if (line.bonusCadence === undefined) {
    return twelfth;
  }
  if (line.bonusCadence === "quarter") {
    return month % 3 === 2 ? 3 * twelfth : 0;
  }
  return month === line.bonusMonth ? 12 * twelfth : 0;
}

// What a loan's payments charge the month, given the term the loan maths
// says they clear it in: the payment itself through the month before
// the last falls in; in that month what clears the loan, which
// lastPaymentOf gives and which is less than the payment, since the
// term is rounded up to a whole month and a lender takes what is left
// rather than a payment whole; and nothing at all, null rather than
// nought, after it, as a line that has ended costs nothing. The last
// payment falls in the month paidUntil counts to from the month the
// payments start in, the plan's own for every loan but one a move takes
// out, which is the test runsIn makes of a line's last year and month,
// made here of the month the loan maths gives rather than of one
// anybody typed.
function chargedIn(
  owed: Owed,
  figures: Figures,
  { at, plan }: { readonly at: Month; readonly plan: PlanMonth },
): null | number {
  const left = monthsBetween(at, paidUntil(figures.term, plan));
  if (left < 0) {
    return null;
  }
  return left === 0 ? lastPaymentOf(owed, figures) : figures.payment;
}

// Every link the schedule holds, whether or not the line holding it
// runs in the month being worked out: an income line is earned by an
// owner the plan lists, a salary feeds a pension and nothing else, and
// an expense line pays a debt and nothing else. Read
// a month at a time, a link checked only where its line runs would be
// refused part way through a projection, in the first year the line
// reaches, while the screens reading a single month stayed green and
// the plan looked sound. A line naming an account that is not listed
// names nothing here and is sound: it is earned whole, or pays nothing
// off a loan. A line earned by nobody the plan lists is not, since
// there are no years to tax it by or stop it at. A salary gives up a
// share of its base, from none of it to
// all of it, and the action holds it there: a share below nothing
// would feed the pension less than nothing and pay the salary more than
// it earns, and a share past the whole would give up pay the salary
// never paid. The share its employer matches is held the same way, in
// words of its own, since a match below nothing would take back out of
// the pension what the sacrifice put in, and so is the floor under it,
// a line with none floored at nothing.
function checkLinks(
  accounts: readonly Account[],
  schedule: Schedule,
  plan: Plan,
): void {
  for (const line of schedule.income) {
    const { feeds, floor = 0, match, sacrifice } = line;
    earnerOf(line, plan);
    const account = accountAt(accounts, feeds);
    if (account !== undefined && !isPension(account)) {
      throw new Error(rules.feedsPension);
    }
    if (!isShare(sacrifice)) {
      throw new Error(rules.share);
    }
    if (!isShare(match)) {
      throw new Error(rules.matched);
    }
    if (!isShare(floor)) {
      throw new Error(rules.floored);
    }
  }
  for (const { pays } of schedule.expenses) {
    const account = accountAt(accounts, pays);
    if (account !== undefined && account.kind !== "debt") {
      throw new Error(rules.paysDebt);
    }
  }
}

// A twelfth of what the lines given pay in a year, risen to the month
// read: each line's year at its cadence, its bonus whenever in the year
// it is paid, less what it gives up into the pension it feeds, which
// is the base's alone and so even through the year. What the pension
// allowance is tapered on and what a payment out of taxed money is
// relieved on are read off this rather than off the month's pay, since
// a bonus paid in one month is a year's bonus at once, and twelve of
// that month would taper the allowance on pay the year never earns.
function evenPayOf(
  lines: readonly IncomeLine[],
  fed: readonly Fed[],
  reading: Reading,
): number {
  return lines.reduce(
    (sum, line) =>
      sum +
      payIn(line, reading).even -
      (fed.find((entry) => entry.line === line)?.sacrificed ?? 0),
    0,
  );
}

// The fixed sum an account states a month, before the month is asked
// whether it has it, which it is asked of any account but a debt, or
// nothing for an account paid the spare money or
// nothing. A debt states one only in the months its payments run, in
// the month the last of them falls only what clears it, and nothing at
// all once they have cleared it: a debt whose payments are over states
// no sum, as a line that has ended costs nothing, rather than standing
// in the ledger at nothing a month for the rest of the plan. What is
// owed is the balance it holds, which a debt holds as a negative, down
// to the balloon a PCP leaves standing, and the term is what that sum a
// month takes to pay it down at the rate the debt is charged, its own
// fixed one or the plan's. A debt owing no more than its balloon takes
// no time to pay down, and its payments do not run at all. A payment
// the interest swallows clears nothing and has no last month; the
// action refuses to save such a debt, so one here is a caller's
// mistake.
function fixedSum(account: Account, reading: Reading): Paid[] {
  if (account.contribution?.kind !== "fixed") {
    return [];
  }
  const payment = fixedMonthly(account);
  if (account.kind !== "debt") {
    return [{ account, amount: payment }];
  }
  const term = debtTermOf(account, payment, reading.plan);
  if (term === null) {
    throw new Error(rules.debtEnds);
  }
  const amount = chargedIn(
    { balance: -account.balance, balloon: account.balloon ?? 0 },
    { payment, rate: rateFrom(account, reading.plan), term },
    reading,
  );
  return amount === null ? [] : [{ account, amount }];
}

// The fixed sums paid out of what is available to them, handed down
// the accounts given in the order they are listed as
// the spare money is: each takes its stated sum, or what is left when
// the month no longer reaches it, or what is left of its allowance when
// that no longer does, and passes the rest on. A pension lands more
// than it is paid, by the basic rate it claims back on as much of it
// as its owner's relief still covers, so what it is paid is what
// lands within the room it has once that relief is on it. An account
// the month could not pay is still listed, at what it was paid and not
// at what it asked for, so the ledger says which sum went short rather
// than dropping the account out of the month altogether.
function fixedSums(
  accounts: readonly Account[],
  available: number,
  { purse, reading }: { readonly purse: Purse; readonly reading: Reading },
): { readonly left: number; readonly sums: readonly Paid[] } {
  const sums: Paid[] = [];
  let left = available;
  const stated: Paid[] = [];
  for (const account of accounts) {
    stated.push(...fixedSum(account, reading));
  }
  for (const { account, amount } of stated) {
    const sum = Math.max(
      0,
      Math.min(
        left,
        amount,
        payableInto(account, roomIn(purse.rooms, account), purse),
      ),
    );
    landWithRelief(account, sum, purse);
    sums.push({ account, amount: sum });
    left -= sum;
  }
  return { left, sums };
}

// Whether an account is a pension kept paid in a month short of it,
// which is every pension but one marked droppable.
function isKeptPaid(account: Account): boolean {
  return isPension(account) && account.isDroppable !== true;
}

// Whether a figure is a share of a base, from none of it to all of it,
// which a figure that is no number at all is not.
function isShare(value: number): boolean {
  return value >= 0 && value <= 1;
}

// What lands in an account, taken off what is left of its owner's
// allowance for its kind in the month, never below nothing, so a
// sacrifice landing past the room empties it rather than owing against
// it, and the residue of grossing a pension's payment up for its relief
// and back cannot leave a room a fraction of a penny short of empty, and
// added to what has landed under that allowance in the month, the whole
// of it, for the projection to carry. An account with no allowance is
// left out.
function landIn(purse: Purse, account: Account, landed: number): void {
  if (allowanceOf(account.kind) !== null) {
    const held = roomOf(account);
    purse.rooms.set(held, Math.max(0, roomIn(purse.rooms, account) - landed));
    purse.landed.set(held, (purse.landed.get(held) ?? 0) + landed);
  }
}

// Lands what an account is paid out of taxed money, with the relief it
// claims on as much of it as its owner's relief still covers, which is
// listed for the pension and taken off what is left of that relief,
// never below nothing, and what lands is taken off the allowance's
// room. An account that claims no relief lands what it is paid.
function landWithRelief(account: Account, paid: number, purse: Purse): void {
  const rate = reliefOf(account);
  const room = reliefIn(purse, account);
  const relieved = Math.min(paid, room / (1 + rate));
  if (rate > 0) {
    purse.reliefs.set(
      roomOf(account),
      Math.max(0, room - relieved * (1 + rate)),
    );
    purse.relief.push({ account, amount: relieved * rate });
  }
  landIn(purse, account, paid + relieved * rate);
}

// What a sum a line states is paid a month in the month read, in that
// month's pounds: a twelfth of a yearly one, risen from the money of
// the month the plan starts in, which is what the line states it in,
// with prices and by the margin its growth gives over them, or not at
// all for a line that does not rise with them.
function monthlyOf(
  line: LineValues,
  amount: number,
  { at, plan }: Reading,
): number {
  const margin = marginOf(line);
  return (
    monthly(amount, line.cadence) *
    (margin === null ? 1 : risenWith(margin, plan, at))
  );
}

// What an allowance opens the month at, in what lands, as the reading
// says: a twelfth of the year's for a month read on its own, which
// carries nothing of the year and takes it to be paid at an even pace
// either side of the month; and for a month the projection carries,
// what is left of the year's once what the year has used under it is
// off, the months of the plan's first tax year before it opened taken
// to have used a twelfth each, and never below nothing, since an owner
// whose allowance falls to the money purchase one part way through a
// year may have used more than it already.
function openedAt(held: string, allowance: number, reading: Reading): number {
  return reading.used === undefined
    ? allowance / 12
    : remainingIn(allowance, reading.used.get(held) ?? 0, reading);
}

// The month a line paying a loan makes its first payment in, which the
// loan maths counts the term from: the month the plan starts in, for a
// line paying from the plan's start, as every line paying a loan the
// household lists is read to; and for one starting in a later year, as
// the mortgage a move takes out does, the January of that year, the
// month the move is made in.
function paidFrom(line: ExpenseLine, plan: PlanMonth): PlanMonth {
  return line.firstYear > plan.from ? { from: line.firstYear, month: 0 } : plan;
}

// The most an account may be paid out of taxed money for what lands in
// it to stay within a limit, once it claims the relief its owner has
// left: all of it relieved while the limit is within that relief, and
// otherwise the relief's worth short of the limit, since past it a
// pound paid lands as a pound. An account that claims no relief may be
// paid the limit itself.
function payableInto(account: Account, limit: number, purse: Purse): number {
  const rate = reliefOf(account);
  const room = reliefIn(purse, account);
  return limit <= room
    ? limit / (1 + rate)
    : limit - (room * rate) / (1 + rate);
}

// What a line pays in the month read, in that month's pounds, before
// what it gives up into the pension it feeds: its base and RSUs at its
// cadence, its bonus as the line pays it, and a twelfth of its whole
// year, bonus and all, as evenPayOf reads it. Worked out once a line
// and reading, since the month reads it for its income, each owner's
// tax and National Insurance, the allowances and the relief alike. Only
// the last reading's are kept, since a month asks for no other while it
// is worked out.
function payIn(line: IncomeLine, reading: Reading): Pay {
  if (pays?.reading !== reading) {
    pays = { lines: new Map(), reading };
  }
  return keptIn(pays.lines, line, () => ({
    base: monthlyOf(line, totalOf(line) - line.bonus, reading),
    bonus: bonusIn(line, reading),
    even: monthlyOf(line, totalOf(line), reading),
  }));
}

// What the lines given pay in the month, each as it is earned, its
// base and RSUs at its cadence and its bonus as the line pays it, less
// what it gives up into the pension it feeds.
function payOf(
  lines: readonly IncomeLine[],
  fed: readonly Fed[],
  reading: Reading,
): number {
  return lines.reduce((sum, line) => {
    const { base, bonus } = payIn(line, reading);
    return (
      sum +
      base +
      bonus -
      (fed.find((entry) => entry.line === line)?.sacrificed ?? 0)
    );
  }, 0);
}

// What is left of the relief an account's owner may claim in the month,
// in what lands with it: what a twelfth of the owner's own earnings in
// a year relieves until a payment has claimed some of it, the £3,600
// floor for an owner under 75 earning nothing, nothing from age 75, and
// nothing for an account that claims no relief.
function reliefIn(purse: Purse, account: Account): number {
  return reliefOf(account) === 0
    ? 0
    : (purse.reliefs.get(roomOf(account)) ??
        purse.relievable.get(String(account.owner)) ??
        relievableOn(0));
}

// What is left of a yearly limit in a month the projection carries: the
// year's limit with any months of the plan's first tax year before it
// opened taken to have used a twelfth each (unless isSinceApril says
// alreadyUsed already covers from April), less what the tax year has
// used since April, and never below nothing.
function remainingIn(
  limit: number,
  alreadyUsed: number,
  {
    at,
    isSinceApril = false,
    plan,
  }: Pick<Reading, "at" | "isSinceApril" | "plan">,
): number {
  const before = isSinceApril
    ? 0
    : Math.max(
        0,
        monthsBetween(
          { month: april, year: taxYearOf(at) },
          { month: plan.month, year: plan.from },
        ),
      );
  return Math.max(0, limit * (1 - before / 12) - alreadyUsed);
}

// What is left of an account's allowance in the month, in what lands:
// its owner's for its kind, what the month opened it at until something
// has been paid under it into any of the owner's accounts of the kind,
// and no limit at all for an account whose kind has none. Each owner's
// ISA and pension rooms open as openedAt says, which the purse is
// seeded with, a pension's at its owner's own allowance; a room nothing
// seeded, an ISA's or a pension's whose owner the plan does not list,
// opens at a twelfth of the kind's.
function roomIn(rooms: Rooms, account: Account): number {
  const allowance = allowanceOf(account.kind);
  return allowance === null
    ? Number.POSITIVE_INFINITY
    : (rooms.get(roomOf(account)) ?? allowance / 12);
}

// The allowance an account is paid under, named by its owner and its
// kind, since an owner has one of each kind shared across every account
// of it they hold.
function roomOf({ kind, owner }: Pick<Account, "kind" | "owner">): string {
  return keptIn(
    keptIn(roomNames, owner, () => new Map<AccountKind, string>()),
    kind,
    () => `${String(owner)} ${kind}`,
  );
}

// What is left of an owner's salary-sacrifice NI exemption in the
// month: boundless before April 2029, a twelfth of £2,000 for a month
// read on its own from then, and what the tax year has left of it once
// what the owner has sacrificed since April is off for a month the
// projection carries, with any months of the plan's first tax year
// before it opened taken to have used a twelfth each.
function sacrificeRoomIn(owner: number, reading: Reading): number {
  const cap = sacrificeCapIn(reading.at);
  if (!Number.isFinite(cap)) {
    return cap;
  }
  return reading.sacrificed === undefined
    ? cap / 12
    : remainingIn(cap, reading.sacrificed.get(owner) ?? 0, reading);
}

// The spare money handed down the accounts that take it, each taking
// what is left up to a twelfth of its own cap less what a salary
// already feeds it that month, and up to what is left of its owner's
// allowance for its kind, after what that owner's other accounts of it
// were fed, paid and handed before it,
// since a sacrifice is an employer contribution and counts against the
// pension's allowance as the spare money does, and none of it once
// there is none left or the feeding has filled it, with what is left
// after them. The cap holds what lands in the account, and a pension
// lands more than it is paid, by the basic rate it claims back on as
// much of it as its owner's relief still covers, so what it takes out
// of the month is what lands within the room it has once that relief
// is on it.
// The remainder is the one the
// hand-down keeps, rather than the sum taken back off the whole, so an
// account that takes all there is leaves exactly nothing and not the
// rounding of a subtraction. A real asset or a debt takes no spare
// money, and the action refuses to give it any; one that reached here
// with it would take everything, having no allowance to cap it, so it
// is a caller's mistake rather than a result.
function spareMoney(
  accounts: readonly Account[],
  available: number,
  { fed, purse }: { readonly fed: readonly Fed[]; readonly purse: Purse },
): { readonly left: number; readonly takes: readonly Take[] } {
  const takes: Take[] = [];
  let left = available;
  for (const account of accounts) {
    const { contribution } = account;
    if (contribution?.kind === "spare") {
      if (!takesSpare(account)) {
        throw new Error(rules.spare);
      }
      const own =
        contribution.cap === null
          ? Number.POSITIVE_INFINITY
          : contribution.cap / 12 -
            total(fed.filter((entry) => entry.account === account));
      const amount = Math.max(
        0,
        Math.min(
          left,
          payableInto(
            account,
            Math.min(own, roomIn(purse.rooms, account)),
            purse,
          ),
        ),
      );
      landWithRelief(account, amount, purse);
      takes.push({
        account,
        amount,
        cap: capOf(account.kind, contribution.cap),
      });
      left -= amount;
    }
  }
  return { left, takes };
}

// What a month reads off the accounts and the schedule alone, worked
// out the first time standingOf is handed the two together, as
// Standing holds it.
function standingIn(
  accounts: readonly Account[],
  schedule: Schedule,
): Standing {
  const paid = new Set<number>();
  for (const { pays } of schedule.expenses) {
    if (pays !== undefined) {
      paid.add(pays);
    }
  }
  const own = accounts.filter((account) => !paid.has(account.id));
  const saving = own.filter((account) => account.kind !== "debt");
  return {
    debts: own.filter((account) => account.kind === "debt"),
    feeds: new Map(
      schedule.income.map((line) => [line, accountAt(accounts, line.feeds)]),
    ),
    kept: saving.filter(isKeptPaid),
    plans: new WeakSet(),
    rest: saving.filter((account) => !isKeptPaid(account)),
  };
}

// What a month reads off the accounts and the schedule alone, once the
// three are checked for what cashFlow refuses before it works out any
// month: the first time it is handed the accounts, schedule and plan
// given, and not again while it is handed the same three, as a run
// hands them over month after month. One refused is never marked
// sound.
function standingOf(
  accounts: readonly Account[],
  schedule: Schedule,
  plan: Plan,
): Standing {
  const bySchedule =
    standings.get(accounts) ?? new WeakMap<Schedule, Standing>();
  const standing = bySchedule.get(schedule) ?? standingIn(accounts, schedule);
  if (standing.plans.has(plan)) {
    return standing;
  }
  if (new Set(accounts.map(({ id }) => id)).size !== accounts.length) {
    throw new Error(rules.listedOnce);
  }
  const { inflation } = plan;
  if (!(inflation > -1 && Number.isFinite(inflation))) {
    throw new Error(rules.inflation);
  }
  if (
    accounts.some(
      (account) => isOwned(account) !== (typeof account.owner === "number"),
    )
  ) {
    throw new Error(rules.owned);
  }
  if (
    accounts.some(
      (account) => account.isDroppable === true && !isPension(account),
    )
  ) {
    throw new Error(rules.droppable);
  }
  checkLinks(accounts, schedule, plan);
  standing.plans.add(plan);
  standings.set(accounts, bySchedule.set(schedule, standing));
  return standing;
}

// The tax on the lines running in the month, each as it is earned less
// what it gives up into the pension it feeds, owner by owner, since
// income tax and National Insurance are charged on a person and each
// owner has an allowance, bands and thresholds of their own: income tax
// on the whole of an owner's, and National Insurance on each kind of
// income of theirs that pays it, their lines of a kind summed first,
// since a step-up is a second line of the one job rather than a second
// job with a threshold of its own. Each is charged on the month alone
// against a twelfth of each band as the bands stand in its tax year,
// which is a twelfth of what a year of the month would pay, so a month
// is charged the same whenever in the tax year it falls. What a salary
// lands in an owner's pensions past what the month opens their pension
// allowance at is charged on top of what they earned, as their income and so at their
// marginal rate, which is the annual allowance charge; it is no
// earnings, so the National Insurance leaves it out. What the month
// pays is the owners' summed, and what it is charged on is everything
// they earned together, with that excess among it.
function taxOn(
  lines: readonly IncomeLine[],
  fed: readonly Allocated[],
  reading: Reading,
): Taxed {
  const stretch = { months: 1, uprating: upratingIn(reading.plan, reading.at) };
  const ofKind = (theirs: readonly IncomeLine[], kind: IncomeKind): number =>
    payOf(
      theirs.filter((line) => line.kind === kind),
      fed,
      reading,
    );
  const earned: Earned[] = [];
  let incomeTax = 0;
  let insurance = 0;
  let profits = 0;
  let taxables = 0;
  for (const [owner, theirs] of Map.groupBy(lines, ({ owner }) => owner)) {
    const profit = ofKind(theirs, "self-employment");
    const own = fed.filter((entry) => entry.line.owner === owner);
    const landed = total(own);
    const excess = Math.max(
      0,
      landed -
        openedAt(
          roomOf({ kind: "tax-deferred", owner }),
          allowanceIn(owner, theirs, { fed, reading }),
          reading,
        ),
    );
    const niLiable = own
      .filter(({ line }) => line.kind === "employment")
      .reduce((sum, entry) => sum + (entry.sacrificed - entry.exempt), 0);
    const taxable = payOf(theirs, fed, reading) + excess;
    earned.push({ isWorking: theirs.some(isEarned), owner, profit, taxable });
    incomeTax += incomeTaxOn(taxable, stretch);
    insurance += incomeKinds.reduce(
      (sum, kind) =>
        sum +
        insuranceOn(
          kind,
          ofKind(theirs, kind) + (kind === "employment" ? niLiable : 0),
          stretch,
        ),
      0,
    );
    profits += profit;
    taxables += taxable;
  }
  return { earned, incomeTax, insurance, profit: profits, taxable: taxables };
}

function total(amounts: readonly { readonly amount: number }[]): number {
  return amounts.reduce((sum, { amount }) => sum + amount, 0);
}
