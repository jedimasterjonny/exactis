"use client";

import type { JSX } from "react";
import type { TooltipContentProps } from "recharts";

import { cn } from "cn";
import { useId } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";

import type { PortfolioPerformance } from "@/data/portfolio";

import { ChartContainer, ChartTooltip } from "@/components/kit/chart";
import { axisOf } from "@/lib/axis";
import {
  formatAxisGbp,
  formatGbp,
  formatSignedGbp,
  formatSignedPercent,
} from "@/lib/money";
import { atOf, formatDay, formatMonthShort, labelOf } from "@/lib/months";

interface PerformanceChartProps {
  readonly "aria-describedby"?: string | undefined;
  readonly points: readonly PerformancePoint[];
}

type PerformancePoint = PortfolioPerformance["points"][number];

interface Row extends PerformancePoint {
  readonly at: number;
}

type RowTooltipProps = TooltipContentProps & { readonly rows: readonly Row[] };

// Held axis width matching ProgressChart and ProjectionChart so
// recharts does not jump between measured and default widths.
const axisWidth = 57;

// Monthly portfolio value against cumulative net amount invested:
// portfolio value drawn first as a solid petrol line over a soft
// vertical gradient wash anchored at zero, and amount invested drawn
// above it as a dashed muted reference line, both joined linearly so
// step-like lump-sum deposits never distort into S-curves. An inline
// key above the plot explains both lines on touch screens, year ticks
// appear once at least two Januaries fall in range, and the crosshair
// tooltip reads the month (and partial-month cut date), both figures,
// total growth, and simple return on hover and keyboard traversal.
export function PerformanceChart({
  "aria-describedby": describedBy,
  points,
}: PerformanceChartProps): JSX.Element {
  const washId = useId();
  const rows: readonly Row[] = points.map((point) => ({
    ...point,
    at: atOf(point.month),
  }));
  const januaries = rows.filter(({ month }) => month.month === 0);
  const isByYear = januaries.length >= 2;
  const figures = points.flatMap(({ invested, value }) => [invested, value]);
  const min = Math.min(0, ...figures);
  const max = Math.max(0, ...figures);
  // Keep at least a £4 vertical span on the dominant side so all-zero
  // or sub-£4 histories never produce a degenerate [0, 0] domain or
  // duplicate whole-pound Y-axis tick labels.
  const axis = axisOf(
    max < -min ? Math.min(min, -4) : min,
    max >= -min ? Math.max(max, 4) : max,
  );

  return (
    <div className="grid grid-cols-1 gap-3">
      <ul
        aria-label="Key"
        className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
      >
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-0.5 w-3 rounded-full bg-chart-1 forced-color-adjust-none"
          />
          Portfolio value
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="w-3 border-t-[1.5px] border-dashed border-muted-foreground"
          />
          Amount invested
        </li>
      </ul>
      <div className="flex aspect-[3/1] min-h-72 w-full flex-col">
        <ChartContainer className="aspect-auto min-h-0 flex-1" config={{}}>
          <ComposedChart
            aria-describedby={describedBy}
            data={rows}
            margin={{ bottom: 0, left: 0, right: 12, top: 8 }}
            title="Monthly amount invested against total portfolio value"
          >
            <defs>
              <linearGradient id={washId} x1="0" x2="0" y1="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--chart-1)"
                  stopOpacity={0.25}
                />
                <stop
                  offset="100%"
                  stopColor="var(--chart-1)"
                  stopOpacity={0}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              axisLine={false}
              dataKey="at"
              domain={["dataMin", "dataMax"]}
              minTickGap={isByYear ? 24 : 32}
              tickFormatter={labelOf}
              tickLine={false}
              tickMargin={8}
              ticks={(isByYear ? januaries : rows).map(({ at }) => at)}
              type="number"
            />
            <YAxis
              axisLine={false}
              domain={axis.domain}
              tickFormatter={formatAxisGbp}
              tickLine={false}
              ticks={axis.ticks}
              width={axisWidth}
            />
            <ChartTooltip
              content={(props) => <PerformanceTooltip {...props} rows={rows} />}
            />
            {axis.domain[0] < 0 && (
              <ReferenceLine
                stroke="var(--foreground)"
                strokeOpacity={0.25}
                y={0}
              />
            )}
            <Area
              activeDot={{
                fill: "var(--chart-1)",
                r: 4,
                stroke: "var(--card)",
                strokeWidth: 2,
              }}
              baseValue={0}
              dataKey="value"
              fill={`url(#${washId})`}
              isAnimationActive={false}
              stroke="var(--chart-1)"
              strokeWidth={2}
              type="linear"
            />
            <Line
              activeDot={{
                fill: "var(--muted-foreground)",
                r: 3.5,
                stroke: "var(--card)",
                strokeWidth: 2,
              }}
              dataKey="invested"
              dot={false}
              isAnimationActive={false}
              stroke="var(--muted-foreground)"
              strokeDasharray="4 4"
              strokeWidth={1.5}
              type="linear"
            />
          </ComposedChart>
        </ChartContainer>
      </div>
    </div>
  );
}

// Accessible crosshair tooltip announcing the focused month, exact date
// when partial, portfolio value, amount invested, total growth, and
// simple percentage return whenever net invested capital is positive.
function PerformanceTooltip({
  active: isActive,
  label,
  rows,
}: RowTooltipProps): JSX.Element | null {
  const row = rows.find(({ at }) => at === label);
  if (!isActive || row === undefined) {
    return null;
  }
  const formattedGrowth = formatSignedGbp(row.gain);
  const formattedReturn =
    row.invested > 0 ? formatSignedPercent(row.gain / row.invested) : null;

  return (
    <div className="grid min-w-48 gap-1.5 chart-tip" role="status">
      <span className="grid gap-0.5">
        <span className="font-medium">{formatMonthShort(row.month)}</span>
        {row.isPartialMonth && (
          <span className="text-muted-foreground">
            {`As of ${formatDay(row.date)}`}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className="h-0.5 w-3 rounded-full bg-chart-1 forced-color-adjust-none"
        />
        <span className="text-muted-foreground">Portfolio value</span>
        <span className="ml-auto figure font-medium">
          {formatGbp(row.value)}
        </span>
      </span>
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className="w-3 border-t-[1.5px] border-dashed border-muted-foreground"
        />
        <span className="text-muted-foreground">Amount invested</span>
        <span className="ml-auto figure font-medium">
          {formatGbp(row.invested)}
        </span>
      </span>
      <span className="grid gap-1 border-t pt-1.5">
        <span className="flex items-center gap-2">
          <span className="font-medium">Total growth</span>
          <span
            className={cn(
              "ml-auto figure font-medium",
              toneClassOf(formattedGrowth),
            )}
          >
            {formattedGrowth}
          </span>
        </span>
        {formattedReturn !== null && (
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Return</span>
            <span
              className={cn(
                "ml-auto figure font-medium",
                toneClassOf(formattedReturn),
              )}
            >
              {formattedReturn}
            </span>
          </span>
        )}
      </span>
    </div>
  );
}

// Semantic text tone derived from a signed formatted figure so rounded
// zeroes ("£0", "0.00%") always read neutral.
function toneClassOf(formatted: string): string {
  if (formatted.startsWith("+")) {
    return "text-positive";
  }
  return formatted.startsWith("−")
    ? "text-destructive"
    : "text-muted-foreground";
}
