import type { JSX } from "react";

import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useId } from "react";

import type {
  AccountAllowance,
  TaxYearAllowances as TaxYearAllowancesData,
  WrapperAllowance,
} from "@/lib/allowances";
import type { PortfolioFreshness } from "@/lib/sources";

import { AllowanceBar } from "@/components/app/atoms/allowance-bar";
import { Note } from "@/components/app/atoms/note";
import { Caution } from "@/components/app/molecules/caution";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Badge } from "@/components/kit/badge";
import { buttonVariants } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { counted } from "@/lib/count";
import { formatCurrency, formatGbp } from "@/lib/money";
import { formatDay } from "@/lib/months";
import { accountsAndAssets, portfolio as portfolioScreen } from "@/lib/nav";

interface OwnerGroup {
  readonly ownerId: number;
  readonly ownerName: string;
  readonly wrappers: readonly WrapperAllowance[];
}

interface TaxYearAllowancesProps {
  readonly allowances: TaxYearAllowancesData;
  readonly id?: string;
  readonly isCompact?: boolean;
  readonly isInScenario?: boolean;
  readonly label: string;
  readonly ownerCount: number;
}

// Current UK tax-year ISA and pension allowance standing across the
// household's owners: exact 6 April to 5 April window with days left,
// optional stale-Portfolio warning when linked actuals lag the latest
// month end, per-owner wrapper rows with AllowanceBar and self-proving
// breakdowns, and—in full mode—per-account source/warning details and
// concise notes. Compact mode omits per-account rows and footer notes
// and links to /accounts#allowances for the full breakdown.
export function TaxYearAllowances({
  allowances,
  id,
  isCompact = false,
  isInScenario = false,
  label,
  ownerCount,
}: TaxYearAllowancesProps): JSX.Element | null {
  const baseId = useId();
  if (allowances.wrappers.length === 0) {
    return null;
  }

  const { freshness, hasPortfolio, isStale, taxYear, wrappers } = allowances;
  const hasLinked = wrappers.some((wrapper) => wrapper.source !== "plan");
  const hasPension = wrappers.some(
    (wrapper) => wrapper.kind === "tax-deferred",
  );
  const isShowingStaleCaution = isStale && hasLinked && freshness !== null;
  const actions = actionsOf(isCompact, hasPortfolio);
  const groups = groupByOwner(wrappers);

  return (
    <SectionCard
      {...(actions !== undefined && { actions })}
      caption={captionOf(taxYear)}
      {...(id !== undefined && { id })}
      label={label}
      title="Tax-year allowances"
    >
      <CardContent className="grid gap-4">
        {isShowingStaleCaution && (
          <StaleNotice freshness={freshness} isCompact={isCompact} />
        )}
        {ownerCount > 1 ? (
          <div className="grid gap-5">
            {groups.map((group) => {
              const headingId = `${baseId}-owner-${String(group.ownerId)}`;
              return (
                <div
                  aria-labelledby={headingId}
                  className="grid gap-2"
                  key={group.ownerId}
                  role="group"
                >
                  <h3 className="label text-muted-foreground" id={headingId}>
                    {group.ownerName}
                  </h3>
                  <WrapperList
                    isCompact={isCompact}
                    wrappers={group.wrappers}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <WrapperList isCompact={isCompact} wrappers={wrappers} />
        )}
        {!isCompact && (
          <div className="grid gap-2">
            <Note>{methodNoteOf(hasLinked, hasPortfolio)}</Note>
            {hasPension && (
              <Note>
                Pension figures are gross: salary sacrifice, employer
                contributions and basic-rate relief all count toward the
                allowance. Unused allowance carried forward from earlier tax
                years is not included.
              </Note>
            )}
            {hasLinked && freshness !== null && !isShowingStaleCaution && (
              <Note>{freshnessLineOf(freshness)}</Note>
            )}
            {isInScenario && hasLinked && (
              <Note>
                Paid-in figures come from the household&apos;s portfolio file;
                what is planned to 5 April and any tapered limit follow this
                scenario.
              </Note>
            )}
          </div>
        )}
      </CardContent>
    </SectionCard>
  );
}

function AccountSubRows({
  accounts,
}: {
  readonly accounts: readonly AccountAllowance[];
}): JSX.Element {
  if (accounts.length > 1) {
    return (
      <ul className="mt-1 grid gap-1.5 border-l pl-3">
        {accounts.map((account) => (
          <li className="grid gap-0.5" key={account.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
              <span className="min-w-0 wrap-anywhere text-muted-foreground">
                <span className="text-foreground">{account.name}</span>
                {` · ${sourceLabelOf(account.source)}`}
              </span>
              <span className="ml-auto figure text-muted-foreground">
                {account.planned > 0
                  ? `${formatAmount(account.used)} + ${formatAmount(account.planned)} planned`
                  : formatAmount(account.used)}
              </span>
            </div>
            <WarningLines warnings={account.warnings} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      {accounts.map((single) => (
        <div className="grid gap-1" key={single.id}>
          <p className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
            {`${single.name} · ${sourceLabelOf(single.source)}`}
          </p>
          <WarningLines warnings={single.warnings} />
        </div>
      ))}
    </>
  );
}

function actionsOf(
  isCompact: boolean,
  hasPortfolio: boolean,
): JSX.Element | undefined {
  if (isCompact) {
    return (
      <Link
        className={buttonVariants({ size: "sm", variant: "outline" })}
        href={{ hash: "allowances", pathname: accountsAndAssets.href }}
      >
        Full breakdown
      </Link>
    );
  }
  if (hasPortfolio) {
    return undefined;
  }
  return (
    <Link
      className={buttonVariants({ size: "sm", variant: "outline" })}
      href={portfolioScreen.href}
    >
      Upload on Portfolio
    </Link>
  );
}

function BreakdownLine({
  wrapper,
}: {
  readonly wrapper: WrapperAllowance;
}): JSX.Element {
  const { excessByEnd, limit, planned, remainingByEnd, source, total, used } =
    wrapper;
  const totalLabel =
    excessByEnd > 0 && excessByEnd < 0.5
      ? formatCurrency(total, "GBP")
      : formatGbp(total);

  return (
    <p className="text-xs text-muted-foreground">
      <UsedFragment source={source} used={used} />
      {planned > 0 && (
        <>
          {" · "}
          <span className="figure text-foreground">
            {formatAmount(planned)}
          </span>
          {" planned to 5 Apr"}
        </>
      )}
      {" · "}
      {excessByEnd > 0 && (
        <>
          <span className="figure text-foreground">{totalLabel}</span>
          {" of "}
          <span className="figure text-foreground">{formatGbp(limit)}</span>
          {" allowance"}
        </>
      )}
      {excessByEnd === 0 && remainingByEnd === 0 && (
        <>
          <span className="figure text-foreground">{formatGbp(limit)}</span>
          {" allowance"}
        </>
      )}
      {excessByEnd === 0 && remainingByEnd > 0 && (
        <>
          <span className="figure text-foreground">
            {formatAmount(remainingByEnd)}
          </span>
          {" left of "}
          <span className="figure text-foreground">{formatGbp(limit)}</span>
        </>
      )}
    </p>
  );
}

function captionOf({
  daysLeft,
  ends,
  label,
  starts,
}: TaxYearAllowancesData["taxYear"]): string {
  const tail = daysLeft === 0 ? "Last day" : `${counted(daysLeft, "day")} left`;
  return `${label} tax year · ${formatDay(starts)} to ${formatDay(ends)} · ${tail}`;
}

function compactStaleMessageOf(freshness: PortfolioFreshness): string {
  return freshness.latestTransactionDate === null
    ? `Portfolio file is behind the latest month end (saved ${formatDay(freshness.savedOn)}).`
    : `Portfolio file is behind the latest month end — deposits since ${formatDay(freshness.latestTransactionDate)} are not counted.`;
}

function formatAmount(value: number): string {
  return value > 0 && value < 0.5
    ? formatCurrency(value, "GBP")
    : formatGbp(value);
}

function freshnessLineOf(freshness: PortfolioFreshness): string {
  return freshness.latestTransactionDate === null
    ? `Portfolio saved ${formatDay(freshness.savedOn)}.`
    : `Portfolio transactions to ${formatDay(freshness.latestTransactionDate)} · saved ${formatDay(freshness.savedOn)}.`;
}

function groupByOwner(
  wrappers: readonly WrapperAllowance[],
): readonly OwnerGroup[] {
  const groups: OwnerGroup[] = [];
  for (const wrapper of wrappers) {
    const existing = groups.find((group) => group.ownerId === wrapper.ownerId);
    if (existing === undefined) {
      groups.push({
        ownerId: wrapper.ownerId,
        ownerName: wrapper.ownerName,
        wrappers: [wrapper],
      });
    } else {
      const next: OwnerGroup = {
        ...existing,
        wrappers: [...existing.wrappers, wrapper],
      };
      groups[groups.indexOf(existing)] = next;
    }
  }
  return groups;
}

function methodNoteOf(hasLinked: boolean, hasPortfolio: boolean): string {
  if (hasLinked) {
    return "Counts gross deposits and external cash transfers from 6 April, ignoring withdrawals and transfers between your linked accounts of the same wrapper. Unlinked accounts and remaining months follow the plan.";
  }
  return hasPortfolio
    ? "Estimated from the plan. Link your ISA or pension accounts above to count actual deposits and transfers from 6 April."
    : "Estimated from the plan. Upload a portfolio file and link accounts to count actual deposits and transfers from 6 April.";
}

function sourceLabelOf(source: "plan" | "portfolio"): string {
  return source === "portfolio" ? "Portfolio" : "Estimated from the plan";
}

function staleMessageOf(freshness: PortfolioFreshness): string {
  return freshness.latestTransactionDate === null
    ? `Saved ${formatDay(freshness.savedOn)}. Update the file on Portfolio before acting on what is left.`
    : `Deposits since ${formatDay(freshness.latestTransactionDate)} are not counted below. Update the file on Portfolio before acting on what is left.`;
}

function StaleNotice({
  freshness,
  isCompact,
}: {
  readonly freshness: PortfolioFreshness;
  readonly isCompact: boolean;
}): JSX.Element {
  if (isCompact) {
    return (
      <p className="flex items-start gap-1.5 text-xs text-caution">
        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">
          <span className="sr-only">Caution:</span>{" "}
          {compactStaleMessageOf(freshness)}
        </span>
      </p>
    );
  }
  return (
    <Caution
      action={
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={portfolioScreen.href}
        >
          Open Portfolio
        </Link>
      }
      title="Portfolio file is behind the latest month end"
    >
      {staleMessageOf(freshness)}
    </Caution>
  );
}

function statusOf(wrapper: WrapperAllowance): {
  readonly badge?: {
    readonly label: string;
    readonly variant: "caution" | "destructive" | "positive";
  };
  readonly figure: string;
  readonly isFigure: boolean;
  readonly tone?: string;
} {
  if (wrapper.excessNow > 0) {
    const amount = formatAmount(wrapper.excessNow);
    return {
      badge: { label: "Over allowance", variant: "destructive" },
      figure:
        wrapper.excessByEnd > wrapper.excessNow
          ? `${amount} over now`
          : `${amount} over`,
      isFigure: true,
      tone: "text-destructive",
    };
  }
  if (wrapper.excessByEnd > 0) {
    return {
      badge: { label: "Projected over", variant: "caution" },
      figure: `${formatAmount(wrapper.excessByEnd)} over`,
      isFigure: true,
      tone: "text-caution",
    };
  }
  if (wrapper.remainingNow === 0) {
    return {
      badge: { label: "Filled", variant: "positive" },
      figure: "£0 left",
      isFigure: true,
      tone: "text-positive",
    };
  }
  if (wrapper.remainingByEnd === 0) {
    return {
      figure: "Filled by 5 Apr",
      isFigure: false,
      tone: "text-positive",
    };
  }
  return {
    figure: `${formatAmount(wrapper.remainingByEnd)} left`,
    isFigure: true,
  };
}

function UsedFragment({
  source,
  used,
}: {
  readonly source: WrapperAllowance["source"];
  readonly used: number;
}): JSX.Element {
  if (used === 0) {
    if (source === "portfolio") {
      return <>Nothing paid in yet</>;
    }
    return (
      <>{source === "plan" ? "Nothing estimated so far" : "Nothing so far"}</>
    );
  }
  if (source === "portfolio") {
    return (
      <>
        <span className="figure text-foreground">{formatAmount(used)}</span>
        {" paid in"}
      </>
    );
  }
  return (
    <>
      <span className="figure text-foreground">{formatAmount(used)}</span>
      {source === "plan" ? " estimated so far" : " so far (part estimated)"}
    </>
  );
}

function WarningLines({
  warnings,
}: {
  readonly warnings: readonly string[];
}): JSX.Element | null {
  if (warnings.length === 0) {
    return null;
  }
  return (
    <>
      {warnings.map((warning) => (
        <p
          className="flex items-start gap-1.5 text-xs text-caution"
          key={warning}
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 wrap-anywhere">
            <span className="sr-only">Caution:</span> {warning}
          </span>
        </p>
      ))}
    </>
  );
}

function WrapperList({
  isCompact,
  wrappers,
}: {
  readonly isCompact: boolean;
  readonly wrappers: readonly WrapperAllowance[];
}): JSX.Element {
  return (
    <ul className="divide-y border-y">
      {wrappers.map((wrapper) => {
        const status = statusOf(wrapper);
        return (
          <li
            className="grid gap-1.5 py-3"
            key={`${String(wrapper.ownerId)}-${wrapper.kind}`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">
                  {wrapper.kind === "tax-free" ? "ISA" : "Pension"}
                </span>
                {status.badge !== undefined && (
                  <Badge variant={status.badge.variant}>
                    {status.badge.label}
                  </Badge>
                )}
              </div>
              <span
                className={cn(
                  "ml-auto",
                  status.isFigure
                    ? "figure"
                    : "text-sm font-medium whitespace-nowrap",
                  status.tone,
                )}
              >
                {status.figure}
              </span>
            </div>
            {wrapper.isTapered && (
              <p className="text-xs text-muted-foreground">
                {`Tapered to ${formatGbp(wrapper.limit)}`}
              </p>
            )}
            <AllowanceBar
              isOver={wrapper.excessByEnd > 0}
              limit={wrapper.limit}
              planned={wrapper.planned}
              used={wrapper.used}
            />
            <BreakdownLine wrapper={wrapper} />
            {!isCompact && <AccountSubRows accounts={wrapper.accounts} />}
          </li>
        );
      })}
    </ul>
  );
}
