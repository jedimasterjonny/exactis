import "server-only";
import { cacheLife, cacheTag, refresh, updateTag } from "next/cache";
import { cache } from "react";

import type { Kept } from "@/data/household";
import type {
  PortfolioFeed,
  PortfolioIrr,
  PortfolioPerformance,
  PortfolioPerformanceBasis,
  PortfolioRealIrr,
  PortfolioSnapshot,
} from "@/data/portfolio";
import type { Portfolio, Target } from "@/data/targets";
import type { StoredPortfolio } from "@/db/portfolio";
import type { Answer } from "@/lib/answer";
import type { EcbFxTable } from "@/lib/portfolio-fx";
import type { OnsCpihSeries } from "@/lib/portfolio-inflation";

import { holdWhileLive, nothingKeptIn, soundKept } from "@/data/household";
import {
  effectiveSyncedOn,
  maxPortfolioBytes,
  portfolioTooLarge,
} from "@/data/portfolio";
import { upcast } from "@/data/shapes";
import { areTargetsEquivalent } from "@/data/targets";
import { getDb } from "@/db/client";
import { keepAfter, readLatest as readLatestHousehold } from "@/db/household";
import {
  keepPortfolioAfter,
  readLatestPortfolio,
  readLatestPortfolioVersion,
} from "@/db/portfolio";
import { Refusal, refused, saved, Stale } from "@/lib/answer";
import { dayOf, monthBefore, thisMonth, today } from "@/lib/months";
import {
  readPortfolioFeed,
  readPortfolioTargets,
  readPortfolioView,
} from "@/lib/portfolio-file";
import { fetchEcbFxRates } from "@/lib/portfolio-fx";
import { fetchOnsCpih, inflationAdjustedIrr } from "@/lib/portfolio-inflation";
import { evaluatePortfolioPerformance } from "@/lib/portfolio-performance";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";
import { cacheTags } from "@/store/cache";

// The household's stored .portfolio file as a page receives it across
// the RSC boundary: the overall IRR, evaluated monthly performance,
// inflation-adjusted real IRR, parsed snapshot (never the raw binary
// bytes), the UK date it was saved on, and its version for optimistic
// replace.
export interface OwnedPortfolio {
  readonly irr: PortfolioIrr;
  readonly performance: PortfolioPerformance;
  readonly realIrr: PortfolioRealIrr;
  readonly savedOn: string;
  readonly snapshot: PortfolioSnapshot;
  readonly version: number;
}

// What uploading or replacing the household's .portfolio file answers
// with once stored: the sanitized filename, the UK date saved, its new
// version number, and an optional warning when auto-syncing the
// household target allocation could not complete.
export interface SavedPortfolio {
  readonly fileName: string;
  readonly savedOn: string;
  readonly syncWarning?: string;
  readonly version: number;
}

// Common metadata returned by every successful portfolio write-back
// mutation alongside its action-specific payload.
export type SavedPortfolioMutation<TResult extends Record<string, unknown>> =
  TResult & {
    readonly savedOn: string;
    readonly syncWarning?: string;
    readonly version: number;
  };

// Server-only cached bundle holding the parsed snapshot, overall IRR,
// and compact performance basis so ECB FX rates and ONS CPIH can be
// layered on outside cachedPortfolio without re-reading GCS or caching
// transient outages.
interface CachedPortfolioView {
  readonly basis: PortfolioPerformanceBasis;
  readonly irr: PortfolioIrr;
  readonly savedOn: string;
  readonly snapshot: PortfolioSnapshot;
  readonly version: number;
}

// Parsed target categories and securities-account cash/paid history
// ready to sync onto the household branch.
interface LivePortfolioTargets {
  readonly categories: readonly Target[];
  readonly portfolios: readonly Portfolio[];
}

// Lightweight portfolio feed paired with the stored row's metadata for
// Assumptions, Month end, and Cogitator without crossing raw bytes.
interface OwnedPortfolioFeed {
  readonly feed: PortfolioFeed;
  readonly fileName: string;
  readonly savedOn: string;
  readonly version: number;
}

// What an in-place mutation of the stored .portfolio file returns to
// amendPortfolio: the rewritten binary bytes and the action-specific
// payload to hand back beside savedOn and version.
interface PortfolioMutation<TResult extends Record<string, unknown>> {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly result: TResult;
}

// Per-request React.cache() wrappers over the cross-request
// `"use cache: remote"` parsed readers below. Caching parsed views
// rather than raw binary bytes avoids repeated protobuf decodes across
// navigations while staying well under Vercel Runtime Cache's 2 MB item
// ceiling. Kept separate from storePortfolio and amendPortfolio so
// server actions always read Postgres afresh across refresh(). Wrapped
// in arrow functions because Next.js compiles `"use cache"` function
// declarations into in-place `var` bindings (not hoisted), so passing
// the bare identifiers here hands `undefined` to `React.cache()`.
const readEcbFx = cache(
  async (currenciesKey: string): Promise<EcbFxTable | null> =>
    cachedEcbFx(currenciesKey),
);
const readLatestFeed = cache(async (): Promise<null | OwnedPortfolioFeed> =>
  cachedPortfolioFeed(),
);
const readOnsCpih = cache(async (): Promise<null | OnsCpihSeries> =>
  cachedOnsCpih(),
);
const readPortfolio = cache(
  async (asOf: string): Promise<CachedPortfolioView | null> =>
    cachedPortfolio(asOf),
);

// Applies a byte-preserving mutation to the household's latest stored
// .portfolio file after afterVersion, verifying the 4 MB ceiling and
// round-trip readability before persisting the next version and
// auto-syncing household.targets. Refused while a scenario is open,
// before a file is uploaded, or when another change landed first
// (calling refresh() on both success and Stale).
export async function amendPortfolio<TResult extends Record<string, unknown>>(
  afterVersion: number,
  mutate: (
    stored: StoredPortfolio,
  ) => PortfolioMutation<TResult> | Promise<PortfolioMutation<TResult>>,
): Promise<Answer<SavedPortfolioMutation<TResult>>> {
  await requireSession();
  if ((await openedScenario()) !== null) {
    return refused("Leave the scenario to update the portfolio file");
  }
  try {
    const stored = await readLatestPortfolio(getDb());
    if (stored === null) {
      throw new Refusal("Upload a portfolio file before making changes");
    }
    if (stored.version !== afterVersion) {
      throw new Stale(
        "The portfolio file changed while this was being saved, so nothing was",
      );
    }
    const { content, result } = await mutate(stored);
    if (content.byteLength > maxPortfolioBytes) {
      throw new Refusal(portfolioTooLarge);
    }
    readPortfolioView(content, stored.fileName, today());
    const kept = await keepPortfolioAfter(getDb(), afterVersion, {
      content,
      fileName: stored.fileName,
    });
    refresh();
    updateTag(cacheTags.portfolio);
    const savedOn = dayOf(kept.savedAt);
    const syncWarning = await syncHouseholdTargetsFromBytes(content, {
      expectedVersion: kept.version,
      savedOn,
    });
    return saved({
      ...result,
      savedOn,
      ...(syncWarning !== undefined && { syncWarning }),
      version: kept.version,
    });
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      if (error instanceof Stale) {
        refresh();
        updateTag(cacheTags.portfolio);
      }
      return refused(error.message);
    }
    throw error;
  }
}

// The household's latest stored .portfolio file parsed on the server,
// or null before one is uploaded. Readable while a scenario is open
// because portfolio_files belongs to the household alone.
export async function getPortfolio(): Promise<null | OwnedPortfolio> {
  await requireSession();
  const asOf = today();
  const owned = await readPortfolio(asOf);
  if (owned === null) {
    return null;
  }
  const hasForeignCurrencies = owned.basis.foreignCurrencies.length > 0;
  const shouldFetchCpih =
    owned.irr.kind === "ready" && owned.irr.currency === "GBP";
  const [ecbFx, cpih] = await Promise.all([
    hasForeignCurrencies
      ? readEcbFx(owned.basis.foreignCurrencies.join(","))
      : Promise.resolve(null),
    shouldFetchCpih ? readOnsCpih() : Promise.resolve(null),
  ]);
  return {
    irr: owned.irr,
    performance: evaluatePortfolioPerformance(owned.basis, ecbFx),
    realIrr: inflationAdjustedIrr(owned.irr, cpih, asOf),
    savedOn: owned.savedOn,
    snapshot: owned.snapshot,
    version: owned.version,
  };
}

// Lightweight portfolio feed parsed on the server for Accounts,
// Assumptions, Month end, and Cogitator, or null before a file is
// uploaded. Readable while a scenario is open because portfolio_files
// belongs to the household alone.
export async function getPortfolioFeed(): Promise<null | OwnedPortfolioFeed> {
  await requireSession();
  return readLatestFeed();
}

// The household's latest stored .portfolio file as exact raw bytes, or
// null before one is uploaded. Uncached and session-checked, for the
// authenticated download route; readable while a scenario is open.
export async function readStoredPortfolio(): Promise<null | StoredPortfolio> {
  await requireSession();
  return readLatestPortfolio(getDb());
}

// Validates and stores an uploaded binary .portfolio file as the next
// household version after afterVersion, then auto-syncs
// household.targets from the saved bytes. Refused while a scenario is
// open, when the bytes are not a readable binary .portfolio file, or
// when another upload landed first (refreshing the page on Stale so the
// client sees the new version).
export async function storePortfolio(
  afterVersion: number,
  file: {
    readonly content: Uint8Array<ArrayBuffer>;
    readonly fileName: string;
  },
): Promise<Answer<SavedPortfolio>> {
  await requireSession();
  if ((await openedScenario()) !== null) {
    return refused(
      "Leave the scenario to upload or replace the portfolio file",
    );
  }
  if (file.content.byteLength > maxPortfolioBytes) {
    return refused(portfolioTooLarge);
  }
  try {
    readPortfolioView(file.content, file.fileName, today());
    const kept = await keepPortfolioAfter(getDb(), afterVersion, file);
    refresh();
    updateTag(cacheTags.portfolio);
    const savedOn = dayOf(kept.savedAt);
    const syncWarning = await syncHouseholdTargetsFromBytes(file.content, {
      expectedVersion: kept.version,
      savedOn,
    });
    return saved({
      fileName: file.fileName,
      savedOn,
      ...(syncWarning !== undefined && { syncWarning }),
      version: kept.version,
    });
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      if (error instanceof Stale) {
        refresh();
        updateTag(cacheTags.portfolio);
      }
      return refused(error.message);
    }
    throw error;
  }
}

// Cross-request cached ECB historical FX rates keyed by sorted foreign
// currency codes. Never throws on transient ECB outages (avoiding
// Next.js production stderr logs), instead cooling down for 60s before
// retrying so repeated page loads do not stall during an outage.
async function cachedEcbFx(currenciesKey: string): Promise<EcbFxTable | null> {
  "use cache: remote";
  cacheTag(cacheTags.ecbFx);
  const fetched = await fetchEcbFxRates(currenciesKey.split(","));
  if (fetched === null) {
    cacheLife({ expire: 120, revalidate: 60, stale: 0 });
    return null;
  }
  cacheLife("hours");
  return fetched;
}

// Cross-request cached ONS CPIH (series L522) monthly index series.
// Never throws on transient ONS outages (avoiding Next.js production
// stderr logs), instead cooling down for 60s before retrying so
// repeated page loads do not stall during an outage.
async function cachedOnsCpih(): Promise<null | OnsCpihSeries> {
  "use cache: remote";
  cacheTag(cacheTags.onsCpih);
  const fetched = await fetchOnsCpih();
  if (fetched === null) {
    cacheLife({ expire: 120, revalidate: 60, stale: 0 });
    return null;
  }
  cacheLife("hours");
  return fetched;
}

// Cross-request cached parsed view (snapshot, overall IRR, and
// performance basis, no raw binary bytes) of the latest stored
// .portfolio file, keyed by UK day so IRR rolls over cleanly at UK
// midnight and invalidated via `updateTag`.
async function cachedPortfolio(
  asOf: string,
): Promise<CachedPortfolioView | null> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.portfolio);
  const row = await readLatestPortfolio(getDb());
  if (row === null) {
    return null;
  }
  const { basis, irr, snapshot } = readPortfolioView(
    row.content,
    row.fileName,
    asOf,
  );
  return {
    basis,
    irr,
    savedOn: dayOf(row.savedAt),
    snapshot,
    version: row.version,
  };
}

// Cross-request cached lightweight feed of the latest stored .portfolio
// file (without raw binary bytes), invalidated via `updateTag`.
async function cachedPortfolioFeed(): Promise<null | OwnedPortfolioFeed> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.portfolio);
  const row = await readLatestPortfolio(getDb());
  if (row === null) {
    return null;
  }
  return {
    feed: readPortfolioFeed(row.content),
    fileName: row.fileName,
    savedOn: dayOf(row.savedAt),
    version: row.version,
  };
}

// Persists parsed portfolio targets onto the household branch when
// expectedVersion is still the latest portfolio_files version,
// skipping redundant same-day writes and retrying once only on a
// keepAfter optimistic-concurrency Refusal.
async function syncHouseholdTargets(
  live: LivePortfolioTargets,
  {
    canRetry,
    expectedVersion,
    syncedOn,
  }: {
    readonly canRetry: boolean;
    readonly expectedVersion: number;
    readonly syncedOn: string;
  },
): Promise<void> {
  const db = getDb();
  const latestPortfolioVersion = await readLatestPortfolioVersion(db);
  if (latestPortfolioVersion !== expectedVersion) {
    return;
  }
  const latest = await readLatestHousehold(db, "");
  const { kept } = soundKept(
    latest === null
      ? nothingKeptIn(monthBefore(thisMonth()))
      : upcast(latest.household),
  );
  if (
    kept.targets?.importedOn === syncedOn &&
    areTargetsEquivalent(kept.targets, live)
  ) {
    return;
  }
  const next: Kept = {
    ...kept,
    targets: {
      categories: live.categories,
      importedOn: syncedOn,
      portfolios: live.portfolios,
    },
  };
  holdWhileLive(next, {
    cannot: "this allocation cannot be synced",
    then: "sync it and give its new categories a class",
  });
  const validated = soundKept(next);
  try {
    await keepAfter(
      db,
      {
        portfolioVersion: expectedVersion,
        scenario: "",
        version: latest?.version ?? 0,
      },
      validated.kept,
    );
    updateTag(cacheTags.household);
  } catch (error: unknown) {
    if (error instanceof Refusal && canRetry) {
      await syncHouseholdTargets(live, {
        canRetry: false,
        expectedVersion,
        syncedOn,
      });
      return;
    }
    throw error;
  }
}

// Auto-syncs household.targets after a portfolio_files commit without
// blocking the save: Refusals return their message immediately and
// unexpected secondary DB faults are logged and returned calmly.
async function syncHouseholdTargetsFromBytes(
  content: Uint8Array,
  {
    expectedVersion,
    savedOn,
  }: { readonly expectedVersion: number; readonly savedOn: string },
): Promise<string | undefined> {
  try {
    const { categories, latestQuoteDate, latestTransactionDate, portfolios } =
      readPortfolioTargets(content);
    const syncedOn = effectiveSyncedOn({
      latestQuoteDate,
      latestTransactionDate,
      savedOn,
    });
    await syncHouseholdTargets(
      { categories, portfolios },
      { canRetry: true, expectedVersion, syncedOn },
    );
    return undefined;
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      return error.message;
    }
    console.error(
      "The portfolio file was saved, but the household target allocation could not be synced",
      error,
    );
    return "The household target allocation could not be synced yet";
  }
}
