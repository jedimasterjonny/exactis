"use client";

import type { JSX, ReactNode } from "react";

import { cn } from "cn";
import { ChartPie, Sheet } from "lucide-react";
import { useId } from "react";

import type { WorksheetRow } from "@/components/app/atoms/worksheet";
import type {
  Blend,
  Cma,
  CmaHouse,
  CmaMode,
  ComparedHouses,
  Deductions,
  Mapping,
  Sleeve,
  Vintages,
} from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Before, Moves, Source } from "@/data/moves";
import type { Across, Allocation, Rates } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { Note } from "@/components/app/atoms/note";
import { Panel } from "@/components/app/atoms/panel";
import { Worksheet } from "@/components/app/atoms/worksheet";
import { Caution } from "@/components/app/molecules/caution";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { CmaComparison } from "@/components/app/organisms/cma-comparison";
import { CardContent } from "@/components/kit/card";
import {
  averageRatesOf,
  blendsOf,
  categorySleevesOf,
  cmaRates,
  comparedHousesOf,
  heldAt,
  houseHorizon,
  houseLabel,
  rebalancingOf,
  riskOf,
} from "@/data/cma";
import { horizon, inflationOf } from "@/data/inflation";
import { movesBetween } from "@/data/moves";
import { nominalRate, realRate, resultsOf } from "@/data/rates";
import { listed } from "@/lib/list";
import { formatCurveRate, formatPercent, formatPoints } from "@/lib/money";
import { formatDay } from "@/lib/months";

interface BodyProps {
  readonly bny: null | Vintages;
  readonly bnyMappings: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly mappings: readonly Mapping[];
  readonly onOpenTargets?: ((house: CmaHouse) => void) | undefined;
  readonly split: Allocation | null;
  readonly targets: null | Targets;
}

interface CmaWorksheetProps {
  readonly before: Before | null;
  readonly bny?: null | Vintages;
  readonly bnyMappings?: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode?: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly fields: ReactNode;
  readonly mappings: readonly Mapping[];
  readonly onOpenTargets?: ((house: CmaHouse) => void) | undefined;
  readonly split: Allocation | null;
  readonly targets: null | Targets;
}

interface RowOptions {
  readonly canRebalance?: boolean;
  readonly cma: Cma;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly weight: string;
}

interface SleeveBlends {
  readonly bonds: Blend;
  readonly stocks: Blend;
}

interface WorkedOutProps {
  readonly blends: SleeveBlends;
  readonly comparison: BodyProps & { readonly targets: Targets };
  readonly held: SleeveBlends;
  readonly note?: string;
  readonly rows: readonly WorksheetRow[];
  readonly weightsCma: Cma;
  readonly weightsMappings: readonly Mapping[];
}

// What each sleeve is headed as, in the worksheet's columns and over its
// weights.
const headings: Record<Sleeve, string> = { bonds: "Bonds", stocks: "Stocks" };

// The worksheet's columns: each sleeve, then the portfolio they make.
const columns = [headings.stocks, headings.bonds, "Portfolio"] as const;

const dashed: readonly string[] = ["—", "—", "—"];

const emptyHouse: Record<
  CmaHouse,
  { readonly description: string; readonly title: string }
> = {
  blackrock: {
    description: "Pull BlackRock's workbook.",
    title: "No CMA pulled yet",
  },
  bny: { description: "Pull BNY's workbook.", title: "No BNY CMA pulled yet" },
};

// What each source is named as in the rows of what moved the rates.
const sourceNames: Record<Source, string> = {
  bny: "BNY CMA",
  cma: "BlackRock CMA",
  cmaMode: "CMA source",
  curve: "BoE curve",
  deductions: "Fees and yield",
  targets: "Target allocation",
};

// The body of the rates card while the CMA-derived rates are live: the
// active CMA mode worked out into the rates the plan runs on, one
// worksheet a column a sleeve and one for the portfolio, followed by
// category weights, the side-by-side BlackRock vs BNY comparison once
// both houses are pulled, and what has moved the rates since thirty
// days before.
export function CmaWorksheet({
  before,
  bny = null,
  bnyMappings = [],
  cma,
  cmaMode = "blackrock",
  curve,
  deductions,
  fields,
  mappings,
  onOpenTargets,
  split,
  targets,
}: CmaWorksheetProps): JSX.Element {
  const moves =
    before === null
      ? null
      : movesBetween(
          before.sources,
          {
            bny,
            bnyMappings,
            cma,
            cmaMode,
            curve,
            deductions,
            mappings,
            targets,
          },
          split,
        );
  return (
    <CardContent className="grid gap-8">
      {fields}
      <Body
        bny={bny}
        bnyMappings={bnyMappings}
        cma={cma}
        cmaMode={cmaMode}
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={onOpenTargets}
        split={split}
        targets={targets}
      />
      {moves !== null && before !== null && (
        <Moved moves={moves} since={before.savedOn} />
      )}
    </CardContent>
  );
}

// Primary rows for Average mode: equal mean of BlackRock (20y, hedged
// where applicable) and BNY (re-expressed onto the 20y inflation curve)
// before deducting fees once, omitting rebalancing if either house
// lacks risk.
function averageRows(
  compared: ComparedHouses,
  deductions: Deductions,
  weight: string,
): readonly WorksheetRow[] {
  const blends = compared.blackrock.held;
  const { gross20, rebalancing, results } = averageRatesOf(
    compared,
    deductions,
  );
  const hasHedged = isHedged(blends.stocks) || isHedged(blends.bonds);
  return [
    weightRow(blends, weight),
    {
      detail: `Mean of BlackRock (20y${hasHedged ? ", hedged" : ""}) and BNY (re-expressed to 20y)`,
      figures: figuresFor(blends, gross20, { format: formatCurveRate }),
      label: "Blended return",
    },
    ...tailRows(blends, deductions, {
      real: {
        inflation: compared.blackrock.planInflation,
        values: results.real,
      },
      rebalancing: compared.hasBothRisks ? rebalancing : null,
      results,
    }),
  ];
}

// Primary rows for BlackRock (20y) mode, also reused when Lower of the
// two selects BlackRock (with canRebalance carrying dual-house
// partial-risk symmetry).
function blackRockRows(
  blends: SleeveBlends,
  { canRebalance = true, cma, curve, deductions, weight }: RowOptions,
): readonly WorksheetRow[] {
  const { bonds, stocks } = blends;
  const inflation = curve === null ? null : inflationOf(curve).rate;
  const risk = canRebalance ? riskOf(cma, blends) : null;
  const rebalancing =
    risk === null || "short" in risk ? null : rebalancingOf(blends, risk);
  const results = resultsOf(
    cmaRates(blends, deductions, inflation ?? 0),
    { stocks: stocks.share },
    rebalancing === null ? 0 : rebalancing.portfolio,
  );
  return [
    weightRow(blends, weight),
    {
      figures: figuresFor(
        blends,
        weightedOf(blends, ({ rate }) => rate),
        { format: formatCurveRate },
      ),
      label: "Blended 20y GBP return",
    },
    ...(isHedged(stocks) || isHedged(bonds)
      ? [
          {
            figures: figuresFor(
              blends,
              weightedOf(blends, ({ hedging }) => hedging),
              { format: formatPoints, shows: isHedged },
            ),
            label: "GBP-hedging adjustment",
          },
        ]
      : []),
    ...tailRows(blends, deductions, {
      real: inflation === null ? null : { inflation, values: results.real },
      rebalancing,
      results,
    }),
  ];
}

function BlendCaution({ short }: { readonly short: string }): JSX.Element {
  return (
    <Caution title="The CMA cannot be blended yet">
      {`${short}. Fix it on the Target allocation tab.`}
    </Caution>
  );
}

// Primary rows for BNY (10y) mode, also reused when Lower of the two
// selects BNY (with canRebalance carrying dual-house partial-risk
// symmetry). When no BoE curve is pulled, dashes every row that relies
// on 10y -> 20y inflation re-expression.
function bnyRows(
  blends: SleeveBlends,
  { canRebalance = true, cma, curve, deductions, weight }: RowOptions,
): readonly WorksheetRow[] {
  const { bonds, stocks } = blends;
  const gross10 = weightedOf(blends, ({ hedging, rate }) => rate + hedging);
  const risk = canRebalance ? riskOf(cma, blends, "bny") : null;
  const rawRebalancing =
    risk === null || "short" in risk ? null : rebalancingOf(blends, risk);
  const head: readonly WorksheetRow[] = [
    weightRow(blends, weight),
    {
      figures: figuresFor(blends, gross10, { format: formatCurveRate }),
      label: "Blended 10y GBP return",
    },
  ];
  if (curve === null) {
    return [
      ...head,
      {
        detail: "Once a BoE curve is pulled",
        figures: dashed,
        label: "Inflation horizon (10y → 20y)",
      },
      ...tailRows(blends, deductions, {
        real: null,
        rebalancing: rawRebalancing === null ? null : "dashed",
        results: null,
      }),
    ];
  }
  const infl10 = inflationOf(curve, houseHorizon.bny).rate;
  const infl20 = inflationOf(curve, horizon).rate;
  const scale = (1 + infl20) / (1 + infl10);
  const gross20Stocks = nominalRate(realRate(gross10.stocks, infl10), infl20);
  const gross20Bonds = nominalRate(realRate(gross10.bonds, infl10), infl20);
  const horizonAdjustment: Across = {
    bonds: gross20Bonds - gross10.bonds,
    portfolio:
      stocks.share * (gross20Stocks - gross10.stocks) +
      bonds.share * (gross20Bonds - gross10.bonds),
    stocks: gross20Stocks - gross10.stocks,
  };
  const rebalancing: Across | null =
    rawRebalancing === null
      ? null
      : {
          bonds: scale * rawRebalancing.bonds,
          portfolio: scale * rawRebalancing.portfolio,
          stocks: scale * rawRebalancing.stocks,
        };
  const rates: Rates = {
    bonds: gross20Bonds - deductions.fees,
    dividends: deductions.dividends,
    inflation: infl20,
    stocks: gross20Stocks - deductions.fees - deductions.dividends,
  };
  const results = resultsOf(
    rates,
    { stocks: stocks.share },
    rebalancing === null ? 0 : rebalancing.portfolio,
  );
  return [
    ...head,
    {
      detail: `Keeps BNY's real return intact from ${formatPercent(infl10)} (10y) to ${formatPercent(infl20)} (20y) inflation`,
      figures: figuresFor(blends, horizonAdjustment, { format: formatPoints }),
      label: "Inflation horizon (10y → 20y)",
    },
    ...tailRows(blends, deductions, {
      real: { inflation: infl20, values: results.real },
      rebalancing,
      results,
    }),
  ];
}

// Resolves empty states, blend cautions, primary worksheet, weights,
// and side-by-side comparison for the active CMA mode.
function Body(props: BodyProps): JSX.Element {
  switch (props.cmaMode) {
    case "average":
    case "lower":
      return <DualBody {...props} cmaMode={props.cmaMode} />;
    case "blackrock":
    case "bny":
      return <SingleBody {...props} cmaMode={props.cmaMode} />;
  }
}

function DualBody(
  props: BodyProps & { readonly cmaMode: "average" | "lower" },
): JSX.Element {
  const {
    bny,
    bnyMappings,
    cma,
    cmaMode,
    curve,
    deductions,
    mappings,
    split,
    targets,
  } = props;
  if (cma === null || bny === null) {
    return <EmptyState icon={Sheet} {...missingDualCopy(cma, bny)} />;
  }
  if (targets === null) {
    return <EmptyTargets />;
  }
  const compared = comparedHousesOf(
    { bny, bnyMappings, cma, cmaMode, curve, deductions, mappings, targets },
    split,
  );
  if ("short" in compared) {
    return dualShortfallOf(cmaMode, curve, compared.short);
  }
  const weight = weightLabel(split);
  const comparison = { ...props, targets };
  if (cmaMode === "average") {
    return (
      <WorkedOut
        blends={compared.blackrock.blends}
        comparison={comparison}
        held={compared.blackrock.held}
        rows={averageRows(compared, deductions, weight)}
        weightsCma={cma.latest}
        weightsMappings={mappings}
      />
    );
  }
  const winner = compared.lowerHouse;
  const winnerCma = winner === "bny" ? bny.latest : cma.latest;
  const winnerMappings = winner === "bny" ? bnyMappings : mappings;
  const winnerEval = compared[winner];
  return (
    <WorkedOut
      blends={winnerEval.blends}
      comparison={comparison}
      held={winnerEval.held}
      note={lowerNoteOf(compared, split !== null)}
      rows={houseRows(winner, winnerEval.held, {
        canRebalance: compared.hasBothRisks,
        cma: winnerCma,
        curve,
        deductions,
        weight,
      })}
      weightsCma={winnerCma}
      weightsMappings={winnerMappings}
    />
  );
}

function dualShortfallOf(
  mode: "average" | "lower",
  curve: Curve | null,
  short: string,
): JSX.Element {
  if (curve === null && short === "No inflation curve is pulled") {
    return (
      <Caution
        title={
          mode === "average"
            ? "Pull a BoE curve to average BlackRock and BNY"
            : "Pull a BoE curve to compare BlackRock and BNY"
        }
      >
        {mode === "average"
          ? "Average mode re-expresses BNY's 10-year returns onto the 20-year inflation curve before averaging with BlackRock."
          : "Lower of the two compares BlackRock and BNY in real terms using the BoE inflation curve."}
      </Caution>
    );
  }
  return <BlendCaution short={short} />;
}

function EmptyTargets(): JSX.Element {
  return (
    <EmptyState
      description="Upload a portfolio file on Portfolio, or sync it on the Target allocation tab."
      icon={ChartPie}
      title="No target allocation yet"
    />
  );
}

function figuresFor(
  { bonds, stocks }: SleeveBlends,
  { bonds: bond, portfolio, stocks: stock }: Across,
  {
    format,
    shows = (blend): boolean => blend.parts.length > 0,
  }: {
    readonly format: (value: number) => string;
    readonly shows?: (blend: Blend) => boolean;
  },
): readonly string[] {
  return [
    shows(stocks) ? format(stock) : "—",
    shows(bonds) ? format(bond) : "—",
    format(portfolio),
  ];
}

function houseRows(
  house: CmaHouse,
  blends: SleeveBlends,
  options: RowOptions,
): readonly WorksheetRow[] {
  return house === "bny"
    ? bnyRows(blends, options)
    : blackRockRows(blends, options);
}

function isHedged(blend: Blend): boolean {
  return (
    blend.share > 0 &&
    blend.parts.some(({ asset }) => asset.hedges !== undefined)
  );
}

// Calm explanation above the primary worksheet when Lower of the two is
// active, naming the winning house against the other (falling back to
// 3dp when two unequal houses round to the same 2dp percentage, or
// noting an exact tie in BlackRock's favour).
function lowerNoteOf(compared: ComparedHouses, hasGlide: boolean): string {
  const brReal = compared.real.blackrock.portfolio;
  const bnyReal = compared.real.bny.portfolio;
  const now = hasGlide ? " now" : "";
  if (brReal === bnyReal) {
    return `Using BlackRock (both give ${formatPercent(brReal)} real${now}).`;
  }
  const winnerName = houseLabel(compared.lowerHouse);
  const otherName = houseLabel(
    compared.lowerHouse === "bny" ? "blackrock" : "bny",
  );
  const winnerReal = compared.lowerHouse === "bny" ? bnyReal : brReal;
  const otherReal = compared.lowerHouse === "bny" ? brReal : bnyReal;
  const format =
    formatPercent(winnerReal) === formatPercent(otherReal)
      ? formatCurveRate
      : formatPercent;
  return `Using ${winnerName} at ${format(winnerReal)} real${now}, against ${otherName}'s ${format(otherReal)}.`;
}

function missingDualCopy(
  cma: null | Vintages,
  bny: null | Vintages,
): { readonly description: string; readonly title: string } {
  if (cma === null && bny === null) {
    return {
      description: "Pull BlackRock's and BNY's workbooks.",
      title: "No CMAs pulled yet",
    };
  }
  return emptyHouse[cma === null ? "blackrock" : "bny"];
}

// What moved the rates since the day given, as a worksheet that adds up
// down its columns, or a note that nothing has.
function Moved({
  moves,
  since,
}: {
  readonly moves: Moves;
  readonly since: string;
}): JSX.Element {
  const id = useId();
  const day = formatDay(since);
  const points = ({ inflation, planRate, real }: Moves["now"]): string[] =>
    [planRate, inflation, real].map((figure) => formatPoints(figure, 2));
  const percents = ({ inflation, planRate, real }: Moves["now"]): string[] =>
    [planRate, inflation, real].map((figure) => formatPercent(figure));
  return (
    <section aria-labelledby={id} className="grid gap-4">
      <h3 className="label text-muted-foreground" id={id}>
        {`What moved since ${day}`}
      </h3>
      {moves.steps.length === 0 ? (
        <Note>{`Nothing has moved the rates since ${day}.`}</Note>
      ) : (
        <Worksheet
          columns={["Plan rate", "Inflation", "Real return"]}
          label="What moved the rates, worked out"
          rows={[
            { figures: percents(moves.before), label: "Then" },
            ...moves.steps.map(({ by, sources }) => ({
              figures: points(by),
              label: listed.format(sources.map((one) => sourceNames[one])),
            })),
            { figures: percents(moves.now), isResult: true, label: "Now" },
          ]}
        />
      )}
    </section>
  );
}

function scaleFrom(
  blends: SleeveBlends,
  held: SleeveBlends,
): Readonly<Record<Sleeve, number>> {
  const of = (sleeve: Sleeve): number =>
    blends[sleeve].share === 0 ? 0 : held[sleeve].share / blends[sleeve].share;
  return { bonds: of("bonds"), stocks: of("stocks") };
}

function SingleBody(
  props: BodyProps & { readonly cmaMode: CmaHouse },
): JSX.Element {
  const {
    bny,
    bnyMappings,
    cma,
    cmaMode,
    curve,
    deductions,
    mappings,
    split,
    targets,
  } = props;
  const vintages = cmaMode === "bny" ? bny : cma;
  const houseMappings = cmaMode === "bny" ? bnyMappings : mappings;
  if (vintages === null) {
    return <EmptyState icon={Sheet} {...emptyHouse[cmaMode]} />;
  }
  if (targets === null) {
    return <EmptyTargets />;
  }
  const blends = blendsOf(vintages.latest, {
    house: cmaMode,
    mappings: houseMappings,
    targets,
  });
  if ("short" in blends) {
    return <BlendCaution short={blends.short} />;
  }
  const held = split === null ? blends : heldAt(blends, split);
  return (
    <WorkedOut
      blends={blends}
      comparison={{ ...props, targets }}
      held={held}
      rows={houseRows(cmaMode, held, {
        cma: vintages.latest,
        curve,
        deductions,
        weight: weightLabel(split),
      })}
      weightsCma={vintages.latest}
      weightsMappings={houseMappings}
    />
  );
}

// Shared six-row tail across Average, BlackRock, and BNY worksheets:
// fee drag, optional rebalancing (dashed when BNY has risk without a
// curve), return, growth, dividend yield, and real return.
function tailRows(
  blends: SleeveBlends,
  deductions: Deductions,
  {
    real,
    rebalancing,
    results,
  }: {
    readonly real: null | {
      readonly inflation: number;
      readonly values: Across;
    };
    readonly rebalancing: "dashed" | Across | null;
    readonly results: null | {
      readonly growth: Across;
      readonly nominal: Across;
    };
  },
): readonly WorksheetRow[] {
  return [
    {
      figures: figuresFor(
        blends,
        weightedOf(blends, () => -deductions.fees),
        { format: formatPoints },
      ),
      label: "Fee drag",
    },
    ...(rebalancing === null
      ? []
      : [
          {
            figures:
              rebalancing === "dashed"
                ? dashed
                : figuresFor(blends, rebalancing, { format: formatPoints }),
            label: "Rebalancing",
          },
        ]),
    {
      figures:
        results === null
          ? dashed
          : figuresFor(blends, results.nominal, { format: formatPercent }),
      isResult: true,
      label: "Return",
    },
    {
      figures:
        results === null
          ? dashed
          : figuresFor(blends, results.growth, { format: formatPercent }),
      label: "Growth",
    },
    {
      figures: figuresFor(
        blends,
        {
          bonds: 0,
          portfolio: blends.stocks.share * deductions.dividends,
          stocks: deductions.dividends,
        },
        {
          format: formatPercent,
          shows: (blend) => blend === blends.stocks && blend.parts.length > 0,
        },
      ),
      label: "Dividend yield",
    },
    {
      detail:
        real === null
          ? "Once a BoE curve is pulled"
          : `Over ${formatPercent(real.inflation)} inflation`,
      figures:
        real === null
          ? dashed
          : figuresFor(blends, real.values, { format: formatPercent }),
      isResult: true,
      label: "Real return",
    },
  ];
}

function weightedOf(
  { bonds, stocks }: SleeveBlends,
  of: (blend: Blend) => number,
): Across {
  return {
    bonds: of(bonds),
    portfolio: stocks.share * of(stocks) + bonds.share * of(bonds),
    stocks: of(stocks),
  };
}

function weightLabel(split: Allocation | null): string {
  return split === null ? "Target weight" : "Glide path weight";
}

function weightRow(blends: SleeveBlends, weight: string): WorksheetRow {
  return {
    figures: figuresFor(
      blends,
      {
        bonds: blends.bonds.share,
        portfolio: blends.stocks.share + blends.bonds.share,
        stocks: blends.stocks.share,
      },
      { format: formatPercent, shows: () => true },
    ),
    label: weight,
  };
}

// Every category's share of the whole, on a sunken panel headed as a
// region of its own beneath the worksheet, split by the sleeve it blends
// into, the one its class in the latest vintage is priced in, and scaled
// by how far its sleeve is held above or below the target allocation's
// share of it, as a glide path holds it: a share of nothing muted.
function Weights({
  cma,
  heading,
  mappings,
  scale,
  targets,
}: {
  readonly cma: Cma;
  readonly heading: string;
  readonly mappings: readonly Mapping[];
  readonly scale: Readonly<Record<Sleeve, number>>;
  readonly targets: Targets;
}): JSX.Element {
  const id = useId();
  const sleeves = categorySleevesOf(cma, mappings);
  return (
    <Panel aria-labelledby={id}>
      <h3 className="label text-muted-foreground" id={id}>
        {heading}
      </h3>
      <div className="grid gap-6 lg:grid-cols-2 lg:gap-8 xl:grid-cols-3">
        {(["stocks", "bonds"] as const).map((sleeve) => (
          <div
            aria-labelledby={`${id}-${sleeve}`}
            className={cn(
              "grid content-start gap-3",
              sleeve === "stocks" && "xl:col-span-2",
            )}
            key={sleeve}
            role="group"
          >
            <h4 className="label text-muted-foreground" id={`${id}-${sleeve}`}>
              {headings[sleeve]}
            </h4>
            <dl className={cn(sleeve === "stocks" && "xl:columns-2 xl:gap-8")}>
              {targets.categories
                .filter(({ id: category }) => sleeves.get(category) === sleeve)
                .map(({ id: category, name, share }) => {
                  const tone =
                    share === 0 ? "text-muted-foreground" : undefined;
                  return (
                    <div
                      className="flex break-inside-avoid justify-between gap-4 pb-3"
                      key={category}
                    >
                      <dt className={tone}>{name}</dt>
                      <dd className={cn("figure", tone)}>
                        {formatPercent(share * scale[sleeve])}
                      </dd>
                    </div>
                  );
                })}
            </dl>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function WorkedOut({
  blends,
  comparison,
  held,
  note,
  rows,
  weightsCma,
  weightsMappings,
}: WorkedOutProps): JSX.Element {
  return (
    <>
      {note !== undefined && <Note>{note}</Note>}
      <Worksheet
        columns={columns}
        label="CMA-derived rates, worked out"
        rows={rows}
      />
      <Weights
        cma={weightsCma}
        heading={
          comparison.split === null ? "Target weights" : "Glide path weights"
        }
        mappings={weightsMappings}
        scale={scaleFrom(blends, held)}
        targets={comparison.targets}
      />
      <CmaComparison {...comparison} />
    </>
  );
}
