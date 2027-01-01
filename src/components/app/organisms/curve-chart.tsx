"use client";

import type { JSX } from "react";
import type { TooltipContentProps } from "recharts";

import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";

import type { Curve } from "@/data/inflation";

import { ChartTip } from "@/components/app/atoms/chart-tip";
import { ChartContainer, ChartTooltip } from "@/components/kit/chart";
import { houseHorizon } from "@/data/cma";
import { horizon, maturities } from "@/data/inflation";
import { formatCurveRate, formatPercent } from "@/lib/money";

interface CurveChartProps {
  readonly curve: Curve;
  readonly derived: number;
  readonly hasBny?: boolean;
}

// The series the chart draws, in the chart's own palette token.
const config = {
  implied: { color: "var(--chart-1)", label: "Implied inflation" },
};

// The curve drawn: the implied inflation at each maturity the plan reads,
// on a scale of years from the shortest to the longest, joined straight,
// with the 20-year plan horizon marked prominently and, once BNY is
// pulled, a quieter secondary marker at 10 years without an inline text
// label so the two points never collide.
export function CurveChart({
  curve,
  derived,
  hasBny = false,
}: CurveChartProps): JSX.Element {
  const points = maturities.map((years) => ({
    implied: curve.implied[years],
    years,
  }));
  return (
    <ChartContainer className="aspect-[4/3] w-full" config={config}>
      <LineChart
        data={points}
        margin={{ bottom: 0, left: 0, right: 16, top: 20 }}
        title="What inflation the gilt curve implies at each maturity"
      >
        <CartesianGrid vertical={false} />
        <XAxis
          axisLine={false}
          dataKey="years"
          domain={[Math.min(...maturities), Math.max(...maturities)]}
          padding={{ left: 12, right: 12 }}
          tickFormatter={(years: number) => `${String(years)}y`}
          tickLine={false}
          tickMargin={8}
          ticks={[...maturities]}
          type="number"
        />
        <YAxis
          axisLine={false}
          domain={["auto", "auto"]}
          tickFormatter={(rate: number) => formatPercent(rate)}
          tickLine={false}
          width={48}
        />
        <ChartTooltip
          content={(props) => <CurveTooltip {...props} curve={curve} />}
          cursor={false}
        />
        <ReferenceLine
          ifOverflow="extendDomain"
          label={{
            fill: "var(--muted-foreground)",
            fontSize: 12,
            position: "insideBottomRight",
            value: `Derived ${formatPercent(derived)}`,
          }}
          stroke="var(--muted-foreground)"
          strokeDasharray="4 4"
          y={derived}
        />
        {hasBny && (
          <ReferenceLine
            stroke="var(--muted-foreground)"
            strokeDasharray="2 3"
            strokeOpacity={0.45}
            x={houseHorizon.bny}
          />
        )}
        <ReferenceLine stroke="var(--brand)" strokeOpacity={0.35} x={horizon} />
        <Line
          activeDot={{ r: 5, stroke: "var(--muted)", strokeWidth: 2 }}
          dataKey="implied"
          dot={{ fill: "var(--color-implied)", r: 3, strokeWidth: 0 }}
          isAnimationActive={false}
          stroke="var(--color-implied)"
          strokeWidth={2}
          type="linear"
        />
        {hasBny && (
          <ReferenceDot
            fill="var(--chart-2)"
            r={4}
            stroke="var(--muted)"
            strokeWidth={2}
            x={houseHorizon.bny}
            y={curve.implied[houseHorizon.bny]}
            zIndex={650}
          />
        )}
        <ReferenceDot
          fill="var(--brand)"
          label={{
            fill: "var(--foreground)",
            fontSize: 12,
            position: "top",
            value: `${String(horizon)}y ${formatCurveRate(curve.implied[horizon])}`,
          }}
          r={5}
          stroke="var(--muted)"
          strokeWidth={2}
          x={horizon}
          y={curve.implied[horizon]}
          zIndex={700}
        />
      </LineChart>
    </ChartContainer>
  );
}

// What the pointer or the arrow keys rest on: the maturity and the rate
// the curve implies there. A status, so a screen reader reads it out at
// each step.
function CurveTooltip({
  active: isActive,
  curve,
  label,
}: TooltipContentProps & { readonly curve: Curve }): JSX.Element | null {
  const years = maturities.find((maturity) => maturity === label);
  if (!isActive || years === undefined) {
    return null;
  }
  return (
    <ChartTip>
      <span className="figure">{`${String(years)}y ${formatCurveRate(curve.implied[years])}`}</span>
    </ChartTip>
  );
}
