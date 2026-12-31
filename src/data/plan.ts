import type { Account } from "@/data/accounts";
import type { Child } from "@/data/children";
import type { Owner } from "@/data/owners";
import type { Allocation, Rates } from "@/data/rates";
import type { LineGrowth, Month } from "@/data/schedule";

import { planRate } from "@/data/rates";
import { rules } from "@/data/rules";
import { termOf } from "@/lib/loans";
import { monthAfter, monthsBetween } from "@/lib/months";

// One account's bespoke nominal return, and its per-year figures along
// a glide path.
export interface AccountRate {
  readonly byYear?: readonly number[];
  readonly rate: number;
}

// One account's bespoke log-spread, and its per-year figures along a
// glide path.
export interface AccountSpread {
  readonly byYear?: readonly number[];
  readonly rate: number;
}

// The order a month's shortfall is drawn in, which the plan chooses:
// the savings before the pension, the pension before the ISA, the
// pension first, or the pension to the top of each owner's basic rate
// band, or of their personal allowance alone, and the savings first
// after it, listed in that order, which is the order a screen offers
// them in. The engine holds what each draws, and draws a pension before
// its owner's pension age last under every one.
export type Drawdown = (typeof drawdowns)[number];

export const drawdowns = [
  "savings-first",
  "pension-before-isa",
  "pension-first",
  "pension-to-basic-rate",
  "pension-to-allowance",
] as const;

// Where each drawdown draws a short month from, in the words a screen
// writes beneath what the month is short by, so the cash flow card and
// the order of payment say it alike. Each says the rule as it holds in
// any year rather than the order at its best: a pension comes early
// only where its owner can draw it, and into a band only where they are
// not working as well.
export const drawnFromWords: Readonly<Record<Drawdown, string>> = {
  "pension-before-isa":
    "Drawn from the savings, cash first, and a pension its owner can draw before the ISA.",
  "pension-first":
    "Drawn from the savings, a pension its owner can draw first, then cash.",
  "pension-to-allowance":
    "Drawn from the savings, the pension of an owner not working and able to draw it first, to the top of the personal allowance, then cash.",
  "pension-to-basic-rate":
    "Drawn from the savings, the pension of an owner not working and able to draw it first, to the top of the basic rate band, then cash.",
  "savings-first": "Drawn from the savings, cash first.",
};

// One future of the markets with its monthly figures present, as
// marketsOf hands back and a future's story reads.
export type Markets = Omit<Path, "months"> & {
  readonly months: readonly number[];
};

// One future of the markets, a figure for each year the plan carries,
// the first year's the one the plan starts in and each after it the
// year on: what the plan rate comes to that year, and what prices rise
// by in it, each a fraction as every rate is; where it holds them,
// what the plan rate comes to in each month of those years, twelve a
// year from January, the first year's first; and, for accounts on a
// bespoke rate, each account's own yearly and monthly figures driven by
// the same market draws. A plan carried along a path takes the year's
// figures in place of its own, everywhere a rate or prices move with
// the markets, and a saving or an asset on the plan rate the month's
// where the path holds them; a year the path holds no figure for takes
// the plan's own.
export interface Path {
  readonly accounts?: Readonly<Record<number, AccountPath>>;
  readonly inflation: readonly number[];
  readonly months?: readonly number[];
  readonly rate: readonly number[];
}

// What the projection runs on: the rate every account on the plan rate
// grows at, a nominal return as a fixed rate is, and the inflation the
// plan takes, which the lines, stated in today's money, rise with, each
// a fraction a year as every rate is; the first year plotted, which
// holds the balances, and the month of it the plan starts in, the one
// after the month the balances are as of, January being nought as the
// date gives it, so the first year runs from there rather than from its
// start; how many years it runs forward; the year the
// plan's owner was born, which turns a year into an age; and the age
// they retire at, from which they earn nothing by working, as the plan
// is laid out: the age of a retirement reached at an age, and one past
// the plan's end for a retirement reached when conditions hold, which
// no year of the plan can say until a run of it does. The plan's
// owner is the first listed, whose years these are; and every owner
// the household lists is carried with it, since the engine taxes each
// owner's income on its own, stops it when they retire and draws their
// pensions at their age, so the first's years are written twice and
// retiringAt moves both. So is every child the household lists, since
// a milestone may be reached at a child's age and the milestones read
// the plan, and a household listing none carries none. It sits
// beside the accounts and the lines rather than inside the engine,
// since the flow and the projection each read it and the flow is what
// the projection is built on. A plan run over one future of the markets
// rather than at its own rates carries that future's path as well. A
// plan on a glide path carries the plan rate each of its years by year,
// the first year's first, since the split moves with its owner's age,
// and its own rate is then its first year's, the rate it grows at now.
// Accounts linked to Portfolio Performance on the plan rate carry their
// own bespoke rates by account id under accountRates. A plan may name
// the drawdown a shortfall is drawn in, and one naming none draws its
// savings first.
export interface Plan {
  readonly accountRates?: Readonly<Record<number, AccountRate>>;
  readonly born: number;
  readonly byYear?: readonly number[];
  readonly children?: readonly Child[];
  readonly drawdown?: Drawdown;
  readonly from: number;
  readonly inflation: number;
  readonly month: number;
  readonly owners: readonly Owner[];
  readonly path?: Path;
  readonly rate: number;
  readonly retires: number;
  readonly years: number;
}

// The ages the plan is set to, as the dashboard and assumptions screen
// set them: the age it runs to, from which the years it runs forward
// are worked out from the month it starts in, so the plan ends at the
// same age wherever it starts, and the age its owner retires at. The store keeps the end age
// with the plan and the retirement age on the owner, since each owner
// retires at an age of their own.
export interface PlanAges {
  readonly ends: number;
  readonly retires: number;
}

// How far a year strays from the plan's rates, as the futures are drawn:
// the standard deviation of the logarithm of one plus the plan rate's
// return in a year, and of one plus prices' rise. The rate's is the
// portfolio's as a whole, stocks and bonds in the split the plan holds,
// and accounts on a bespoke rate carry their own spreads by account id
// under accountSpreads. Along a glide path the split moves with its
// owner's age, so the rate's is carried for each year of the plan as
// well, the first year's first, and its own is then the first year's.
export interface Spread {
  readonly accountSpreads?: Readonly<Record<number, AccountSpread>>;
  readonly byYear?: readonly number[];
  readonly inflation: number;
  readonly rate: number;
}

// One account's drawn returns along a future of the markets.
interface AccountPath {
  readonly months?: readonly number[];
  readonly rate: readonly number[];
}

// What a plan's prices are read off: the month it starts in, whose money
// is today's money, its own inflation, and the path, where it carries
// one.
type Priced = Pick<Plan, "from" | "inflation" | "month" | "path">;

// What the plan is set by, as the store keeps it: the age it runs to,
// the month its balances are as of, which its first year opens with,
// the owners, the first listed of whom it is, the children, where any
// are kept, and the drawdown, where one is chosen.
interface Setting {
  readonly ages: Pick<PlanAges, "ends">;
  readonly asOf: Month;
  readonly children?: readonly Child[];
  readonly drawdown?: Drawdown;
  readonly owners: readonly Owner[];
}

// How far a sum has risen by the start of each year of a plan along a
// path, by the margin it rises at and the year, each worked out once and
// read off after. A run carries one plan through some six hundred
// months, each reading a price for every line, so walking the path from
// its start on every read was most of what a future cost. Held against
// the plan itself, which carries the path and the month it starts from,
// and let go with it.
const yearStarts = new WeakMap<Priced, Map<number, Map<number, number>>>();

// The plan rate an account on the plan rate takes in a year: its
// bespoke path figure, glide path figure, or own rate where the plan
// carries one for it, and the global plan rate otherwise.
export function accountRateIn(
  account: Pick<Account, "id">,
  plan: Pick<Plan, "accountRates" | "byYear" | "from" | "path" | "rate">,
  year: number,
): number {
  const bespoke = plan.accountRates?.[account.id];
  if (bespoke === undefined) {
    return rateIn(plan, year);
  }
  const offset = year - plan.from;
  return (
    plan.path?.accounts?.[account.id]?.rate[offset] ??
    bespoke.byYear?.[offset] ??
    bespoke.rate
  );
}

// The age the plan's owner reaches in a year. The plan holds the year
// they were born in and not the day, so it is the age reached that
// year, and the whole of the year counts as reaching it.
export function ageIn(year: number, plan: Pick<Plan, "born">): number {
  return year - plan.born;
}

// The years a debt's own payment takes to pay it down to the balloon a
// PCP leaves standing, at the rate it is charged, its own or the
// plan's, or null when the interest swallows the payment and it never
// does. The save holds a debt to one it pays down, and the engine
// charges the payment to the month it does so in, so the two read the
// term the same way.
export function debtTermOf(
  debt: Account,
  payment: number,
  plan: Plan,
): null | number {
  return termOf(
    { balance: -debt.balance, balloon: debt.balloon ?? 0 },
    payment,
    rateFrom(debt, plan),
  );
}

// The owner who earns a line, among those the plan carries, by the id
// the line names. A line earned by nobody the plan lists is refused in
// the rule's words, as the household refuses the same link, since the
// engine has no years to tax it by or stop it at.
export function earnerOf(
  line: { readonly owner: number },
  plan: Pick<Plan, "owners">,
): Owner {
  return listedOwner(plan, line.owner, rules.earner);
}

// The age the plan runs to, the age its owner reaches in its last year.
export function endAge(plan: Plan): number {
  return ageIn(endYear(plan), plan);
}

// The owner an ISA or a pension belongs to, among those the plan
// carries, by the id the account names. One belonging to nobody the
// plan lists is refused in the rule's words, as the household refuses
// the same link, since the engine has no years to draw it at or
// allowance to draw it under.
export function holderOf(
  account: Pick<Account, "owner">,
  plan: Pick<Plan, "owners">,
): Owner {
  return listedOwner(plan, account.owner, rules.belongs);
}

// The oldest age a plan may run to: past any life it plans for, and
// short of a plan of centuries.
export const oldestAge = 120;

// The years a plan's dates fall in, each owner's birth and every month
// the household holds: from 1900, before anyone a plan is for was born,
// to 2100, past anyone it is made for now. The plan runs a month at a
// time from the month its balances are as of to the year its owner
// reaches the age it ends at, and the progress points are drawn a month
// at a time between them, so a year typed a digit long or short would
// otherwise run either for millennia.
export const earliestYear = 1900;
export const latestYear = 2100;

// The last year the plan runs to, which is the last year plotted, whose
// point is the balance entering it, and the year an open-ended line
// runs to. A fact about the plan rather than the engine, since a line's
// span, the fields and the rows read it as the projection does.
export function endYear(plan: Plan): number {
  return plan.from + plan.years;
}

// What prices rise by in a year: the path's figure for it, along one,
// and the plan's own inflation for a year the path holds none for, a
// year before the plan or past where the path runs, and for every year
// of a plan carried at its own rates.
export function inflationIn(
  plan: Pick<Plan, "from" | "inflation" | "path">,
  year: number,
): number {
  return plan.path?.inflation[year - plan.from] ?? plan.inflation;
}

// How far a year strays in logs, the standard deviation of the logarithm
// of one plus its figure, which the futures are drawn in, from how far
// it strays as its source states it, the standard deviation of the
// figure itself, about the rate given for the middle year. For a figure
// log-normal about that rate, one plus it strays by one plus the rate
// times the root of w(w - 1), where w is e to the variance in logs, so
// w is the root above one of w² - w - (stated / (1 + rate))². BlackRock
// states its volatilities so, and the spread of UK CPI is so measured.
export function loggedSpread(rate: number, stated: number): number {
  const widening = (1 + Math.sqrt(1 + 4 * (stated / (1 + rate)) ** 2)) / 2;
  return Math.sqrt(Math.log(widening));
}

// What a line's amount rises at a year over prices, in the pounds of the
// day the projection counts in: nothing over them for a line kept level
// in today's money, a point or two for one that outpaces them, and none
// at all for one fixed in nominal terms, which does not rise with them
// and so falls behind. It is a margin rather than a rate because prices
// are the plan's to say, and a margin reads the same over whatever they
// do. A line paying a loan does not rise whatever it says, since a
// loan's payment is the one sum for every month of its term, which is
// how the loan maths reads it and how the line's end is worked out; a
// payment rising with prices would clear the loan early and go on being
// paid after it. The dialogs write such a line fixed, so this holds
// one written any other way to the same.
export function marginOf(line: {
  readonly growth: LineGrowth;
  readonly pays?: number;
}): null | number {
  if (line.pays !== undefined) {
    return null;
  }
  switch (line.growth) {
    case "inflation":
      return 0;
    case "inflation-plus-1":
      return 0.01;
    case "inflation-plus-2":
      return 0.02;
    case "nominal":
      return null;
  }
}

// The plan from the month after the one the balances are as of: a
// balance is what an account held at that month's end, so the plan
// opens on the balances the month after and pays nothing into a month
// the statements already hold. It runs to the age it is set to run to,
// for the first listed owner, whose plan it is: born in their year,
// retiring at the age of their retirement's one condition where it is
// reached at an age, read as the milestones read one, since they read
// the plan and this cannot read them, and past the plan's end where it
// is reached when conditions hold, growing at the rate the rates given
// make with the savings split as the allocation given splits them and
// what rebalancing earns over it, taking the rates' inflation, and
// drawn down as the household chose, where it chose, carrying the
// children kept, where any are:
// what the projection runs on and what the plan screen lays its lines
// over. The rates, the split and the rebalancing are taken together,
// as the household keeps them. A plan whose age is already
// reached runs no years forward rather than a count below nothing. A
// household with no owner has no plan to make, nor one whose owner
// retires with themselves, and the store refuses to keep either, so a
// caller handing one here has skipped the model.
export function planOf(
  { ages, asOf, children, drawdown, owners }: Setting,
  {
    allocation,
    rates,
    rebalancing,
  }: {
    readonly allocation: Allocation;
    readonly rates: Rates;
    readonly rebalancing: number;
  },
): Plan {
  const start = monthAfter(asOf);
  const [owner] = owners;
  if (owner === undefined) {
    throw new Error(rules.somebodys);
  }
  if (owner.retirement === "retirement") {
    throw new Error(rules.retiresWith);
  }
  const [only, ...rest] = owner.retirement;
  return {
    born: owner.born,
    ...(children !== undefined && { children }),
    ...(drawdown !== undefined && { drawdown }),
    from: start.year,
    inflation: rates.inflation,
    month: start.month,
    owners,
    rate: planRate(rates, allocation, rebalancing),
    retires:
      rest.length === 0 && only?.measure === "age" ? only.times : ages.ends + 1,
    years: Math.max(0, owner.born + ages.ends - start.year),
  };
}

// How far prices have risen by a month at the plan's inflation, or
// along its path, from the month the plan starts in, whose money is
// today's money: what a pound of today's money costs in that month's
// pounds, and what a pound of that month's is divided by to be read in
// today's money.
export function pricesIn(plan: Priced, at: Month): number {
  return risenWith(0, plan, at);
}

// The rate an account is carried at, its own fixed one, its bespoke
// plan rate where it carries one, or the plan's own, whichever it is
// carried on. A debt is charged at the plan's own rate rather than any
// bespoke rate, so its payments are worked out against that one too.
export function rateFrom(account: Account, plan: Plan): number {
  switch (account.growth.kind) {
    case "fixed":
      return account.growth.rate;
    case "plan":
      return account.kind === "debt"
        ? plan.rate
        : (plan.accountRates?.[account.id]?.rate ?? plan.rate);
  }
}

// The plan rate in a year: the path's figure for it, along one, the
// glide path's for a year the path holds none for, and the plan's own
// for a year neither does, a year before the plan or past where either
// runs, and for every year of a plan on one split for life carried at
// its own rates.
export function rateIn(
  plan: Pick<Plan, "byYear" | "from" | "path" | "rate">,
  year: number,
): number {
  return (
    plan.path?.rate[year - plan.from] ??
    plan.byYear?.[year - plan.from] ??
    plan.rate
  );
}

// The year the plan's owner retires in as the plan lays it out, the
// first in which they earn nothing by working. The plan holds the year
// they were born and not
// the day, so the whole of the year they reach the age counts as
// retired, as the whole of the year they reach the pension age counts
// as reaching it, and the year before is their last working year.
export function retirementYear(plan: Pick<Plan, "born" | "retires">): number {
  return yearAt(plan.retires, plan);
}

// How many times over a sum rising at a rate a year has risen by a
// month, from the month the plan starts in, compounding a month at a
// time as the projection carries a balance: once over in the plan's
// first month, and by a whole year's rate twelve months on.
export function risenBy(
  rate: number,
  plan: Pick<Plan, "from" | "month">,
  at: Month,
): number {
  return (
    (1 + rate) **
    (monthsBetween({ month: plan.month, year: plan.from }, at) / 12)
  );
}

// How many times over a sum rising with prices, and by the margin given
// over them, has risen by a month, from the month the plan starts in:
// at the plan's inflation and the margin together for a plan carried at
// its own rates, as risenBy compounds any rate; and along a path, a
// month at a time at each year's inflation and the margin, the part of
// the first year the plan holds and of the year the month falls in at
// their own, and each year between whole.
export function risenWith(margin: number, plan: Priced, at: Month): number {
  if (plan.path === undefined) {
    return risenBy(plan.inflation + margin, plan, at);
  }
  if (at.year < plan.from) {
    return 1;
  }
  const from = at.year === plan.from ? plan.month : 0;
  return (
    risenByStartOf(margin, plan, at.year) *
    (1 + inflationIn(plan, at.year) + margin) ** ((at.month - from) / 12)
  );
}

// How far a year strays as its source would state it, from how far it
// strays in logs about the rate given: what loggedSpread worked back.
export function statedSpread(rate: number, logged: number): number {
  const widening = Math.exp(logged ** 2);
  return (1 + rate) * Math.sqrt(widening * (widening - 1));
}

// The year the plan's owner reaches an age in, which ageIn reads back:
// the whole of the year counts, as it does there.
export function yearAt(age: number, plan: Pick<Plan, "born">): number {
  return plan.born + age;
}

// The owner the plan carries under an id, or a refusal in the words of
// the rule the link breaks, for a record that names nobody the plan
// lists.
function listedOwner(
  plan: Pick<Plan, "owners">,
  id: number | undefined,
  rule: string,
): Owner {
  const owner = plan.owners.find((listed) => listed.id === id);
  if (owner === undefined) {
    throw new Error(rule);
  }
  return owner;
}

// How far a sum rising by the margin given has risen by the start of a
// year of a plan along a path: nothing by the start of the plan, and by
// each year after it the year before's start carried through that year,
// from the plan's month in its first. The years are multiplied in the
// order the walk took them, so a figure read here is the walk's to the
// last bit.
function risenByStartOf(margin: number, plan: Priced, year: number): number {
  if (year === plan.from) {
    return 1;
  }
  let byMargin = yearStarts.get(plan);
  if (byMargin === undefined) {
    byMargin = new Map();
    yearStarts.set(plan, byMargin);
  }
  let starts = byMargin.get(margin);
  if (starts === undefined) {
    starts = new Map();
    byMargin.set(margin, starts);
  }
  const known = starts.get(year);
  if (known !== undefined) {
    return known;
  }
  const before = year - 1;
  const from = before === plan.from ? plan.month : 0;
  const risen =
    risenByStartOf(margin, plan, before) *
    (1 + inflationIn(plan, before) + margin) ** ((12 - from) / 12);
  starts.set(year, risen);
  return risen;
}
