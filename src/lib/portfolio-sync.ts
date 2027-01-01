import type { AccountGrowthSources } from "@/data/cma";
import type { PortfolioFeed } from "@/data/portfolio";
import type { Month } from "@/data/schedule";
import type { Targets } from "@/data/targets";

import { holdWhileLive } from "@/data/household";
import { effectiveSyncedOn } from "@/data/portfolio";
import {
  areTargetBookkeepingEqual,
  areTargetsEquivalent,
} from "@/data/targets";
import { answerOf } from "@/lib/answer";
import { cutOf } from "@/lib/months";

// Common inputs for classifying an owned .portfolio file against the
// open branch's saved targets and live-CMA rate sources.
interface BasePortfolioSyncOptions {
  readonly closeMonth?: Month;
  readonly feed: Pick<
    PortfolioFeed,
    "latestQuoteDate" | "latestTransactionDate" | "targets"
  >;
  readonly household: AccountGrowthSources;
  readonly savedOn: string;
}

// Options for classifying an owned .portfolio file on the household
// branch alone (such as Month end), where scenario retargeting cannot
// apply and live-CMA blockers are always evaluated when targets exist.
interface HouseholdPortfolioSyncOptions extends BasePortfolioSyncOptions {
  readonly isInScenario?: never;
  readonly shouldCheckBlockerInScenario?: never;
}

// Sync classification of an owned .portfolio file against the
// household branch's saved targets (no scenario-only retargeted state).
type HouseholdPortfolioSyncStatus =
  | { readonly blockedReason?: string; readonly kind: "unsynced" }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "synced"; readonly targets: Targets };

// Sync classification of an owned .portfolio file against a household
// or scenario branch's saved targets.
type PortfolioSyncStatus =
  HouseholdPortfolioSyncStatus | { readonly kind: "retargeted" };

// Options for classifying an owned .portfolio file when a scenario may
// be open, requiring an explicit decision on whether live-CMA sync
// blockers are evaluated inside a scenario.
interface ScenarioPortfolioSyncOptions extends BasePortfolioSyncOptions {
  readonly isInScenario: boolean;
  readonly shouldCheckBlockerInScenario: boolean;
}

// Compares an owned .portfolio feed against the open branch's saved
// targets: refused when the file's targets could not be read, synced
// when structurally equivalent (and current for closeMonth's cut when
// supplied), retargeted when in a scenario with matching bookkeeping
// and different shares, or unsynced with any live-CMA sync blocker
// evaluated when saved targets exist and blocker checks are enabled.
export function portfolioSyncStatus(
  options: HouseholdPortfolioSyncOptions,
): HouseholdPortfolioSyncStatus;
export function portfolioSyncStatus(
  options: ScenarioPortfolioSyncOptions,
): PortfolioSyncStatus;
export function portfolioSyncStatus({
  closeMonth,
  feed,
  household,
  isInScenario = false,
  savedOn,
  shouldCheckBlockerInScenario = false,
}:
  | HouseholdPortfolioSyncOptions
  | ScenarioPortfolioSyncOptions): PortfolioSyncStatus {
  if (feed.targets.kind === "refused") {
    return { kind: "refused", reason: feed.targets.reason };
  }
  const live = feed.targets.value;
  const syncedOn = effectiveSyncedOn({
    latestQuoteDate: feed.latestQuoteDate,
    latestTransactionDate: feed.latestTransactionDate,
    savedOn,
  });
  if (
    household.targets !== null &&
    areTargetsEquivalent(household.targets, live) &&
    isFreshForClose(household.targets.importedOn, syncedOn, closeMonth)
  ) {
    return { kind: "synced", targets: household.targets };
  }
  if (
    isInScenario &&
    household.targets !== null &&
    areTargetBookkeepingEqual(household.targets, live)
  ) {
    return { kind: "retargeted" };
  }
  const blockedReason =
    household.targets === null ||
    (isInScenario && !shouldCheckBlockerInScenario)
      ? undefined
      : portfolioSyncBlocker(household, {
          categories: live.categories,
          importedOn: syncedOn,
          portfolios: live.portfolios,
        });
  return {
    ...(blockedReason !== undefined && { blockedReason }),
    kind: "unsynced",
  };
}

function isFreshForClose(
  importedOn: string,
  syncedOn: string,
  closeMonth: Month | undefined,
): boolean {
  if (closeMonth === undefined) {
    return true;
  }
  const cut = cutOf(closeMonth);
  return syncedOn < cut || importedOn >= cut;
}

function portfolioSyncBlocker(
  household: AccountGrowthSources,
  targets: Targets,
): string | undefined {
  const blocked = answerOf(() => {
    holdWhileLive(
      { ...household, targets },
      {
        cannot: "this allocation cannot be synced",
        then: "sync it and give its new categories a class",
      },
    );
  });
  return blocked.kind === "refused" ? blocked.reason : undefined;
}
