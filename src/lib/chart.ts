import type {
  ActiveDotType,
  DotType,
  Margin,
  ReferenceDotProps,
  XAxisProps,
  YAxisProps,
} from "recharts";

import type { Axis } from "@/lib/axis";

import { formatAxisGbp } from "@/lib/money";

// Held width for GBP Y-axes so Recharts does not jump between measured
// widths and its 60px default on re-render: the widest label it writes,
// "−£2.55m", is 49px in the tick's face plus 8px clearance from the plot.
export const axisWidth = 57;

// Right-hand plot margin shared across standard charts and aligned
// auxiliary strips beneath them.
export const rightMargin = 12;

// Standard plot margins shared across Cartesian charts without top labels.
export const defaultMargin = {
  bottom: 0,
  left: 0,
  right: rightMargin,
  top: 8,
} as const satisfies Margin;

// Shared XAxis props for annual charts keyed on numeric `year`.
export const yearXAxisProps = {
  axisLine: false,
  dataKey: "year",
  minTickGap: 40,
  tickLine: false,
  tickMargin: 8,
} as const satisfies XAxisProps;

// Active dot inheriting its series fill, separated from the line by a
// card-coloured ring. Held as a module constant so Recharts keeps stable
// prop identity across renders.
export const ringedDot = {
  r: 4,
  stroke: "var(--card)",
  strokeWidth: 2,
} as const satisfies ActiveDotType;

// Solid foreground ink dot ringed in card, shared across net-worth lines,
// track-record readings, and selected milestone markers.
export const solidInkDot = {
  fill: "var(--foreground)",
  r: 4,
  stroke: "var(--card)",
  strokeWidth: 2,
} as const satisfies ActiveDotType & DotType & ReferenceDotProps;

// Hollow card-filled dot stroked in foreground ink, shared across
// short-window track-record readings and glide-path anchor markers.
export const hollowInkDot = {
  fill: "var(--card)",
  r: 4,
  stroke: "var(--foreground)",
  strokeWidth: 2,
} as const satisfies ActiveDotType & DotType & ReferenceDotProps;

// Shared YAxis props for a GBP scale computed by axisOf.
export function gbpYAxisProps(
  axis: Axis,
): Readonly<
  Required<
    Pick<
      YAxisProps,
      "axisLine" | "domain" | "tickFormatter" | "tickLine" | "ticks" | "width"
    >
  >
> {
  return {
    axisLine: false,
    domain: axis.domain,
    tickFormatter: formatAxisGbp,
    tickLine: false,
    ticks: axis.ticks,
    width: axisWidth,
  };
}
