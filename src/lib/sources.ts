import type { Household } from "@/data/household";
import type { Month } from "@/data/schedule";

import { usesBlackRock, usesBny } from "@/data/cma";
import { cutOf, formatDay, monthIn, monthsBetween } from "@/lib/months";

// The freshness dates read from the household's owned portfolio file:
// its latest security quote, its latest transaction, and the day it was
// saved.
export interface PortfolioFreshness {
  readonly latestQuoteDate: null | string;
  readonly latestTransactionDate: null | string;
  readonly savedOn: string;
}

// A source the month end offers to check before the balances, and
// whether a newer one than the household holds should be out by now.
interface Source {
  readonly isStale: boolean;
  readonly source: "bny" | "cma" | "curve" | "housePrices" | "portfolio";
}

// The portfolio file's quote and transaction coverage as one line.
export function formatPortfolioDates({
  latestQuoteDate,
  latestTransactionDate,
}: PortfolioFreshness): string {
  if (latestQuoteDate !== null) {
    return latestTransactionDate !== null
      ? `Quotes to ${formatDay(latestQuoteDate)} · Last transaction ${formatDay(latestTransactionDate)}`
      : `Quotes to ${formatDay(latestQuoteDate)} · No transactions`;
  }
  return latestTransactionDate !== null
    ? `No quotes yet · Last transaction ${formatDay(latestTransactionDate)}`
    : "No quotes or transactions yet";
}

// Whether the owned portfolio file is current for a month's close: its
// latest quote on or after the month's cut, or, when no quotes are
// held, its latest transaction on or after the cut.
export function isPortfolioFreshFor(
  portfolio: PortfolioFreshness,
  month: Month,
): boolean {
  const cut = cutOf(month);
  if (portfolio.latestQuoteDate !== null) {
    return portfolio.latestQuoteDate >= cut;
  }
  return (
    portfolio.latestTransactionDate !== null &&
    portfolio.latestTransactionDate >= cut
  );
}

// The sources the balances of the month cut last rest on, in the order
// they are offered: whichever CMA house(s) the household's cmaMode uses
// (BlackRock and/or BNY), always regardless of rateSet, since their
// risk drives Chance of success whichever rates are live; the Bank's
// curve, only under the CMA's rates, the one set that reads it; the
// Land Registry's house price index, only where exactly one house with
// its purchase is listed, which is the household the house price pull
// accepts, as its houseIn reads it; and the household's owned portfolio
// file, always, since balances and target allocation rest on it. Each
// is stale once a newer release than the one held should be out by the
// month's close, which is inferred from the publisher's cadence alone:
// nothing here knows whether one is, and nothing it cannot read is
// judged. BlackRock's CMA is stale once its vintage is four or more
// months before the month, a quarter and a month for BlackRock to post
// the next. BNY's CMA is published annually (a January edition), so it
// is stale once its vintage is 13 or more months before the month, a
// year and a month for BNY to post the next edition. The curve is stale
// once its day falls two or more months before the month, so one pulled
// at the last close or since never is. The index is stale once it runs
// to three or more months before the month, the Registry publishing a
// month's two months on, by the cut, and it has not been pulled since
// the month's cut. The portfolio file is stale once uploaded and
// neither its quotes (when held) nor its transactions reach the month's
// cut. A source never pulled or uploaded is not stale, since nothing is
// there to be old.
export function sourcesOf(
  {
    accounts,
    bny,
    cma,
    cmaMode,
    curve,
    housePrices,
    rateSet,
  }: Pick<
    Household,
    "accounts" | "bny" | "cma" | "cmaMode" | "curve" | "housePrices" | "rateSet"
  >,
  month: Month,
  portfolio: null | PortfolioFreshness,
): readonly Source[] {
  const houses = accounts.filter(
    ({ bought, kind }) => kind === "house" && bought !== undefined,
  );
  return [
    ...(usesBlackRock(cmaMode)
      ? [
          {
            isStale:
              cma !== null && monthsBetween(cma.latest.vintage, month) >= 4,
            source: "cma" as const,
          },
        ]
      : []),
    ...(usesBny(cmaMode)
      ? [
          {
            isStale:
              bny !== null && monthsBetween(bny.latest.vintage, month) >= 13,
            source: "bny" as const,
          },
        ]
      : []),
    ...(rateSet === "cma"
      ? [
          {
            isStale:
              curve !== null &&
              monthsBetween(monthIn(new Date(curve.asOf)), month) >= 2,
            source: "curve" as const,
          },
        ]
      : []),
    ...(houses.length === 1
      ? [
          {
            isStale:
              housePrices !== null &&
              monthsBetween(housePrices.to, month) >= 3 &&
              housePrices.pulledOn < cutOf(month),
            source: "housePrices" as const,
          },
        ]
      : []),
    {
      isStale: portfolio !== null && !isPortfolioFreshFor(portfolio, month),
      source: "portfolio",
    },
  ];
}
