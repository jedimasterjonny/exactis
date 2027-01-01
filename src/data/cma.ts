import type { CmaHorizon, Curve } from "@/data/inflation";
import type { AccountRate, AccountSpread, Plan, Spread } from "@/data/plan";
import type { Across, Allocation, Anchor, Rates, RateSet } from "@/data/rates";
import type { Month } from "@/data/schedule";
import type { Target, Targets } from "@/data/targets";

import { horizon, inflationOf, inflationSpread } from "@/data/inflation";
import { ageIn, loggedSpread } from "@/data/plan";
import {
  bondsAt,
  nominalRate,
  planRate,
  realRate,
  resultsOf,
} from "@/data/rates";
import { rules } from "@/data/rules";
import { listed } from "@/lib/list";
import { monthName } from "@/lib/months";

// What a Portfolio Performance securities account's own holdings derive
// for a linked saving on the plan rate: either its bespoke nominal
// return, optional CMA-derived log-spread, and current stocks share, or
// a fallback to the global plan rate with the reason why.
export type AccountGrowth =
  | {
      readonly kind: "bespoke";
      readonly rate: AccountRate;
      readonly spread?: AccountSpread;
      readonly stocks: number;
    }
  | { readonly kind: "fallback"; readonly reason: string };

// Everything accountGrowthOf reads to derive a linked portfolio
// account's bespoke return and volatility.
export interface AccountGrowthSources extends CmaSources {
  readonly glide: readonly Anchor[];
  readonly rateSet: RateSet;
}

// An asset class as a house's capital market assumptions price it in
// sterling: its name, the class of the plan its return blends into,
// and the return expected of it a year over the house's horizon, a
// fraction, nominal and geometric as quoted. One hedged to sterling,
// which BlackRock prices hedged only in dollars, names the class it is
// the hedged form of, and one priced only in another currency, carried
// into sterling, names that currency. Each carries how far the house
// expects it to stray, and none was kept by a vintage pulled before
// that was read, or for a class given no volatility.
export interface Asset {
  readonly carriedFrom?: string;
  readonly hedges?: string;
  readonly name: string;
  readonly rate: number;
  readonly risk?: Risk;
  readonly sleeve: Sleeve;
}

// What a sleeve's blend comes to: the share of the whole the target
// allocation holds in it, the categories blended into it, the return
// they blend to with each class hedged to sterling at the return of the
// class it hedges, and the adjustment the hedging makes to that, each a
// fraction a year. The blend's return in all is the two added.
export interface Blend {
  readonly hedging: number;
  readonly parts: readonly Part[];
  readonly rate: number;
  readonly share: number;
}

// The two sleeves' blends, or why the target allocation and the
// mappings make none.
export type Blends =
  Shortfall | { readonly bonds: Blend; readonly stocks: Blend };

// A vintage of a house's capital market assumptions: the month it was
// published in (January for BNY's annual edition), the day its data
// are as of, as an ISO date, and the asset classes it prices in
// sterling that a fund can hold, in the order its workbook lists them;
// and either how government bonds and equities move together for
// BlackRock's two-factor risk approximation, or the exact symmetric
// asset-by-asset correlation matrix for BNY, none for a vintage pulled
// before risk was read or a workbook that does not say.
export interface Cma {
  readonly asOf: string;
  readonly assets: readonly Asset[];
  readonly correlation?: number;
  readonly correlations?: readonly (readonly number[])[];
  readonly vintage: Month;
}

// A capital market assumption publisher the app automates pulls from.
export type CmaHouse = (typeof cmaHouses)[number];

// How CMA-derived rates are formed when From CMA is live: from
// BlackRock alone, from BNY alone, averaged equally across both, or
// globally locked onto whichever house gives the lower portfolio real
// return at the opening split.
export type CmaMode = (typeof cmaModes)[number];

// The sources a CMA evaluation reads to derive returns, rebalancing,
// and cross-house comparisons.
export interface CmaSources {
  readonly bny?: null | Vintages;
  readonly bnyMappings?: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode?: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly mappings: readonly Mapping[];
  readonly targets: null | Targets;
}

// Both houses evaluated together on the common twenty-year plan
// inflation basis, with per-category sleeve consistency, bond stand-in
// parity, and partial-risk symmetry enforced: rebalancing and
// volatility are included only when both houses provide valid risk.
export interface ComparedHouses {
  readonly allocation: Allocation;
  readonly blackrock: HouseEvaluation;
  readonly bny: HouseEvaluation;
  readonly hasBothRisks: boolean;
  readonly lowerHouse: CmaHouse;
  readonly real: { readonly blackrock: Across; readonly bny: Across };
  readonly rebalancing: { readonly blackrock: Across; readonly bny: Across };
  readonly volatility: {
    readonly blackrock: null | number;
    readonly bny: null | number;
  };
}

// What comes off a blend's return in all to make a growth rate, each a
// fraction a year: the yield split out of stocks' return, which the plan
// adds back on top of their growth, and the fees charged on every fund,
// which index returns are gross of and the plan charges nowhere else.
// Neither moves when a source is pulled, so they keep the day they were
// last typed or confirmed still right, as an ISO date, to say how long
// they have stood; none for the ones a household opens with, or kept
// before the day was.
export interface Deductions {
  readonly dividends: number;
  readonly fees: number;
  readonly setOn?: string;
}

// What the CMA gives the plan to run on: the rates, the split of the
// savings between stocks and bonds, and what rebalancing the portfolio
// yearly earns over the blend the two make, a fraction a year; nothing
// while the vintage gives no risk to work it from, as one pulled before
// its volatilities were read does, when the plan runs on the blend as
// it did, and nothing for the rates typed, which carry no volatilities.
export interface DerivedSet {
  readonly allocation: Allocation;
  readonly rates: Rates;
  readonly rebalancing: number;
}

// One house's complete evaluation on the common twenty-year plan
// inflation basis, at the target allocation's split or a given split:
// its blends, matched horizon inflation, gross returns (native and
// re-expressed onto twenty-year inflation), net twenty-year rates,
// risk, twenty-year-basis rebalancing, and twenty-year-basis stated
// portfolio volatility.
export interface HouseEvaluation {
  readonly allocation: Allocation;
  readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
  readonly gross: { readonly bonds: number; readonly stocks: number };
  readonly gross20: { readonly bonds: number; readonly stocks: number };
  readonly held: { readonly bonds: Blend; readonly stocks: Blend };
  readonly horizonInflation: number;
  readonly house: CmaHouse;
  readonly planInflation: number;
  readonly rates: Rates;
  readonly rebalancing: Across;
  readonly risk: Shortfall | SleeveRisk;
  readonly scale: number;
  readonly statedVolatility: null | number;
}

// A category of the target allocation mapped onto an asset class a
// vintage prices: the category by the id Portfolio Performance gives
// it, which a file saved again keeps, and the class by its name.
export interface Mapping {
  readonly asset: string;
  readonly category: string;
}

// How far an asset class strays in a year as a house expects it to:
// the standard deviation of its return a year, a fraction, and for
// BlackRock's two-factor model how it moves with government bonds and
// with equities, omitted for BNY where the vintage carries the full
// pairwise correlation matrix.
export interface Risk {
  readonly bonds?: number;
  readonly stocks?: number;
  readonly volatility: number;
}

// Why the CMA gives the plan nothing: what is missing, in words naming
// it.
export interface Shortfall {
  readonly short: string;
}

// The plan's two classes, which an asset class's return blends into.
export type Sleeve = (typeof sleeves)[number];

// How far the plan's two sleeves stray in a year as a vintage expects:
// each sleeve's volatility, its classes' blended in the weights the
// target allocation gives them, and how the two move together.
export interface SleeveRisk {
  readonly bonds: number;
  readonly correlation: number;
  readonly stocks: number;
}

// The sources spreadOf reads to derive how far the plan's rates stray.
export interface SpreadSources {
  readonly bny?: null | Vintages;
  readonly bnyMappings?: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode?: CmaMode;
  readonly curve?: Curve | null;
  readonly deductions?: Deductions;
  readonly mappings: readonly Mapping[];
  readonly rateSet?: RateSet;
  readonly targets: null | Targets;
}

// The vintages of the capital market assumptions the household keeps:
// the latest pulled, and the one it replaced, or none before a second
// vintage is pulled, kept so what a new vintage moves can be read.
export interface Vintages {
  readonly latest: Cma;
  readonly previous: Cma | null;
}

// Both houses' validated blends once sleeve consistency and bond
// stand-in parity have passed.
interface DualBlends {
  readonly blackrock: {
    readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
    readonly cma: Cma;
  };
  readonly bny: {
    readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
    readonly cma: Cma;
  };
}

// One split's evaluation for a linked portfolio account: either its
// nominal return, optional log-spread and stocks share, or why it falls
// back to the global plan rate.
type EvaluatedSplit =
  | { readonly kind: "fallback"; readonly reason: string }
  | {
      readonly kind: "ok";
      readonly rate: number;
      readonly spread?: number;
      readonly stocks: number;
    };

// A risked part whose class carries BlackRock's two factor
// correlations.
interface FactoredPart extends Part {
  readonly asset: Asset & {
    readonly risk: {
      readonly bonds: number;
      readonly stocks: number;
      readonly volatility: number;
    };
  };
}

// A category as it blends into its sleeve: the category, the class it
// is mapped onto, and its weight in the sleeve, its share of the whole
// over the sleeve's; or, in a sleeve that stands in at a class of its
// own, the class alone, the whole of the sleeve.
interface Part {
  readonly asset: Asset;
  readonly category?: Target;
  readonly weight: number;
}

// A part whose class carries how far it strays.
interface Risked extends Part {
  readonly asset: Asset & { readonly risk: Risk };
}

export const cmaHouses = ["blackrock", "bny"] as const;

export const cmaModes = ["blackrock", "bny", "average", "lower"] as const;

// Global bonds as each house's sterling block prices them, the form
// hedged to sterling first, which the funds sold here almost all hold,
// then the unhedged form for a vintage pricing no hedged one: what a
// category tracking global bonds is suggested onto, and what bonds
// nothing in the target allocation blends into stand in at.
export const globalBondsByHouse: Readonly<Record<CmaHouse, readonly string[]>> =
  {
    blackrock: [
      "Global aggregate bonds (GBP hedged)",
      "Global aggregate bonds",
    ],
    bny: ["Global Aggregate (Hedged)", "Global Aggregate"],
  };

// The Bank of England implied inflation maturity each house's expected
// returns are matched against before re-expression onto the twenty-year
// plan basis.
export const houseHorizon: Readonly<Record<CmaHouse, CmaHorizon>> = {
  blackrock: 20,
  bny: 10,
};

// What a household deducts from the CMA's returns before anything is
// typed. Fees of 0.20%, a round figure for fund charges and a flat
// platform fee; the platform's share falls as the savings grow, so the
// figure is a start to type over rather than a reading. And a dividend
// yield of 2.00%, a round figure for the index yields an equity sleeve
// holds, which moves only the split of stocks' return between growth
// and yield, never its total.
export const openingDeductions: Deductions = { dividends: 0.02, fees: 0.002 };

export const sleeves = ["bonds", "stocks"] as const;

const zeroRebalancing: Across = { bonds: 0, portfolio: 0, stocks: 0 };

// What a linked saving grows at from its Portfolio Performance
// securities account's own holdings under the CMA method, or why it
// falls back to the global plan rate. Along a glide path, the account
// keeps its own within-sleeve mix while its stocks/bonds split follows
// the global glide path year by year. Under Lower of the two, the
// winning house is locked once at the household's own opening split
// before switching to the account's holdings.
export function accountGrowthOf(
  sources: AccountGrowthSources,
  plan: Pick<Plan, "born" | "from" | "years">,
  portfolio: string,
): AccountGrowth {
  const {
    bny,
    bnyMappings,
    cma,
    cmaMode,
    curve,
    deductions,
    glide,
    mappings,
    rateSet,
    targets,
  } = sources;
  if (rateSet !== "cma") {
    return { kind: "fallback", reason: "Custom rates are live" };
  }
  if (targets === null) {
    return { kind: "fallback", reason: "No target allocation is synced" };
  }
  const accountTargets = accountTargetsOf(targets, portfolio);
  if (accountTargets === null) {
    return {
      kind: "fallback",
      reason: "No categorised holdings synced from Portfolio",
    };
  }
  const mode: CmaMode = cmaMode ?? "blackrock";
  const active = activeVintages(mode, cma, bny ?? null);
  if ("short" in active) {
    return { kind: "fallback", reason: active.short };
  }
  let lockedHouse: CmaHouse | undefined;
  if (mode === "lower") {
    const openingBonds = bondsAt(glide, ageIn(plan.from, plan));
    const openingSplit =
      openingBonds === null ? null : { stocks: 1 - openingBonds };
    const resolved = lowerHouseOf(sources, openingSplit);
    if (typeof resolved !== "string") {
      return { kind: "fallback", reason: resolved.short };
    }
    lockedHouse = resolved;
  }
  const hasRisks = active.every(hasHouseRisks);
  const accountSources: CmaSources = {
    ...(bny !== undefined && { bny }),
    ...(bnyMappings !== undefined && { bnyMappings }),
    cma,
    cmaMode: mode,
    curve,
    deductions,
    mappings,
    targets: accountTargets,
  };
  if (glide.length === 0) {
    const evaluated = evaluateAtSplit(accountSources, null, {
      hasRisks,
      lockedHouse,
    });
    return evaluated.kind === "fallback"
      ? evaluated
      : {
          kind: "bespoke",
          rate: { rate: evaluated.rate },
          ...(evaluated.spread !== undefined && {
            spread: { rate: evaluated.spread },
          }),
          stocks: evaluated.stocks,
        };
  }
  return glidedAccountGrowth(accountSources, {
    glide,
    hasRisks,
    lockedHouse,
    plan,
  });
}

// A synthetic target allocation weighted by one Portfolio Performance
// securities account's own holdings across the categories, normalised
// so positive shares sum to exact 1 in deterministic id order while
// preserving category order, or null where there is no target
// allocation, the account name is blank, or the account holds no
// positive categorised value.
export function accountTargetsOf(
  targets: null | Targets,
  portfolio: string,
): null | Targets {
  const target = portfolio.trim();
  if (targets === null || target === "") {
    return null;
  }
  const held = targets.categories.map((category) => ({
    category,
    value: (category.accounts ?? []).reduce(
      (sum, entry) =>
        entry.name.trim() === target ? sum + Math.max(0, entry.value) : sum,
      0,
    ),
  }));
  const total = held.reduce((sum, { value }) => sum + value, 0);
  if (total <= 0) {
    return null;
  }
  const positive = held
    .filter(({ value }) => value > 0)
    .toSorted((one, other) => one.category.id.localeCompare(other.category.id));
  const shares = new Map<string, number>();
  let running = 0;
  for (const [index, { category, value }] of positive.entries()) {
    const share =
      index === positive.length - 1
        ? Math.min(1, Math.max(0, 1 - running))
        : value / total;
    running += share;
    shares.set(category.id, share);
  }
  return {
    ...targets,
    categories: targets.categories.map((category) => ({
      ...category,
      share: shares.get(category.id) ?? 0,
    })),
  };
}

// Equal-mean twenty-year gross returns, rebalancing, net rates, and
// derived portfolio results across BlackRock and BNY from a validated
// cross-house comparison.
export function averageRatesOf(
  compared: ComparedHouses,
  deductions: Deductions,
): {
  readonly gross20: Across;
  readonly rates: Rates;
  readonly rebalancing: Across;
  readonly results: ReturnType<typeof resultsOf>;
} {
  const { bonds, stocks } = compared.blackrock.held;
  const gross20Stocks =
    (compared.blackrock.gross20.stocks + compared.bny.gross20.stocks) / 2;
  const gross20Bonds =
    (compared.blackrock.gross20.bonds + compared.bny.gross20.bonds) / 2;
  const gross20: Across = {
    bonds: gross20Bonds,
    portfolio: stocks.share * gross20Stocks + bonds.share * gross20Bonds,
    stocks: gross20Stocks,
  };
  const rebalancing: Across = {
    bonds:
      (compared.rebalancing.blackrock.bonds + compared.rebalancing.bny.bonds) /
      2,
    portfolio:
      (compared.rebalancing.blackrock.portfolio +
        compared.rebalancing.bny.portfolio) /
      2,
    stocks:
      (compared.rebalancing.blackrock.stocks +
        compared.rebalancing.bny.stocks) /
      2,
  };
  const rates: Rates = {
    bonds: gross20Bonds - deductions.fees,
    dividends: deductions.dividends,
    inflation: compared.blackrock.planInflation,
    stocks: gross20Stocks - deductions.fees - deductions.dividends,
  };
  return {
    gross20,
    rates,
    rebalancing,
    results: resultsOf(rates, compared.allocation, rebalancing.portfolio),
  };
}

// The return a vintage expects of each sleeve, blended by the target
// allocation: each category with a share of the whole weighted by its
// share of its sleeve, at the return of the class it is mapped onto,
// which says the sleeve. A category asking for nothing is left out,
// mapped or not, since it weighs nothing. A class hedged to sterling is
// blended at the return of the class it hedges, and what the hedging
// moves is kept apart as the adjustment, so the screen can show it, the
// two adding up to the class's own return. Bonds nothing blends into,
// as in an allocation all in equities, stand in at the first of the
// house's global bond classes the vintage prices, the whole of the
// sleeve and none of the whole. Any other sleeve nothing blends into
// stands in at the other sleeve's return with no parts and none of the
// whole, so the rate it gives the plan weighs nothing in what the plan
// earns, and the screen, finding no parts, shows it as empty. There is
// no blend without a target allocation, with a category asking for a
// share and mapped onto no class, or onto one the vintage does not
// price, or with nothing asking for a share at all, and each is said in
// words naming what is missing, since the screen says why.
export function blendsOf(
  cma: Cma,
  {
    house = "blackrock",
    mappings,
    targets,
  }: {
    readonly house?: CmaHouse;
    readonly mappings: readonly Mapping[];
    readonly targets: null | Targets;
  },
): Blends {
  if (targets === null) {
    return { short: "No target allocation is synced to weight the CMA by" };
  }
  const asked = targets.categories.filter(({ share }) => share > 0);
  const named = new Map(cma.assets.map((asset) => [asset.name, asset]));
  const pricedFor = new Map(
    mappings.flatMap(({ asset, category }) => {
      const found = named.get(asset);
      return found === undefined ? [] : [[category, found] as const];
    }),
  );
  const priced = asked.flatMap((category) => {
    const asset = pricedFor.get(category.id);
    return asset === undefined ? [] : [{ asset, category }];
  });
  const missing = asked.filter(
    (category) => !priced.some((part) => part.category === category),
  );
  const unmapped = missing.filter(
    ({ id }) => !mappings.some(({ category }) => category === id),
  );
  const label = houseLabel(house);
  if (unmapped.length > 0) {
    return {
      short: `${listed.format(unmapped.map(({ name }) => name))} ${unmapped.length === 1 ? "has" : "have"} no ${label} CMA class`,
    };
  }
  if (missing.length > 0) {
    return {
      short: `${listed.format(missing.map(({ name }) => name))} ${missing.length === 1 ? "is" : "are"} mapped onto a class the ${vintageName(cma, house)} ${label} CMA does not price`,
    };
  }
  const bySleeve = Object.groupBy(priced, ({ asset }) => asset.sleeve);
  const bonds = blendOf(bySleeve.bonds ?? [], named);
  const stocks = blendOf(bySleeve.stocks ?? [], named);
  const standIn = stocks ?? bonds;
  if (standIn === undefined) {
    return { short: "Nothing in the target allocation asks for a share" };
  }
  const empty = { ...standIn, parts: [], share: 0 };
  return {
    bonds: bonds ?? bondsStandIn(named, house) ?? empty,
    stocks: stocks ?? empty,
  };
}

// Resolves each category mapped onto a class the vintage prices to that
// class's sleeve. Unmapped or unpriced categories are omitted, and an
// absent vintage yields an empty map.
export function categorySleevesOf(
  cma: Cma | null,
  mappings: readonly Mapping[],
): ReadonlyMap<string, Sleeve> {
  if (cma === null) {
    return new Map();
  }
  const byAsset = new Map(cma.assets.map(({ name, sleeve }) => [name, sleeve]));
  return new Map(
    mappings.flatMap(({ asset, category }) => {
      const sleeve = byAsset.get(asset);
      return sleeve === undefined ? [] : [[category, sleeve] as const];
    }),
  );
}

// The rates the plan runs on when they are derived from a vintage:
// stocks growing at their blend's return in all less the fees and the
// yield split out, which is their dividend yield, bonds at theirs less
// the fees, and the inflation given, which is the curve's.
export function cmaRates(
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
  { dividends, fees }: Deductions,
  inflation: number,
): Rates {
  return {
    bonds: bonds.rate + bonds.hedging - fees,
    dividends,
    inflation,
    stocks: stocks.rate + stocks.hedging - fees - dividends,
  };
}

// Evaluates both houses together on the common twenty-year plan
// inflation basis, enforcing per-category sleeve consistency, bond
// stand-in parity, and partial-risk symmetry (rebalancing and
// volatility are included only when both houses provide valid risk).
export function comparedHousesOf(
  sources: CmaSources,
  split: Allocation | null = null,
): ComparedHouses | Shortfall {
  const dual = dualBlendsOf(sources);
  if ("short" in dual) {
    return dual;
  }
  if (sources.curve === null) {
    return { short: "No inflation curve is pulled" };
  }
  if (split !== null) {
    const unheld = unheldBy(dual.blackrock.blends, split);
    if (unheld.length > 0) {
      return {
        short: `The glide path holds ${listed.format(unheld)} the target allocation holds none of, so nothing says what they return`,
      };
    }
  }
  const blackrock = evaluateBlends("blackrock", dual.blackrock, {
    curve: sources.curve,
    deductions: sources.deductions,
    split,
  });
  const bny = evaluateBlends("bny", dual.bny, {
    curve: sources.curve,
    deductions: sources.deductions,
    split,
  });
  const hasBothRisks = !("short" in blackrock.risk) && !("short" in bny.risk);
  const rebalancing = {
    blackrock: hasBothRisks ? blackrock.rebalancing : zeroRebalancing,
    bny: hasBothRisks ? bny.rebalancing : zeroRebalancing,
  };
  const volatility = {
    blackrock: hasBothRisks ? blackrock.statedVolatility : null,
    bny: hasBothRisks ? bny.statedVolatility : null,
  };
  const real = {
    blackrock: resultsOf(
      blackrock.rates,
      blackrock.allocation,
      rebalancing.blackrock.portfolio,
    ).real,
    bny: resultsOf(bny.rates, bny.allocation, rebalancing.bny.portfolio).real,
  };
  const lowerHouse: CmaHouse =
    real.blackrock.portfolio <= real.bny.portfolio ? "blackrock" : "bny";
  return {
    allocation: blackrock.allocation,
    blackrock,
    bny,
    hasBothRisks,
    lowerHouse,
    real,
    rebalancing,
    volatility,
  };
}

// What the household's latest CMA source(s) give the plan to run on
// under the active CMA mode: BlackRock (20y), BNY (10y re-expressed
// onto the 20y inflation basis), the equal average of the two, or
// whichever house gives the lower portfolio real return. Under Lower of
// the two, passing lockedHouse overrides only which house is selected,
// never two-house validation or partial-risk symmetry.
export function derivedSet(
  sources: CmaSources,
  split: Allocation | null = null,
  lockedHouse?: CmaHouse,
): DerivedSet | Shortfall {
  const mode: CmaMode = sources.cmaMode ?? "blackrock";
  switch (mode) {
    case "average": {
      const compared = comparedHousesOf(sources, split);
      if ("short" in compared) {
        return compared;
      }
      const { rates, rebalancing } = averageRatesOf(
        compared,
        sources.deductions,
      );
      return {
        allocation: compared.allocation,
        rates,
        rebalancing: rebalancing.portfolio,
      };
    }
    case "blackrock":
    case "bny": {
      const evaluated = houseEvaluationOf(mode, sources, split);
      if ("short" in evaluated) {
        return evaluated;
      }
      return {
        allocation: evaluated.allocation,
        rates: evaluated.rates,
        rebalancing: evaluated.rebalancing.portfolio,
      };
    }
    case "lower": {
      const compared = comparedHousesOf(sources, split);
      if ("short" in compared) {
        return compared;
      }
      const winner = lockedHouse ?? compared.lowerHouse;
      const chosen = compared[winner];
      return {
        allocation: compared.allocation,
        rates: chosen.rates,
        rebalancing: compared.rebalancing[winner].portfolio,
      };
    }
  }
}

// The two blends held in the shares of a split rather than the target
// allocation's, each sleeve blended as it was within itself, as the plan
// holds them along a glide path.
export function heldAt(
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
  { stocks: share }: Allocation,
): { readonly bonds: Blend; readonly stocks: Blend } {
  return {
    bonds: { ...bonds, share: 1 - share },
    stocks: { ...stocks, share },
  };
}

// Evaluates one CMA house on the common twenty-year plan inflation
// basis, at the target allocation's split or a given split.
export function houseEvaluationOf(
  house: CmaHouse,
  sources: CmaSources,
  split: Allocation | null = null,
): HouseEvaluation | Shortfall {
  const vintages = house === "bny" ? (sources.bny ?? null) : sources.cma;
  if (vintages === null) {
    return { short: `No ${houseLabel(house)} CMA is pulled` };
  }
  const blends = blendsOf(vintages.latest, {
    house,
    mappings: house === "bny" ? (sources.bnyMappings ?? []) : sources.mappings,
    targets: sources.targets,
  });
  if ("short" in blends) {
    return blends;
  }
  if (sources.curve === null) {
    return { short: "No inflation curve is pulled" };
  }
  if (split !== null) {
    const unheld = unheldBy(blends, split);
    if (unheld.length > 0) {
      return {
        short: `The glide path holds ${listed.format(unheld)} the target allocation holds none of, so nothing says what they return`,
      };
    }
  }
  return evaluateBlends(
    house,
    { blends, cma: vintages.latest },
    { curve: sources.curve, deductions: sources.deductions, split },
  );
}

// Human-readable name for a CMA publisher.
export function houseLabel(house: CmaHouse): string {
  return house === "bny" ? "BNY" : "BlackRock";
}

// Which house yields the lower portfolio real return at the split given
// (or the target allocation split when null), breaking exact ties in
// favour of BlackRock.
export function lowerHouseOf(
  sources: CmaSources,
  split: Allocation | null = null,
): CmaHouse | Shortfall {
  const compared = comparedHousesOf(sources, split);
  return "short" in compared ? compared : compared.lowerHouse;
}

// What rebalancing yearly to the target allocation's weights earns over
// a blend of the classes' returns, for each sleeve and the portfolio,
// each a fraction a year: half the gap between the classes' variances in
// their weights and the portfolio's, the second-order term a linear
// blend of geometric returns leaves out, since what a class compounds
// to is less than its average year by half its variance and a portfolio
// held to its weights strays less than its classes do. Each house quotes
// each class's return geometric, what it compounds to over its horizon,
// so the blends are a shade under what a portfolio holding the classes
// earns, and this is the shade. Each sleeve earns it within itself, as
// its classes are rebalanced to their weights, and the portfolio earns
// the sleeves' in their shares and, between the two, half the gap
// between the sleeves' variances in their shares and the portfolio's,
// which is half their shares' product times how far apart the two move.
// The variances are the ones spreadOf reads for how far the portfolio
// strays, so the plan rate and its spread are read from the same
// figures. A sleeve nothing blends into earns nothing and weighs
// nothing, so it adds nothing.
export function rebalancingOf(
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
  risk: SleeveRisk,
): Across {
  const within = (blend: Blend, strays: number): number =>
    (blend.parts
      .filter(isRisked)
      .reduce(
        (sum, { asset, weight }) => sum + weight * asset.risk.volatility ** 2,
        0,
      ) -
      strays ** 2) /
    2;
  const sleeves = {
    bonds: within(bonds, risk.bonds),
    stocks: within(stocks, risk.stocks),
  };
  return {
    ...sleeves,
    portfolio:
      stocks.share * sleeves.stocks +
      bonds.share * sleeves.bonds +
      (stocks.share *
        bonds.share *
        (risk.stocks ** 2 +
          risk.bonds ** 2 -
          2 * risk.correlation * risk.stocks * risk.bonds)) /
        2,
  };
}

// How far the two sleeves of a vintage's blends stray, and how they move
// together. For a vintage carrying an exact pairwise correlation matrix
// (BNY), each pair reads its published correlation directly with
// identical classes fixed at 1. For a two-factor vintage (BlackRock),
// each class is read as moving with government bonds and equities in
// the measure those correlations make, and two classes as moving
// together as far as what they share of the two does. A sleeve strays
// by nothing at the least and the two move together no more than wholly
// either way.
export function riskOf(
  cma: Cma,
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
  house: CmaHouse = "blackrock",
): Shortfall | SleeveRisk {
  const label = houseLabel(house);
  const name = vintageName(cma, house);
  if (cma.assets.every(({ risk }) => risk === undefined)) {
    return {
      short: `The ${name} ${label} CMA was pulled before its volatilities were read`,
    };
  }
  const parts = [...stocks.parts, ...bonds.parts];
  const unrisked = parts.filter((part) => !isRisked(part));
  if (unrisked.length > 0) {
    const names = new Set(unrisked.map(({ asset }) => asset.name));
    return {
      short: `The ${name} ${label} CMA gives ${listed.format(names)} no volatility`,
    };
  }
  const inStocks = stocks.parts.filter(isRisked);
  const inBonds = bonds.parts.filter(isRisked);
  if (cma.correlations !== undefined) {
    const matrixRisk = matrixRiskOf(cma.assets, cma.correlations, {
      bonds: inBonds,
      stocks: inStocks,
    });
    if (matrixRisk === null) {
      return {
        short: `The ${name} ${label} CMA gives an incomplete correlation matrix`,
      };
    }
    return matrixRisk;
  }
  const { correlation } = cma;
  if (correlation === undefined) {
    return {
      short: `The ${name} ${label} CMA does not say how bonds and equities move together`,
    };
  }
  const unfactored = [...inStocks, ...inBonds].filter(
    (part) => !isFactored(part),
  );
  if (unfactored.length > 0) {
    const names = new Set(unfactored.map(({ asset }) => asset.name));
    return {
      short: `The ${name} ${label} CMA gives ${listed.format(names)} no correlation with bonds and equities`,
    };
  }
  const factoredStocks = inStocks.filter(isFactored);
  const factoredBonds = inBonds.filter(isFactored);
  const covariance = (
    from: readonly FactoredPart[],
    to: readonly FactoredPart[],
  ): number =>
    from
      .flatMap((first) =>
        to.map(
          (second) =>
            first.weight *
            second.weight *
            first.asset.risk.volatility *
            second.asset.risk.volatility *
            sharedBy(first, second, correlation),
        ),
      )
      .reduce((sum, part) => sum + part, 0);
  return sleeveRiskFrom(
    covariance(factoredStocks, factoredStocks),
    covariance(factoredBonds, factoredBonds),
    covariance(factoredStocks, factoredBonds),
  );
}

// Categories whose mapped classes are priced in both houses onto
// opposite sleeves. Categories unmapped or unpriced in either house are
// never flagged.
export function sleeveConflictsOf(
  categories: readonly Target[],
  primary: { readonly cma: Cma | null; readonly mappings: readonly Mapping[] },
  other: { readonly cma: Cma | null; readonly mappings: readonly Mapping[] },
): readonly {
  readonly category: Target;
  readonly otherSleeve: Sleeve;
  readonly sleeve: Sleeve;
}[] {
  const primarySleeves = categorySleevesOf(primary.cma, primary.mappings);
  const otherSleeves = categorySleevesOf(other.cma, other.mappings);
  return categories.flatMap((category) => {
    const sleeve = primarySleeves.get(category.id);
    const otherSleeve = otherSleeves.get(category.id);
    return sleeve !== undefined &&
      otherSleeve !== undefined &&
      sleeve !== otherSleeve
      ? [{ category, otherSleeve, sleeve }]
      : [];
  });
}

// How far the plan's rates stray in a year, as the futures of the chance
// of success are drawn: its portfolio as far as the active CMA mode's
// sleeves stray, blended by the target allocation and held in the split
// the plan runs on, and its prices by the standing figure for them,
// each drawn in logs about the rate it strays from. Under custom rates
// and Lower of the two, the risk-only conservative volatility
// max(sigma_BR, sigma_BNY) is taken without requiring a curve.
export function spreadOf(
  sources: SpreadSources,
  derived: DerivedSet,
  lockedHouse?: CmaHouse,
): Shortfall | Spread {
  const mode: CmaMode = sources.cmaMode ?? "blackrock";
  return mode === "blackrock" || mode === "bny"
    ? singleHouseSpread(mode, sources, derived)
    : dualHouseSpread(sources, derived, lockedHouse);
}

// How far stocks' return in all moved from the previous vintage to the
// latest, under the target allocation and the mappings as they are now,
// so it is the move the new vintage made and nothing else; the fees and
// the yield come off both alike, so they are left out. None before a
// second vintage is pulled, while either makes no blend, or while
// nothing in the target allocation blends into stocks.
export function stocksMoved(
  { latest, previous }: Vintages,
  targets: null | Targets,
  mappings: readonly Mapping[],
): null | number {
  if (previous === null) {
    return null;
  }
  const now = blendsOf(latest, { mappings, targets });
  const then = blendsOf(previous, { mappings, targets });
  if ("short" in now || "short" in then || now.stocks.parts.length === 0) {
    return null;
  }
  return (
    now.stocks.rate +
    now.stocks.hedging -
    then.stocks.rate -
    then.stocks.hedging
  );
}

// Positive-share categories that have no mapping or are mapped onto a
// class the house's latest CMA does not price, or 0 while either the
// vintage or target allocation is absent.
export function unmappedCountOf(
  cma: Cma | null,
  {
    mappings,
    targets,
  }: {
    readonly mappings: readonly Mapping[];
    readonly targets: null | Targets;
  },
): number {
  if (cma === null || targets === null) {
    return 0;
  }
  const sleeves = categorySleevesOf(cma, mappings);
  return targets.categories.filter(
    ({ id, share }) => share > 0 && !sleeves.has(id),
  ).length;
}

// Whether a CMA mode reads BlackRock's assumptions.
export function usesBlackRock(mode: CmaMode): boolean {
  return mode !== "bny";
}

// Whether a CMA mode reads BNY Investments' assumptions.
export function usesBny(mode: CmaMode): boolean {
  return mode !== "blackrock";
}

// A vintage by its short label, as a figure names it: "Aug 2026" for
// BlackRock's quarterly edition and "2026" for BNY's annual edition.
export function vintageMonth(
  { vintage }: Cma,
  house: CmaHouse = "blackrock",
): string {
  return house === "bny"
    ? String(vintage.year)
    : `${monthName(vintage.month, "short")} ${String(vintage.year)}`;
}

// A vintage by its full label: "August 2026" for BlackRock's quarterly
// edition and "2026" for BNY's annual edition.
export function vintageName(
  { vintage }: Cma,
  house: CmaHouse = "blackrock",
): string {
  return house === "bny"
    ? String(vintage.year)
    : `${monthName(vintage.month, "long")} ${String(vintage.year)}`;
}

// Collects the active vintage(s) required by a CMA mode, or returns
// the first missing house's shortfall.
function activeVintages(
  mode: CmaMode,
  cma: null | Vintages,
  bny: null | Vintages,
): readonly Cma[] | Shortfall {
  const vintages: Cma[] = [];
  if (usesBlackRock(mode)) {
    if (cma === null) {
      return { short: "No BlackRock CMA is pulled" };
    }
    vintages.push(cma.latest);
  }
  if (usesBny(mode)) {
    if (bny === null) {
      return { short: "No BNY CMA is pulled" };
    }
    vintages.push(bny.latest);
  }
  return vintages;
}

// A sleeve's blend of the categories in it, or none for a sleeve none
// is in.
function blendOf(
  priced: readonly { readonly asset: Asset; readonly category: Target }[],
  named: ReadonlyMap<string, Asset>,
): Blend | undefined {
  const share = priced.reduce((sum, { category }) => sum + category.share, 0);
  if (share === 0) {
    return undefined;
  }
  const parts = priced.map((part) => ({
    ...part,
    weight: part.category.share / share,
  }));
  return {
    hedging: parts.reduce(
      (sum, { asset, weight }) =>
        sum + weight * (asset.rate - unhedgedOf(asset, named)),
      0,
    ),
    parts,
    rate: parts.reduce(
      (sum, { asset, weight }) => sum + weight * unhedgedOf(asset, named),
      0,
    ),
    share,
  };
}

// The 10y -> 20y inflation scaling factor for BNY, or 1 when custom
// rates are live or no curve is provided.
function bnyScaleOf(
  curve: Curve | null | undefined,
  rateSet: RateSet | undefined,
): number {
  if (rateSet === "custom" || curve === undefined || curve === null) {
    return 1;
  }
  return (
    (1 + inflationOf(curve, horizon).rate) /
    (1 + inflationOf(curve, houseHorizon.bny).rate)
  );
}

// Bonds standing in at the first of the house's global bond classes the
// vintage prices, the whole of the sleeve and none of the whole, or
// none where it prices none of them. Where the vintage says how far any
// class strays, only a class it says it of stands in, so standing in
// never leaves the plan without the risk it had.
function bondsStandIn(
  named: ReadonlyMap<string, Asset>,
  house: CmaHouse,
): Blend | undefined {
  const isRiskRead = [...named.values()].some(({ risk }) => risk !== undefined);
  const asset = globalBondsByHouse[house]
    .map((name) => named.get(name))
    .find(
      (each) => each !== undefined && (each.risk !== undefined || !isRiskRead),
    );
  if (asset === undefined) {
    return undefined;
  }
  const rate = unhedgedOf(asset, named);
  return {
    hedging: asset.rate - rate,
    parts: [{ asset, weight: 1 }],
    rate,
    share: 0,
  };
}

// Validates both houses are pulled, both blend, every positive-share
// category resolves to the same sleeve in both houses, and both agree
// on whether bonds have a stand-in class.
function dualBlendsOf({
  bny,
  bnyMappings,
  cma,
  mappings,
  targets,
}: Pick<
  SpreadSources,
  "bny" | "bnyMappings" | "cma" | "mappings" | "targets"
>): DualBlends | Shortfall {
  if (cma === null) {
    return { short: "No BlackRock CMA is pulled" };
  }
  const bnyVintages = bny ?? null;
  if (bnyVintages === null) {
    return { short: "No BNY CMA is pulled" };
  }
  if (targets === null) {
    return { short: "No target allocation is synced to weight the CMA by" };
  }
  const brBlends = blendsOf(cma.latest, {
    house: "blackrock",
    mappings,
    targets,
  });
  if ("short" in brBlends) {
    return brBlends;
  }
  const bnyList = bnyMappings ?? [];
  const bnyBlends = blendsOf(bnyVintages.latest, {
    house: "bny",
    mappings: bnyList,
    targets,
  });
  if ("short" in bnyBlends) {
    return bnyBlends;
  }
  const parity = sleeveParityOf(
    targets,
    { blends: brBlends, cma: cma.latest, mappings },
    { blends: bnyBlends, cma: bnyVintages.latest, mappings: bnyList },
  );
  if (parity !== null) {
    return parity;
  }
  return {
    blackrock: { blends: brBlends, cma: cma.latest },
    bny: { blends: bnyBlends, cma: bnyVintages.latest },
  };
}

// Dual-house log spread for spreadOf in Average or Lower modes.
function dualHouseSpread(
  sources: SpreadSources,
  { allocation, rates, rebalancing }: DerivedSet,
  lockedHouse: CmaHouse | undefined,
): Shortfall | Spread {
  const dual = dualBlendsOf(sources);
  if ("short" in dual) {
    return dual;
  }
  const brRisk = riskOf(dual.blackrock.cma, dual.blackrock.blends, "blackrock");
  if ("short" in brRisk) {
    return brRisk;
  }
  const bnyRisk = riskOf(dual.bny.cma, dual.bny.blends, "bny");
  if ("short" in bnyRisk) {
    return bnyRisk;
  }
  const unheld = unheldBy(dual.blackrock.blends, allocation);
  if (unheld.length > 0) {
    return {
      short: `The plan holds ${listed.format(unheld)} the target allocation holds none of, so nothing says how far they stray`,
    };
  }
  const brVol = portfolioVolatility(brRisk, allocation);
  const bnyVol =
    bnyScaleOf(sources.curve, sources.rateSet) *
    portfolioVolatility(bnyRisk, allocation);
  let stated: number;
  if (sources.cmaMode === "average") {
    stated = (brVol + bnyVol) / 2;
  } else if (sources.rateSet === "custom") {
    stated = Math.max(brVol, bnyVol);
  } else {
    const winner =
      lockedHouse ??
      lowerHouseOf(
        {
          ...sources,
          curve: sources.curve ?? null,
          deductions: sources.deductions ?? openingDeductions,
        },
        allocation,
      );
    if (typeof winner !== "string") {
      return winner;
    }
    stated = winner === "bny" ? bnyVol : brVol;
  }
  return {
    inflation: loggedSpread(rates.inflation, inflationSpread),
    rate: loggedSpread(planRate(rates, allocation, rebalancing), stated),
  };
}

// Evaluates one split for a linked portfolio account, guarding against
// total loss or missing volatility in a risked vintage.
function evaluateAtSplit(
  sources: CmaSources,
  bonds: null | number,
  {
    hasRisks,
    lockedHouse,
  }: { readonly hasRisks: boolean; readonly lockedHouse: CmaHouse | undefined },
): EvaluatedSplit {
  const split = bonds === null ? null : { stocks: 1 - bonds };
  const derived = derivedSet(sources, split, lockedHouse);
  if ("short" in derived) {
    return {
      kind: "fallback",
      reason: derived.short.replace(
        /^The glide path holds (.+) the target allocation holds none of, so nothing says what they return$/,
        "Holds no $1 for the glide path",
      ),
    };
  }
  const rate = planRate(derived.rates, derived.allocation, derived.rebalancing);
  if (rate <= -1) {
    return { kind: "fallback", reason: rules.beyondLoss };
  }
  const spread = spreadOf({ ...sources, rateSet: "cma" }, derived, lockedHouse);
  if ("short" in spread) {
    return hasRisks
      ? { kind: "fallback", reason: spread.short }
      : { kind: "ok", rate, stocks: derived.allocation.stocks };
  }
  return {
    kind: "ok",
    rate,
    spread: spread.rate,
    stocks: derived.allocation.stocks,
  };
}

// Evaluates one house's validated blends on the common twenty-year plan
// inflation basis, short-circuiting BlackRock at scale = 1 for bit-for-
// bit invariance.
function evaluateBlends(
  house: CmaHouse,
  {
    blends,
    cma,
  }: {
    readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
    readonly cma: Cma;
  },
  {
    curve,
    deductions,
    split,
  }: {
    readonly curve: Curve;
    readonly deductions: Deductions;
    readonly split: Allocation | null;
  },
): HouseEvaluation {
  const held = split === null ? blends : heldAt(blends, split);
  const allocation: Allocation = { stocks: held.stocks.share };
  const planInflation = inflationOf(curve, horizon).rate;
  const horizonInflation =
    house === "blackrock"
      ? planInflation
      : inflationOf(curve, houseHorizon[house]).rate;
  const scale =
    house === "blackrock" ? 1 : (1 + planInflation) / (1 + horizonInflation);
  const gross = {
    bonds: blends.bonds.rate + blends.bonds.hedging,
    stocks: blends.stocks.rate + blends.stocks.hedging,
  };
  const gross20 =
    house === "blackrock"
      ? gross
      : {
          bonds: nominalRate(
            realRate(gross.bonds, horizonInflation),
            planInflation,
          ),
          stocks: nominalRate(
            realRate(gross.stocks, horizonInflation),
            planInflation,
          ),
        };
  const rates: Rates = {
    bonds: gross20.bonds - deductions.fees,
    dividends: deductions.dividends,
    inflation: planInflation,
    stocks: gross20.stocks - deductions.fees - deductions.dividends,
  };
  const risk = riskOf(cma, blends, house);
  const rawRebalancing =
    "short" in risk ? zeroRebalancing : rebalancingOf(held, risk);
  const rebalancing: Across =
    house === "blackrock"
      ? rawRebalancing
      : {
          bonds: scale * rawRebalancing.bonds,
          portfolio: scale * rawRebalancing.portfolio,
          stocks: scale * rawRebalancing.stocks,
        };
  let statedVolatility: null | number = null;
  if (!("short" in risk)) {
    const rawVol = portfolioVolatility(risk, allocation);
    statedVolatility = house === "blackrock" ? rawVol : scale * rawVol;
  }
  return {
    allocation,
    blends,
    gross,
    gross20,
    held,
    horizonInflation,
    house,
    planInflation,
    rates,
    rebalancing,
    risk,
    scale,
    statedVolatility,
  };
}

// Evaluates a linked portfolio account year by year along a glide path,
// memoising each distinct bond share along the curve.
function glidedAccountGrowth(
  sources: CmaSources,
  {
    glide,
    hasRisks,
    lockedHouse,
    plan,
  }: {
    readonly glide: readonly Anchor[];
    readonly hasRisks: boolean;
    readonly lockedHouse: CmaHouse | undefined;
    readonly plan: Pick<Plan, "born" | "from" | "years">;
  },
): AccountGrowth {
  const known = new Map<null | number, EvaluatedSplit>();
  const atYear = (year: number): EvaluatedSplit => {
    const bonds = bondsAt(glide, ageIn(year, plan));
    const cached = known.get(bonds);
    if (cached !== undefined) {
      return cached;
    }
    const evaluated = evaluateAtSplit(sources, bonds, {
      hasRisks,
      lockedHouse,
    });
    known.set(bonds, evaluated);
    return evaluated;
  };
  const now = atYear(plan.from);
  if (now.kind === "fallback") {
    return now;
  }
  const byYear: number[] = [];
  const spreadByYear: number[] = [];
  for (let offset = 0; offset < plan.years; offset += 1) {
    const year = atYear(plan.from + offset);
    if (year.kind === "fallback") {
      return year;
    }
    byYear.push(year.rate);
    if (year.spread !== undefined) {
      spreadByYear.push(year.spread);
    }
  }
  return {
    kind: "bespoke",
    rate: { byYear, rate: now.rate },
    ...(now.spread !== undefined && {
      spread: { byYear: spreadByYear, rate: now.spread },
    }),
    stocks: now.stocks,
  };
}

// Whether a vintage carries both correlations and at least one class
// volatility.
function hasHouseRisks(vintage: Cma): boolean {
  return (
    (vintage.correlations !== undefined || vintage.correlation !== undefined) &&
    vintage.assets.some(({ risk }) => risk !== undefined)
  );
}

// Whether a risked part also carries BlackRock's two factor
// correlations.
function isFactored(part: Risked): part is FactoredPart {
  const { bonds, stocks } = part.asset.risk;
  return (
    bonds !== undefined &&
    stocks !== undefined &&
    Number.isFinite(bonds) &&
    Number.isFinite(stocks)
  );
}

// Whether a part's class carries a finite non-negative volatility.
function isRisked(part: Part): part is Risked {
  return (
    part.asset.risk !== undefined &&
    Number.isFinite(part.asset.risk.volatility) &&
    part.asset.risk.volatility >= 0
  );
}

// Validates that a correlation matrix is square N x N matching assets
// with symmetric finite entries in [-1, 1] and computes sleeve risk in
// one pass, short-circuiting identical classes (i === j) to 1.
function matrixRiskOf(
  assets: readonly Asset[],
  matrix: readonly (readonly number[])[],
  {
    bonds,
    stocks,
  }: { readonly bonds: readonly Risked[]; readonly stocks: readonly Risked[] },
): null | SleeveRisk {
  const stockWeight = weightedRiskMap(stocks);
  const bondWeight = weightedRiskMap(bonds);
  const names = new Set(assets.map(({ name }) => name));
  if (
    matrix.length > assets.length ||
    [...stockWeight.keys(), ...bondWeight.keys()].some(
      (name) => !names.has(name),
    )
  ) {
    return null;
  }
  let stocksVar = 0;
  let bondsVar = 0;
  let crossCov = 0;
  for (const [rowIndex, rowAsset] of assets.entries()) {
    const row = matrix[rowIndex];
    if (row === undefined || row.length > assets.length) {
      return null;
    }
    const ws1 = stockWeight.get(rowAsset.name) ?? 0;
    const wb1 = bondWeight.get(rowAsset.name) ?? 0;
    for (const [colIndex, colAsset] of assets.entries()) {
      const entry = row[colIndex];
      const opposite = matrix[colIndex]?.[rowIndex];
      if (
        entry === undefined ||
        opposite === undefined ||
        !Number.isFinite(entry) ||
        entry < -1 ||
        entry > 1 ||
        Math.abs(entry - opposite) > 1e-9
      ) {
        return null;
      }
      const pair = rowIndex === colIndex ? 1 : entry;
      const ws2 = stockWeight.get(colAsset.name) ?? 0;
      const wb2 = bondWeight.get(colAsset.name) ?? 0;
      stocksVar += ws1 * ws2 * pair;
      bondsVar += wb1 * wb2 * pair;
      crossCov += ws1 * wb2 * pair;
    }
  }
  return sleeveRiskFrom(stocksVar, bondsVar, crossCov);
}

// Stated annual portfolio volatility at a stocks/bonds split.
function portfolioVolatility(
  risk: SleeveRisk,
  { stocks: share }: Allocation,
): number {
  const variance =
    share ** 2 * risk.stocks ** 2 +
    (1 - share) ** 2 * risk.bonds ** 2 +
    2 * share * (1 - share) * risk.correlation * risk.stocks * risk.bonds;
  return Math.sqrt(Math.max(0, variance));
}

// How far two parts' classes move together: wholly for one class, and
// for two, as far as what each shares of government bonds and equities
// does, those two moving together by the correlation given. Each class
// is read as so much of each of the two, worked back from its
// correlations with them, and the measures of one class are met with
// the other's.
function sharedBy(
  first: FactoredPart,
  second: FactoredPart,
  correlation: number,
): number {
  if (first.asset === second.asset) {
    return 1;
  }
  const measuresOf = ({
    asset: { risk },
  }: FactoredPart): { readonly bonds: number; readonly stocks: number } => ({
    bonds: (risk.bonds - correlation * risk.stocks) / (1 - correlation ** 2),
    stocks: (risk.stocks - correlation * risk.bonds) / (1 - correlation ** 2),
  });
  const one = measuresOf(first);
  const other = measuresOf(second);
  return (
    one.bonds * other.bonds +
    one.stocks * other.stocks +
    correlation * (one.bonds * other.stocks + one.stocks * other.bonds)
  );
}

// Single-house log spread for spreadOf in BlackRock or BNY mode.
function singleHouseSpread(
  house: CmaHouse,
  sources: SpreadSources,
  { allocation, rates, rebalancing }: DerivedSet,
): Shortfall | Spread {
  const vintages = house === "bny" ? (sources.bny ?? null) : sources.cma;
  if (vintages === null) {
    return { short: `No ${houseLabel(house)} CMA is pulled` };
  }
  const blends = blendsOf(vintages.latest, {
    house,
    mappings: house === "bny" ? (sources.bnyMappings ?? []) : sources.mappings,
    targets: sources.targets,
  });
  if ("short" in blends) {
    return blends;
  }
  const risk = riskOf(vintages.latest, blends, house);
  if ("short" in risk) {
    return risk;
  }
  const unheld = unheldBy(blends, allocation);
  if (unheld.length > 0) {
    return {
      short: `The plan holds ${listed.format(unheld)} the target allocation holds none of, so nothing says how far they stray`,
    };
  }
  const raw = portfolioVolatility(risk, allocation);
  const stated =
    house === "bny" ? bnyScaleOf(sources.curve, sources.rateSet) * raw : raw;
  return {
    inflation: loggedSpread(rates.inflation, inflationSpread),
    rate: loggedSpread(planRate(rates, allocation, rebalancing), stated),
  };
}

// Checks that every positive-share category resolves to the same sleeve
// in both houses and that both agree on whether bonds have a stand-in.
function sleeveParityOf(
  targets: Targets,
  blackrock: {
    readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
    readonly cma: Cma;
    readonly mappings: readonly Mapping[];
  },
  bny: {
    readonly blends: { readonly bonds: Blend; readonly stocks: Blend };
    readonly cma: Cma;
    readonly mappings: readonly Mapping[];
  },
): null | Shortfall {
  const mismatched = sleeveConflictsOf(
    targets.categories.filter(({ share }) => share > 0),
    blackrock,
    bny,
  );
  if (mismatched.length > 0) {
    return {
      short: `${listed.format(mismatched.map(({ category }) => category.name))} ${mismatched.length === 1 ? "is" : "are"} mapped to different sleeves in BlackRock and BNY`,
    };
  }
  if (
    blackrock.blends.bonds.parts.length > 0 !==
    bny.blends.bonds.parts.length > 0
  ) {
    return {
      short: "Only one of BlackRock and BNY prices a stand-in bond class",
    };
  }
  return null;
}

// Converts sleeve variances and cross-covariance into a clamped
// SleeveRisk.
function sleeveRiskFrom(
  stocksVar: number,
  bondsVar: number,
  crossCov: number,
): SleeveRisk {
  const strays = {
    bonds: Math.sqrt(Math.max(0, bondsVar)),
    stocks: Math.sqrt(Math.max(0, stocksVar)),
  };
  return {
    ...strays,
    correlation:
      strays.bonds === 0 || strays.stocks === 0
        ? 0
        : Math.min(1, Math.max(-1, crossCov / (strays.bonds * strays.stocks))),
  };
}

// The return of the class a class hedges to sterling, or the class's
// own for one hedging nothing or a class the vintage does not price.
function unhedgedOf(
  { hedges, rate }: Asset,
  named: ReadonlyMap<string, Asset>,
): number {
  return named.get(hedges ?? "")?.rate ?? rate;
}

// The sleeves a split holds some of that nothing in the target
// allocation blends into and no class stands in for, by name.
function unheldBy(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  { stocks: share }: Allocation,
): string[] {
  return [
    ...(share > 0 && blends.stocks.parts.length === 0 ? ["stocks"] : []),
    ...(share < 1 && blends.bonds.parts.length === 0 ? ["bonds"] : []),
  ];
}

// Sums each asset's weight times volatility within a sleeve so repeated
// categories mapped to the same class combine cleanly.
function weightedRiskMap(
  parts: readonly Risked[],
): ReadonlyMap<string, number> {
  const weights = new Map<string, number>();
  for (const { asset, weight } of parts) {
    weights.set(
      asset.name,
      (weights.get(asset.name) ?? 0) + weight * asset.risk.volatility,
    );
  }
  return weights;
}
