"use client";

import type { JSX, ReactNode } from "react";

import { useState } from "react";

import type { PortfolioTargetStatus } from "@/components/app/organisms/target-allocation";
import type {
  CmaHouse,
  CmaMode,
  Deductions,
  Mapping,
  Vintages,
} from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Before } from "@/data/moves";
import type { Allocation, RateSet as Chosen, Rates } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { ScreenTabs } from "@/components/app/molecules/screen-tabs";
import { InflationSource } from "@/components/app/organisms/inflation-source";
import { RateSet } from "@/components/app/organisms/rate-set";
import { TargetAllocation } from "@/components/app/organisms/target-allocation";

interface AssumptionsScreenProps {
  readonly allocation: Allocation;
  readonly before: Before | null;
  readonly bny: null | Vintages;
  readonly bnyMappings: readonly Mapping[];
  readonly branch: null | string;
  readonly cma: null | Vintages;
  readonly cmaMode: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly glideTab: ReactNode;
  readonly hasGlide: boolean;
  readonly mappings: readonly Mapping[];
  readonly open?: string | undefined;
  readonly planTab: ReactNode;
  readonly portfolioStatus: PortfolioTargetStatus;
  readonly rates: Rates;
  readonly rateSet: Chosen;
  readonly split: Allocation;
  readonly statePensionTab: ReactNode;
  readonly targets: null | Targets;
}

const tabLabels = [
  "Rates",
  "Target allocation",
  "Glide path",
  "State pension",
  "Horizon & drawdown",
] as const;

type TabLabel = (typeof tabLabels)[number];

// Client wrapper for the Assumptions tabs: owns controlled tab state
// (mapping initial ?tab= slugs to tab labels) and the selected CMA
// house on Target allocation so comparison jump actions open Target
// allocation on the house that needs attention.
export function AssumptionsScreen({
  allocation,
  before,
  bny,
  bnyMappings,
  branch,
  cma,
  cmaMode,
  curve,
  deductions,
  glideTab,
  hasGlide,
  mappings,
  open,
  planTab,
  portfolioStatus,
  rates,
  rateSet,
  split,
  statePensionTab,
  targets,
}: AssumptionsScreenProps): JSX.Element {
  const [tab, setTab] = useState<TabLabel>(() => initialTabOf(open));
  const [pickedHouse, setPickedHouse] = useState<CmaHouse | null>(null);
  const [didHaveBny, setDidHaveBny] = useState(bny !== null);

  if (didHaveBny !== (bny !== null)) {
    setDidHaveBny(bny !== null);
    if (bny === null) {
      setPickedHouse(null);
    }
  }

  function openTargets(house: CmaHouse): void {
    setPickedHouse(house);
    setTab("Target allocation");
  }

  return (
    <ScreenTabs
      onValueChange={setTab}
      tabs={[
        {
          children: (
            <>
              <RateSet
                allocation={hasGlide ? split : allocation}
                before={rateSet === "cma" ? before : null}
                bny={bny}
                bnyMappings={bnyMappings}
                cma={cma}
                cmaMode={cmaMode}
                curve={curve}
                deductions={deductions}
                hasGlide={hasGlide}
                mappings={mappings}
                onOpenTargets={openTargets}
                rates={rates}
                rateSet={rateSet}
                targets={targets}
              />
              <InflationSource curve={curve} hasBny={bny !== null} />
            </>
          ),
          label: "Rates",
        },
        {
          children: (
            <TargetAllocation
              bny={bny?.latest ?? null}
              bnyMappings={bnyMappings}
              branch={branch}
              cma={cma?.latest ?? null}
              cmaMode={cmaMode}
              mappings={mappings}
              onPickHouse={setPickedHouse}
              pickedHouse={pickedHouse}
              portfolioStatus={portfolioStatus}
              split={rateSet === "cma" && !hasGlide ? null : split}
              targets={targets}
            />
          ),
          label: "Target allocation",
        },
        { children: glideTab, label: "Glide path" },
        { children: statePensionTab, label: "State pension" },
        { children: planTab, label: "Horizon & drawdown" },
      ]}
      value={tab}
    />
  );
}

function initialTabOf(open: string | undefined): TabLabel {
  return (
    tabLabels.find(
      (label) =>
        label.toLowerCase().replaceAll("&", "and").replaceAll(" ", "-") ===
        open,
    ) ?? "Rates"
  );
}
