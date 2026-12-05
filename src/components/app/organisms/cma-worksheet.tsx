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
  blendsOf,
  cmaRates,
  comparedHousesOf,
  heldAt,
  houseHorizon,
  rebalancingOf,
  riskOf,
} from "@/data/cma";
import { horizon, inflationOf } from "@/data/inflation";
import { movesBetween } from "@/data/moves";
import { nominalRate, realRate, resultsOf } from "@/data/rates";
import { listed } from "@/lib/feeders";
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

// What each sleeve is headed as, in the worksheet's columns and over its
// weights.
const headings: Record<Sleeve, string> = { bonds: "Bonds", stocks: "Stocks" };

// The worksheet's columns: each sleeve, then the portfolio they make.
const columns = [headings.stocks, headings.bonds, "Portfolio"] as const;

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
  const { bonds, stocks } = compared.blackrock.held;
  const gross20: Across = {
    bonds: (compared.blackrock.gross20.bonds + compared.bny.gross20.bonds) / 2,
    portfolio:
      stocks.share *
        ((compared.blackrock.gross20.stocks + compared.bny.gross20.stocks) /
          2) +
      bonds.share *
        ((compared.blackrock.gross20.bonds + compared.bny.gross20.bonds) / 2),
    stocks:
      (compared.blackrock.gross20.stocks + compared.bny.gross20.stocks) / 2,
  };
  const rebalancing: Across = {
    bonds:
      (compared.rebalancing.blackrock.bonds + compared.rebalancing.bny.bonds) /
      2,
    portfolio:
      (compared.rebalancing.blackrock.portfolio +
        compared.rebalancing.bny.portfolio) /
      2,
    stocks:
      (compared.rebalancing.blackrock.stocks +
        compared.rebalancing.bny.stocks) /
      2,
  };
  const avgRates: Rates = {
    bonds: gross20.bonds - deductions.fees,
    dividends: deductions.dividends,
    inflation: compared.blackrock.planInflation,
    stocks: gross20.stocks - deductions.fees - deductions.dividends,
  };
  const results = resultsOf(
    avgRates,
    compared.allocation,
    compared.hasBothRisks ? rebalancing.portfolio : 0,
  );
  const hasHedged = isHedged(stocks) || isHedged(bonds);
  return [
    weightRow({ bonds, stocks }, weight),
    {
      detail: `Mean of BlackRock (20y${hasHedged ? ", hedged" : ""}) and BNY (re-expressed to 20y)`,
      figures: figuresFor({ bonds, stocks }, gross20, {
        format: formatCurveRate,
      }),
      label: "Blended return",
    },
    feeRow({ bonds, stocks }, deductions.fees),
    ...(compared.hasBothRisks
      ? [
          {
            figures: figuresFor({ bonds, stocks }, rebalancing, {
              format: formatPoints,
            }),
            label: "Rebalancing",
          },
        ]
      : []),
    {
      figures: figuresFor({ bonds, stocks }, results.nominal, {
        format: formatPercent,
      }),
      isResult: true,
      label: "Return",
    },
    {
      figures: figuresFor({ bonds, stocks }, results.growth, {
        format: formatPercent,
      }),
      label: "Growth",
    },
    yieldRow({ bonds, stocks }, results.yield),
    {
      detail: `Over ${formatPercent(compared.blackrock.planInflation)} inflation`,
      figures: figuresFor({ bonds, stocks }, results.real, {
        format: formatPercent,
      }),
      isResult: true,
      label: "Real return",
    },
  ];
}

function BlackRockBody({
  bny,
  bnyMappings,
  cma,
  cmaMode,
  curve,
  deductions,
  mappings,
  onOpenTargets,
  split,
  targets,
}: BodyProps): JSX.Element {
  if (cma === null) {
    return (
      <EmptyState
        description="Pull BlackRock's workbook."
        icon={Sheet}
        title="No CMA pulled yet"
      />
    );
  }
  if (targets === null) {
    return <EmptyTargets />;
  }
  const blends = blendsOf(cma.latest, { mappings, targets });
  if ("short" in blends) {
    return (
      <Caution title="The CMA cannot be blended yet">
        {`${blends.short}. Fix it on the Target allocation tab.`}
      </Caution>
    );
  }
  const held = split === null ? blends : heldAt(blends, split);
  return (
    <>
      <Worksheet
        columns={columns}
        label="CMA-derived rates, worked out"
        rows={blackRockRows(held, {
          cma: cma.latest,
          curve,
          deductions,
          weight: split === null ? "Target weight" : "Glide path weight",
        })}
      />
      <Weights
        cma={cma.latest}
        heading={split === null ? "Target weights" : "Glide path weights"}
        mappings={mappings}
        scale={scaleFrom(blends, held)}
        targets={targets}
      />
      <CmaComparison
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
    </>
  );
}

// Primary rows for BlackRock (20y) mode, also reused when Lower of the
// two selects BlackRock (with canRebalance carrying dual-house
// partial-risk symmetry).
function blackRockRows(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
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
    feeRow(blends, deductions.fees),
    ...(rebalancing === null
      ? []
      : [
          {
            figures: figuresFor(blends, rebalancing, { format: formatPoints }),
            label: "Rebalancing",
          },
        ]),
    {
      figures: figuresFor(blends, results.nominal, { format: formatPercent }),
      isResult: true,
      label: "Return",
    },
    {
      figures: figuresFor(blends, results.growth, { format: formatPercent }),
      label: "Growth",
    },
    yieldRow(blends, results.yield),
    {
      detail:
        inflation === null
          ? "Once a BoE curve is pulled"
          : `Over ${formatPercent(inflation)} inflation`,
      figures:
        inflation === null
          ? ["—", "—", "—"]
          : figuresFor(blends, results.real, { format: formatPercent }),
      isResult: true,
      label: "Real return",
    },
  ];
}

function BnyBody({
  bny,
  bnyMappings,
  cma,
  cmaMode,
  curve,
  deductions,
  mappings,
  onOpenTargets,
  split,
  targets,
}: BodyProps): JSX.Element {
  if (bny === null) {
    return (
      <EmptyState
        description="Pull BNY's workbook."
        icon={Sheet}
        title="No BNY CMA pulled yet"
      />
    );
  }
  if (targets === null) {
    return <EmptyTargets />;
  }
  const blends = blendsOf(bny.latest, {
    house: "bny",
    mappings: bnyMappings,
    targets,
  });
  if ("short" in blends) {
    return (
      <Caution title="The CMA cannot be blended yet">
        {`${blends.short}. Fix it on the Target allocation tab.`}
      </Caution>
    );
  }
  const held = split === null ? blends : heldAt(blends, split);
  return (
    <>
      <Worksheet
        columns={columns}
        label="CMA-derived rates, worked out"
        rows={bnyRows(held, {
          cma: bny.latest,
          curve,
          deductions,
          weight: split === null ? "Target weight" : "Glide path weight",
        })}
      />
      <Weights
        cma={bny.latest}
        heading={split === null ? "Target weights" : "Glide path weights"}
        mappings={bnyMappings}
        scale={scaleFrom(blends, held)}
        targets={targets}
      />
      <CmaComparison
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
    </>
  );
}

// Primary rows for BNY (10y) mode, also reused when Lower of the two
// selects BNY (with canRebalance carrying dual-house partial-risk
// symmetry). When no BoE curve is pulled, dashes every row that relies
// on 10y -> 20y inflation re-expression.
function bnyRows(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  { canRebalance = true, cma, curve, deductions, weight }: RowOptions,
): readonly WorksheetRow[] {
  const { bonds, stocks } = blends;
  const gross10 = weightedOf(blends, ({ hedging, rate }) => rate + hedging);
  const risk = canRebalance ? riskOf(cma, blends, "bny") : null;
  const rawRebalancing =
    risk === null || "short" in risk ? null : rebalancingOf(blends, risk);
  const yields: Across = {
    bonds: 0,
    portfolio: stocks.share * deductions.dividends,
    stocks: deductions.dividends,
  };
  if (curve === null) {
    return [
      weightRow(blends, weight),
      {
        figures: figuresFor(blends, gross10, { format: formatCurveRate }),
        label: "Blended 10y GBP return",
      },
      {
        detail: "Once a BoE curve is pulled",
        figures: ["—", "—", "—"],
        label: "Inflation horizon (10y → 20y)",
      },
      feeRow(blends, deductions.fees),
      ...(rawRebalancing === null
        ? []
        : [{ figures: ["—", "—", "—"], label: "Rebalancing" }]),
      { figures: ["—", "—", "—"], isResult: true, label: "Return" },
      { figures: ["—", "—", "—"], label: "Growth" },
      yieldRow(blends, yields),
      {
        detail: "Once a BoE curve is pulled",
        figures: ["—", "—", "—"],
        isResult: true,
        label: "Real return",
      },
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
    weightRow(blends, weight),
    {
      figures: figuresFor(blends, gross10, { format: formatCurveRate }),
      label: "Blended 10y GBP return",
    },
    {
      detail: `Keeps BNY's real return intact from ${formatPercent(infl10)} (10y) to ${formatPercent(infl20)} (20y) inflation`,
      figures: figuresFor(blends, horizonAdjustment, { format: formatPoints }),
      label: "Inflation horizon (10y → 20y)",
    },
    feeRow(blends, deductions.fees),
    ...(rebalancing === null
      ? []
      : [
          {
            figures: figuresFor(blends, rebalancing, { format: formatPoints }),
            label: "Rebalancing",
          },
        ]),
    {
      figures: figuresFor(blends, results.nominal, { format: formatPercent }),
      isResult: true,
      label: "Return",
    },
    {
      figures: figuresFor(blends, results.growth, { format: formatPercent }),
      label: "Growth",
    },
    yieldRow(blends, results.yield),
    {
      detail: `Over ${formatPercent(infl20)} inflation`,
      figures: figuresFor(blends, results.real, { format: formatPercent }),
      isResult: true,
      label: "Real return",
    },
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
      return <BlackRockBody {...props} />;
    case "bny":
      return <BnyBody {...props} />;
  }
}

function DualBody({
  bny,
  bnyMappings,
  cma,
  cmaMode,
  curve,
  deductions,
  mappings,
  onOpenTargets,
  split,
  targets,
}: BodyProps & { readonly cmaMode: "average" | "lower" }): JSX.Element {
  if (cma === null || bny === null) {
    return (
      <EmptyState
        description={missingDualDescription(cma, bny)}
        icon={Sheet}
        title={missingDualTitle(cma, bny)}
      />
    );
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
  const weight = split === null ? "Target weight" : "Glide path weight";
  const weightHeading =
    split === null ? "Target weights" : "Glide path weights";
  const comparison = (
    <CmaComparison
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
  );
  if (cmaMode === "average") {
    return (
      <>
        <Worksheet
          columns={columns}
          label="CMA-derived rates, worked out"
          rows={averageRows(compared, deductions, weight)}
        />
        <Weights
          cma={cma.latest}
          heading={weightHeading}
          mappings={mappings}
          scale={scaleFrom(compared.blackrock.blends, compared.blackrock.held)}
          targets={targets}
        />
        {comparison}
      </>
    );
  }
  const winner = compared.lowerHouse;
  const winnerCma = winner === "bny" ? bny.latest : cma.latest;
  const winnerMappings = winner === "bny" ? bnyMappings : mappings;
  const winnerEval = compared[winner];
  const rowOptions: RowOptions = {
    canRebalance: compared.hasBothRisks,
    cma: winnerCma,
    curve,
    deductions,
    weight,
  };
  return (
    <>
      <Note>{lowerNoteOf(compared, split !== null)}</Note>
      <Worksheet
        columns={columns}
        label="CMA-derived rates, worked out"
        rows={
          winner === "bny"
            ? bnyRows(winnerEval.held, rowOptions)
            : blackRockRows(winnerEval.held, rowOptions)
        }
      />
      <Weights
        cma={winnerCma}
        heading={weightHeading}
        mappings={winnerMappings}
        scale={scaleFrom(winnerEval.blends, winnerEval.held)}
        targets={targets}
      />
      {comparison}
    </>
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
  return (
    <Caution title="The CMA cannot be blended yet">
      {`${short}. Fix it on the Target allocation tab.`}
    </Caution>
  );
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

function feeRow(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  fees: number,
): WorksheetRow {
  return {
    figures: figuresFor(
      blends,
      weightedOf(blends, () => -fees),
      { format: formatPoints },
    ),
    label: "Fee drag",
  };
}

function figuresFor(
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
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
  const winnerName = compared.lowerHouse === "bny" ? "BNY" : "BlackRock";
  const otherName = compared.lowerHouse === "bny" ? "BlackRock" : "BNY";
  const winnerReal = compared.lowerHouse === "bny" ? bnyReal : brReal;
  const otherReal = compared.lowerHouse === "bny" ? brReal : bnyReal;
  const format =
    formatPercent(winnerReal) === formatPercent(otherReal)
      ? formatCurveRate
      : formatPercent;
  return `Using ${winnerName} at ${format(winnerReal)} real${now}, against ${otherName}'s ${format(otherReal)}.`;
}

function missingDualDescription(
  cma: null | Vintages,
  bny: null | Vintages,
): string {
  if (cma === null && bny === null) {
    return "Pull BlackRock's and BNY's workbooks.";
  }
  return cma === null ? "Pull BlackRock's workbook." : "Pull BNY's workbook.";
}

function missingDualTitle(cma: null | Vintages, bny: null | Vintages): string {
  if (cma === null && bny === null) {
    return "No CMAs pulled yet";
  }
  return cma === null ? "No CMA pulled yet" : "No BNY CMA pulled yet";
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
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  held: { readonly bonds: Blend; readonly stocks: Blend },
): Readonly<Record<Sleeve, number>> {
  const of = (sleeve: Sleeve): number =>
    blends[sleeve].share === 0 ? 0 : held[sleeve].share / blends[sleeve].share;
  return { bonds: of("bonds"), stocks: of("stocks") };
}

function weightedOf(
  { bonds, stocks }: { readonly bonds: Blend; readonly stocks: Blend },
  of: (blend: Blend) => number,
): Across {
  return {
    bonds: of(bonds),
    portfolio: stocks.share * of(stocks) + bonds.share * of(bonds),
    stocks: of(stocks),
  };
}

function weightRow(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  weight: string,
): WorksheetRow {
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
  const priced = new Map(cma.assets.map(({ name, sleeve }) => [name, sleeve]));
  const sleeveOf = (category: string): Sleeve | undefined =>
    priced.get(
      mappings.find((mapping) => mapping.category === category)?.asset ?? "",
    );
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
                .filter(({ id: category }) => sleeveOf(category) === sleeve)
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

function yieldRow(
  blends: { readonly bonds: Blend; readonly stocks: Blend },
  yields: Across,
): WorksheetRow {
  return {
    figures: figuresFor(blends, yields, {
      format: formatPercent,
      shows: (blend) => blend === blends.stocks && blend.parts.length > 0,
    }),
    label: "Dividend yield",
  };
}
