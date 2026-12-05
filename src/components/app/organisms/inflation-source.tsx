"use client";

import type { JSX } from "react";

import { ChartSpline } from "lucide-react";
import { useId } from "react";

import type { Curve } from "@/data/inflation";

import { CurvePull } from "@/components/app/atoms/curve-pull";
import { Ledger } from "@/components/app/atoms/ledger";
import { Note } from "@/components/app/atoms/note";
import { Panel } from "@/components/app/atoms/panel";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { CurveChart } from "@/components/app/organisms/curve-chart";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Badge } from "@/components/kit/badge";
import { CardContent } from "@/components/kit/card";
import { houseHorizon } from "@/data/cma";
import {
  horizon,
  inflationOf,
  maturities,
  rpiAligned,
  rpiWedge,
} from "@/data/inflation";
import { formatCurveRate, formatPercent, formatPoints } from "@/lib/money";
import { formatDay, monthName } from "@/lib/months";
import { assumptions, subsectionLabel } from "@/lib/nav";

interface InflationSourceProps {
  readonly curve: Curve | null;
  readonly hasBny?: boolean;
}

// The assumptions screen's inflation card: the rate the gilt market
// gives and how it is derived, which the plan takes while it runs on the
// CMA-derived rates, and which is there to check the inflation typed
// against while it runs on the rates typed by hand. Once BNY is pulled,
// a quiet note beneath the ledger also shows the 10-year BoE inflation
// derivation used to deflate BNY's 10-year returns before re-expression,
// and the maturity panel distinguishes 10y · BNY beside 20y · plan.
export function InflationSource({
  curve,
  hasBny = false,
}: InflationSourceProps): JSX.Element {
  return (
    <SectionCard
      actions={
        <>
          <Badge variant="secondary">
            <ChartSpline aria-hidden />
            BoE implied curve
          </Badge>
          <CurvePull />
        </>
      }
      label={subsectionLabel(assumptions, 2)}
      title="Inflation source"
    >
      <CardContent>
        {curve === null ? (
          <EmptyState
            description="Pull the latest curve."
            icon={ChartSpline}
            title="No curve pulled yet"
          />
        ) : (
          <Derivation curve={curve} hasBny={hasBny} />
        )}
      </CardContent>
    </SectionCard>
  );
}

// The curve at each maturity it is read at, on a sunken panel headed as
// a region of its own: drawn, with the inflation derived from it across
// it, then listed, the active horizon point(s) in the foreground and the
// rest muted.
function ByMaturity({
  curve,
  derived,
  hasBny,
}: {
  readonly curve: Curve;
  readonly derived: number;
  readonly hasBny: boolean;
}): JSX.Element {
  const id = useId();
  return (
    <Panel aria-labelledby={id} className="self-start">
      <h3 className="label text-muted-foreground" id={id}>
        Curve, by maturity
      </h3>
      <CurveChart curve={curve} derived={derived} hasBny={hasBny} />
      <dl className="grid gap-3">
        {maturities.map((years) => {
          const isHighlighted =
            years === horizon || (hasBny && years === houseHorizon.bny);
          const tone = isHighlighted ? undefined : "text-muted-foreground";
          return (
            <div className="flex justify-between gap-4 figure" key={years}>
              <dt className={tone}>{maturityLabel(years, hasBny)}</dt>
              <dd className={tone}>{formatCurveRate(curve.implied[years])}</dd>
            </div>
          );
        })}
      </dl>
    </Panel>
  );
}

// The steps from the curve to the derived rate beside the curve they
// start from, side by side where the card is wide enough and the curve
// beneath where it is not.
function Derivation({
  curve,
  hasBny,
}: {
  readonly curve: Curve;
  readonly hasBny: boolean;
}): JSX.Element {
  const inflation = inflationOf(curve);
  const tenYear = hasBny ? inflationOf(curve, houseHorizon.bny) : null;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
      <div className="grid content-start gap-4">
        <Ledger
          steps={[
            {
              detail: `Gilt curve as at ${formatDay(curve.asOf)}`,
              figure: formatCurveRate(inflation.implied),
              label: `BoE implied inflation, ${String(horizon)}-year`,
            },
            {
              detail: `${inflation.years.toFixed(2)} / ${String(horizon)} of the ${formatPoints(rpiWedge, 2)} wedge`,
              figure: formatPoints(-inflation.wedge),
              label: `RPI → CPIH wedge, pre-${monthName(rpiAligned.month, "short")}-${String(rpiAligned.year)} share`,
            },
            {
              detail: "Standing assumption",
              figure: formatPoints(-inflation.premium),
              label: "Inflation risk premium",
            },
          ]}
          total={formatPercent(inflation.rate)}
          totalName="Derived inflation"
        />
        {tenYear !== null && (
          <Note>
            {`BNY's 10-year returns are deflated over ${formatPercent(tenYear.rate)} 10-year BoE inflation (${formatCurveRate(tenYear.implied)} implied less ${formatPoints(tenYear.wedge)} wedge and ${formatPoints(tenYear.premium)} risk premium) before re-expression onto the ${String(horizon)}-year curve.`}
          </Note>
        )}
      </div>
      <ByMaturity curve={curve} derived={inflation.rate} hasBny={hasBny} />
    </div>
  );
}

function maturityLabel(years: number, hasBny: boolean): string {
  if (hasBny && years === houseHorizon.bny) {
    return `${String(years)}y · BNY`;
  }
  if (hasBny && years === horizon) {
    return `${String(years)}y · plan`;
  }
  return `${String(years)}y`;
}
