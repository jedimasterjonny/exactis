import type { Account } from "@/data/accounts";
import type { ExpenseLine } from "@/data/expenses";
import type { Plan } from "@/data/plan";
import type { PortfolioCashInflow, PortfolioFeed } from "@/data/portfolio";
import type { Month } from "@/data/schedule";
import type { CashFlow, Schedule } from "@/engine/cash-flow";
import type { PortfolioFreshness } from "@/lib/sources";

import {
  isaAllowance,
  isPension,
  pensionAllowance,
  takesSpare,
} from "@/data/accounts";
import { roundPence } from "@/data/portfolio";
import { allowanceKey, cashFlow } from "@/engine/cash-flow";
import { listed } from "@/lib/list";
import { closingOn, daysBetween, monthsBetween } from "@/lib/months";
import {
  indexPortfolioFeedAccounts,
  resolvePortfolioFeedAccount,
} from "@/lib/portfolio-balances";
import { isPortfolioFreshFor } from "@/lib/sources";
import { april } from "@/lib/tax";

// One wrapper account's contribution summary for the current UK tax
// year: how much has landed so far, how much the plan expects to add
// through 5 April, whether the year-to-date figure came from Portfolio
// Performance or the plan, and any link or transfer caveats.
export interface AccountAllowance {
  readonly id: number;
  readonly name: string;
  readonly planned: number;
  readonly source: "plan" | "portfolio";
  readonly used: number;
  readonly warnings: readonly string[];
}

// Pre-extracted per-account Portfolio actuals for the current tax year,
// serializable across the Server -> Client Component boundary so
// AccountLedger can recompute projected remaining allocations live over
// optimistic account order without shipping raw PortfolioFeed data.
export interface PortfolioAllowanceInputs {
  readonly byAccountId: Readonly<Record<number, PortfolioAllowanceStatus>>;
  readonly freshness: null | PortfolioFreshness;
  readonly isStale: boolean;
}

// Complete current tax-year allowance summary for the household,
// grouped by owner and wrapper kind.
export interface TaxYearAllowances {
  readonly freshness: null | PortfolioFreshness;
  readonly hasPortfolio: boolean;
  readonly isStale: boolean;
  readonly taxYear: TaxYearWindow;
  readonly wrappers: readonly WrapperAllowance[];
}

// One owner's ISA or pension allowance standing for the current UK tax
// year: statutory or tapered annual limit, year-to-date used, planned
// remaining contributions to 5 April, headroom or excess now and at
// tax-year end, source mix, and per-account breakdown.
export interface WrapperAllowance {
  readonly accounts: readonly AccountAllowance[];
  readonly excessByEnd: number;
  readonly excessNow: number;
  readonly isTapered: boolean;
  readonly kind: WrapperKind;
  readonly limit: number;
  readonly ownerId: number;
  readonly ownerName: string;
  readonly planned: number;
  readonly remainingByEnd: number;
  readonly remainingNow: number;
  readonly source: AllowanceSource;
  readonly total: number;
  readonly used: number;
}

interface AccountYtd {
  readonly account: WrapperAccount;
  readonly beforeNow: number;
  readonly inNow: number;
  readonly source: "plan" | "portfolio";
  readonly used: number;
  readonly warnings: readonly string[];
}

type AllowanceSource = "mixed" | "plan" | "portfolio";

interface MonthTotals {
  readonly disc: number;
  readonly fed: number;
}

type PortfolioAllowanceStatus =
  | {
      readonly actualBeforeNowMonth: number;
      readonly actualInNowMonth: number;
      readonly kind: "ready";
      readonly warnings: readonly string[];
    }
  | { readonly kind: "fallback"; readonly warning: string };

type PortfolioFeedCash = PortfolioFeed["accounts"]["cash"][number];

interface TaxYearWindow {
  readonly daysLeft: number;
  readonly ends: string;
  readonly label: string;
  readonly starts: string;
  readonly year: number;
}

type WrapperAccount = Account & {
  readonly kind: WrapperKind;
  readonly owner: number;
};

type WrapperKind = "tax-deferred" | "tax-free";

// Below a penny, floating-point residue from monthly 1/12 divisions is
// treated as exact rather than triggering a £0 overshoot or taper flag.
const penny = 0.01;

const wrapperKinds: readonly WrapperKind[] = ["tax-free", "tax-deferred"];

// Server-side extractor that resolves each linked wrapper account
// against the household's owned PortfolioFeed using the shared link
// precedence, sums gross deposits and external inbound cash transfers
// in the current UK tax year (excluding transfers between linked
// accounts of the same owner and wrapper kind), and splits actuals into
// before-current-month and current-month totals for double-count-free
// projection.
export function portfolioAllowanceInputs(
  accounts: readonly Account[],
  owned: null | { readonly feed: PortfolioFeed; readonly savedOn: string },
  today: string,
): PortfolioAllowanceInputs {
  if (owned === null) {
    return { byAccountId: {}, freshness: null, isStale: false };
  }
  const { feed, savedOn } = owned;
  const freshness: PortfolioFreshness = {
    latestQuoteDate: feed.latestQuoteDate,
    latestTransactionDate: feed.latestTransactionDate,
    savedOn,
  };
  const isStale = !isPortfolioFreshFor(freshness, closingOn(today));
  const { ends, starts } = taxYearWindowOf(today);
  const through = today < ends ? today : ends;
  const nowMonthStart = `${today.slice(0, 7)}-01`;
  const index = indexPortfolioFeedAccounts(feed);
  const cashById = new Map(
    feed.accounts.cash.map((account) => [account.id, account]),
  );
  const duplicateKeys = duplicateLinkKeysOf(accounts);
  const linkedWrappers = accounts.filter(
    (account): account is WrapperAccount & { readonly portfolio: string } =>
      isWrapper(account) && account.portfolio !== undefined,
  );

  const byAccountId: Record<number, PortfolioAllowanceStatus> = {};
  const byOwnerKind = new Map<
    string,
    {
      readonly cashIds: Set<string>;
      readonly items: {
        readonly account: WrapperAccount;
        readonly cash: PortfolioFeedCash;
      }[];
    }
  >();

  for (const account of linkedWrappers) {
    const outcome = resolveWrapperCash(account.portfolio.trim(), {
      cashById,
      index,
      isDuplicateExactisLink: duplicateKeys.has(account.portfolio.trim()),
    });
    if (outcome.kind === "fallback") {
      byAccountId[account.id] = outcome;
      continue;
    }
    const key = allowanceKey(account.owner, account.kind);
    const group = byOwnerKind.get(key) ?? {
      cashIds: new Set<string>(),
      items: [],
    };
    group.cashIds.add(outcome.cash.id);
    group.items.push({ account, cash: outcome.cash });
    byOwnerKind.set(key, group);
  }

  for (const { cashIds, items } of byOwnerKind.values()) {
    for (const { account, cash } of items) {
      byAccountId[account.id] = sumCashInflows(cash.inflows, {
        cashById,
        excludedSources: cashIds,
        nowMonthStart,
        starts,
        through,
      });
    }
  }

  return { byAccountId, freshness, isStale };
}

// Pure current UK tax-year ISA and pension allowance computation across
// all household owners. Linked accounts use Portfolio actuals; unlinked
// or broken-link accounts estimate elapsed tax-year months via
// cashFlow (normalizing active/paid-off loans when elapsed months fall
// before plan.from). Remaining tax-year months step cashFlow forward
// with full-year carry (isSinceApril: true) and deduplicate any
// contributions already landed in the current calendar month.
export function taxYearAllowances(
  accounts: readonly Account[],
  schedule: Schedule,
  {
    inputs,
    plan,
    today,
  }: {
    readonly inputs: PortfolioAllowanceInputs;
    readonly plan: Plan;
    readonly today: string;
  },
): TaxYearAllowances {
  const taxYear = taxYearWindowOf(today);
  const wrappers = accounts.filter(isWrapper);
  if (wrappers.length === 0) {
    return {
      freshness: inputs.freshness,
      hasPortfolio: inputs.freshness !== null,
      isStale: inputs.isStale,
      taxYear,
      wrappers: [],
    };
  }

  const taxYearMonths = monthsOfTaxYear(taxYear.year);
  const nowMonth = monthOfDay(today);
  const planStart: Month = { month: plan.month, year: plan.from };
  const cutoff = monthsBetween(nowMonth, planStart) > 0 ? planStart : nowMonth;
  const elapsed = taxYearMonths.filter(
    (month) => monthsBetween(month, cutoff) > 0,
  );
  const remaining = taxYearMonths.filter(
    (month) => monthsBetween(month, cutoff) <= 0,
  );
  const representative = representativeMonthOf(nowMonth, taxYear.year);
  const elapsedAccounts = accountsForElapsed(accounts, schedule);
  const elapsedSchedule = scheduleForElapsed(accounts, schedule, taxYear.year);
  const initialReserve = liquidReserveOf(accounts);

  const elapsedState = runElapsedMonths(accounts, {
    elapsed,
    elapsedAccounts,
    elapsedSchedule,
    initialReserve,
    plan,
    planStart,
    representative,
    schedule,
  });

  const ytdAccounts: AccountYtd[] = wrappers.map((account) => {
    const entry = inputs.byAccountId[account.id];
    if (entry?.kind === "ready") {
      return {
        account,
        beforeNow: entry.actualBeforeNowMonth,
        inNow: entry.actualInNowMonth,
        source: "portfolio",
        used: roundPence(entry.actualBeforeNowMonth + entry.actualInNowMonth),
        warnings: entry.warnings,
      };
    }
    const estimated = roundPence(elapsedState.byAccount.get(account.id) ?? 0);
    return {
      account,
      beforeNow: estimated,
      inNow: 0,
      source: "plan",
      used: estimated,
      warnings: entry === undefined ? [] : [entry.warning],
    };
  });

  const isNowInRemaining = remaining.some(
    (month) => monthsBetween(month, nowMonth) === 0,
  );
  const remainingState = runRemainingMonths(accounts, {
    initialReserve,
    isNowInRemaining,
    nowMonth,
    plan,
    remaining,
    representative,
    sacrificed: elapsedState.sacrificed,
    schedule,
    ytdAccounts,
  });

  const representativeAllowances =
    remainingState.representativeAllowances ??
    elapsedState.representativeAllowances;
  const groupsByKey = groupWrappersByOwnerKind(plan, ytdAccounts);
  const results: WrapperAllowance[] = [];

  for (const [key, limit] of representativeAllowances) {
    const group = groupsByKey.get(key);
    if (group === undefined) {
      continue;
    }
    const accountRows: AccountAllowance[] = group.accounts.map((ytd) => ({
      id: ytd.account.id,
      name: ytd.account.name,
      planned: roundPence(
        remainingState.plannedByAccount.get(ytd.account.id) ?? 0,
      ),
      source: ytd.source,
      used: ytd.used,
      warnings: ytd.warnings,
    }));
    results.push(buildWrapperAllowance(group, accountRows, roundPence(limit)));
  }

  return {
    freshness: inputs.freshness,
    hasPortfolio: inputs.freshness !== null,
    isStale: inputs.isStale,
    taxYear,
    wrappers: results,
  };
}

// Exact UK tax-year window (6 April YYYY through 5 April YYYY+1) and
// days remaining to 5 April on the UK ISO calendar date given.
export function taxYearWindowOf(today: string): TaxYearWindow {
  const calendarYear = Number(today.slice(0, 4));
  const year = today.slice(5, 10) < "04-06" ? calendarYear - 1 : calendarYear;
  const starts = `${String(year)}-04-06`;
  const ends = `${String(year + 1)}-04-05`;
  return {
    daysLeft: Math.max(0, daysBetween(today, ends)),
    ends,
    label: `${String(year)}/${String(year + 1).slice(-2)}`,
    starts,
    year,
  };
}

// Omits cleared £0 debt accounts and plain fixed-sum PCP debts already
// at or below their balloon when running elapsed months prior to
// planStart, so cashFlow's standing.debts does not revive payments on a
// debt whose paidUntil(0, plan) lands on monthBefore(planStart).
function accountsForElapsed(
  accounts: readonly Account[],
  schedule: Schedule,
): readonly Account[] {
  const paidByExpenseLine = new Set(
    schedule.expenses.flatMap(({ pays }) => (pays === undefined ? [] : [pays])),
  );
  return accounts.filter((account) => {
    if (account.kind !== "debt") {
      return true;
    }
    if (account.balance === 0) {
      return false;
    }
    return (
      paidByExpenseLine.has(account.id) ||
      -account.balance > (account.balloon ?? 0)
    );
  });
}

function addFlowSacrificed(
  sacrificed: Map<number, number>,
  flow: CashFlow,
): void {
  for (const entry of flow.fed) {
    sacrificed.set(
      entry.line.owner,
      (sacrificed.get(entry.line.owner) ?? 0) + entry.sacrificed,
    );
  }
}

function addFlowUsed(used: Map<string, number>, flow: CashFlow): void {
  for (const [key, amount] of flow.landed) {
    used.set(key, (used.get(key) ?? 0) + amount);
  }
}

function addRegularMonthPlanned(
  ytdAccounts: readonly AccountYtd[],
  totals: ReadonlyMap<number, MonthTotals>,
  plannedByAccount: Map<number, number>,
): void {
  for (const { account } of ytdAccounts) {
    const entry = totals.get(account.id);
    if (entry !== undefined) {
      plannedByAccount.set(
        account.id,
        (plannedByAccount.get(account.id) ?? 0) + entry.fed + entry.disc,
      );
    }
  }
}

function buildWrapperAllowance(
  group: {
    readonly kind: WrapperKind;
    readonly ownerId: number;
    readonly ownerName: string;
  },
  accounts: readonly AccountAllowance[],
  limit: number,
): WrapperAllowance {
  const used = roundPence(accounts.reduce((sum, entry) => sum + entry.used, 0));
  const planned = roundPence(
    accounts.reduce((sum, entry) => sum + entry.planned, 0),
  );
  const total = roundPence(used + planned);
  const effectiveLimit = group.kind === "tax-free" ? isaAllowance : limit;
  const isTapered =
    group.kind === "tax-deferred" &&
    roundPence(pensionAllowance - effectiveLimit) > penny;
  const overNow = roundPence(used - effectiveLimit);
  const overByEnd = roundPence(total - effectiveLimit);
  const excessNow = overNow > penny ? overNow : 0;
  const excessByEnd = overByEnd > penny ? overByEnd : 0;
  const isAllPortfolio = accounts.every(
    (entry) => entry.source === "portfolio",
  );
  const isAllPlan = accounts.every((entry) => entry.source === "plan");
  let source: AllowanceSource = "mixed";
  if (isAllPortfolio) {
    source = "portfolio";
  } else if (isAllPlan) {
    source = "plan";
  }
  return {
    accounts,
    excessByEnd,
    excessNow,
    isTapered,
    kind: group.kind,
    limit: effectiveLimit,
    ownerId: group.ownerId,
    ownerName: group.ownerName,
    planned,
    remainingByEnd: Math.max(0, roundPence(effectiveLimit - total)),
    remainingNow: Math.max(0, roundPence(effectiveLimit - used)),
    source,
    total,
    used,
  };
}

function duplicateLinkKeysOf(
  accounts: readonly Account[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const account of accounts) {
    if (!takesSpare(account) || account.portfolio === undefined) {
      continue;
    }
    const key = account.portfolio.trim();
    if (seen.has(key)) {
      duplicates.add(key);
    } else {
      seen.add(key);
    }
  }
  return duplicates;
}

function flowTotalsByAccount(flow: CashFlow): ReadonlyMap<number, MonthTotals> {
  const totals = new Map<number, { disc: number; fed: number }>();
  const entryFor = (id: number): { disc: number; fed: number } => {
    const existing = totals.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const created = { disc: 0, fed: 0 };
    totals.set(id, created);
    return created;
  };
  for (const entry of flow.fed) {
    entryFor(entry.account.id).fed += entry.amount;
  }
  for (const entry of [...flow.fixed, ...flow.spare, ...flow.relief]) {
    entryFor(entry.account.id).disc += entry.amount;
  }
  return totals;
}

function groupWrappersByOwnerKind(
  plan: Plan,
  ytdAccounts: readonly AccountYtd[],
): ReadonlyMap<
  string,
  {
    readonly accounts: readonly AccountYtd[];
    readonly kind: WrapperKind;
    readonly ownerId: number;
    readonly ownerName: string;
  }
> {
  const groups = new Map<
    string,
    {
      readonly accounts: readonly AccountYtd[];
      readonly kind: WrapperKind;
      readonly ownerId: number;
      readonly ownerName: string;
    }
  >();
  for (const owner of plan.owners) {
    for (const kind of wrapperKinds) {
      const matching = ytdAccounts.filter(
        ({ account }) => account.owner === owner.id && account.kind === kind,
      );
      if (matching.length > 0) {
        groups.set(allowanceKey(owner.id, kind), {
          accounts: matching,
          kind,
          ownerId: owner.id,
          ownerName: owner.name,
        });
      }
    }
  }
  return groups;
}

function isKeptPaidPension(account: WrapperAccount): boolean {
  return isPension(account) && account.isDroppable !== true;
}

function isWrapper(account: Account): account is WrapperAccount {
  return (
    (account.kind === "tax-free" || account.kind === "tax-deferred") &&
    typeof account.owner === "number"
  );
}

function liquidReserveOf(accounts: readonly Account[]): number {
  return accounts
    .filter(
      (account) =>
        account.kind === "cash" ||
        account.kind === "taxable" ||
        account.kind === "tax-free",
    )
    .reduce((sum, account) => sum + Math.max(0, account.balance), 0);
}

function monthOfDay(day: string): Month {
  return { month: Number(day.slice(5, 7)) - 1, year: Number(day.slice(0, 4)) };
}

function monthsOfTaxYear(taxYear: number): readonly Month[] {
  return Array.from({ length: 12 }, (_, offset) => {
    const rawMonth = april + offset;
    return { month: rawMonth % 12, year: taxYear + Math.floor(rawMonth / 12) };
  });
}

function prioritizeWrappers(
  accounts: readonly AccountYtd[],
): readonly AccountYtd[] {
  return accounts.toSorted(
    (one, other) => priorityTierOf(one.account) - priorityTierOf(other.account),
  );
}

function priorityTierOf(account: WrapperAccount): 0 | 1 | 2 {
  if (account.contribution?.kind !== "fixed") {
    return 2;
  }
  return isKeptPaidPension(account) ? 0 : 1;
}

function recordRetiredSource(
  fromAccountId: string | undefined,
  cashById: ReadonlyMap<string, PortfolioFeedCash>,
  retiredSources: Set<string>,
): void {
  if (fromAccountId === undefined) {
    return;
  }
  const fromCash = cashById.get(fromAccountId);
  if (fromCash?.isRetired === true) {
    const label = fromCash.name.trim();
    retiredSources.add(label === "" ? "a retired account" : label);
  }
}

function representativeMonthOf(nowMonth: Month, taxYear: number): Month {
  const last: Month = { month: april - 1, year: taxYear + 1 };
  return monthsBetween(nowMonth, last) < 0 ? last : nowMonth;
}

function resolveWrapperCash(
  key: string,
  {
    cashById,
    index,
    isDuplicateExactisLink,
  }: {
    readonly cashById: ReadonlyMap<string, PortfolioFeedCash>;
    readonly index: ReturnType<typeof indexPortfolioFeedAccounts>;
    readonly isDuplicateExactisLink: boolean;
  },
):
  | { readonly cash: PortfolioFeedCash; readonly kind: "cash" }
  | { readonly kind: "fallback"; readonly warning: string } {
  if (isDuplicateExactisLink) {
    return { kind: "fallback", warning: "Also linked to another account" };
  }
  const resolved = resolvePortfolioFeedAccount(index, key);
  switch (resolved.kind) {
    case "cash":
      return { cash: resolved.account, kind: "cash" };
    case "missing":
      return { kind: "fallback", warning: "Not found in Portfolio" };
    case "multiple":
      return {
        kind: "fallback",
        warning: "Multiple Portfolio accounts share this name",
      };
    case "paired":
      return {
        kind: "fallback",
        warning: `Paired as reference cash for ${listed.format(resolved.referencedBy)}`,
      };
    case "retired":
      return { kind: "fallback", warning: "Retired in Portfolio" };
    case "securities": {
      const ref = resolved.account.referenceCash;
      if (ref === null) {
        return {
          kind: "fallback",
          warning: "No reference cash account in Portfolio",
        };
      }
      if (ref.isRetired) {
        return {
          kind: "fallback",
          warning: "Reference cash account is retired in Portfolio",
        };
      }
      if (ref.isShared) {
        return {
          kind: "fallback",
          warning: "Shared reference cash account in Portfolio",
        };
      }
      const cash = cashById.get(ref.id);
      return cash === undefined
        ? {
            kind: "fallback",
            warning: "Reference cash account not found in Portfolio",
          }
        : { cash, kind: "cash" };
    }
  }
}

function runElapsedMonths(
  accounts: readonly Account[],
  {
    elapsed,
    elapsedAccounts,
    elapsedSchedule,
    initialReserve,
    plan,
    planStart,
    representative,
    schedule,
  }: {
    readonly elapsed: readonly Month[];
    readonly elapsedAccounts: readonly Account[];
    readonly elapsedSchedule: Schedule;
    readonly initialReserve: number;
    readonly plan: Plan;
    readonly planStart: Month;
    readonly representative: Month;
    readonly schedule: Schedule;
  },
): {
  readonly byAccount: ReadonlyMap<number, number>;
  readonly representativeAllowances: ReadonlyMap<string, number>;
  readonly sacrificed: Map<number, number>;
} {
  const byAccount = new Map<number, number>();
  const used = new Map<string, number>();
  const sacrificed = new Map<number, number>();
  let representativeAllowances: ReadonlyMap<string, number> = new Map();

  for (const at of elapsed) {
    const isPrePlan = monthsBetween(at, planStart) > 0;
    const activeAccounts = isPrePlan ? elapsedAccounts : accounts;
    const activeSchedule = isPrePlan ? elapsedSchedule : schedule;
    const flow = cashFlow(activeAccounts, activeSchedule, {
      at,
      isSinceApril: true,
      plan,
      reserve: initialReserve,
      sacrificed,
      used,
    });
    if (monthsBetween(at, representative) === 0) {
      representativeAllowances = flow.allowances;
    }
    for (const [id, totals] of flowTotalsByAccount(flow)) {
      byAccount.set(id, (byAccount.get(id) ?? 0) + totals.fed + totals.disc);
    }
    addFlowUsed(used, flow);
    addFlowSacrificed(sacrificed, flow);
  }

  return { byAccount, representativeAllowances, sacrificed };
}

function runRemainingMonths(
  accounts: readonly Account[],
  {
    initialReserve,
    isNowInRemaining,
    nowMonth,
    plan,
    remaining,
    representative,
    sacrificed,
    schedule,
    ytdAccounts,
  }: {
    readonly initialReserve: number;
    readonly isNowInRemaining: boolean;
    readonly nowMonth: Month;
    readonly plan: Plan;
    readonly remaining: readonly Month[];
    readonly representative: Month;
    readonly sacrificed: ReadonlyMap<number, number>;
    readonly schedule: Schedule;
    readonly ytdAccounts: readonly AccountYtd[];
  },
): {
  readonly plannedByAccount: ReadonlyMap<number, number>;
  readonly representativeAllowances: null | ReadonlyMap<string, number>;
} {
  const plannedByAccount = new Map<number, number>();
  const used = new Map<string, number>();
  const carriedSacrificed = new Map(sacrificed);
  let reserve = initialReserve;
  let representativeAllowances: null | ReadonlyMap<string, number> = null;

  const ytdByKey = new Map<string, AccountYtd[]>();
  for (const ytd of ytdAccounts) {
    const key = allowanceKey(ytd.account.owner, ytd.account.kind);
    const seed = isNowInRemaining ? ytd.beforeNow : ytd.used;
    used.set(key, (used.get(key) ?? 0) + seed);
    const list = ytdByKey.get(key) ?? [];
    list.push(ytd);
    ytdByKey.set(key, list);
  }

  for (const at of remaining) {
    const flow = cashFlow(accounts, schedule, {
      at,
      isSinceApril: true,
      plan,
      reserve,
      sacrificed: carriedSacrificed,
      used,
    });
    if (monthsBetween(at, representative) === 0) {
      representativeAllowances = flow.allowances;
    }
    const totals = flowTotalsByAccount(flow);
    if (monthsBetween(at, nowMonth) === 0) {
      stepNowMonth({ flow, plannedByAccount, totals, used, ytdByKey });
    } else {
      addRegularMonthPlanned(ytdAccounts, totals, plannedByAccount);
      addFlowUsed(used, flow);
    }
    addFlowSacrificed(carriedSacrificed, flow);
    reserve = Math.max(0, reserve - Math.max(0, -flow.left));
  }

  return { plannedByAccount, representativeAllowances };
}

// Normalizes loan expense lines when running elapsed months prior to
// plan.from: active loans (balance < 0) start in or before the tax year
// so mortgage/car payments are not dropped, while paid-off £0 loans are
// omitted so they are not revived.
function scheduleForElapsed(
  accounts: readonly Account[],
  schedule: Schedule,
  taxYear: number,
): Schedule {
  const loanById = new Map(
    accounts
      .filter((account) => account.kind === "debt")
      .map((account) => [account.id, account]),
  );
  const expenses: ExpenseLine[] = [];
  for (const line of schedule.expenses) {
    if (line.pays === undefined) {
      expenses.push(line);
      continue;
    }
    const loan = loanById.get(line.pays);
    if (loan?.balance === 0) {
      continue;
    }
    expenses.push({ ...line, firstYear: Math.min(line.firstYear, taxYear) });
  }
  return { expenses, income: schedule.income };
}

// Deduplicates contributions already landed in the current calendar
// month without double-subtracting them from cashFlow's opening room:
// inNow offsets planned fed first, then discretionary (fixed/spare/
// relief), and remaining discretionary additions are capped against
// true remaining headroom in account priority order before advancing
// carried used to totalYtd + totalIncremental.
function stepNowMonth({
  flow,
  plannedByAccount,
  totals,
  used,
  ytdByKey,
}: {
  readonly flow: CashFlow;
  readonly plannedByAccount: Map<number, number>;
  readonly totals: ReadonlyMap<number, MonthTotals>;
  readonly used: Map<string, number>;
  readonly ytdByKey: ReadonlyMap<string, readonly AccountYtd[]>;
}): void {
  for (const [key, limit] of flow.allowances) {
    const group = ytdByKey.get(key);
    if (group === undefined) {
      continue;
    }
    const prioritized = prioritizeWrappers(group);
    const staged = prioritized.map((ytd) => {
      const month = totals.get(ytd.account.id) ?? { disc: 0, fed: 0 };
      const coveredFed = Math.min(month.fed, ytd.inNow);
      const incFed = month.fed - coveredFed;
      const leftoverInNow = ytd.inNow - coveredFed;
      const rawIncDisc = Math.max(0, month.disc - leftoverInNow);
      return { account: ytd.account, incFed, rawIncDisc, ytdUsed: ytd.used };
    });
    const totalYtd = staged.reduce((sum, item) => sum + item.ytdUsed, 0);
    const totalIncFed = staged.reduce((sum, item) => sum + item.incFed, 0);
    let discHeadroom = Math.max(0, limit - totalYtd - totalIncFed);
    let groupIncTotal = 0;

    for (const item of staged) {
      const incDisc = Math.min(item.rawIncDisc, discHeadroom);
      discHeadroom -= incDisc;
      const incTotal = item.incFed + incDisc;
      plannedByAccount.set(
        item.account.id,
        (plannedByAccount.get(item.account.id) ?? 0) + incTotal,
      );
      groupIncTotal += incTotal;
    }
    used.set(key, totalYtd + groupIncTotal);
  }
}

function sumCashInflows(
  inflows: readonly PortfolioCashInflow[],
  {
    cashById,
    excludedSources,
    nowMonthStart,
    starts,
    through,
  }: {
    readonly cashById: ReadonlyMap<string, PortfolioFeedCash>;
    readonly excludedSources: ReadonlySet<string>;
    readonly nowMonthStart: string;
    readonly starts: string;
    readonly through: string;
  },
): PortfolioAllowanceStatus {
  let actualBeforeNowMonth = 0;
  let actualInNowMonth = 0;
  const retiredSources = new Set<string>();

  for (const inflow of inflows) {
    if (inflow.on < starts || inflow.on > through) {
      continue;
    }
    if (
      inflow.fromAccountId !== undefined &&
      excludedSources.has(inflow.fromAccountId)
    ) {
      continue;
    }
    if (inflow.amountGbp === null) {
      return {
        kind: "fallback",
        warning: `No GBP rate for ${inflow.currency}`,
      };
    }
    recordRetiredSource(inflow.fromAccountId, cashById, retiredSources);
    if (inflow.on < nowMonthStart) {
      actualBeforeNowMonth = roundPence(
        actualBeforeNowMonth + inflow.amountGbp,
      );
    } else {
      actualInNowMonth = roundPence(actualInNowMonth + inflow.amountGbp);
    }
  }

  return {
    actualBeforeNowMonth,
    actualInNowMonth,
    kind: "ready",
    warnings:
      retiredSources.size > 0
        ? [
            `Includes cash transfer from retired account ${listed.format([...retiredSources])}`,
          ]
        : [],
  };
}
