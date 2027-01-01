import type { Metadata } from "next";
import type { JSX } from "react";

import type { Household } from "@/data/household";
import type { Month } from "@/data/schedule";
import type { TaxYearAllowances } from "@/lib/allowances";

import { isDue } from "@/data/progress";
import { laidOut } from "@/engine/projection";
import { portfolioAllowanceInputs, taxYearAllowances } from "@/lib/allowances";
import { closingOn, today } from "@/lib/months";
import { monthEnd } from "@/lib/nav";
import { portfolioBalancesFor } from "@/lib/portfolio-balances";
import { portfolioSyncStatus } from "@/lib/portfolio-sync";
import {
  getClosesBack,
  getHousehold,
  getOpened,
  getSinceClose,
} from "@/store/household";
import { getPortfolioFeed } from "@/store/portfolio";

import type { ClosePortfolio } from "./close-screen";

import { CloseScreen } from "./close-screen";

export const metadata: Metadata = { title: monthEnd.label };

// The month end, read from the store behind the session: the household,
// whether a scenario is open, the owned portfolio feed while outside a
// scenario, and, only where the screen will compare it, the household as
// the close before the latest left it: not while a scenario is open, nor
// while the month cut last is to be closed, nor while the balances are
// being updated, as ?update asks; and once that close is read, the
// closes kept in the year before the latest, handed on unread for the
// screen to read behind a boundary of their own. The page renders
// behind the loading screen beside it, and the day is read once, on the
// server, with the month whose balances it cut last.
export default async function Close({
  searchParams,
}: Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>): Promise<JSX.Element> {
  const [household, opened, { update }] = await Promise.all([
    getHousehold(),
    getOpened(),
    searchParams,
  ]);
  const day = today();
  const month = closingOn(day);
  const isUpdating = update !== undefined;
  const isComparing =
    opened === null && !isUpdating && !isDue(household.points, month);
  const [since, owned] = await Promise.all([
    isComparing ? getSinceClose() : null,
    opened === null ? getPortfolioFeed() : null,
  ]);
  const portfolioBalances =
    owned === null
      ? undefined
      : portfolioBalancesFor(household.accounts, owned.feed);
  const allowances = isComparing ? allowancesOf(household, owned, day) : null;
  return (
    <CloseScreen
      allowances={allowances}
      closes={since === null ? null : getClosesBack()}
      household={household}
      isInScenario={opened !== null}
      isUpdating={isUpdating}
      month={month}
      portfolio={portfolioOf(owned, household, month)}
      portfolioBalances={portfolioBalances}
      since={since}
      today={day}
    />
  );
}

// Current UK tax-year ISA and pension allowances for the closed
// month-end view, laid out first so conditional retirement and active
// salary lines match the projection. Skips laidOut when no owned ISA
// or pension wrapper exists.
function allowancesOf(
  household: Household,
  owned: Awaited<ReturnType<typeof getPortfolioFeed>>,
  day: string,
): null | TaxYearAllowances {
  const hasWrappers = household.accounts.some(
    ({ kind, owner }) =>
      owner !== undefined && (kind === "tax-free" || kind === "tax-deferred"),
  );
  if (!hasWrappers) {
    return null;
  }
  const { plan, schedule } = laidOut(
    household.accounts,
    household.schedule,
    household.plan,
  );
  return taxYearAllowances(household.accounts, schedule, {
    inputs: portfolioAllowanceInputs(household.accounts, owned, day),
    plan,
    today: day,
  });
}

// Summarizes the household's owned portfolio file for the month cut
// last: its freshness dates paired with whether its target allocation
// is refused, synced for this close, or unsynced (with any live-CMA
// sync blocker evaluated against the household's current settings).
function portfolioOf(
  owned: Awaited<ReturnType<typeof getPortfolioFeed>>,
  household: Household,
  month: Month,
): ClosePortfolio | null {
  if (owned === null) {
    return null;
  }
  return {
    latestQuoteDate: owned.feed.latestQuoteDate,
    latestTransactionDate: owned.feed.latestTransactionDate,
    savedOn: owned.savedOn,
    ...portfolioSyncStatus({
      closeMonth: month,
      feed: owned.feed,
      household,
      savedOn: owned.savedOn,
    }),
  };
}
