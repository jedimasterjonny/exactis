import type {
  PortfolioPerformance,
  PortfolioPerformanceBasis,
  TransactionType,
} from "@/data/portfolio";
import type { Month } from "@/data/schedule";
import type { EcbFxTable } from "@/lib/portfolio-fx";

import { roundPence } from "@/data/portfolio";
import { monthAfter, monthsBack, monthsBetween } from "@/lib/months";
import {
  createInterpolatingLookup,
  createStepLookup,
} from "@/lib/portfolio-fx";

// Pre-decoded client-wide inputs extracted from a .portfolio file by
// src/lib/portfolio-file.ts for monthly performance basis construction.
export interface RawPerformanceInput {
  readonly cashAccounts: ReadonlyMap<string, string>;
  readonly securities: ReadonlyMap<string, RawPerformanceSecurity>;
  readonly transactions: readonly RawPerformanceTransaction[];
}

// Pre-decoded security quote series paired with its display name and
// quote currency for monthly valuation snapshots.
export interface RawPerformanceSecurity {
  readonly currency: string;
  readonly name: string;
  readonly prices: readonly (readonly [
    epochDay: number,
    closeScaled: number,
  ])[];
}

interface CurrencyEvaluator {
  readonly forPoints: (targetDay: number) => number;
  readonly forTransferals: (targetDay: number) => number;
}

interface DatedPerformanceTransaction extends RawPerformanceTransaction {
  readonly epochDay: number;
}

interface MonthSlot {
  readonly date: string;
  readonly epochDay: number;
  readonly isPartialMonth: boolean;
  readonly month: Month;
}

interface RawFxUnit {
  readonly currency: string;
  readonly isGross: boolean;
  readonly rate: number;
}

interface RawPerformanceTransaction {
  readonly accountId: string | undefined;
  readonly amountMinor: number;
  readonly currency: string;
  readonly epochDay: null | number;
  readonly fxUnits: readonly RawFxUnit[];
  readonly index: number;
  readonly otherAccountId: string | undefined;
  readonly securityId: string | undefined;
  readonly sharesScaled: number;
  readonly timestamp: number;
  readonly transferCreditMinor: number;
  readonly type: TransactionType;
}

interface RunningLedger {
  readonly cashByAccount: Map<string, number>;
  readonly foreignTransferals: Map<string, number>;
  gbpTransferalsMinor: number;
  gbxTransferalsMinor: number;
  readonly sharesBySecurity: Map<string, number>;
}

const scaled = 1e8;
const hundredths = 100;
const maxPlottedSpanMonths = 1200;

const shareSigns: ReadonlyMap<TransactionType, -1 | 1> = new Map([
  ["inbound-delivery", 1],
  ["outbound-delivery", -1],
  ["purchase", 1],
  ["sale", -1],
]);

const cashSigns: ReadonlyMap<TransactionType, -1 | 1> = new Map([
  ["cash-transfer", -1],
  ["deposit", 1],
  ["dividend", 1],
  ["fee", -1],
  ["fee-refund", 1],
  ["interest", 1],
  ["interest-charge", -1],
  ["purchase", -1],
  ["removal", -1],
  ["sale", 1],
  ["tax", -1],
  ["tax-refund", 1],
]);

const transferalSigns: ReadonlyMap<TransactionType, -1 | 1> = new Map([
  ["deposit", 1],
  ["inbound-delivery", 1],
  ["outbound-delivery", -1],
  ["removal", -1],
]);

const emptyBasis: PortfolioPerformanceBasis = {
  foreignCurrencies: [],
  foreignTransferals: [],
  isTruncatedHistory: false,
  points: [],
  txFxByCurrency: {},
  unpricedSecurities: [],
};

const emptyPerformance: PortfolioPerformance = {
  fxStatus: { kind: "none" },
  isTruncatedHistory: false,
  points: [],
  summary: null,
  unpricedSecurities: [],
};

// Builds the compact server-only monthly performance basis across every
// declared securities and cash account (including retired accounts) in
// a single ascending pass over sorted transactions and sorted security
// quotes, keeping GBP/GBX and native foreign exposures separate so ECB
// FX rates can be layered on later without re-parsing the .portfolio file.
export function buildPerformanceBasis(
  input: RawPerformanceInput,
): PortfolioPerformanceBasis {
  const cashAccounts = new Map(
    [...input.cashAccounts].map(([id, currency]) => [
      id,
      normalizeCurrency(currency),
    ]),
  );
  const securities = new Map(
    [...input.securities].map(([id, security]) => [
      id,
      { ...security, currency: normalizeCurrency(security.currency) },
    ]),
  );

  const undated: RawPerformanceTransaction[] = [];
  const dated: DatedPerformanceTransaction[] = [];
  for (const tx of input.transactions) {
    const normalized: RawPerformanceTransaction = {
      ...tx,
      currency: normalizeCurrency(tx.currency),
      fxUnits: tx.fxUnits.map((unit) => ({
        ...unit,
        currency: normalizeCurrency(unit.currency),
      })),
    };
    if (normalized.epochDay === null) {
      undated.push(normalized);
    } else {
      dated.push({ ...normalized, epochDay: normalized.epochDay });
    }
  }
  dated.sort(compareDatedTransactions);

  const [firstTx, ...restTx] = dated;
  if (firstTx === undefined) {
    return emptyBasis;
  }
  const lastTx = restTx.at(-1) ?? firstTx;

  const asOfEpochDay = resolveAsOfEpochDay(
    securities,
    input.transactions,
    lastTx.epochDay,
  );
  const { isTruncatedHistory, slots } = buildMonthSlots(
    firstTx.epochDay,
    asOfEpochDay,
  );

  const ledger: RunningLedger = {
    cashByAccount: new Map(),
    foreignTransferals: new Map(),
    gbpTransferalsMinor: 0,
    gbxTransferalsMinor: 0,
    sharesBySecurity: new Map(),
  };

  for (const tx of undated) {
    applyTransaction(ledger, tx, {
      cashAccounts,
      effectiveDay: firstTx.epochDay,
      securities,
    });
  }

  const priceCursors = new Map<string, number>();
  const unpricedSet = new Set<string>();
  const points: PortfolioPerformanceBasis["points"][number][] = [];
  let txCursor = 0;

  for (const slot of slots) {
    for (
      let tx = dated[txCursor];
      tx !== undefined && tx.epochDay <= slot.epochDay;
      txCursor += 1, tx = dated[txCursor]
    ) {
      applyTransaction(ledger, tx, {
        cashAccounts,
        effectiveDay: tx.epochDay,
        securities,
      });
    }
    points.push(
      snapshotSlot(slot, ledger, {
        cashAccounts,
        priceCursors,
        securities,
        unpricedSet,
      }),
    );
  }

  const foreignTransferals = sortedForeignTransferalsOf(
    ledger.foreignTransferals,
  );
  const foreignCurrencySet = new Set<string>();
  for (const ft of foreignTransferals) {
    foreignCurrencySet.add(ft.currency);
  }
  for (const point of points) {
    for (const currency of Object.keys(point.foreignValueByCurrency)) {
      foreignCurrencySet.add(currency);
    }
  }
  const foreignCurrencies = [...foreignCurrencySet].toSorted(
    compareDistinctStrings,
  );
  return {
    foreignCurrencies,
    foreignTransferals,
    isTruncatedHistory,
    points,
    txFxByCurrency: harvestTxFx(dated, foreignCurrencySet),
    unpricedSecurities: [...unpricedSet].toSorted((one, other) =>
      one.localeCompare(other),
    ),
  };
}

// Evaluates a cached PortfolioPerformanceBasis against optional ECB FX
// rates (falling back to linearly interpolated transaction FX per
// currency), summing floats and rounding once to the penny per date.
export function evaluatePortfolioPerformance(
  basis: PortfolioPerformanceBasis,
  ecbFx: EcbFxTable | null,
): PortfolioPerformance {
  const {
    earliestLatestEcbDay,
    earliestLatestTxFxDay,
    evaluators,
    fallbackCurrencies,
    missingCurrencies,
  } = buildCurrencyEvaluators(basis, ecbFx);

  let foreignTxCursor = 0;
  let cumulativeForeignTransferals = 0;
  const points: PortfolioPerformance["points"][number][] = [];

  for (const point of basis.points) {
    for (
      let ft = basis.foreignTransferals[foreignTxCursor];
      ft !== undefined && ft.epochDay <= point.epochDay;
      foreignTxCursor += 1, ft = basis.foreignTransferals[foreignTxCursor]
    ) {
      const evaluator = evaluators.get(ft.currency);
      if (evaluator !== undefined) {
        cumulativeForeignTransferals +=
          (ft.signedMinor / hundredths) * evaluator.forTransferals(ft.epochDay);
      }
    }

    let valueFloat = point.gbpValue;
    for (const [currency, nativeValue] of Object.entries(
      point.foreignValueByCurrency,
    )) {
      const evaluator = evaluators.get(currency);
      if (evaluator !== undefined) {
        valueFloat += nativeValue * evaluator.forPoints(point.epochDay);
      }
    }

    const value = roundPence(valueFloat);
    const invested = roundPence(
      point.gbpTransferals + cumulativeForeignTransferals,
    );
    const gain = roundPence(value - invested);
    points.push({
      date: point.date,
      gain,
      invested,
      isPartialMonth: point.isPartialMonth,
      month: point.month,
      value,
    });
  }

  const last = points.at(-1);
  if (last === undefined) {
    return emptyPerformance;
  }

  return {
    fxStatus: buildFxStatus({
      basis,
      earliestLatestEcbDay,
      earliestLatestTxFxDay,
      ecbFx,
      fallbackCurrencies,
      missingCurrencies,
    }),
    isTruncatedHistory: basis.isTruncatedHistory,
    points,
    summary: {
      asOf: last.date,
      currentValue: last.value,
      returnRate: last.invested > 0 ? last.gain / last.invested : null,
      totalGrowth: last.gain,
      totalInvested: last.invested,
    },
    unpricedSecurities: basis.unpricedSecurities,
  };
}

function addCurrencyValue(
  totals: {
    readonly foreignValueByCurrency: Record<string, number>;
    gbpValue: number;
  },
  currency: string,
  nativeAmount: number,
): void {
  if (currency === "GBP") {
    totals.gbpValue += nativeAmount;
  } else if (currency === "GBX") {
    totals.gbpValue += nativeAmount * 0.01;
  } else {
    totals.foreignValueByCurrency[currency] =
      (totals.foreignValueByCurrency[currency] ?? 0) + nativeAmount;
  }
}

function applyTransaction(
  ledger: RunningLedger,
  tx: RawPerformanceTransaction,
  {
    cashAccounts,
    effectiveDay,
    securities,
  }: {
    readonly cashAccounts: ReadonlyMap<string, string>;
    readonly effectiveDay: number;
    readonly securities: ReadonlyMap<string, RawPerformanceSecurity>;
  },
): void {
  const shareSign = shareSigns.get(tx.type);
  if (
    shareSign !== undefined &&
    tx.securityId !== undefined &&
    securities.has(tx.securityId)
  ) {
    ledger.sharesBySecurity.set(
      tx.securityId,
      (ledger.sharesBySecurity.get(tx.securityId) ?? 0) +
        shareSign * tx.sharesScaled,
    );
  }

  const cashSign = cashSigns.get(tx.type);
  if (
    cashSign !== undefined &&
    tx.accountId !== undefined &&
    cashAccounts.has(tx.accountId)
  ) {
    ledger.cashByAccount.set(
      tx.accountId,
      (ledger.cashByAccount.get(tx.accountId) ?? 0) + cashSign * tx.amountMinor,
    );
  }

  if (
    tx.type === "cash-transfer" &&
    tx.otherAccountId !== undefined &&
    cashAccounts.has(tx.otherAccountId)
  ) {
    ledger.cashByAccount.set(
      tx.otherAccountId,
      (ledger.cashByAccount.get(tx.otherAccountId) ?? 0) +
        tx.transferCreditMinor,
    );
  }

  applyTransferal(ledger, tx, { cashAccounts, effectiveDay, securities });
}

function applyTransferal(
  ledger: RunningLedger,
  tx: RawPerformanceTransaction,
  {
    cashAccounts,
    effectiveDay,
    securities,
  }: {
    readonly cashAccounts: ReadonlyMap<string, string>;
    readonly effectiveDay: number;
    readonly securities: ReadonlyMap<string, RawPerformanceSecurity>;
  },
): void {
  const transferalSign = transferalSigns.get(tx.type);
  if (transferalSign === undefined || tx.amountMinor === 0) {
    return;
  }
  const hasTarget =
    tx.type === "deposit" || tx.type === "removal"
      ? tx.accountId !== undefined && cashAccounts.has(tx.accountId)
      : tx.securityId !== undefined && securities.has(tx.securityId);
  if (!hasTarget) {
    return;
  }
  const signedMinor = transferalSign * tx.amountMinor;
  if (tx.currency === "GBP") {
    ledger.gbpTransferalsMinor += signedMinor;
  } else if (tx.currency === "GBX") {
    ledger.gbxTransferalsMinor += signedMinor;
  } else {
    const key = `${tx.currency}\0${String(effectiveDay)}`;
    ledger.foreignTransferals.set(
      key,
      (ledger.foreignTransferals.get(key) ?? 0) + signedMinor,
    );
  }
}

function buildCurrencyEvaluators(
  basis: PortfolioPerformanceBasis,
  ecbFx: EcbFxTable | null,
): {
  readonly earliestLatestEcbDay: null | number;
  readonly earliestLatestTxFxDay: null | number;
  readonly evaluators: ReadonlyMap<string, CurrencyEvaluator>;
  readonly fallbackCurrencies: readonly string[];
  readonly missingCurrencies: readonly string[];
} {
  const evaluators = new Map<string, CurrencyEvaluator>();
  const fallbackCurrencies: string[] = [];
  const missingCurrencies: string[] = [];
  let earliestLatestEcbDay: null | number = null;
  let earliestLatestTxFxDay: null | number = null;

  for (const currency of basis.foreignCurrencies) {
    const ecbSeries = ecbFx?.byCurrency[currency];
    if (ecbSeries !== undefined) {
      const [first, ...rest] = ecbSeries;
      const [latestDay] = rest.at(-1) ?? first;
      if (earliestLatestEcbDay === null || latestDay < earliestLatestEcbDay) {
        earliestLatestEcbDay = latestDay;
      }
      // Two independent monotonic cursors per currency: month-end points
      // and foreign transferal dates interleave rather than sharing one
      // ascending query stream.
      evaluators.set(currency, {
        forPoints: createStepLookup(ecbSeries),
        forTransferals: createStepLookup(ecbSeries),
      });
      continue;
    }
    const txSeries = basis.txFxByCurrency[currency];
    if (txSeries !== undefined) {
      fallbackCurrencies.push(currency);
      const [first, ...rest] = txSeries;
      const [latestDay] = rest.at(-1) ?? first;
      if (earliestLatestTxFxDay === null || latestDay < earliestLatestTxFxDay) {
        earliestLatestTxFxDay = latestDay;
      }
      evaluators.set(currency, {
        forPoints: createInterpolatingLookup(txSeries),
        forTransferals: createInterpolatingLookup(txSeries),
      });
      continue;
    }
    missingCurrencies.push(currency);
  }

  return {
    earliestLatestEcbDay,
    earliestLatestTxFxDay,
    evaluators,
    fallbackCurrencies,
    missingCurrencies,
  };
}

function buildFxStatus({
  basis,
  earliestLatestEcbDay,
  earliestLatestTxFxDay,
  ecbFx,
  fallbackCurrencies,
  missingCurrencies,
}: {
  readonly basis: PortfolioPerformanceBasis;
  readonly earliestLatestEcbDay: null | number;
  readonly earliestLatestTxFxDay: null | number;
  readonly ecbFx: EcbFxTable | null;
  readonly fallbackCurrencies: readonly string[];
  readonly missingCurrencies: readonly string[];
}): PortfolioPerformance["fxStatus"] {
  if (basis.foreignCurrencies.length === 0) {
    return { kind: "none" };
  }
  const ecbAsOf =
    earliestLatestEcbDay === null ? null : epochDayToIso(earliestLatestEcbDay);
  if (
    ecbAsOf !== null &&
    fallbackCurrencies.length === 0 &&
    missingCurrencies.length === 0
  ) {
    return { ecbAsOf, kind: "ecb" };
  }
  return {
    ecbAsOf,
    fallbackCurrencies,
    isEcbUnavailable: ecbFx === null,
    kind: "fallback",
    latestTxFxDate:
      earliestLatestTxFxDay === null
        ? null
        : epochDayToIso(earliestLatestTxFxDay),
    missingCurrencies,
  };
}

function buildMonthSlots(
  firstEpochDay: number,
  asOfEpochDay: number,
): {
  readonly isTruncatedHistory: boolean;
  readonly slots: readonly MonthSlot[];
} {
  const startMonth = monthOfEpochDay(firstEpochDay);
  const endMonth = monthOfEpochDay(asOfEpochDay);
  const span = monthsBetween(startMonth, endMonth);
  const isTruncatedHistory = span > maxPlottedSpanMonths;
  const windowStart = isTruncatedHistory
    ? monthsBack(endMonth, maxPlottedSpanMonths)
    : startMonth;
  const count = monthsBetween(windowStart, endMonth) + 1;
  const slots: MonthSlot[] = [];
  let cursor = windowStart;
  for (let index = 0; index < count; index += 1) {
    const isLast = index === count - 1;
    const monthEndDay = lastEpochDayOfMonth(cursor);
    const epochDay = isLast ? asOfEpochDay : monthEndDay;
    slots.push({
      date: epochDayToIso(epochDay),
      epochDay,
      isPartialMonth: isLast && asOfEpochDay !== monthEndDay,
      month: cursor,
    });
    cursor = monthAfter(cursor);
  }
  return { isTruncatedHistory, slots };
}

function compareDatedTransactions(
  one: DatedPerformanceTransaction,
  other: DatedPerformanceTransaction,
): number {
  if (one.epochDay !== other.epochDay) {
    return one.epochDay - other.epochDay;
  }
  if (one.timestamp !== other.timestamp) {
    return one.timestamp - other.timestamp;
  }
  return one.index - other.index;
}

// Locale-independent code-point comparator for deduplicated string sets
// (e.g. ISO currency codes used to build cache keys).
function compareDistinctStrings(one: string, other: string): number {
  return one < other ? -1 : 1;
}

function epochDayToIso(epochDay: number): string {
  return new Date(epochDay * 86_400_000).toISOString().slice(0, 10);
}

// Harvests strictly ascending per-calendar-day GBP FX observations for
// each needed foreign currency from dated transactions, with GROSS_VALUE
// units overriding FEE/TAX units on the same calendar day.
function harvestTxFx(
  dated: readonly DatedPerformanceTransaction[],
  neededCurrencies: ReadonlySet<string>,
): PortfolioPerformanceBasis["txFxByCurrency"] {
  if (neededCurrencies.size === 0) {
    return {};
  }
  const byCurrency = new Map<
    string,
    Map<number, { readonly isGross: boolean; readonly rate: number }>
  >([...neededCurrencies].map((currency) => [currency, new Map()]));
  for (const tx of dated) {
    for (const unit of tx.fxUnits) {
      const perDay = byCurrency.get(unit.currency);
      if (perDay === undefined) {
        continue;
      }
      const existing = perDay.get(tx.epochDay);
      if (existing === undefined || unit.isGross || !existing.isGross) {
        perDay.set(tx.epochDay, { isGross: unit.isGross, rate: unit.rate });
      }
    }
  }
  const result: Record<
    string,
    PortfolioPerformanceBasis["txFxByCurrency"][string]
  > = {};
  for (const [currency, perDay] of byCurrency) {
    const entries = [...perDay].map(
      ([epochDay, { rate }]) => [epochDay, rate] as const,
    );
    const [first, ...rest] = entries;
    if (first !== undefined) {
      result[currency] = [first, ...rest];
    }
  }
  return result;
}

function lastEpochDayOfMonth({ month, year }: Month): number {
  return Math.floor(Date.UTC(year, month + 1, 0) / 86_400_000);
}

function monthOfEpochDay(epochDay: number): Month {
  const date = new Date(epochDay * 86_400_000);
  return { month: date.getUTCMonth(), year: date.getUTCFullYear() };
}

function normalizeCurrency(code: string): string {
  return code.trim().toUpperCase();
}

function resolveAsOfEpochDay(
  securities: ReadonlyMap<string, RawPerformanceSecurity>,
  transactions: readonly RawPerformanceTransaction[],
  latestTxEpochDay: number,
): number {
  const finalShares = new Map<string, number>();
  for (const tx of transactions) {
    const sign = shareSigns.get(tx.type);
    if (
      sign !== undefined &&
      tx.securityId !== undefined &&
      securities.has(tx.securityId)
    ) {
      finalShares.set(
        tx.securityId,
        (finalShares.get(tx.securityId) ?? 0) + sign * tx.sharesScaled,
      );
    }
  }
  let latest = latestTxEpochDay;
  for (const [securityId, security] of securities) {
    if ((finalShares.get(securityId) ?? 0) <= 0) {
      continue;
    }
    const lastPrice = security.prices.at(-1);
    if (lastPrice !== undefined && lastPrice[0] > latest) {
      latest = lastPrice[0];
    }
  }
  return latest;
}

function snapshotSlot(
  slot: MonthSlot,
  ledger: RunningLedger,
  {
    cashAccounts,
    priceCursors,
    securities,
    unpricedSet,
  }: {
    readonly cashAccounts: ReadonlyMap<string, string>;
    readonly priceCursors: Map<string, number>;
    readonly securities: ReadonlyMap<string, RawPerformanceSecurity>;
    readonly unpricedSet: Set<string>;
  },
): PortfolioPerformanceBasis["points"][number] {
  const foreignValueByCurrency: Record<string, number> = {};
  const totals = { foreignValueByCurrency, gbpValue: 0 };

  for (const [securityId, security] of securities) {
    const sharesScaled = ledger.sharesBySecurity.get(securityId) ?? 0;
    if (sharesScaled <= 0) {
      continue;
    }
    let cursor = priceCursors.get(securityId) ?? -1;
    for (
      let next = security.prices[cursor + 1];
      next !== undefined && next[0] <= slot.epochDay;
      cursor += 1, next = security.prices[cursor + 1]
    ) {
      // Advance to the newest quote on or before slot.epochDay.
    }
    priceCursors.set(securityId, cursor);
    const quote = security.prices[cursor];
    if (quote === undefined || security.currency === "") {
      unpricedSet.add(security.name);
      continue;
    }
    addCurrencyValue(
      totals,
      security.currency,
      (sharesScaled / scaled) * (quote[1] / scaled),
    );
  }

  for (const [accountId, currency] of cashAccounts) {
    const balanceMinor = ledger.cashByAccount.get(accountId) ?? 0;
    if (balanceMinor === 0) {
      continue;
    }
    addCurrencyValue(totals, currency, balanceMinor / hundredths);
  }

  return {
    date: slot.date,
    epochDay: slot.epochDay,
    foreignValueByCurrency: totals.foreignValueByCurrency,
    gbpTransferals:
      ledger.gbpTransferalsMinor / hundredths +
      ledger.gbxTransferalsMinor / (hundredths * hundredths),
    gbpValue: totals.gbpValue,
    isPartialMonth: slot.isPartialMonth,
    month: slot.month,
  };
}

function sortedForeignTransferalsOf(
  map: ReadonlyMap<string, number>,
): PortfolioPerformanceBasis["foreignTransferals"] {
  const list: {
    readonly currency: string;
    readonly epochDay: number;
    readonly signedMinor: number;
  }[] = [];
  for (const [key, signedMinor] of map) {
    if (signedMinor === 0) {
      continue;
    }
    const separator = key.indexOf("\0");
    list.push({
      currency: key.slice(0, separator),
      epochDay: Number(key.slice(separator + 1)),
      signedMinor,
    });
  }
  return list.toSorted((one, other) =>
    one.epochDay !== other.epochDay
      ? one.epochDay - other.epochDay
      : compareDistinctStrings(one.currency, other.currency),
  );
}
