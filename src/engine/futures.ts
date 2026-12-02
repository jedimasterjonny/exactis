import type { Account } from "@/data/accounts";
import type { ExpenseLine } from "@/data/expenses";
import type { IncomeLine } from "@/data/income";
import type {
  Marker,
  Measured,
  Milestone,
  MilestoneValues,
} from "@/data/milestones";
import type { Markets, Path, Plan, Spread } from "@/data/plan";
import type { LineValues } from "@/data/schedule";
import type { Schedule } from "@/engine/cash-flow";
import type { MonthsOn, ProjectionPoint, Run } from "@/engine/projection";

import { isEarned, totalOf } from "@/data/income";
import {
  ageOf,
  isReached,
  markersOf,
  retirementYearOf,
  retiresBy,
  retiresOn,
  retiringAt,
} from "@/data/milestones";
import { ageIn, earnerOf, endAge, endYear, oldestAge } from "@/data/plan";
import {
  carriedBy,
  isOnPlanRate,
  isShort,
  measuredOf,
  monthsOn,
  movedYears,
  project,
  retimed,
  retirementIn,
} from "@/engine/projection";
import { chancePoints } from "@/lib/money";
import { isOnOrBefore } from "@/lib/months";
import { normalsFrom } from "@/lib/random";

// What a run of futures reads at, as bandsOf reads it: the middle one
// and a quarter and a tenth in from either end.
export type Bands = Pick<
  FutureYear,
  "bottomQuarter" | "bottomTenth" | "middle" | "topQuarter" | "topTenth"
>;

// Where a run of futures breaks, as breaksIn finds it: the least cut to
// the spending nine in ten of them last with, with the brackets that
// search left each future in, in its place in the run, which lastingOn
// counts each share of the spending off; and the earliest age nine in
// ten last retiring at, for a plan isAgeSearched searches the age of,
// with the brackets that search left each future in, which lastingAt
// counts an age tried off.
export interface Breaks {
  readonly age?: null | number;
  readonly ages?: readonly Bracket[];
  readonly cut: null | number;
  readonly cuts: readonly Bracket[];
}

// One factor tested by sensitivityIn, as factorsOf lists those that
// apply to a plan: its identifier, whether it is ranked in the tornado
// or shown beneath it as a stress test, whether it is an assumption or
// a choice, its display name, the swing tested, and the one or two
// trials at its ends.
export interface FactorSpec {
  readonly ends: readonly { readonly label: string; readonly trial: Trial }[];
  readonly group: "ranked" | "stress";
  readonly id:
    | "earnings"
    | "inflation"
    | "longevity"
    | "retirement"
    | "return"
    | "spending"
    | "state-pension";
  readonly kind: "assumption" | "choice";
  readonly name: string;
  readonly swing: string;
}

// One future the plan was run over, as the chance of success reads it:
// the year it first fell short, by running out of money or by drawing a
// pension before the pension age, or null for a future that lasts; the
// year it first ran out, or null for one that never did, so a future
// kept going only by drawing a pension early is told from one that ran
// out; and each year of it measured as a milestone measures one,
// entering it and in today's money as the projection's points are: what the
// plan is worth, every account it holds less every debt it owes, a
// house or a car at its value less the loan on it and a pension at what
// drawing it would leave, as the dashboard counts net worth, and the
// rest beside it, the lines tied to retirement running as they did;
// and the year the plan's owner retired in, or null for a future in
// which their retirement on conditions is never reached. A future that falls short by drawing
// early has not lasted: the 55% the draw is charged keeps the plan
// going only on paper, which is why the projection marks it. Nor has
// one whose owner never retires, which lasts only by working to the
// end.
export interface Future {
  readonly fell: null | number;
  readonly measured: readonly Measured[];
  readonly ranOut: null | number;
  readonly retired: null | number;
}

// A year of a run of futures, as the chance of success lays the run on
// the plan's years: what the futures are worth as it opens, read at the
// middle one and at a quarter and a tenth in from either end, counted
// the same from either end, and how many have run out of money by the
// time it closes, in it or before.
export interface FutureYear {
  readonly bottomQuarter: number;
  readonly bottomTenth: number;
  readonly middle: number;
  readonly outOfMoney: number;
  readonly topQuarter: number;
  readonly topTenth: number;
  readonly year: number;
}

// What a future comes to, as the chance of success grades a run: one
// that lasted by what it leaves, one that fell short by when.
export type Outcome =
  "almost" | "barely" | "comfortable" | "early" | "middle" | "surplus";

// What a run of futures comes to, as the chance of success reads it:
// how many were run; how many lasted, ran out of money, were kept going
// only by drawing a pension early, or never retired, the four adding up
// to the run; the share that lasted, which is the chance, and how far
// the run alone may have it wrong, the half-width of the range 19 runs in 20
// would put it in, never nothing; the year the first ran out and the year by which
// half of those had, none where none did; and what the middle future is
// worth entering the plan's last year, its net worth, half worth less and
// half more.
export interface Reading {
  readonly chance: number;
  readonly early: number;
  readonly firstRanOut: null | number;
  readonly halfRanOut: null | number;
  readonly lasted: number;
  readonly margin: number;
  readonly middle: number;
  readonly ranOut: number;
  readonly run: number;
  readonly unretired: number;
}

// What a run of futures comes to when each factor is nudged on its own,
// as sensitivityIn computes it over the run's futures: the baseline
// chance, the size of the run, and each applicable factor with the
// count and chance at its ends — ranked factors first from widest bar
// span to narrowest, followed by stress tests in their own order.
export interface Sensitivity {
  readonly baseline: number;
  readonly factors: readonly (Omit<FactorSpec, "ends"> & {
    readonly ends: readonly {
      readonly chance: number;
      readonly label: string;
      readonly lasted: number;
    }[];
  })[];
  readonly run: number;
}

// A future tried again, in the search for where the run breaks or in
// factor sensitivity: its owner retiring at an age, its spending cut by
// points, its earned income shifted by points, its inflation shifted
// while holding real portfolio returns unchanged, its portfolio return
// shifted, its State Pension removed, or its horizon shifted in years.
export type Trial =
  | { readonly age: number }
  | { readonly cut: number }
  | { readonly earnings: number }
  | { readonly inflation: number }
  | { readonly rate: number }
  | { readonly statePension: "none" }
  | { readonly years: number };

// Where the tries of a search left one of a run's futures, the age or
// the cut it was searched over: the most it fell short at and the least
// it lasted at, an end past the range standing for a side it was never
// tried on, and its place in the run.
interface Bracket {
  readonly fails: number;
  readonly future: number;
  readonly holds: number;
}

// The fields of a plan that marketsOf and pathOf draw a future's
// returns and inflation from.
type MarketPlan = Pick<
  Plan,
  "accountRates" | "byYear" | "inflation" | "rate" | "years"
>;

// One end of a factor prepared for sensitivityIn: how many futures are
// already settled as lasting, and the indices of futures still to try.
interface PlannedEnd {
  readonly open: readonly number[];
  readonly settled: number;
  readonly trial: Trial;
}

// How many futures a run draws: enough to pin the chance to within two
// points either way, and few enough that the run is a matter of
// seconds. The screen and the dashboard's tile draw the same run, so
// they say the same chance.
export const runLength = 1000;

// The seed a run of the futures starts from unless it is given another,
// so every run of a plan meets the same markets and a change in what
// they come to is the plan's.
export const defaultSeed = 2026;

// What a substream's seed steps by from one future to the next: the
// golden ratio's share of 2^32, which spreads the futures' seeds as far
// from each other as any step can.
const step = 0x9e3779b9;

// The deepest cut to the spending a future is searched over, in points
// either way: from half the spending planned to half as much again.
export const deepestCut = 50;

// The share of a run's futures the search for where it breaks finds the
// cut and the age for: nine in ten.
const lastingShare = 0.9;

// The cuts to the spending lastingOn counts the futures lasting at,
// every ten points from half the spending to half as much again, in the
// order it counts them: the plan's own spending, which the search has
// settled; the two ends, half as much again and then half, where a
// future lasting even on the one or falling short even on the other is
// settled by its one try; then each side of the plan, the dearer first,
// halved breadth first, so each try narrows the futures left open for
// the counts after it.
const sampledCuts = [0, -50, 50, -30, -40, -20, -10, 20, 10, 30, 40];

// The lines a run of futures is graded on, as gradingOf draws them for
// a plan: the year from which a future falling short has reached the
// middle of retirement and the year from which it almost made it, and
// the pounds from which a future lasting is comfortable and over which
// it leaves a large surplus.
export interface Grading {
  readonly almost: number;
  readonly comfortable: number;
  readonly middle: number;
  readonly surplus: number;
}

// A figure for each of a run's futures, read once sorted at the middle
// one and at a quarter and a tenth in from either end, counted the same
// from either end, or as nothing at each for a run of none.
export function bandsOf(figures: readonly number[]): Bands {
  const held = sorted(figures);
  const quarter = Math.floor(held.length / 4);
  const tenth = Math.floor(held.length / 10);
  return {
    bottomQuarter: held[quarter] ?? 0,
    bottomTenth: held[tenth] ?? 0,
    middle: held[Math.floor(held.length / 2)] ?? 0,
    topQuarter: held[held.length - 1 - quarter] ?? 0,
    topTenth: held[held.length - 1 - tenth] ?? 0,
  };
}

// Where a run of the plan's futures breaks: the least cut to its
// spending, in whole points of the spending planned from 50 off to 50
// on, that nine in ten of the futures last with, and the earliest age
// nine in ten last retiring at, spending as planned. Lasting is as the
// chance counts it, never falling short and retiring. A cut scales
// every expense line paying no debt, in every year of the plan, those
// still saving among them; a line paying a debt is left as it is, since
// the loan says what it pays, as a move's mortgage line does. The ages
// run from the owner's as the plan opens to the plan's last, as the
// dashboard's retirement age does. Each future tried is tried as
// lastsTried tries one, given the future's place in the run, and the
// search runs as many tries at once as the lanes given. The search
// starts from the plan itself, the cut of nothing and the plan's own
// age, where each future's verdict is the run's as the chance read it,
// so none is tried there, and halves the values below it where nine in
// ten last there and above it where they do not, asking at each value
// whether nine in ten last. A future's verdict at a value is read off
// the values it was tried at before, where they settle it, since a
// future lasting with a cut is taken to last with any deeper one and
// one falling short to fall short with any shallower, and retiring
// later likewise; the rest are tried, only until enough have lasted or
// fallen short to settle it. A run lasting even on half as much again
// reads -50, one falling short even on half the spending null; one
// lasting even retiring as the plan opens reads that age, one falling
// short even working to the end null. A future need not last at every
// depth past a cut it lasts with: a move at an age, the pension age, or
// a retirement on conditions, which reads the year's expenses and so
// comes sooner on less, can leave a deeper cut short, and the verdict
// read off an earlier try is then wrong. So the figures are where nine
// in ten last as the tries read them; but since every verdict at the
// plan itself is the chance's own, the cut is nothing or less, and the
// age the plan's own or sooner, exactly where nine in ten futures last
// as the chance counts them. It hands back, beside the figures, where
// the tries left each future: the deepest cut it fell short with and
// the shallowest it lasted with, and, where it searches the age, the
// latest age it fell short retiring at and the earliest it lasted
// retiring at. A plan isAgeSearched passes over has the spending alone
// searched.
export async function breaksIn(
  futures: readonly Future[],
  plan: Plan,
  {
    lanes,
    tried,
  }: {
    readonly lanes: number;
    readonly tried: (trial: Trial, future: number) => Promise<boolean>;
  },
): Promise<Breaks> {
  const lasting = futures.map(isLasting);
  const last = endAge(plan);
  const [cut, age] = await Promise.all([
    breakingAt(
      lasting,
      { above: deepestCut + 1, below: -deepestCut - 1, pivot: 0 },
      { lanes, tried: async (value, future) => tried({ cut: value }, future) },
    ),
    isAgeSearched(plan)
      ? breakingAt(
          lasting,
          {
            above: last + 1,
            below: ageIn(plan.from, plan) - 1,
            pivot: plan.retires,
          },
          {
            lanes,
            tried: async (value, future) => tried({ age: value }, future),
          },
        )
      : undefined,
  ]);
  const spending = cut.value > deepestCut ? null : cut.value;
  return age === undefined
    ? { cut: spending, cuts: cut.brackets }
    : {
        age: age.value > last ? null : age.value,
        ages: age.brackets,
        cut: spending,
        cuts: cut.brackets,
      };
}

// What a future is worth entering the plan's last year: the net worth
// its last year measures, or nothing for a future holding no years, as
// a run of none holds none. What the chance of success grades and
// reads the middle of, and what the dashboard's net worth tile reads
// of the plan at its own rates.
export function endWorthOf({ measured }: Pick<Future, "measured">): number {
  return measured.at(-1)?.worth ?? 0;
}

// The factors that apply to the plan, in the fixed order sensitivityIn
// breaks ties by and the card skeletons paint before counts land: up to
// six ranked nudges (portfolio return, inflation, spending, retirement
// age, earnings, plan end age) followed by the State Pension stress
// test where a State Pension runs during the plan.
export function factorsOf(
  accounts: readonly Account[],
  schedule: Schedule,
  plan: Plan,
): readonly FactorSpec[] {
  const retirement = retirementFactor(plan);
  const longevity = longevityFactor(plan);
  return [
    ...(plan.years > 0 && accounts.some(isOnPlanRate)
      ? [
          {
            ends: [
              { label: "−1pp", trial: { rate: -0.01 } },
              { label: "+1pp", trial: { rate: 0.01 } },
            ],
            group: "ranked" as const,
            id: "return" as const,
            kind: "assumption" as const,
            name: "Portfolio return",
            swing: "−1pp / +1pp a year",
          },
        ]
      : []),
    {
      ends: [
        { label: "+1pp", trial: { inflation: 0.01 } },
        { label: "−1pp", trial: { inflation: -0.01 } },
      ],
      group: "ranked",
      id: "inflation",
      kind: "assumption",
      name: "Inflation",
      swing: "+1pp / −1pp a year",
    },
    ...(schedule.expenses.some((line) => isActiveExpense(line, plan))
      ? [
          {
            ends: [
              { label: "+10%", trial: { cut: -10 } },
              { label: "−10%", trial: { cut: 10 } },
            ],
            group: "ranked" as const,
            id: "spending" as const,
            kind: "choice" as const,
            name: "Spending",
            swing: "+10% / −10%",
          },
        ]
      : []),
    ...(retirement === undefined ? [] : [retirement]),
    ...(schedule.income.some((line) => isActiveEarned(line, plan))
      ? [
          {
            ends: [
              { label: "−10%", trial: { earnings: -10 } },
              { label: "+10%", trial: { earnings: 10 } },
            ],
            group: "ranked" as const,
            id: "earnings" as const,
            kind: "choice" as const,
            name: "Earnings",
            swing: "−10% / +10%",
          },
        ]
      : []),
    ...(longevity === undefined ? [] : [longevity]),
    ...(plan.years > 0 &&
    schedule.income.some(
      ({ firstYear, kind }) =>
        kind === "state-pension" && firstYear < endYear(plan),
    )
      ? [
          {
            ends: [
              { label: "Without", trial: { statePension: "none" as const } },
            ],
            group: "stress" as const,
            id: "state-pension" as const,
            kind: "assumption" as const,
            name: "State Pension",
            swing: "Removed",
          },
        ]
      : []),
  ];
}

// A projection read as a future, over what it was run over: the year
// it first fell short, by running out or by drawing a pension early,
// the year it first ran out, the year its owner retired in, and each
// year measured from the month it opens with, the plan's month for the
// first, on the balances entering it as any move that year leaves
// them and over the lines as the run carried them once it had placed
// the retirement and made any move, each run carried once however many
// years it carries. What a future drawn is read as, and what the plan
// at its own rates is read as beside them.
export function futureOf(points: readonly ProjectionPoint[], run: Run): Future {
  const { fell, retired } = lastingOf(points, run);
  const ran = new Map<Run, Run>();
  return {
    fell,
    measured: movedYears(points, run).map(
      ({ allowances, at, balances, run: moved }) => {
        const carried = ran.get(moved) ?? carriedBy(moved, retired);
        ran.set(moved, carried);
        return measuredOf({ allowances, balances }, at, carried);
      },
    ),
    ranOut: points.find(({ uncovered }) => uncovered > 0)?.year ?? null,
    retired,
  };
}

// The futures of a plan, drawn one at a time without end from the place
// in the run given, its first unless another is, each the plan carried
// along its own path, its years drawn as pathOf draws them at the spread
// given and shared out over their months as monthsOver shares them.
// Future by future the years and the months come from two streams of
// their own, each seeded by where the future falls in the run, counted
// on from the seed given, or from the one every run starts from, so a
// run of a thousand starts with the hundred a run of a hundred is, a
// run drawn from its fiftieth is the rest of the run drawn from its
// first, and the futures do not depend on how many are taken or by
// whom.
export function* futuresOf(
  accounts: readonly Account[],
  schedule: Schedule,
  {
    from = 0,
    plan,
    seed = defaultSeed,
    spread,
  }: {
    readonly from?: number;
    readonly plan: Plan;
    readonly seed?: number;
    readonly spread: Spread;
  },
): Generator<Future, never, undefined> {
  for (let future = from; ; future += 1) {
    const run = drawnOver(accounts, schedule, { future, plan, seed, spread });
    yield futureOf(project(accounts, schedule, run.plan), run);
  }
}

// The lines a plan's futures are graded on. A future that lasted is
// graded by what the plan is worth at its end against what the plan at
// its own rates is worth as its owner retires: more than three times
// that a large surplus, half to three times comfortable, and less than
// half barely made it. One yardstick for every future rather than each
// future's own worth at retirement, so a future that leaves more is
// never graded below one that leaves less, and each grade is a span of
// pounds. A plan worth nothing at retirement, or less, gives no scale to
// grade by, three times nothing calling a future that leaves a pound a
// large surplus and three times a debt crossing the lines, so it is
// graded against what it is worth today, and never against less than
// nothing. A future that fell short is graded by how far into the
// plan's retirement it got first: in the last fifth almost made it, in
// the two fifths before that the middle, and before those early, with
// every future falling short before retirement. Counted from the plan's
// start instead, two fifths of a plan opening in its owner's thirties
// would end in their fifties, before most retire, and early would hold
// only the bridge to a pension. A retirement already begun counts from
// the plan's start, where the futures are drawn from, and a plan ending
// before its owner retires has no retirement to divide, so its own years
// are divided instead, as are those of a plan whose owner retires on
// conditions its own rates never reach. Retirement falls where the plan
// at its own rates retires, which for one on conditions is where that
// run reached them. The fifths are worked out in whole years, so a
// fifth that lands on a year starts there rather than a rounding step
// after it. The worth at a retirement outside the plan's years is read
// at the nearer end of them.
export function gradingOf(projected: Future, plan: Plan): Grading {
  const end = endYear(plan);
  const retired = projected.retired ?? end;
  const opens = retired < end ? Math.max(retired, plan.from) : plan.from;
  const span = Math.max(1, end - opens);
  const at = Math.min(
    Math.max(retired - plan.from, 0),
    projected.measured.length - 1,
  );
  const atRetirement = projected.measured[at]?.worth ?? 0;
  const worth =
    atRetirement > 0
      ? atRetirement
      : Math.max(0, projected.measured[0]?.worth ?? 0);
  return {
    almost: opens + Math.ceil((4 * span) / 5),
    comfortable: worth / 2,
    middle: opens + Math.ceil((2 * span) / 5),
    surplus: 3 * worth,
  };
}

// Whether a run is searched for the earliest age nine in ten of its
// futures last retiring at as well as for its cut: only where the
// plan's owner retires at an age not already behind them as the plan
// opens. One retiring on conditions has no age to try, since the run
// finds it, and one already retired has none to move.
export function isAgeSearched(plan: Plan): boolean {
  return (
    retiresOn(plan) === undefined && plan.retires >= ageIn(plan.from, plan)
  );
}

// How many of a run's futures last retiring at the age given, spending
// as planned, off the brackets breaksIn's search of the age left them
// in, as Breaks holds them. Lasting is as the chance counts it, never
// falling short and retiring. A future the brackets settle is read off
// them: lasting where it lasted retiring at that age or sooner, and
// short where it fell short retiring at that age or later. Every future
// they leave open is tried at the age, as lastsTried tries one, given
// the future's place in the run, as many at once as the lanes given.
// At the plan's own age the brackets settle every future, so none is
// tried and the count is the chance's own; at any other age it is as
// exact as the search, counting the futures that last as the run and
// the tries read them, for the reason breaksIn gives. The brackets
// given are left as they are, and a copy narrowed by the tries is
// handed back beside the count, for a count at another age to read.
export async function lastingAt(
  ages: readonly Bracket[],
  age: number,
  {
    lanes,
    tried,
  }: {
    readonly lanes: number;
    readonly tried: (trial: Trial, future: number) => Promise<boolean>;
  },
): Promise<{ readonly ages: readonly Bracket[]; readonly lasted: number }> {
  const narrowed = ages.map((each) => ({ ...each }));
  const lasted = await lastingOver(narrowed, age, {
    isSettled: () => false,
    lanes,
    tried: async (value, future) => tried({ age: value }, future),
  });
  return { ages: narrowed, lasted };
}

// How many of a run's futures last on each share of the spending
// planned, from half the spending to half as much again every ten
// points, and on the share nine in ten last on where that falls between
// them, off the brackets breaksIn's search of the cut left them in, as
// Breaks holds them: each cut with its count, the least share first.
// Lasting is as the chance counts it, never falling short and retiring.
// A future the brackets settle is read off them: lasting where it
// lasted with that cut or a shallower one, and short where it fell
// short with that cut or a deeper one. Every future they leave open is
// tried at the cut, as lastsTried tries one, given the future's place
// in the run, as many at once as the lanes given, the cuts counted one
// after another in the order sampledCuts lists them, so each count's
// tries narrow the brackets for the counts after it. On the plan's own
// spending the brackets settle every future, so none is tried and the
// count is the chance's own; on the share nine in ten last on it is
// nine in ten or more, since the search counted that many lasting there
// and a try only ever lowers the least cut a future lasted with; on any
// other it is as exact as the search, counting the futures that last as
// the run and the tries read them, for the reason breaksIn gives. The
// brackets given are left as they are. After each try, once it has
// narrowed its future, it tells the onCounting given, where there is
// one, how much of the counting is done, from nothing to the whole. That
// is the tries so far against those and the tries still to come, where
// each future still open on a share to count is taken to need as many
// more as halving the shares it is open on takes: the base-two log of
// one more than their number. So it rises with every try, further for a
// try that settles its future on other shares too, and reads the whole
// after the last try and at no other. Where no future is open it tells
// nothing. ponytail: the tries to come are summed afresh over every
// future after every try, about 0.06 ms; keep each future's term and
// change only the tried one's if a phone shows it.
export async function lastingOn(
  { cut, cuts }: Pick<Breaks, "cut" | "cuts">,
  {
    lanes,
    onCounting,
    tried,
  }: {
    readonly lanes: number;
    readonly onCounting?: (done: number) => void;
    readonly tried: (trial: Trial, future: number) => Promise<boolean>;
  },
): Promise<readonly { readonly cut: number; readonly lasted: number }[]> {
  const narrowed = cuts.map((each) => ({ ...each }));
  const counted: { readonly cut: number; readonly lasted: number }[] = [];
  const values = [
    ...sampledCuts,
    ...(cut === null || sampledCuts.includes(cut) ? [] : [cut]),
  ];
  let tries = 0;
  function toCome(): number {
    return narrowed.reduce(
      (sum, { fails, holds }) =>
        sum +
        Math.log2(
          values.filter((value) => fails < value && value < holds).length + 1,
        ),
      0,
    );
  }
  for (const value of values) {
    counted.push({
      cut: value,
      lasted: await lastingOver(narrowed, value, {
        isSettled: () => false,
        lanes,
        onTried: () => {
          tries += 1;
          onCounting?.(tries / (tries + toCome()));
        },
        tried: async (at, future) => tried({ cut: at }, future),
      }),
    });
  }
  return counted.toSorted((one, other) => other.cut - one.cut);
}

// Whether the future at the place given in a run of the plan's futures
// lasts tried as given: its own path, drawn as futuresOf draws it,
// projected again under the perturbation given (spending cut, owner
// retirement age, earned income change, real-return-neutral inflation
// shift, portfolio return shift, State Pension removal, or horizon
// shift), and read for whether it lasts and nothing more.
export function lastsTried(
  accounts: readonly Account[],
  schedule: Schedule,
  {
    future,
    plan,
    seed = defaultSeed,
    spread,
    trial,
  }: {
    readonly future: number;
    readonly plan: Plan;
    readonly seed?: number;
    readonly spread: Spread;
    readonly trial: Trial;
  },
): boolean {
  if ("rate" in trial) {
    const markets = marketsOf({
      future,
      plan: mapRates(plan, (rate) => Math.max(-1, rate + trial.rate)),
      seed,
      spread,
    });
    return lastsOver({ accounts, plan: { ...plan, path: markets }, schedule });
  }
  if ("inflation" in trial) {
    const nextInflation = Math.max(
      Math.min(plan.inflation, -0.99),
      plan.inflation + trial.inflation,
    );
    const base = 1 + plan.inflation;
    const scale = base > 0 ? (1 + nextInflation) / base : 1;
    const markets = marketsOf({
      future,
      plan: {
        ...mapRates(plan, (rate) => Math.max(-1, (1 + rate) * scale - 1)),
        inflation: nextInflation,
      },
      seed,
      spread,
    });
    return lastsOver({
      accounts,
      plan: { ...plan, inflation: nextInflation, path: markets },
      schedule,
    });
  }
  if ("years" in trial) {
    const nextYears = Math.max(0, plan.years + trial.years);
    return lastsOver(
      drawnOver(accounts, schedule, {
        future,
        plan: extendedPlan(plan, nextYears),
        seed,
        spread: extendedSpread(spread, plan.years, nextYears),
      }),
    );
  }
  const run = drawnOver(accounts, schedule, { future, plan, seed, spread });
  if ("cut" in trial) {
    return lastsOver(cutBy(run, trial.cut));
  }
  if ("age" in trial) {
    return lastsOver(retimed(run, retiringAt(run.plan, trial.age)));
  }
  if ("earnings" in trial) {
    return lastsOver(earningsBy(run, trial.earnings));
  }
  return lastsOver(withoutStatePension(run));
}

// The milestones as a run of futures places them on the plan's years:
// those reached at an age where the plan lays them, retirement among
// them, as markersOf lays them out, and those reached when conditions
// hold each in the year by which half the futures have reached it, the
// median, left out where fewer ever do, as every one is over a run of
// none, retirement on conditions among them, by the year each future
// retired in. In the order their years come, two in the one year
// keeping the order they are given in, the plan's before the futures'.
export function markersIn(
  futures: readonly Future[],
  milestones: readonly Milestone[],
  plan: Plan,
): readonly Marker[] {
  const retired =
    retiresOn(plan) === undefined
      ? null
      : yearBy(
          futures.map(({ retired }) => retired),
          0.5,
        );
  const retirement: Marker[] =
    retired === null
      ? []
      : [{ id: "retirement", name: "Retirement", year: retired }];
  const reached = milestones.flatMap(({ conditions, id, name }) => {
    if (ageOf({ conditions }) !== undefined) {
      return [];
    }
    const year = reachedBy(futures, { conditions }, { plan, share: 0.5 });
    return year === null ? [] : [{ id, name, year }];
  });
  return [...markersOf(milestones, plan), ...retirement, ...reached].sort(
    (first, second) => first.year - second.year,
  );
}

// The path the future at the place given in a run of the plan's futures
// is carried along, as futuresOf carries it there: its years drawn from
// that future's own stream, and their months from another, seeded half
// the generator's cycle on from the years', so that no stretch of the
// generator one stream draws meets another's over a run of ten thousand
// futures two hundred years long, as its test holds; from the seed
// given or the one every run starts from. A future drawn is read back
// along it, year by year and month by month.
export function marketsOf({
  future,
  plan,
  seed = defaultSeed,
  spread,
}: {
  readonly future: number;
  readonly plan: MarketPlan;
  readonly seed?: number;
  readonly spread: Spread;
}): Markets {
  const yearsSeed = seed + future * step;
  const years = pathOf(plan, spread, normalsFrom(yearsSeed));
  const { months = [], ...rest } = monthsOver(
    years,
    spread,
    normalsFrom(yearsSeed + 2 ** 31),
  );
  return { ...rest, months };
}

// The months of a month end carried along each future of the markets,
// drawn one at a time without end from the place in the run given, its
// first unless another is: every account carried the months given on
// from the plan's month as monthsOn carries it, along the path futuresOf
// draws for the same place in the run at the spread given, from the
// seed given or the one every run starts from, so each meets the
// markets the future of the chance at that place meets. The path is
// drawn over the years the months reach alone, which are the first
// years of the path drawn over the whole plan, since a path is drawn a
// year at a time in year order. Along it the return any k months take
// strays in logs by the spread times the root of k over twelve, as
// monthsOver shares each year out over its months.
export function* monthsAlong(
  accounts: readonly Account[],
  schedule: Schedule,
  {
    from = 0,
    months,
    plan,
    seed = defaultSeed,
    spread,
  }: {
    readonly from?: number;
    readonly months: number;
    readonly plan: Plan;
    readonly seed?: number;
    readonly spread: Spread;
  },
): Generator<readonly MonthsOn[], never, undefined> {
  const years = Math.ceil((plan.month + months) / 12);
  for (let future = from; ; future += 1) {
    const run = drawnOver(accounts, schedule, {
      future,
      plan,
      seed,
      spread,
      years,
    });
    yield monthsOn(accounts, schedule, { months, plan: run.plan });
  }
}

// One future of the markets with its months: the path given, its years
// as they were drawn, and what the plan rate comes to in each month of
// them, twelve a year from January, drawn twelve normals a year in year
// order from the stream given. Each year's draw is shared out over its
// twelve months: each month takes a twelfth of the logarithm of one plus
// the year's figure, and strays from it by the year's spread over the
// root of twelve, times its own draw less the mean of the year's twelve.
// So the twelve compound to the year's figure, to within rounding, and
// each month strays in logs by the root of a twelfth of its year's
// spread squared, apart from every other, so that any months stray as
// markets do, whichever January they cross, while each year is the draw
// it was.
// Grown alike, a year's months would each stray a twelfth of its spread
// rather than the root of a twelfth, and a few months would be far
// calmer than markets are; drawn afresh with no year to share, every
// year would be drawn again, and every figure read off a run with it.
// Markets, not prices: prices rise smoothly within a year, so inflation
// is left a year at a time. The months of the first year before the
// plan opens are drawn though never read, so a year's months are the
// same whichever month the plan opens in and however long it runs. With
// each year's figure held, what is left in from a month on grows a
// little more on average than it did when the months grew alike, so
// money drawn in a year costs a little more of where it ends, and money
// paid in earns a little more: for a plan drawing on its savings that
// is a correction, and edges its chance down.
export function monthsOver(
  path: Path,
  spread: Spread,
  normal: () => number,
): Path {
  const yearly = path.rate.map((rate) => {
    const draws = Array.from({ length: 12 }, () => normal());
    const mean = draws.reduce((sum, draw) => sum + draw, 0) / 12;
    return { draws, mean, rate };
  });
  const months = yearly.flatMap(({ draws, mean, rate }, offset) =>
    yearMonths(draws, mean, {
      by: (spread.byYear?.[offset] ?? spread.rate) / Math.sqrt(12),
      rate,
    }),
  );
  if (path.accounts === undefined) {
    return { ...path, months };
  }
  const accounts = Object.fromEntries(
    Object.entries(path.accounts).map(([key, accountPath]) => {
      const id = Number(key);
      return [
        id,
        {
          ...accountPath,
          months: yearly.flatMap(({ draws, mean }, offset) => {
            const accountRate = accountPath.rate[offset];
            return accountRate === undefined
              ? []
              : yearMonths(draws, mean, {
                  by: accountSpreadAt(spread, id, offset) / Math.sqrt(12),
                  rate: accountRate,
                });
          }),
        },
      ];
    }),
  );
  return { ...path, accounts, months };
}

// What a future comes to on the lines given. A future kept going only
// by drawing a pension early is graded by when it first did, as it is
// counted as falling short then, and one whose owner never retired fell
// short before retirement, and early.
export function outcomeOf(
  { fell, measured, retired }: Future,
  grading: Grading,
): Outcome {
  if (fell === null && retired === null) {
    return "early";
  }
  if (fell === null) {
    const left = endWorthOf({ measured });
    if (left > grading.surplus) {
      return "surplus";
    }
    return left >= grading.comfortable ? "comfortable" : "barely";
  }
  if (fell >= grading.almost) {
    return "almost";
  }
  return fell >= grading.middle ? "middle" : "early";
}

// A run of futures graded on the lines given, as outcomeOf grades each,
// counted.
export function outcomesOf(
  futures: readonly Future[],
  grading: Grading,
): Readonly<Record<Outcome, number>> {
  const graded = futures.map((future) => outcomeOf(future, grading));
  const count = (outcome: Outcome): number =>
    graded.filter((each) => each === outcome).length;
  return {
    almost: count("almost"),
    barely: count("barely"),
    comfortable: count("comfortable"),
    early: count("early"),
    middle: count("middle"),
    surplus: count("surplus"),
  };
}

// One future of the markets for the plan, a return and an inflation for
// every year it carries, each drawn apart from the others and log-normal
// about the plan's own, its return about the year's along a glide path
// and by the year's spread, and never about a path's, since a path is
// what is drawn here: one plus a year's figure is one plus the plan's
// times the exponential of a normal draw scaled to the spread. So the
// middle year of the draws grows at exactly the plan's rate. That is
// what the plan rate means, BlackRock's returns being annualised, a
// figure that compounds to where the markets are expected to end, and so
// the middle future lands near the projection at the plan's rates;
// keyed to the average year instead, it would compound some half a
// spread squared lower every year, and at the 14% a year a portfolio of
// mostly stocks strays by, its middle future would sit a third under
// the projection after fifty years. The average year comes out that
// much above the plan's rate, and no year loses more than
// everything, as a normal draw of the return itself could. The plan's
// first year is drawn whole although the plan holds only the months of
// it from where it starts; monthsOver shares it out over its months, so
// the stretch the plan holds strays as far as those months do.
// Inflation is drawn apart from returns, since no source says how the
// two move together, and each year apart from the last, so a decade of
// high prices is rarer here than the past has known.
export function pathOf(
  plan: MarketPlan,
  spread: Spread,
  normal: () => number,
): Path {
  const entries = Object.entries(plan.accountRates ?? {}).map(
    ([key, bespoke]) => ({ bespoke, id: Number(key), rate: [] as number[] }),
  );
  const inflation: number[] = [];
  const rate: number[] = [];
  for (let offset = 0; offset < plan.years; offset += 1) {
    const zInflation = normal();
    const zRate = normal();
    inflation.push(
      (1 + plan.inflation) * Math.exp(spread.inflation * zInflation) - 1,
    );
    rate.push(
      (1 + (plan.byYear?.[offset] ?? plan.rate)) *
        Math.exp((spread.byYear?.[offset] ?? spread.rate) * zRate) -
        1,
    );
    for (const entry of entries) {
      entry.rate.push(
        (1 + (entry.bespoke.byYear?.[offset] ?? entry.bespoke.rate)) *
          Math.exp(accountSpreadAt(spread, entry.id, offset) * zRate) -
          1,
      );
    }
  }
  if (entries.length === 0) {
    return { inflation, rate };
  }
  return {
    accounts: Object.fromEntries(
      entries.map(({ id, rate: accountRate }) => [id, { rate: accountRate }]),
    ),
    inflation,
    rate,
  };
}

// The year by which the share given of a run of futures have reached
// the milestone, or null where fewer ever do: at a twentieth the year
// the earliest 5% have reached it by, and at a half the median. A run
// of none reaches nothing.
export function reachedBy(
  futures: readonly Future[],
  milestone: Pick<MilestoneValues, "conditions">,
  {
    plan,
    share,
  }: { readonly plan: Pick<Plan, "from">; readonly share: number },
): null | number {
  return yearBy(
    futures.map((future) => reachedIn(future, milestone, plan)),
    share,
  );
}

// The year a future first reaches the milestone in, the first its
// conditions all hold entering, whatever the years after it do, or
// null for a future that never reaches it over the plan's years. One
// reached at an age is reached in the same year of every future.
export function reachedIn(
  future: Future,
  milestone: Pick<MilestoneValues, "conditions">,
  plan: Pick<Plan, "from">,
): null | number {
  const at = future.measured.findIndex((measured) =>
    isReached(milestone, measured),
  );
  return at === -1 ? null : plan.from + at;
}

// What a run of futures comes to, read off the futures drawn, a run of
// none reading as nothing at all, and a future holding no years as
// holding nothing. The chance's range is Wilson's for a share of a
// count, whose half-width is 1.96 over one and 1.96² over the count,
// times the root of the share's variance over the count and 1.96² over
// four counts squared: unlike the normal range it does not shrink to
// nothing for a run that all lasted or none did, which a thousand
// futures cannot say for certain.
export function readingOf(futures: readonly Future[]): Reading {
  const run = futures.length;
  const unretired = futures.filter(
    ({ fell, retired }) => fell === null && retired === null,
  ).length;
  const lasted = futures.filter(({ fell }) => fell === null).length - unretired;
  const ranOutIn = sorted(futures.flatMap(({ ranOut }) => ranOut ?? []));
  const chance = lasted / Math.max(run, 1);
  return {
    chance,
    early: run - lasted - unretired - ranOutIn.length,
    firstRanOut: ranOutIn[0] ?? null,
    halfRanOut: ranOutIn[Math.floor((ranOutIn.length - 1) / 2)] ?? null,
    lasted,
    margin: run === 0 ? 0 : wilsonOf(chance, run),
    middle: sorted(futures.map(endWorthOf))[Math.floor(run / 2)] ?? 0,
    ranOut: ranOutIn.length,
    run,
    unretired,
  };
}

// How much each applicable factor moves the chance of success across
// the run's futures when nudged on its own. Spending ends are read off
// lastingOn where present, retirement age ends off breaks.ages brackets,
// and exact fast-paths settle or prune Plan end age and State Pension
// futures without altering any verdict. Remaining open futures are
// chunked into batches across the lanes given, reporting progress
// through onCounting only when there is work to run. Ranked factors are
// returned widest displayed floored-point span first (breaking ties by
// exact raw span and then factorsOf order), followed by stress tests in
// their own order.
export async function sensitivityIn(
  futures: readonly Future[],
  {
    accounts,
    breaks,
    lasting,
    plan,
    schedule,
  }: {
    readonly accounts: readonly Account[];
    readonly breaks: Pick<Breaks, "ages">;
    readonly lasting: readonly {
      readonly cut: number;
      readonly lasted: number;
    }[];
    readonly plan: Plan;
    readonly schedule: Schedule;
  },
  {
    batchSize = 10,
    lanes,
    onCounting,
    triedBatch,
  }: {
    readonly batchSize?: number;
    readonly lanes: number;
    readonly onCounting?: (done: number) => void;
    readonly triedBatch: (
      trial: Trial,
      futures: readonly number[],
    ) => Promise<readonly boolean[]>;
  },
): Promise<Sensitivity> {
  const run = futures.length;
  const baseline = futures.filter(isLasting).length / Math.max(run, 1);
  const prepared = factorsOf(accounts, schedule, plan).map((spec) => ({
    ends: spec.ends.map(({ label, trial }) => {
      const planned = plannedEnd(trial, futures, {
        ages: breaks.ages,
        lasting,
        plan,
        schedule,
      });
      return { label, lasted: planned.settled, open: planned.open, trial };
    }),
    spec,
  }));
  const size = Math.max(1, Math.floor(batchSize));
  const tasks: {
    readonly add: (hits: number) => void;
    readonly indices: readonly number[];
    readonly trial: Trial;
  }[] = [];
  for (const { ends } of prepared) {
    for (const entry of ends) {
      for (let at = 0; at < entry.open.length; at += size) {
        tasks.push({
          add: (hits) => {
            entry.lasted += hits;
          },
          indices: entry.open.slice(at, at + size),
          trial: entry.trial,
        });
      }
    }
  }
  const total = tasks.reduce((sum, { indices }) => sum + indices.length, 0);
  if (total > 0) {
    let done = 0;
    async function lane(): Promise<void> {
      for (let next = tasks.shift(); next !== undefined; next = tasks.shift()) {
        const verdicts = await triedBatch(next.trial, next.indices);
        next.add(verdicts.filter(Boolean).length);
        done += next.indices.length;
        onCounting?.(done / total);
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, lanes) }, lane));
  }
  const evaluated = prepared.map(({ ends, spec }) => ({
    ...spec,
    ends: ends.map(({ label, lasted }) => ({
      chance: lasted / Math.max(run, 1),
      label,
      lasted,
    })),
  }));
  const ranked = evaluated
    .filter(({ group }) => group === "ranked")
    .toSorted((first, second) => {
      const displayed =
        displayedSpanOf(second, baseline) - displayedSpanOf(first, baseline);
      return displayed === 0
        ? spanOf(second, baseline) - spanOf(first, baseline)
        : displayed;
    });
  const stress = evaluated.filter(({ group }) => group === "stress");
  return { baseline, factors: [...ranked, ...stress], run };
}

// The year by which the share given of a run has got somewhere, from the
// year each future got there in, or null for one that never did, and
// null where fewer than the share ever do.
export function yearBy(
  reached: readonly (null | number)[],
  share: number,
): null | number {
  const years = sorted(reached.flatMap((year) => year ?? []));
  return years[Math.ceil(share * reached.length) - 1] ?? null;
}

// A run of futures year by year over the plan's years, from the one it
// starts in to the one it ends in. A year a future holds no point for,
// as a run of none holds none, reads as worth nothing.
export function yearsIn(
  futures: readonly Future[],
  plan: Pick<Plan, "from" | "years">,
): readonly FutureYear[] {
  return Array.from({ length: plan.years + 1 }, (_, offset) => {
    const year = plan.from + offset;
    return {
      ...bandsOf(futures.map(({ measured }) => measured[offset]?.worth ?? 0)),
      outOfMoney: futures.filter(
        ({ ranOut }) => ranOut !== null && ranOut <= year,
      ).length,
      year,
    };
  });
}

// The log-spread for a bespoke account in a year, falling back to the
// account's own rate spread, the plan's glide spread for the year, and
// the plan's own spread.
function accountSpreadAt(spread: Spread, id: number, offset: number): number {
  const bespoke = spread.accountSpreads?.[id];
  return (
    bespoke?.byYear?.[offset] ??
    bespoke?.rate ??
    spread.byYear?.[offset] ??
    spread.rate
  );
}

// A value between one falling short and one lasting, or an end past the
// range, neither tried, that lasts where the value before it falls
// short: the stretch between the two halved until they meet, keeping
// whichever end the value tried at each halving turns out to be.
async function boundary(
  fails: number,
  holds: number,
  lasts: (value: number) => Promise<boolean>,
): Promise<number> {
  let short = fails;
  let lasting = holds;
  while (lasting - short > 1) {
    const value = Math.floor((short + lasting) / 2);
    if (await lasts(value)) {
      lasting = value;
    } else {
      short = value;
    }
  }
  return lasting;
}

// The value nine in ten of a run's futures last at, as breaksIn finds
// it between the ends given, each past the range, from the value given
// that the run's verdicts were read at: each future kept between the
// most it fell short at and the least it lasted at, and at each value
// asked about only those it falls between tried, a lane at a time. It
// hands back the value with the brackets the tries left each future in.
async function breakingAt(
  lasting: readonly boolean[],
  {
    above,
    below,
    pivot,
  }: { readonly above: number; readonly below: number; readonly pivot: number },
  {
    lanes,
    tried,
  }: {
    readonly lanes: number;
    readonly tried: (value: number, future: number) => Promise<boolean>;
  },
): Promise<{ readonly brackets: readonly Bracket[]; readonly value: number }> {
  const needed = Math.ceil(lastingShare * lasting.length);
  const known = lasting.map((hasLasted, future) => ({
    fails: hasLasted ? below : pivot,
    future,
    holds: hasLasted ? pivot : above,
  }));
  async function isEnough(value: number): Promise<boolean> {
    const lasted = await lastingOver(known, value, {
      isSettled: (counted, left) =>
        counted >= needed || counted + left < needed,
      lanes,
      tried,
    });
    return lasted >= needed;
  }
  const value = await (lasting.filter(Boolean).length >= needed
    ? boundary(below, pivot, isEnough)
    : boundary(pivot, above, isEnough));
  return { brackets: known, value };
}

// The run with its spending cut by the points given, every expense line
// paying no debt scaled by what the cut leaves of it.
function cutBy(run: Run, cut: number): Run {
  return {
    ...run,
    schedule: {
      ...run.schedule,
      expenses: run.schedule.expenses.map((line) =>
        line.pays === undefined
          ? { ...line, amount: line.amount * (1 - cut / 100) }
          : line,
      ),
    },
  };
}

// The displayed whole-point span covered by a factor's bar from
// baseline across its ends, using formatChance's floored points so
// tornado ranking agrees with the bars and figures on screen.
function displayedSpanOf(
  factor: { readonly ends: readonly { readonly chance: number }[] },
  baseline: number,
): number {
  const values = [
    chancePoints(baseline),
    ...factor.ends.map(({ chance }) => chancePoints(chance)),
  ];
  return Math.max(...values) - Math.min(...values);
}

// The run of the future at the place given in a run of the plan's
// futures: the plan carried along the path marketsOf draws for it, over
// the years given or else the plan's.
function drawnOver(
  accounts: readonly Account[],
  schedule: Schedule,
  {
    future,
    plan,
    seed,
    spread,
    years = plan.years,
  }: {
    readonly future: number;
    readonly plan: Plan;
    readonly seed: number;
    readonly spread: Spread;
    readonly years?: number;
  },
): Run {
  return {
    accounts,
    plan: {
      ...plan,
      path: marketsOf({ future, plan: { ...plan, years }, seed, spread }),
    },
    schedule,
  };
}

// The run with every earned income line's base, bonus and RSUs scaled
// by the points given, leaving sacrifice, match and floor rates to
// scale proportionally with base.
function earningsBy(run: Run, change: number): Run {
  const factor = Math.max(0, 1 + change / 100);
  return {
    ...run,
    schedule: {
      ...run.schedule,
      income: run.schedule.income.map((line) =>
        isEarned(line)
          ? {
              ...line,
              amount: line.amount * factor,
              bonus: line.bonus * factor,
              rsu: line.rsu * factor,
            }
          : line,
      ),
    },
  };
}

// The plan with its horizon shifted to the years given, padding any
// glide-path series covering the baseline horizon flat at its last
// entry when extending, and keeping conditional retirement's sentinel
// past the new end.
function extendedPlan(plan: Plan, years: number): Plan {
  const next: Plan = {
    ...plan,
    ...(plan.accountRates !== undefined && {
      accountRates: Object.fromEntries(
        Object.entries(plan.accountRates).map(([key, bespoke]) => [
          Number(key),
          {
            ...bespoke,
            ...(bespoke.byYear !== undefined && {
              byYear: padSeries(bespoke.byYear, plan.years, years),
            }),
          },
        ]),
      ),
    }),
    ...(plan.byYear !== undefined && {
      byYear: padSeries(plan.byYear, plan.years, years),
    }),
    years,
  };
  return retiresOn(plan) === undefined
    ? next
    : { ...next, retires: endAge(next) + 1 };
}

// The spread with any glide-path series covering the baseline horizon
// padded flat at its last entry when extending the horizon.
function extendedSpread(
  spread: Spread,
  baseYears: number,
  years: number,
): Spread {
  return {
    ...spread,
    ...(spread.accountSpreads !== undefined && {
      accountSpreads: Object.fromEntries(
        Object.entries(spread.accountSpreads).map(([key, bespoke]) => [
          Number(key),
          {
            ...bespoke,
            ...(bespoke.byYear !== undefined && {
              byYear: padSeries(bespoke.byYear, baseYears, years),
            }),
          },
        ]),
      ),
    }),
    ...(spread.byYear !== undefined && {
      byYear: padSeries(spread.byYear, baseYears, years),
    }),
  };
}

// Whether a line starting at conditional retirement can still run once
// that retirement is reached inside the simulated window.
function isActiveAtConditionalRetirement(
  line: Pick<LineValues, "endsAfter" | "endsAt" | "lastMonth" | "lastYear">,
  plan: Pick<Plan, "from" | "month">,
): boolean {
  if (line.endsAt === "retirement") {
    return line.endsAfter > 0;
  }
  return (
    line.lastYear === null ||
    isOnOrBefore(
      { month: plan.month, year: plan.from },
      { month: line.lastMonth ?? 11, year: line.lastYear },
    )
  );
}

// Whether an income line is earned, positive and overlaps the simulated
// window before its earner's retirement, including partner lines tied
// to start at the plan owner's conditional retirement.
function isActiveEarned(line: IncomeLine, plan: Plan): boolean {
  if (!isEarned(line) || totalOf(line) <= 0 || plan.years <= 0) {
    return false;
  }
  const earner = earnerOf(line, plan);
  const stops = Math.min(endYear(plan) - 1, retirementYearOf(earner, plan) - 1);
  if (stops < plan.from) {
    return false;
  }
  if (retiresOn(plan) !== undefined && line.startsAt === "retirement") {
    return (
      earner.id !== plan.owners[0]?.id &&
      earner.retirement !== "retirement" &&
      isActiveAtConditionalRetirement(line, plan)
    );
  }
  return overlapsWindow(line, plan, stops);
}

// Whether an expense line is non-debt, positive and can run within the
// simulated window, including lines starting at conditional retirement.
function isActiveExpense(line: ExpenseLine, plan: Plan): boolean {
  if (line.pays !== undefined || line.amount <= 0 || plan.years <= 0) {
    return false;
  }
  if (retiresOn(plan) !== undefined && line.startsAt === "retirement") {
    return isActiveAtConditionalRetirement(line, plan);
  }
  return overlapsWindow(line, plan, endYear(plan) - 1);
}

// Whether a future lasted, as the chance counts it: it never fell short,
// and its owner retired.
function isLasting({
  fell,
  retired,
}: Pick<Future, "fell" | "retired">): boolean {
  return fell === null && retired !== null;
}

// What decides whether a projection lasted, as futureOf reads it: the
// year it first fell short, by running out or by drawing a pension
// early, and the year its owner retired in, over what it was run over.
function lastingOf(
  points: readonly ProjectionPoint[],
  run: Run,
): Pick<Future, "fell" | "retired"> {
  return {
    fell: points.find(isShort)?.year ?? null,
    retired: retirementIn(points, run),
  };
}

// How many of a run's futures last at the value given, each kept
// between the most it fell short at and the least it lasted at: those
// it settles read off it, and those it leaves open tried at the value,
// a lane at a time, each narrowed to the value by what its try says,
// until the stop given, told how many have lasted so far and how many
// are left open, says enough is known, telling the onTried given, where
// there is one, after each try once it has narrowed its future.
async function lastingOver(
  known: readonly { fails: number; readonly future: number; holds: number }[],
  value: number,
  {
    isSettled,
    lanes,
    onTried,
    tried,
  }: {
    readonly isSettled: (lasted: number, left: number) => boolean;
    readonly lanes: number;
    readonly onTried?: () => void;
    readonly tried: (value: number, future: number) => Promise<boolean>;
  },
): Promise<number> {
  const open = known.filter(
    ({ fails, holds }) => fails < value && value < holds,
  );
  let lasted = known.filter(({ holds }) => holds <= value).length;
  let left = open.length;
  async function lane(): Promise<void> {
    for (let next = open.shift(); next !== undefined; next = open.shift()) {
      if (isSettled(lasted, left)) {
        return;
      }
      if (await tried(value, next.future)) {
        next.holds = value;
        lasted += 1;
      } else {
        next.fails = value;
      }
      left -= 1;
      onTried?.();
    }
  }
  await Promise.all(Array.from({ length: lanes }, lane));
  return lasted;
}

// Whether a run lasts, projected as a future of it is and read as the
// chance reads one.
function lastsOver(run: Run): boolean {
  return isLasting(
    lastingOf(project(run.accounts, run.schedule, run.plan), run),
  );
}

// The Plan end age factor, clamped between the retirement/current floor
// and oldestAge, or undefined when neither side moves.
function longevityFactor(plan: Plan): FactorSpec | undefined {
  const current = ageIn(plan.from, plan);
  const end = endAge(plan);
  const floor =
    retiresOn(plan) === undefined
      ? Math.max(current + 1, Math.min(end, plan.retires))
      : Math.max(current + 1, retiresBy(plan) ?? current + 1);
  const longer = Math.min(oldestAge, end + 5);
  const shorter = Math.max(floor, end - 5);
  const deltas = [
    ...(longer > end ? [longer - end] : []),
    ...(shorter < end ? [shorter - end] : []),
  ];
  const [first, second] = deltas;
  if (first === undefined) {
    return undefined;
  }
  return {
    ends: deltas.map((years) => ({
      label: yearsLabel(years),
      trial: { years },
    })),
    group: "ranked",
    id: "longevity",
    kind: "assumption",
    name: "Plan end age",
    swing: yearsSwing(first, second),
  };
}

// The market-rate fields of a plan transformed by mapRate, for passing
// to marketsOf without changing the plan's own debt rate.
function mapRates(plan: Plan, mapRate: (rate: number) => number): MarketPlan {
  return {
    ...(plan.accountRates !== undefined && {
      accountRates: Object.fromEntries(
        Object.entries(plan.accountRates).map(([key, bespoke]) => [
          Number(key),
          {
            ...(bespoke.byYear !== undefined && {
              byYear: bespoke.byYear.map(mapRate),
            }),
            rate: mapRate(bespoke.rate),
          },
        ]),
      ),
    }),
    ...(plan.byYear !== undefined && { byYear: plan.byYear.map(mapRate) }),
    inflation: plan.inflation,
    rate: mapRate(plan.rate),
    years: plan.years,
  };
}

// Whether a line's active dates overlap [plan.from/plan.month, windowEnd].
function overlapsWindow(
  line: Pick<LineValues, "firstYear" | "lastMonth" | "lastYear">,
  plan: Pick<Plan, "from" | "month">,
  windowEnd: number,
): boolean {
  if (line.firstYear > windowEnd) {
    return false;
  }
  if (line.lastYear === null) {
    return true;
  }
  return (
    line.lastYear >= line.firstYear &&
    isOnOrBefore(
      { month: plan.month, year: plan.from },
      { month: line.lastMonth ?? 11, year: line.lastYear },
    )
  );
}

// A glide-path series covering the baseline horizon padded flat at its
// final entry when extending, leaving shortened, short, empty or
// already long enough series untouched so baseline years keep their
// exact rates and spreads.
function padSeries(
  series: readonly number[],
  baseLength: number,
  nextLength: number,
): readonly number[] {
  if (nextLength <= baseLength || series.length < baseLength) {
    return series;
  }
  const tail = series.at(-1);
  if (tail === undefined || nextLength <= series.length) {
    return series;
  }
  return [
    ...series,
    ...Array.from({ length: nextLength - series.length }, () => tail),
  ];
}

// How many futures are settled and which remain open for one trial in
// sensitivityIn, using lastingOn, breaks.ages and exact fast-paths.
function plannedEnd(
  trial: Trial,
  futures: readonly Future[],
  {
    ages,
    lasting,
    plan,
    schedule,
  }: {
    readonly ages: readonly Bracket[] | undefined;
    readonly lasting: readonly {
      readonly cut: number;
      readonly lasted: number;
    }[];
    readonly plan: Plan;
    readonly schedule: Schedule;
  },
): PlannedEnd {
  if ("cut" in trial && futures.length > 0) {
    const found = lasting.find(({ cut }) => cut === trial.cut);
    if (found !== undefined) {
      return { open: [], settled: found.lasted, trial };
    }
  }
  if ("age" in trial && ages?.length === futures.length) {
    return {
      open: ages
        .filter(({ fails, holds }) => fails < trial.age && trial.age < holds)
        .map(({ future }) => future),
      settled: ages.filter(({ holds }) => holds <= trial.age).length,
      trial,
    };
  }
  if ("years" in trial) {
    return yearsEnd(trial, futures, plan);
  }
  if ("statePension" in trial) {
    const earliest = Math.min(
      ...schedule.income
        .filter(({ kind }) => kind === "state-pension")
        .map(({ firstYear }) => firstYear),
    );
    return {
      open: futures.flatMap(({ fell }, index) =>
        fell === null || fell >= earliest ? [index] : [],
      ),
      settled: 0,
      trial,
    };
  }
  return { open: futures.map((_, index) => index), settled: 0, trial };
}

// The Retirement age factor, clamped between current age and endAge, or
// undefined when retirement age is not searched or cannot move.
function retirementFactor(plan: Plan): FactorSpec | undefined {
  const end = endAge(plan);
  if (!isAgeSearched(plan) || plan.retires > end) {
    return undefined;
  }
  const earlier = Math.max(ageIn(plan.from, plan), plan.retires - 2);
  const later = Math.min(end, plan.retires + 2);
  const deltas = [
    ...(earlier < plan.retires ? [earlier - plan.retires] : []),
    ...(later > plan.retires ? [later - plan.retires] : []),
  ];
  const [first, second] = deltas;
  if (first === undefined) {
    return undefined;
  }
  return {
    ends: deltas.map((delta) => ({
      label: yearsLabel(delta),
      trial: { age: plan.retires + delta },
    })),
    group: "ranked",
    id: "retirement",
    kind: "choice",
    name: "Retirement age",
    swing: yearsSwing(first, second),
  };
}

function signedDelta(delta: number): string {
  return `${delta < 0 ? "−" : "+"}${String(Math.abs(delta))}`;
}

function sorted(values: readonly number[]): readonly number[] {
  return values.toSorted((first, second) => first - second);
}

// The total chance span covered by a factor's bar from baseline across
// its ends, which ranks the tornado from widest to narrowest.
function spanOf(
  factor: { readonly ends: readonly { readonly chance: number }[] },
  baseline: number,
): number {
  const values = [baseline, ...factor.ends.map(({ chance }) => chance)];
  return Math.max(...values) - Math.min(...values);
}

// The half-width of Wilson's range for a share of a count, at 19 in 20.
function wilsonOf(share: number, count: number): number {
  const z = 1.96;
  return (
    (z / (1 + z ** 2 / count)) *
    Math.sqrt((share * (1 - share)) / count + z ** 2 / (4 * count ** 2))
  );
}

// The run with all State Pension lines removed and owners' NI records
// omitted so carriedBy and retimed never regenerate them.
function withoutStatePension(run: Run): Run {
  return {
    ...run,
    plan: {
      ...run.plan,
      owners: run.plan.owners.map(({ born, id, name, retirement }) => ({
        born,
        id,
        name,
        retirement,
      })),
    },
    schedule: {
      ...run.schedule,
      income: run.schedule.income.filter(
        ({ kind }) => kind !== "state-pension",
      ),
    },
  };
}

// Twelve monthly returns sharing a year's drawn rate over the twelve
// normal draws given at the monthly log-spread given.
function yearMonths(
  draws: readonly number[],
  mean: number,
  { by, rate }: { readonly by: number; readonly rate: number },
): number[] {
  return draws.map((draw) =>
    Math.expm1(Math.log1p(rate) / 12 + by * (draw - mean)),
  );
}

// Exact fast-paths for Plan end age: shortening is read directly off
// futures; extending skips futures that already fell short.
function yearsEnd(
  trial: { readonly years: number },
  futures: readonly Future[],
  plan: Plan,
): PlannedEnd {
  if (trial.years < 0) {
    const shortEnd = plan.from + Math.max(0, plan.years + trial.years);
    const isConditional = retiresOn(plan) !== undefined;
    return {
      open: [],
      settled: futures.filter(
        ({ fell, retired }) =>
          (fell === null || fell >= shortEnd) &&
          (isConditional
            ? retired !== null && retired <= shortEnd
            : retired !== null),
      ).length,
      trial,
    };
  }
  return {
    open: futures.flatMap(({ fell }, index) => (fell === null ? [index] : [])),
    settled: 0,
    trial,
  };
}

function yearsLabel(delta: number): string {
  const abs = Math.abs(delta);
  return `${signedDelta(delta)} ${abs === 1 ? "yr" : "yrs"}`;
}

function yearsSwing(first: number, second?: number): string {
  if (second === undefined) {
    return yearsLabel(first);
  }
  const unit = Math.abs(first) === 1 && Math.abs(second) === 1 ? "yr" : "yrs";
  return `${signedDelta(first)} / ${signedDelta(second)} ${unit}`;
}
