"use client";

import type { JSX } from "react";

import { TrendingUp } from "lucide-react";
import { useId } from "react";

import type { PortfolioPerformance } from "@/data/portfolio";

import { TileGrid } from "@/components/app/atoms/tile-grid";
import { Caution } from "@/components/app/molecules/caution";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { StatTile } from "@/components/app/molecules/stat-tile";
import { PerformanceChart } from "@/components/app/organisms/performance-chart";
import { SectionCard } from "@/components/app/organisms/section-card";
import { CardContent, CardFooter } from "@/components/kit/card";
import { listed } from "@/lib/feeders";
import { formatGbp, formatSignedGbp, formatSignedPercent } from "@/lib/money";
import { formatDay } from "@/lib/months";

type FxStatus = PortfolioPerformance["fxStatus"];

interface PortfolioPerformanceProps {
  readonly label: string;
  readonly performance: PortfolioPerformance;
}

// The Portfolio screen's Performance tab: optional completeness and FX
// caveats above a three-tile KPI strip (Total invested, Total growth,
// and full-width-on-phone Current value), followed by a SectionCard
// holding the monthly Invested vs value chart (or contextual empty
// states for zero- and single-month histories) and a calm provenance
// footer reconciling client-wide scope and ECB FX rates.
export function PortfolioPerformance({
  label,
  performance,
}: PortfolioPerformanceProps): JSX.Element {
  const captionId = useId();
  const { fxStatus, isTruncatedHistory, points, summary, unpricedSecurities } =
    performance;
  const fxCaution = fxCautionOf(fxStatus);
  const hasChart = points.length >= 2;

  return (
    <>
      {unpricedSecurities.length > 0 && (
        <Caution title="Missing historical prices">
          {unpricedMessageOf(unpricedSecurities)}
        </Caution>
      )}
      {fxCaution !== null && (
        <Caution title={fxCaution.title}>{fxCaution.description}</Caution>
      )}
      {summary !== null && (
        <TileGrid>
          <StatTile
            caption="Net deposits and deliveries"
            label="Total invested"
            value={formatGbp(summary.totalInvested)}
          />
          <StatTile
            caption={
              summary.returnRate !== null
                ? `${formatSignedPercent(summary.returnRate)} on net invested`
                : "Value less net invested"
            }
            label="Total growth"
            value={formatSignedGbp(summary.totalGrowth)}
          />
          <div className="grid max-sm:col-span-2">
            <StatTile
              caption={`As of ${formatDay(summary.asOf)} · all accounts`}
              label="Current value"
              value={formatGbp(summary.currentValue)}
            />
          </div>
        </TileGrid>
      )}
      <SectionCard
        {...(hasChart && {
          caption:
            "Monthly net deposits and deliveries against total portfolio value across all accounts, including retired",
          captionId,
        })}
        className="min-w-0 overflow-visible"
        label={label}
        title={points.length === 0 ? "Performance" : "Invested vs value"}
      >
        <CardContent>
          {points.length === 0 && (
            <EmptyState
              description="Add transactions to track invested capital against portfolio value."
              icon={TrendingUp}
              title="No performance history yet"
            />
          )}
          {points.length === 1 && (
            <EmptyState
              description="The chart appears once history spans at least two months."
              icon={TrendingUp}
              title="Not enough history to plot yet"
            />
          )}
          {hasChart && (
            <PerformanceChart aria-describedby={captionId} points={points} />
          )}
        </CardContent>
        {summary !== null && (
          <CardFooter className="flex-col items-start gap-1 text-sm text-muted-foreground">
            <p>{provenanceLineOf(fxStatus)}</p>
            {isTruncatedHistory && (
              <p>
                The chart shows the latest 100 years; the totals above include
                all history.
              </p>
            )}
          </CardFooter>
        )}
      </SectionCard>
    </>
  );
}

function dateClauseOf(latestTxFxDate: null | string): string {
  return latestTxFxDate === null
    ? ""
    : ` (latest ${formatDay(latestTxFxDate)})`;
}

// Caveat copy when ECB FX rates are unavailable, incomplete, or miss a
// foreign currency; null when no foreign exposure exists or ECB covers
// every foreign currency cleanly.
function fxCautionOf(
  fxStatus: FxStatus,
): null | { readonly description: string; readonly title: string } {
  if (fxStatus.kind !== "fallback") {
    return null;
  }
  const {
    fallbackCurrencies,
    isEcbUnavailable,
    latestTxFxDate,
    missingCurrencies,
  } = fxStatus;
  const dateClause = dateClauseOf(latestTxFxDate);
  const missingSentence =
    missingCurrencies.length > 0
      ? `No GBP exchange rate is available for ${listed.format(missingCurrencies)}, so those positions are valued at £0.`
      : "";

  if (isEcbUnavailable) {
    const fallbackSentence =
      fallbackCurrencies.length > 0
        ? `${listed.format(fallbackCurrencies)} positions use transaction exchange rates${dateClause} instead of ECB reference rates.`
        : "";
    return {
      description: [fallbackSentence, missingSentence]
        .filter((part) => part !== "")
        .join(" "),
      title: "ECB exchange rates unavailable",
    };
  }
  if (missingCurrencies.length > 0) {
    const fallbackSentence =
      fallbackCurrencies.length > 0
        ? `Transaction exchange rates${dateClause} are used for ${listed.format(fallbackCurrencies)}.`
        : "";
    return {
      description: [missingSentence, fallbackSentence]
        .filter((part) => part !== "")
        .join(" "),
      title: "Missing exchange rates",
    };
  }
  return {
    description: `Transaction exchange rates${dateClause} are used for ${listed.format(fallbackCurrencies)}, which the ECB does not publish.`,
    title: "Using transaction exchange rates",
  };
}

function provenanceLineOf(fxStatus: FxStatus): string {
  const scope =
    "Counts every securities and cash account, including retired ones.";
  switch (fxStatus.kind) {
    case "ecb":
      return `${scope} Foreign holdings use ECB reference rates to ${formatDay(fxStatus.ecbAsOf)}.`;
    case "fallback":
      return fxStatus.ecbAsOf === null
        ? scope
        : `${scope} ECB-published currencies use ECB reference rates to ${formatDay(fxStatus.ecbAsOf)}.`;
    case "none":
      return scope;
  }
}

function unpricedMessageOf(names: readonly string[]): string {
  const subject =
    names.length <= 3
      ? listed.format(names)
      : `${String(names.length)} securities`;
  const verb = names.length === 1 ? "is" : "are";
  return `${subject} lacked quotes on one or more valuation dates and ${verb} valued at £0 where missing.`;
}
