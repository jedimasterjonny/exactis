"use client";

import type { JSX } from "react";

import { Check } from "lucide-react";
import { useId, useOptimistic } from "react";

import type {
  Cma,
  CmaHouse,
  CmaMode,
  CmaSources,
  Deductions,
  Mapping,
  Sleeve,
  Vintages,
} from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Before } from "@/data/moves";
import type { Allocation, RateSet as Chosen, Rates } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { saveCmaMode, saveDeductions, saveRateSet } from "@/actions/plan";
import { FieldRow } from "@/components/app/atoms/field-row";
import { Caution } from "@/components/app/molecules/caution";
import { CmaPullMenu } from "@/components/app/molecules/cma-pull-menu";
import { RateField } from "@/components/app/molecules/figure-field";
import { RadioChoice } from "@/components/app/molecules/radio-choice";
import { CmaWorksheet } from "@/components/app/organisms/cma-worksheet";
import { CustomRates } from "@/components/app/organisms/custom-rates";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Button } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { RadioGroup } from "@/components/kit/radio-group";
import {
  blendsOf,
  derivedSet,
  stocksMoved,
  vintageMonth,
  vintageName,
} from "@/data/cma";
import { useSender } from "@/hooks/use-sender";
import { counted } from "@/lib/count";
import { formatPercent, formatPoints } from "@/lib/money";
import { formatDay, today } from "@/lib/months";
import { assumptions, subsectionLabel } from "@/lib/nav";

interface RateSetProps {
  readonly allocation: Allocation;
  readonly before: Before | null;
  readonly bny?: null | Vintages;
  readonly bnyMappings?: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode?: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly hasGlide: boolean;
  readonly mappings: readonly Mapping[];
  readonly onOpenTargets?: ((house: CmaHouse) => void) | undefined;
  readonly rates: Rates;
  readonly rateSet: Chosen;
  readonly targets: null | Targets;
}

type ReadySources = CmaSources & {
  readonly bny: null | Vintages;
  readonly bnyMappings: readonly Mapping[];
};

const modeChoices: readonly {
  readonly description: string;
  readonly label: string;
  readonly value: CmaMode;
}[] = [
  {
    description: "BlackRock's 20y GBP assumptions",
    label: "BlackRock",
    value: "blackrock",
  },
  {
    description: "BNY's 10y GBP assumptions, adjusted to 20y inflation",
    label: "BNY",
    value: "bny",
  },
  {
    description: "Equal mean of BlackRock and BNY",
    label: "Average",
    value: "average",
  },
  {
    description: "Whichever house gives the lower real return",
    label: "Lower of the two",
    value: "lower",
  },
];

// What the toast says when a CMA mode is chosen.
const modeRunsOn: Record<CmaMode, string> = {
  average: "The CMA rates average BlackRock and BNY",
  blackrock: "The CMA rates run on BlackRock",
  bny: "The CMA rates run on BNY",
  lower: "The CMA rates run on the lower of BlackRock and BNY",
};

// What the toast says the plan now runs on, by the set chosen.
const runsOn: Record<Chosen, string> = {
  cma: "The plan runs on the CMA-derived rates",
  custom: "The plan runs on the custom rates",
};

// The rates the plan runs on, at the head of the assumptions screen: one
// card, titled by the set that is live, with the choice of set and CMA
// source mode in its header and a pull menu for both BlackRock and BNY
// workbooks in its corner.
export function RateSet({
  allocation,
  before,
  bny = null,
  bnyMappings = [],
  cma,
  cmaMode = "blackrock",
  curve,
  deductions,
  hasGlide,
  mappings,
  onOpenTargets,
  rates,
  rateSet,
  targets,
}: RateSetProps): JSX.Element {
  const [chosen, choose] = useOptimistic(rateSet);
  const [activeMode, setActiveMode] = useOptimistic(cmaMode);
  const [shown, show] = useOptimistic(
    deductions,
    (current: Deductions, patch: Partial<Deductions>) => ({
      ...current,
      ...patch,
    }),
  );
  const { isSending, send } = useSender();
  const asideId = useId();
  const sourceId = useId();
  const split = hasGlide ? allocation : null;
  const sources = {
    bny,
    bnyMappings,
    cma,
    cmaMode: activeMode,
    curve,
    deductions: shown,
    mappings,
    targets,
  };

  function sendDeductions(
    patch: Partial<Pick<Deductions, "dividends" | "fees">>,
    title: string,
  ): void {
    send(
      async () => {
        show({ ...patch, setOn: today() });
        return saveDeductions(patch);
      },
      {
        failure: "Deductions not saved",
        success: (saved) => ({
          description: `Fees ${formatPercent(saved.fees)} · dividend yield ${formatPercent(saved.dividends)}`,
          title,
        }),
      },
    );
  }

  function save(key: "dividends" | "fees", value: number): void {
    if (formatPercent(value) !== formatPercent(shown[key])) {
      sendDeductions({ [key]: value }, "Deductions saved");
    }
  }

  // Historical is never chosen, since it cannot be pressed, so what is
  // not the CMA's is the rates typed.
  function pick(value: unknown): void {
    const next: Chosen = value === "cma" ? "cma" : "custom";
    send(
      async () => {
        choose(next);
        return saveRateSet(next);
      },
      {
        failure: "Rate set not changed",
        success: (saved) => ({
          description: runsOn[saved],
          title: "Rate set chosen",
        }),
      },
    );
  }

  function pickMode(value: unknown): void {
    const next = modeFrom(value);
    send(
      async () => {
        setActiveMode(next);
        return saveCmaMode(next);
      },
      {
        failure: "CMA source not changed",
        success: (saved) => ({
          description: modeRunsOn[saved],
          title: "CMA source chosen",
        }),
      },
    );
  }

  const modeGroup = (
    <RadioGroup
      aria-labelledby={sourceId}
      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      onValueChange={pickMode}
      value={activeMode}
    >
      {modeChoices.map(({ description, label, value }) => {
        const reason = readinessOf(value, sources, {
          isCustom: chosen === "custom",
          split,
        });
        return (
          <RadioChoice
            isDisabled={chosen === "cma" && reason !== null}
            key={value}
            label={label}
            value={value}
          >
            {reason === null ? description : `${description} · ${reason}`}
          </RadioChoice>
        );
      })}
    </RadioGroup>
  );

  const fields = (
    <div className="grid gap-4">
      <FieldRow layout="pair">
        <RateField
          hint="Fund OCFs plus platform charge"
          label="Fee drag"
          min={0}
          onValueCommitted={(value) => {
            save("fees", value);
          }}
          value={shown.fees}
        />
        <RateField
          label="Dividend yield"
          min={0}
          onValueCommitted={(value) => {
            save("dividends", value);
          }}
          value={shown.dividends}
        />
      </FieldRow>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {shown.setOn === undefined
            ? "Fees and yield not dated"
            : `Fees and yield confirmed ${formatDay(shown.setOn)}`}
        </p>
        <Button
          disabled={isSending}
          onClick={() => {
            sendDeductions({}, "Deductions confirmed");
          }}
          size="sm"
          variant="outline"
        >
          <Check aria-hidden />
          Still right
        </Button>
      </div>
    </div>
  );

  return (
    <>
      {chosen === "custom" && (
        <Caution title="Custom rates are live">
          They do not follow a new CMA or BoE curve, and accounts linked to
          Portfolio fall back to the plan rate.
        </Caution>
      )}
      <SectionCard
        actions={<CmaPullMenu bny={bny} cma={cma} />}
        {...(chosen === "cma" && {
          caption: sourceOf(activeMode, {
            bny,
            bnyMappings,
            cma,
            mappings,
            targets,
          }),
        })}
        controls={
          <div className="grid gap-4">
            <RadioGroup
              aria-label="Rate set"
              className="grid gap-4 sm:grid-cols-3"
              onValueChange={pick}
              value={chosen}
            >
              <RadioChoice label="From CMA" value="cma">
                Capital market assumptions, by your target allocation
              </RadioChoice>
              <RadioChoice label="Custom" value="custom">
                Typed by hand, flat for life
              </RadioChoice>
              <RadioChoice isDisabled label="Historical" value="historical">
                Not built yet
              </RadioChoice>
            </RadioGroup>
            {chosen === "cma" && (
              <div className="grid gap-3 border-t pt-4">
                <span className="label text-muted-foreground" id={sourceId}>
                  CMA source
                </span>
                {modeGroup}
              </div>
            )}
          </div>
        }
        label={subsectionLabel(assumptions, 1)}
        title={chosen === "cma" ? "CMA-derived rates" : "Custom rates"}
      >
        {chosen === "cma" ? (
          <CmaWorksheet
            before={before}
            bny={bny}
            bnyMappings={bnyMappings}
            cma={cma}
            cmaMode={activeMode}
            curve={curve}
            deductions={shown}
            fields={fields}
            mappings={mappings}
            onOpenTargets={onOpenTargets}
            split={split}
            targets={targets}
          />
        ) : (
          <>
            <CustomRates
              allocation={allocation}
              hasGlide={hasGlide}
              rates={rates}
            />
            <CardContent>
              <section
                aria-labelledby={asideId}
                className="grid gap-4 border-t pt-6"
              >
                <h3 className="label text-muted-foreground" id={asideId}>
                  For the CMA&apos;s rates
                </h3>
                <div className="grid gap-3">
                  <div className="grid gap-1">
                    <span className="label text-muted-foreground" id={sourceId}>
                      CMA source
                    </span>
                    <p className="text-sm text-muted-foreground">
                      Also sets the volatility source for Chance of success
                    </p>
                  </div>
                  {modeGroup}
                </div>
                {fields}
              </section>
            </CardContent>
          </>
        )}
      </SectionCard>
    </>
  );
}

function blendsReadiness(
  house: CmaHouse,
  cma: Cma,
  {
    mappings,
    targets,
  }: { readonly mappings: readonly Mapping[]; readonly targets: Targets },
): null | string {
  const missing = missingCountOf(cma, { mappings, targets });
  if (missing > 0) {
    const label = house === "bny" ? "BNY" : "BlackRock";
    return missing === 1
      ? `1 category needs a ${label} class`
      : `${String(missing)} categories need ${label} classes`;
  }
  const blends = blendsOf(cma, { house, mappings, targets });
  return "short" in blends ? blends.short : null;
}

function conflictCountOf(
  targets: Targets,
  blackrock: { readonly cma: Cma; readonly mappings: readonly Mapping[] },
  bny: { readonly cma: Cma; readonly mappings: readonly Mapping[] },
): number {
  const sleeveOf = (
    cma: Cma,
    list: readonly Mapping[],
  ): ReadonlyMap<string, Sleeve | undefined> => {
    const byAsset = new Map(
      cma.assets.map(({ name, sleeve }) => [name, sleeve]),
    );
    return new Map(
      list.map(({ asset, category }) => [category, byAsset.get(asset)]),
    );
  };
  const brSleeve = sleeveOf(blackrock.cma, blackrock.mappings);
  const bnySleeve = sleeveOf(bny.cma, bny.mappings);
  return targets.categories.filter(
    ({ id, share }) => share > 0 && brSleeve.get(id) !== bnySleeve.get(id),
  ).length;
}

function dualReadiness({
  bny,
  bnyMappings,
  cma,
  mappings,
  targets,
}: ReadySources): null | string {
  if (cma === null) {
    return "No BlackRock CMA is pulled";
  }
  if (bny === null) {
    return "No BNY CMA is pulled";
  }
  if (targets === null) {
    return "No target allocation is synced to weight the CMA by";
  }
  const brShort = blendsReadiness("blackrock", cma.latest, {
    mappings,
    targets,
  });
  if (brShort !== null) {
    return brShort;
  }
  const bnyShort = blendsReadiness("bny", bny.latest, {
    mappings: bnyMappings,
    targets,
  });
  if (bnyShort !== null) {
    return bnyShort;
  }
  const conflicts = conflictCountOf(
    targets,
    { cma: cma.latest, mappings },
    { cma: bny.latest, mappings: bnyMappings },
  );
  return conflicts > 0
    ? `Fix ${counted(conflicts, "sleeve conflict")} on Target allocation`
    : null;
}

function missingCountOf(
  cma: Cma,
  {
    mappings,
    targets,
  }: { readonly mappings: readonly Mapping[]; readonly targets: Targets },
): number {
  const priced = new Set(cma.assets.map(({ name }) => name));
  const mapped = new Set(
    mappings
      .filter(({ asset }) => priced.has(asset))
      .map(({ category }) => category),
  );
  return targets.categories.filter(
    ({ id, share }) => share > 0 && !mapped.has(id),
  ).length;
}

function modeBlendReadiness(
  mode: CmaMode,
  sources: ReadySources,
): null | string {
  switch (mode) {
    case "average":
    case "lower":
      return dualReadiness(sources);
    case "blackrock":
      return singleReadiness("blackrock", {
        mappings: sources.mappings,
        targets: sources.targets,
        vintages: sources.cma,
      });
    case "bny":
      return singleReadiness("bny", {
        mappings: sources.bnyMappings,
        targets: sources.targets,
        vintages: sources.bny,
      });
  }
}

function modeFrom(value: unknown): CmaMode {
  switch (value) {
    case "average":
    case "bny":
    case "lower":
      return value;
    default:
      return "blackrock";
  }
}

// Evaluates whether a CMA source mode has every prerequisite it needs,
// returning a compact summary for mapping and sleeve-conflict gaps or
// null when ready. Under Custom rates, no mode requires a BoE curve
// because spreadOf runs curve-free across all four modes.
function readinessOf(
  mode: CmaMode,
  sources: ReadySources,
  {
    isCustom,
    split,
  }: { readonly isCustom: boolean; readonly split: Allocation | null },
): null | string {
  const blendShort = modeBlendReadiness(mode, sources);
  if (blendShort !== null) {
    return blendShort;
  }
  if (isCustom) {
    return null;
  }
  const derived = derivedSet({ ...sources, cmaMode: mode }, split);
  return "short" in derived ? derived.short : null;
}

function singleCaption(
  house: CmaHouse,
  vintages: null | Vintages,
  {
    mappings,
    targets,
  }: {
    readonly mappings: readonly Mapping[];
    readonly targets: null | Targets;
  },
): string {
  if (vintages === null) {
    return house === "bny" ? "No BNY CMA pulled yet" : "No CMA pulled yet";
  }
  const dated =
    house === "bny"
      ? `BNY ${vintageName(vintages.latest, "bny")} edition, updated ${formatDay(vintages.latest.asOf)}`
      : `${vintageName(vintages.latest)} CMA, data as of ${formatDay(vintages.latest.asOf)}`;
  const moved = stocksMoved(vintages, targets, mappings);
  if (vintages.previous === null || moved === null) {
    return dated;
  }
  const way = moved < 0 ? "down" : "up";
  return `${dated} · stocks ${way} ${formatPoints(Math.abs(moved), 2)} on ${vintageMonth(vintages.previous, house)}`;
}

function singleReadiness(
  house: CmaHouse,
  {
    mappings,
    targets,
    vintages,
  }: {
    readonly mappings: readonly Mapping[];
    readonly targets: null | Targets;
    readonly vintages: null | Vintages;
  },
): null | string {
  if (vintages === null) {
    return house === "bny"
      ? "No BNY CMA is pulled"
      : "No BlackRock CMA is pulled";
  }
  if (targets === null) {
    return "No target allocation is synced to weight the CMA by";
  }
  return blendsReadiness(house, vintages.latest, { mappings, targets });
}

// What the CMA-derived rates come from: the active house vintage(s),
// their data dates, and how far stocks moved from each house's previous
// vintage once one is held and both blend.
function sourceOf(
  mode: CmaMode,
  {
    bny,
    bnyMappings,
    cma,
    mappings,
    targets,
  }: {
    readonly bny: null | Vintages;
    readonly bnyMappings: readonly Mapping[];
    readonly cma: null | Vintages;
    readonly mappings: readonly Mapping[];
    readonly targets: null | Targets;
  },
): string {
  if (mode === "blackrock") {
    return singleCaption("blackrock", cma, { mappings, targets });
  }
  if (mode === "bny") {
    return singleCaption("bny", bny, { mappings: bnyMappings, targets });
  }
  if (cma === null && bny === null) {
    return "No CMAs pulled yet";
  }
  if (cma === null) {
    return "No BlackRock CMA pulled yet";
  }
  if (bny === null) {
    return "No BNY CMA pulled yet";
  }
  const brMoved = stocksMoved(cma, targets, mappings);
  const bnyMoved = stocksMoved(bny, targets, bnyMappings);
  return [
    `BlackRock ${vintageMonth(cma.latest)} (data ${formatDay(cma.latest.asOf)}) and BNY ${vintageMonth(bny.latest, "bny")} (updated ${formatDay(bny.latest.asOf)})`,
    ...(cma.previous !== null && brMoved !== null
      ? [
          `BlackRock stocks ${brMoved < 0 ? "down" : "up"} ${formatPoints(Math.abs(brMoved), 2)} on ${vintageMonth(cma.previous)}`,
        ]
      : []),
    ...(bny.previous !== null && bnyMoved !== null
      ? [
          `BNY stocks ${bnyMoved < 0 ? "down" : "up"} ${formatPoints(Math.abs(bnyMoved), 2)} on ${vintageMonth(bny.previous, "bny")}`,
        ]
      : []),
  ].join(" · ");
}
