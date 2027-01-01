import type { Metadata } from "next";
import type { JSX } from "react";

import type { PortfolioTargetStatus } from "@/components/app/organisms/target-allocation";
import type { CmaMode } from "@/data/cma";
import type { Household } from "@/data/household";
import type { RateSet as Chosen } from "@/data/rates";

import { SourceDates } from "@/components/app/atoms/source-dates";
import { GlidePath } from "@/components/app/organisms/glide-path";
import { PlanAssumptions } from "@/components/app/organisms/plan-assumptions";
import { StatePension } from "@/components/app/organisms/state-pension";
import { Screen } from "@/components/app/templates/screen";
import { realRate } from "@/data/rates";
import { laidOut } from "@/engine/projection";
import { formatPercent } from "@/lib/money";
import { today } from "@/lib/months";
import { assumptions, sectionLabel } from "@/lib/nav";
import { portfolioSyncStatus } from "@/lib/portfolio-sync";
import { getHousehold, getOpened, getSourcesDaysAgo } from "@/store/household";
import { getPortfolioFeed } from "@/store/portfolio";

import { AssumptionsScreen } from "./assumptions-screen";

export const metadata: Metadata = { title: assumptions.label };

// What the header calls each CMA mode when CMA-derived rates are live.
const modeNames: Record<CmaMode, string> = {
  average: "Average",
  blackrock: "BlackRock",
  bny: "BNY",
  lower: "Lower of the two",
};

// The assumptions the plan runs on, under a strip saying how old each
// source they rest on is, in five tabs, the CMA's rates set beside the
// household's sources as they stood thirty days before, to say what has
// moved them since.
export default async function Assumptions({
  searchParams,
}: Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>): Promise<JSX.Element> {
  const [household, before, opened, owned, { tab }] = await Promise.all([
    getHousehold(),
    getSourcesDaysAgo(30),
    getOpened(),
    getPortfolioFeed(),
    searchParams,
  ]);
  const {
    accounts,
    allocation,
    bny,
    bnyMappings,
    cma,
    cmaMode,
    curve,
    deductions,
    glide,
    mappings,
    owners,
    plan,
    rates,
    rateSet,
    schedule,
    split,
    targets,
  } = household;
  const hasGlide = glide.length > 0;
  const branch = opened?.isKept === true ? opened.name : null;
  const portfolioStatus = portfolioStatusOf(owned, household, branch !== null);
  return (
    <Screen
      label={sectionLabel(assumptions)}
      meta={metaOf(rateSet, cmaMode)}
      title={assumptions.title}
    >
      <h2 className="heading text-2xl text-balance tabular-nums">
        {`The plan rate is ${formatPercent(plan.rate)} a\u00a0year${hasGlide ? " now" : ""}, ${formatPercent(realRate(plan.rate, plan.inflation))} in today's\u00a0money at ${formatPercent(plan.inflation)} inflation.`}
      </h2>
      <SourceDates
        bny={bny}
        cma={cma}
        curve={curve}
        deductions={deductions}
        targets={targets}
        today={today()}
      />
      <AssumptionsScreen
        allocation={allocation}
        before={before}
        bny={bny}
        bnyMappings={bnyMappings}
        branch={branch}
        cma={cma}
        cmaMode={cmaMode}
        curve={curve}
        deductions={deductions}
        glideTab={<GlidePath glide={glide} plan={plan} split={split} />}
        hasGlide={hasGlide}
        mappings={mappings}
        open={typeof tab === "string" ? tab : undefined}
        planTab={<PlanAssumptions plan={plan} />}
        portfolioStatus={portfolioStatus}
        rates={rates}
        rateSet={rateSet}
        split={split}
        statePensionTab={
          <StatePension
            owners={owners}
            plan={laidOut(accounts, schedule, plan).plan}
          />
        }
        targets={targets}
      />
    </Screen>
  );
}

function metaOf(rateSet: Chosen, mode: CmaMode): string {
  return rateSet === "custom"
    ? "Custom rates"
    : `CMA-derived rates · ${modeNames[mode]}`;
}

// Compares the household's owned .portfolio feed against the open
// branch's saved target allocation, distinguishing intentional scenario
// retargets (same bookkeeping, different shares) from unsynced updates
// and evaluating live-CMA sync blockers even inside scenarios.
function portfolioStatusOf(
  owned: Awaited<ReturnType<typeof getPortfolioFeed>>,
  household: Household,
  isInScenario: boolean,
): PortfolioTargetStatus {
  if (owned === null) {
    return { kind: "missing" };
  }
  const status = portfolioSyncStatus({
    feed: owned.feed,
    household,
    isInScenario,
    savedOn: owned.savedOn,
    shouldCheckBlockerInScenario: true,
  });
  switch (status.kind) {
    case "refused":
      return {
        fileName: owned.fileName,
        kind: "refused",
        reason: status.reason,
      };
    case "retargeted":
    case "synced":
      return {
        fileName: owned.fileName,
        kind: status.kind,
        version: owned.version,
      };
    case "unsynced":
      return {
        ...(status.blockedReason !== undefined && {
          blockedReason: status.blockedReason,
        }),
        fileName: owned.fileName,
        kind: "unsynced",
        version: owned.version,
      };
  }
}
