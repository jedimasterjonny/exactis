import type {
  PortfolioIrr,
  PortfolioIrrUnavailableReason,
  TransactionType,
} from "@/data/portfolio";

import { sumOf } from "@/lib/ledger";
import { daysBetween } from "@/lib/months";

// Client data extracted from a Portfolio Performance file for
// client-level IRR calculation, matching upstream ClientSnapshot and
// ClientIRRYield (including retired accounts and portfolios).
export interface IrrClient {
  readonly accounts: readonly IrrAccount[];
  readonly baseCurrency: string;
  readonly portfolios: readonly IrrPortfolio[];
  readonly securities: readonly IrrSecurity[];
  readonly transactions: readonly IrrTransaction[];
}

// One cross-currency PTransactionUnit rate observation on a transaction.
export interface IrrFxUnit {
  readonly amountMinor: number;
  readonly currency: string;
  readonly fxAmountMinor: number;
  readonly fxCurrency: string;
  readonly fxRateToBase?: number;
  readonly isGross: boolean;
}

// A dated security quote in Portfolio Performance's 1e8 fixed scale.
export interface IrrPrice {
  readonly closeScaled: number;
  readonly date: string;
}

// A security's quote currency, optional FX target currency (for
// security-based exchange-rate series), sorted historical prices, and
// optional latest quote.
export interface IrrSecurity {
  readonly currency: string;
  readonly id: string;
  readonly latest?: IrrPrice;
  readonly prices: readonly IrrPrice[];
  readonly targetCurrency?: string;
}

// A decoded transaction in exact integer minor currency units (1e2) and
// scaled share units (1e8) for upstream-parity IRR evaluation.
export interface IrrTransaction {
  readonly accountId?: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly date: string;
  readonly feesMinor: number;
  readonly fxUnits: readonly IrrFxUnit[];
  readonly grossValueFx?: {
    readonly amountMinor: number;
    readonly currency: string;
    readonly fxAmountMinor: number;
    readonly fxCurrency: string;
  };
  readonly index: number;
  readonly otherAccountId?: string;
  readonly otherPortfolioId?: string;
  readonly portfolioId?: string;
  readonly securityId?: string;
  readonly sharesScaled: number;
  readonly taxesMinor: number;
  readonly timestamp: number;
  readonly type: TransactionType;
}

interface DatedRate {
  readonly date: string;
  readonly rate: number;
}

interface ExternalFlowDelta {
  readonly amountMinor: number;
  readonly currency: string;
  readonly sign: -1 | 1;
}

interface FrontierState {
  readonly distance: number;
  readonly path: readonly RateEdge[];
}

// A cash account as needed for client-level IRR snapshots.
interface IrrAccount {
  readonly currency: string;
  readonly id: string;
}

// A half-open reporting interval (start, end] matching upstream PP's
// Interval: start valuation includes transactions on or before start,
// cash flows include transactions strictly after start and on or before
// end, and end valuation includes transactions on or before end.
interface IrrInterval {
  readonly end: string;
  readonly start: string;
}

// A securities account as needed for client-level IRR snapshots.
interface IrrPortfolio {
  readonly id: string;
}

interface MoneyMinor {
  readonly amountMinor: number;
  readonly currency: string;
}

interface PositionState {
  lastTx: IrrTransaction;
  sharesScaled: number;
}

interface RateConverter {
  readonly convert: (
    date: string,
    money: MoneyMinor,
    toCurrency: string,
  ) => null | number;
}

interface RateEdge {
  readonly lookup: (date: string) => number;
  readonly term: string;
  readonly weight: number;
}

interface RatePairSeries {
  readonly base: string;
  readonly entries: readonly DatedRate[];
  readonly term: string;
}

const hundredths = 100;
const quoteShareDivisor = 100_000_000_000_000n;
const quoteScale = 1e8;
const bisectionTolerance = 0.001;
const newtonStop = 0.00001;
const newtonMaxIterations = 500;
const derivativeDivisor = 1e6;

// Fixed currency subunit pairs matching upstream CurrencySubunits.java.
const subunits: readonly (readonly [subunit: string, parent: string])[] = [
  ["GBX", "GBP"],
  ["ILA", "ILS"],
  ["ZAC", "ZAR"],
];

// Account cash balance signs matching upstream AccountTransaction.Type.
const accountCashSigns: Partial<Record<TransactionType, -1 | 1>> = {
  "cash-transfer": -1,
  deposit: 1,
  dividend: 1,
  fee: -1,
  "fee-refund": 1,
  interest: 1,
  "interest-charge": -1,
  purchase: -1,
  removal: -1,
  sale: 1,
  tax: -1,
  "tax-refund": 1,
};

// Security position share signs for non-transfer portfolio transactions.
const portfolioShareSigns: Partial<Record<TransactionType, -1 | 1>> = {
  "inbound-delivery": 1,
  "outbound-delivery": -1,
  purchase: 1,
  sale: -1,
};

// Annualised internal rate of return (Actual/365 XIRR) using upstream
// Portfolio Performance's exact solver (IRR.java, NPVFunction.java,
// PseudoDerivativeFunction.java, NewtonGoalSeek.java): bisection on
// (0, 1) when endpoint signs differ or initial guess 1.05 otherwise,
// followed by central-difference Newton-Raphson up to 500 steps.
// Returns null when cash flows are empty or the solver does not
// converge to a finite rate above -100%.
export function calculateIrr(
  dates: readonly string[],
  values: readonly number[],
): null | number {
  const firstDate = dates[0];
  if (firstDate === undefined) {
    return null;
  }

  const flows: { readonly day: number; readonly value: number }[] = [];
  for (const [index, date] of dates.entries()) {
    const value = values[index];
    if (value === undefined) {
      return null;
    }
    flows.push({ day: daysBetween(firstDate, date), value });
  }
  if (flows.length !== values.length) {
    return null;
  }

  const npv = (rate: number): number =>
    sumOf(flows, ({ day, value }) => value / rate ** (day / 365));
  const derivative = (x: number): number => {
    const delta = Math.abs(x) / derivativeDivisor;
    return (npv(x + delta) - npv(x - delta)) / (2 * delta);
  };

  const fLeft = terminalFlowSumOf(flows);
  const fRight = sumOf(values, (value) => value);
  const guess =
    Math.sign(fLeft) === Math.sign(fRight)
      ? 1.05
      : bisectInitialGuess(npv, fRight);

  return newtonSeek(npv, derivative, guess);
}

// Overall client-level IRR over the half-open interval (start, end]
// capped at today, following upstream Portfolio Performance's
// ClientPerformanceSnapshot and ClientIRRYield: includes all cash and
// securities accounts (active and retired), values the merged joint
// portfolio at start and end, and treats deposits, removals, deliveries
// (and any single-sided transfer) as external cash flows.
export function clientIrr(
  client: IrrClient,
  interval: IrrInterval,
  today: string,
): PortfolioIrr {
  const end = interval.end > today ? today : interval.end;
  const { start } = interval;
  if (start >= end) {
    return unavailable("needs-more-than-one-day");
  }

  const converter = createRateConverter(client);
  const startAssets = clientMonetaryAssetsAt(client, start, converter);
  const endAssets = clientMonetaryAssetsAt(client, end, converter);
  if (startAssets === null || endAssets === null) {
    return unavailable("missing-fx");
  }

  const flows = externalCashFlowsIn(client, { end, start });
  const [firstFlow] = flows;
  if (startAssets === 0 && firstFlow === undefined) {
    return unavailable("no-cash-flows");
  }

  const dates: string[] = [];
  const values: number[] = [];

  if (startAssets !== 0) {
    dates.push(start);
    values.push(-startAssets / hundredths);
  }

  for (const flow of flows) {
    const converted = converter.convert(
      flow.date,
      { amountMinor: flow.amountMinor, currency: flow.currency },
      client.baseCurrency,
    );
    if (converted === null) {
      return unavailable("missing-fx");
    }
    dates.push(flow.date);
    values.push((flow.sign * converted) / hundredths);
  }

  if (endAssets !== 0) {
    dates.push(end);
    values.push(endAssets / hundredths);
  }

  const firstDate =
    firstFlow !== undefined && startAssets === 0 ? firstFlow.date : start;
  if (firstDate === end) {
    return unavailable("needs-more-than-one-day");
  }

  const rate = calculateIrr(dates, values);
  if (rate === null) {
    return unavailable("no-rate-fits");
  }
  return {
    currency: client.baseCurrency,
    kind: "ready",
    rate,
    since: firstDate,
  };
}

// The UTC calendar day immediately before an ISO date (YYYY-MM-DD).
export function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
}

// Earliest transaction date on or before today across all declared
// accounts and portfolios, or null when none exist.
export function earliestTransactionDate(
  client: IrrClient,
  today: string,
): null | string {
  const accountIds = new Set(client.accounts.map((account) => account.id));
  const portfolioIds = new Set(
    client.portfolios.map((portfolio) => portfolio.id),
  );
  let earliest: null | string = null;
  for (const tx of client.transactions) {
    if (tx.date > today || !belongsToClient(tx, accountIds, portfolioIds)) {
      continue;
    }
    if (earliest === null || tx.date < earliest) {
      earliest = tx.date;
    }
  }
  return earliest;
}

// All-time client-level IRR from the earliest transaction on or before
// today through today, matching upstream PP's ClientIRRYield over
// (dayBefore(earliest), today].
export function overallClientIrr(
  client: IrrClient,
  today: string,
): PortfolioIrr {
  const earliest = earliestTransactionDate(client, today);
  if (earliest === null) {
    return unavailable("no-transactions");
  }
  return clientIrr(client, { end: today, start: dayBefore(earliest) }, today);
}

// Per-account cash balance in minor units of each account's currency
// across all transactions on or before date, matching AccountSnapshot.
function accountBalancesAt(
  client: IrrClient,
  date: string,
): ReadonlyMap<string, number> {
  const balances = new Map<string, number>();
  for (const tx of client.transactions) {
    if (tx.date > date) {
      continue;
    }
    if (tx.accountId !== undefined) {
      const sign = accountCashSigns[tx.type];
      if (sign !== undefined) {
        balances.set(
          tx.accountId,
          (balances.get(tx.accountId) ?? 0) + sign * tx.amountMinor,
        );
      }
    }
    if (tx.type === "cash-transfer" && tx.otherAccountId !== undefined) {
      const credit = tx.grossValueFx?.fxAmountMinor ?? tx.amountMinor;
      balances.set(
        tx.otherAccountId,
        (balances.get(tx.otherAccountId) ?? 0) + credit,
      );
    }
  }
  return balances;
}

function addDirectedEdge(
  graph: Map<string, RateEdge[]>,
  base: string,
  edge: RateEdge,
): void {
  const list = graph.get(base) ?? [];
  list.push(edge);
  graph.set(base, list);
}

function addSecurityRateEdges(
  graph: Map<string, RateEdge[]>,
  securities: readonly IrrSecurity[],
): void {
  for (const security of securities) {
    if (
      security.currency === "" ||
      security.targetCurrency === undefined ||
      security.targetCurrency === "" ||
      security.targetCurrency === security.currency ||
      !hasPositiveQuote(security)
    ) {
      continue;
    }
    // Upstream SecurityBasedExchangeRateProvider uses weight 1 direct
    // and +2 (weight 3) for InverseExchangeRateTimeSeries.
    addDirectedEdge(graph, security.currency, {
      lookup: (date) => securityPriceAt(security, date) / quoteScale,
      term: security.targetCurrency,
      weight: 1,
    });
    addDirectedEdge(graph, security.targetCurrency, {
      lookup: (date) => quoteScale / securityPriceAt(security, date),
      term: security.currency,
      weight: 3,
    });
  }
}

function addSubunitRateEdges(graph: Map<string, RateEdge[]>): void {
  for (const [subunit, parent] of subunits) {
    // Upstream FixedExchangeRateProvider uses weight 2 direct and +2
    // (weight 4) for InverseExchangeRateTimeSeries.
    addDirectedEdge(graph, subunit, {
      lookup: () => 0.01,
      term: parent,
      weight: 2,
    });
    addDirectedEdge(graph, parent, {
      lookup: () => 100,
      term: subunit,
      weight: 4,
    });
  }
}

function addTransactionRateEdges(
  graph: Map<string, RateEdge[]>,
  transactions: readonly IrrTransaction[],
): void {
  for (const series of transactionFxSeriesOf(transactions)) {
    addDirectedEdge(graph, series.base, {
      lookup: (date) =>
        valueOnOrBefore(series.entries, date, (entry) => entry.rate),
      term: series.term,
      weight: 5,
    });
  }
}

function belongsToClient(
  tx: IrrTransaction,
  accountIds: ReadonlySet<string>,
  portfolioIds: ReadonlySet<string>,
): boolean {
  return (
    (tx.accountId !== undefined && accountIds.has(tx.accountId)) ||
    (tx.otherAccountId !== undefined && accountIds.has(tx.otherAccountId)) ||
    (tx.portfolioId !== undefined && portfolioIds.has(tx.portfolioId)) ||
    (tx.otherPortfolioId !== undefined && portfolioIds.has(tx.otherPortfolioId))
  );
}

// Upstream IRR.halving over (0, 1) when f(0+) and f(1) have opposite
// signs, stopping once the interval narrows below 0.001.
function bisectInitialGuess(
  npv: (rate: number) => number,
  fRight: number,
): number {
  let lo = 0;
  let hi = 1;
  let fHi = fRight;
  while (hi - lo >= bisectionTolerance) {
    const center = (lo + hi) / 2;
    const fCenter = npv(center);
    if (fCenter === 0) {
      return center;
    }
    if (Math.sign(fCenter) === Math.sign(fHi)) {
      hi = center;
      fHi = fCenter;
    } else {
      lo = center;
    }
  }
  return (lo + hi) / 2;
}

// Total monetary assets of the client on date in baseCurrency minor
// units: sum of all cash accounts converted at date plus the merged
// joint portfolio valuation converted at date, matching ClientSnapshot.
function clientMonetaryAssetsAt(
  client: IrrClient,
  date: string,
  converter: RateConverter,
): null | number {
  const cashBalances = accountBalancesAt(client, date);
  let totalMinor = 0;
  for (const account of client.accounts) {
    const funds = cashBalances.get(account.id) ?? 0;
    const converted = converter.convert(
      date,
      { amountMinor: funds, currency: account.currency },
      client.baseCurrency,
    );
    if (converted === null) {
      return null;
    }
    totalMinor += converted;
  }

  const portfolioValue = jointPortfolioValueAt(client, date, converter);
  return portfolioValue === null ? null : totalMinor + portfolioValue;
}

function compareByDateAndOrder(
  one: { readonly index: number; readonly timestamp: number },
  other: { readonly index: number; readonly timestamp: number },
): number {
  return one.timestamp !== other.timestamp
    ? one.timestamp - other.timestamp
    : one.index - other.index;
}

// Weighted currency-conversion graph matching upstream
// ExchangeRateProviderFactory: security-based exchange-rate series
// (weight 1 direct / 3 inverse), fixed subunits such as GBX/GBP
// (weight 2 direct / 4 inverse), and dated transaction FX units
// (weight 5) as offline history.
function createRateConverter(client: IrrClient): RateConverter {
  const graph = new Map<string, RateEdge[]>();
  addSecurityRateEdges(graph, client.securities);
  addSubunitRateEdges(graph);
  addTransactionRateEdges(graph, client.transactions);

  const pathCache = new Map<string, Map<string, null | readonly RateEdge[]>>();

  const findPath = (
    fromCurrency: string,
    toCurrency: string,
  ): null | readonly RateEdge[] => {
    let fromMap = pathCache.get(fromCurrency);
    if (fromMap === undefined) {
      fromMap = new Map<string, null | readonly RateEdge[]>();
      pathCache.set(fromCurrency, fromMap);
    }
    const cached = fromMap.get(toCurrency);
    if (cached !== undefined) {
      return cached;
    }
    const path = shortestPath(graph, fromCurrency, toCurrency);
    fromMap.set(toCurrency, path);
    return path;
  };

  const convert: RateConverter["convert"] = (
    date,
    { amountMinor, currency },
    toCurrency,
  ) => {
    if (amountMinor === 0) {
      return 0;
    }
    if (currency === "" || toCurrency === "") {
      return null;
    }
    if (currency === toCurrency) {
      return amountMinor;
    }
    const path = findPath(currency, toCurrency);
    if (path === null) {
      return null;
    }
    const rate = pathRateAt(path, date);
    if (rate === null) {
      return null;
    }
    const converted = amountMinor * rate;
    return Number.isFinite(converted) ? roundHalfDown(converted) : null;
  };

  return { convert };
}

// External client cash flows inside (start, end], sorted by timestamp:
// DEPOSIT / DELIVERY_INBOUND (-), REMOVAL / DELIVERY_OUTBOUND (+), and
// any single-sided SECURITY_TRANSFER or CASH_TRANSFER touching only one
// client account/portfolio (two-sided internal transfers cancel).
function externalCashFlowsIn(
  client: IrrClient,
  interval: IrrInterval,
): readonly {
  readonly amountMinor: number;
  readonly currency: string;
  readonly date: string;
  readonly sign: -1 | 1;
}[] {
  const accountCurrencyById = new Map(
    client.accounts.map((account) => [account.id, account.currency]),
  );
  const portfolioIds = new Set(
    client.portfolios.map((portfolio) => portfolio.id),
  );
  const flows: {
    readonly amountMinor: number;
    readonly currency: string;
    readonly date: string;
    readonly index: number;
    readonly sign: -1 | 1;
    readonly timestamp: number;
  }[] = [];

  for (const tx of client.transactions) {
    if (tx.date <= interval.start || tx.date > interval.end) {
      continue;
    }
    const flow = externalFlowOf(tx, accountCurrencyById, portfolioIds);
    if (flow !== null) {
      flows.push({
        ...flow,
        date: tx.date,
        index: tx.index,
        timestamp: tx.timestamp,
      });
    }
  }

  return flows.toSorted(compareByDateAndOrder);
}

function externalFlowOf(
  tx: IrrTransaction,
  accountCurrencyById: ReadonlyMap<string, string>,
  portfolioIds: ReadonlySet<string>,
): ExternalFlowDelta | null {
  switch (tx.type) {
    case "cash-transfer":
      return singleSidedCashTransferFlow(tx, accountCurrencyById);
    case "deposit":
      return tx.accountId !== undefined && accountCurrencyById.has(tx.accountId)
        ? { amountMinor: tx.amountMinor, currency: tx.currency, sign: -1 }
        : null;
    case "dividend":
    case "fee":
    case "fee-refund":
    case "interest":
    case "interest-charge":
    case "purchase":
    case "sale":
    case "tax":
    case "tax-refund":
      return null;
    case "inbound-delivery":
      return hasId(portfolioIds, tx.portfolioId)
        ? { amountMinor: tx.amountMinor, currency: tx.currency, sign: -1 }
        : null;
    case "outbound-delivery":
      return hasId(portfolioIds, tx.portfolioId)
        ? { amountMinor: tx.amountMinor, currency: tx.currency, sign: 1 }
        : null;
    case "removal":
      return tx.accountId !== undefined && accountCurrencyById.has(tx.accountId)
        ? { amountMinor: tx.amountMinor, currency: tx.currency, sign: 1 }
        : null;
    case "security-transfer": {
      const sign = singleSidedTransferSign(tx, portfolioIds);
      return sign === null
        ? null
        : { amountMinor: tx.amountMinor, currency: tx.currency, sign };
    }
  }
}

// Fallback price per share in securityCurrency (1e8 scale, exact BigInt)
// from the last portfolio transaction on or before date when a security
// has no stored quote, matching PortfolioSnapshot.create and
// PortfolioTransaction.getGrossPricePerShare.
function fallbackPriceFromTransaction(
  tx: IrrTransaction,
  securityCurrency: string,
  converter: RateConverter,
): bigint | null {
  if (tx.sharesScaled <= 0) {
    return 0n;
  }
  const isPurchase =
    tx.type === "purchase" ||
    tx.type === "inbound-delivery" ||
    tx.type === "security-transfer";
  const costsMinor = tx.feesMinor + tx.taxesMinor;
  const grossTxMinor = isPurchase
    ? tx.amountMinor - costsMinor
    : tx.amountMinor + costsMinor;

  let grossSecMinor: null | number;
  if (tx.currency === securityCurrency) {
    grossSecMinor = grossTxMinor;
  } else if (tx.grossValueFx?.fxCurrency === securityCurrency) {
    grossSecMinor = tx.grossValueFx.fxAmountMinor;
  } else {
    grossSecMinor = converter.convert(
      tx.date,
      { amountMinor: grossTxMinor, currency: tx.currency },
      securityCurrency,
    );
  }
  if (grossSecMinor === null) {
    return null;
  }
  return roundHalfEvenBigInt(
    BigInt(grossSecMinor) * quoteShareDivisor,
    BigInt(tx.sharesScaled),
  );
}

function fxRatesOf(
  unit: IrrFxUnit,
): null | { readonly baseToFx: number; readonly fxToBase: number } {
  if (
    unit.amountMinor <= 0 ||
    unit.fxAmountMinor <= 0 ||
    unit.currency === "" ||
    unit.fxCurrency === "" ||
    unit.currency === unit.fxCurrency
  ) {
    return null;
  }
  const hasExactRate =
    unit.fxRateToBase !== undefined &&
    Number.isFinite(unit.fxRateToBase) &&
    unit.fxRateToBase > 0;
  return {
    baseToFx: hasExactRate
      ? 1 / unit.fxRateToBase
      : unit.fxAmountMinor / unit.amountMinor,
    fxToBase: hasExactRate
      ? unit.fxRateToBase
      : unit.amountMinor / unit.fxAmountMinor,
  };
}

function hasId(ids: ReadonlySet<string>, id: string | undefined): boolean {
  return id !== undefined && ids.has(id);
}

function hasPositiveQuote(security: IrrSecurity): boolean {
  return (
    (security.latest !== undefined && security.latest.closeScaled > 0) ||
    security.prices.some((price) => price.closeScaled > 0)
  );
}

// Merged joint-portfolio market value on date in baseCurrency minor
// units, matching ClientSnapshot.getJointPortfolio().getValue(): shares
// are summed across all portfolios per security before valuing at
// Security.getSecurityPrice(date) (or last transaction fallback) and
// converting to baseCurrency.
function jointPortfolioValueAt(
  client: IrrClient,
  date: string,
  converter: RateConverter,
): null | number {
  const securitiesById = new Map(
    client.securities.map((security) => [security.id, security]),
  );
  const positions = jointPositionsAt(client, date);

  let totalMinor = 0;
  for (const [securityId, { lastTx, sharesScaled }] of positions) {
    if (sharesScaled === 0) {
      continue;
    }
    const security = securitiesById.get(securityId);
    if (security === undefined || security.currency === "") {
      return null;
    }
    const priceScaled = resolvePositionPrice(security, lastTx, {
      converter,
      date,
    });
    if (priceScaled === null) {
      return null;
    }
    const positionMinor = Number(
      roundHalfUpBigInt(BigInt(sharesScaled) * priceScaled, quoteShareDivisor),
    );
    if (!Number.isFinite(positionMinor)) {
      return null;
    }
    const converted = converter.convert(
      date,
      { amountMinor: positionMinor, currency: security.currency },
      client.baseCurrency,
    );
    if (converted === null) {
      return null;
    }
    totalMinor += converted;
  }

  return totalMinor;
}

function jointPositionsAt(
  client: IrrClient,
  date: string,
): ReadonlyMap<string, PositionState> {
  const portfolioIds = new Set(
    client.portfolios.map((portfolio) => portfolio.id),
  );
  const positions = new Map<string, PositionState>();

  for (const tx of client.transactions) {
    if (tx.date > date || tx.securityId === undefined) {
      continue;
    }
    const delta = jointShareDeltaOf(tx, portfolioIds);
    if (delta === null) {
      continue;
    }
    const existing = positions.get(tx.securityId);
    if (existing === undefined) {
      positions.set(tx.securityId, { lastTx: tx, sharesScaled: delta });
    } else {
      existing.sharesScaled += delta;
      if (compareByDateAndOrder(tx, existing.lastTx) > 0) {
        existing.lastTx = tx;
      }
    }
  }

  return positions;
}

// Net share delta on the client's joint portfolio for a portfolio
// transaction touching at least one client portfolio, or null for
// non-portfolio transactions and two-sided internal transfers (which
// leave joint shares unchanged and must not overwrite lastTx with a
// zero-amount transfer).
function jointShareDeltaOf(
  tx: IrrTransaction,
  portfolioIds: ReadonlySet<string>,
): null | number {
  if (tx.type === "security-transfer") {
    const hasSource = hasId(portfolioIds, tx.portfolioId);
    const hasTarget = hasId(portfolioIds, tx.otherPortfolioId);
    if (hasSource === hasTarget) {
      return null;
    }
    return hasTarget ? tx.sharesScaled : -tx.sharesScaled;
  }
  const sign = portfolioShareSigns[tx.type];
  return sign !== undefined && hasId(portfolioIds, tx.portfolioId)
    ? sign * tx.sharesScaled
    : null;
}

function newtonSeek(
  npv: (rate: number) => number,
  derivative: (rate: number) => number,
  guess: number,
): null | number {
  let delta = 1;
  let xi = guess;
  for (
    let iteration = 0;
    delta > newtonStop && iteration < newtonMaxIterations;
    iteration += 1
  ) {
    const xi1 = xi - npv(xi) / derivative(xi);
    delta = Math.abs(xi1 - xi);
    xi = xi1;
  }
  return Number.isFinite(xi) && xi > 0 && delta <= newtonStop ? xi - 1 : null;
}

function nextFrontierEntry(
  frontier: ReadonlyMap<string, FrontierState>,
): readonly [string, FrontierState] | undefined {
  let best: readonly [string, FrontierState] | undefined;
  for (const entry of frontier) {
    if (best === undefined || entry[1].distance < best[1].distance) {
      best = entry;
    }
  }
  return best;
}

function pathRateAt(path: readonly RateEdge[], date: string): null | number {
  let rate = 1;
  for (const edge of path) {
    const step = edge.lookup(date);
    if (!Number.isFinite(step) || step <= 0) {
      return null;
    }
    rate *= step;
    if (!Number.isFinite(rate) || rate <= 0) {
      return null;
    }
  }
  return rate;
}

function recordDirectedRate(
  byBase: Map<string, Map<string, Map<string, number>>>,
  pair: { readonly base: string; readonly term: string },
  { date, rate }: DatedRate,
): void {
  let byTerm = byBase.get(pair.base);
  if (byTerm === undefined) {
    byTerm = new Map<string, Map<string, number>>();
    byBase.set(pair.base, byTerm);
  }
  let byDate = byTerm.get(pair.term);
  if (byDate === undefined) {
    byDate = new Map<string, number>();
    byTerm.set(pair.term, byDate);
  }
  byDate.set(date, rate);
}

function recordTransactionFxUnits(
  byBase: Map<string, Map<string, Map<string, number>>>,
  tx: IrrTransaction,
  isGrossPass: boolean,
): void {
  for (const unit of tx.fxUnits) {
    if (unit.isGross !== isGrossPass) {
      continue;
    }
    const rates = fxRatesOf(unit);
    if (rates === null) {
      continue;
    }
    recordDirectedRate(
      byBase,
      { base: unit.fxCurrency, term: unit.currency },
      { date: tx.date, rate: rates.fxToBase },
    );
    recordDirectedRate(
      byBase,
      { base: unit.currency, term: unit.fxCurrency },
      { date: tx.date, rate: rates.baseToFx },
    );
  }
}

function resolvePositionPrice(
  security: IrrSecurity,
  lastTx: IrrTransaction,
  {
    converter,
    date,
  }: { readonly converter: RateConverter; readonly date: string },
): bigint | null {
  const quote = securityPriceAt(security, date);
  return quote > 0
    ? BigInt(quote)
    : fallbackPriceFromTransaction(lastTx, security.currency, converter);
}

// Rounds ties toward zero, matching Java's RoundingMode.HALF_DOWN used
// by CurrencyConverter.convert.
function roundHalfDown(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const floor = Math.floor(abs);
  const rounded = abs - floor > 0.5 ? floor + 1 : floor;
  return rounded === 0 ? 0 : sign * rounded;
}

// Exact HALF_EVEN BigInt quotient matching RoundingMode.HALF_EVEN used
// by PortfolioTransaction.getGrossPricePerShare (positive denominator).
function roundHalfEvenBigInt(numerator: bigint, denominator: bigint): bigint {
  const isNegative = numerator < 0n;
  const absNum = isNegative ? -numerator : numerator;
  const quotient = absNum / denominator;
  const doubledRemainder = (absNum % denominator) * 2n;
  const shouldRoundUp =
    doubledRemainder > denominator ||
    (doubledRemainder === denominator && quotient % 2n === 1n);
  const rounded = shouldRoundUp ? quotient + 1n : quotient;
  return isNegative ? -rounded : rounded;
}

// Exact HALF_UP BigInt quotient matching RoundingMode.HALF_UP used by
// SecurityPosition.calculateValue (positive denominator).
function roundHalfUpBigInt(numerator: bigint, denominator: bigint): bigint {
  const isNegative = numerator < 0n;
  const absNum = isNegative ? -numerator : numerator;
  const quotient = absNum / denominator;
  const doubledRemainder = (absNum % denominator) * 2n;
  const rounded = doubledRemainder >= denominator ? quotient + 1n : quotient;
  return isNegative ? -rounded : rounded;
}

// Quote close (1e8 scale) on requestedDate matching Security.getSecurityPrice:
// prefer latest when no historic quotes exist or requestedDate >= latest.date
// >= lastHistoric.date; otherwise pick the latest historic quote on or before
// requestedDate (falling back to prices[0] when requestedDate precedes all).
function securityPriceAt(security: IrrSecurity, requestedDate: string): number {
  const { latest, prices } = security;
  const lastHistoric = prices.at(-1);

  if (
    latest !== undefined &&
    (lastHistoric === undefined ||
      (requestedDate >= latest.date && latest.date >= lastHistoric.date))
  ) {
    return latest.closeScaled;
  }

  return valueOnOrBefore(prices, requestedDate, (entry) => entry.closeScaled);
}

// Dijkstra shortest weighted path across the currency graph, matching
// ExchangeRateProviderFactory.Dijkstra.
function shortestPath(
  graph: ReadonlyMap<string, readonly RateEdge[]>,
  start: string,
  target: string,
): null | readonly RateEdge[] {
  const frontier = new Map<string, FrontierState>([
    [start, { distance: 0, path: [] }],
  ]);
  const visited = new Set<string>();

  for (;;) {
    const best = nextFrontierEntry(frontier);
    if (best === undefined) {
      return null;
    }
    const [current, state] = best;
    frontier.delete(current);
    visited.add(current);
    if (current === target) {
      return state.path;
    }
    for (const edge of graph.get(current) ?? []) {
      if (visited.has(edge.term)) {
        continue;
      }
      const nextDistance = state.distance + edge.weight;
      const existing = frontier.get(edge.term);
      if (existing === undefined || nextDistance < existing.distance) {
        frontier.set(edge.term, {
          distance: nextDistance,
          path: [...state.path, edge],
        });
      }
    }
  }
}

function singleSidedCashTransferFlow(
  tx: IrrTransaction,
  accountCurrencyById: ReadonlyMap<string, string>,
): ExternalFlowDelta | null {
  const hasSource =
    tx.accountId !== undefined && accountCurrencyById.has(tx.accountId);
  const receivingCurrency =
    tx.otherAccountId === undefined
      ? undefined
      : accountCurrencyById.get(tx.otherAccountId);
  if (hasSource && receivingCurrency === undefined) {
    return { amountMinor: tx.amountMinor, currency: tx.currency, sign: 1 };
  }
  if (!hasSource && receivingCurrency !== undefined) {
    return {
      amountMinor: tx.grossValueFx?.fxAmountMinor ?? tx.amountMinor,
      currency: receivingCurrency,
      sign: -1,
    };
  }
  return null;
}

function singleSidedTransferSign(
  tx: IrrTransaction,
  portfolioIds: ReadonlySet<string>,
): -1 | 1 | null {
  const hasSource = hasId(portfolioIds, tx.portfolioId);
  const hasTarget = hasId(portfolioIds, tx.otherPortfolioId);
  if (hasSource === hasTarget) {
    return null;
  }
  return hasSource ? 1 : -1;
}

// Sum of all flows occurring on the maximum day offset, giving the true
// sign of lim_{r -> 0+} NPV(r) even when multiple flows land on end.
function terminalFlowSumOf(
  flows: readonly { readonly day: number; readonly value: number }[],
): number {
  let maxDay = -Infinity;
  let total = 0;
  for (const { day, value } of flows) {
    if (day > maxDay) {
      maxDay = day;
      total = value;
    } else if (day === maxDay) {
      total += value;
    }
  }
  return total;
}

// Builds ascending-date directed FX rate series from transaction units,
// preferring exact PTransactionUnit.fxRateToBase when present and giving
// gross-value units precedence over rounded fee/tax units on the same day.
function transactionFxSeriesOf(
  transactions: readonly IrrTransaction[],
): readonly RatePairSeries[] {
  const byBase = new Map<string, Map<string, Map<string, number>>>();
  const sorted = transactions.toSorted(compareByDateAndOrder);

  for (const isGrossPass of [false, true]) {
    for (const tx of sorted) {
      recordTransactionFxUnits(byBase, tx, isGrossPass);
    }
  }

  const series: RatePairSeries[] = [];
  for (const [base, byTerm] of byBase) {
    for (const [term, byDate] of byTerm) {
      const entries = [...byDate]
        .map(([date, rate]) => ({ date, rate }))
        .toSorted((one, other) => (one.date < other.date ? -1 : 1));
      series.push({ base, entries, term });
    }
  }
  return series;
}

function unavailable(reason: PortfolioIrrUnavailableReason): PortfolioIrr {
  return { kind: "unavailable", reason };
}

// Binary-search lookup of the latest entry on or before requestedDate
// in an ascending-date list, falling back to entries[0] when
// requestedDate precedes all entries and returning 0 when empty.
function valueOnOrBefore<TEntry extends { readonly date: string }>(
  entries: readonly TEntry[],
  requestedDate: string,
  read: (entry: TEntry) => number,
): number {
  const first = entries[0];
  if (first === undefined) {
    return 0;
  }
  let lo = 0;
  let hi = entries.length;
  let best = first;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = entries[mid];
    if (candidate === undefined) {
      break;
    }
    if (candidate.date <= requestedDate) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return read(best);
}
