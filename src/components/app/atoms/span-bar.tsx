import type { JSX } from "react";

import { cn } from "cn";

import type { Plan } from "@/data/plan";
import type { Side, Tie } from "@/data/schedule";

import { endYear } from "@/data/plan";
import { placed, spanSlicesOf, uniquePositions } from "@/lib/span";

interface CommonSpanBarProps {
  readonly marks?: readonly number[];
  readonly plan: Plan;
  readonly side: Side;
}

interface Span {
  readonly endsAt: null | Tie;
  readonly firstYear: number;
  readonly lastMonth: null | number;
  readonly lastYear: null | number;
  readonly startsAt: null | Tie;
}

type SpanBarProps = (
  (Span & { readonly isLoan?: boolean }) | { readonly spans: readonly Span[] }
) &
  CommonSpanBarProps;

// The fill each side takes. Income is drawn in jade, the series colour
// the reference draws it in, lightened in the dark, where the light
// mode's jade was dimmer than the bars beside it. Spending is drawn in
// ink rather than the loss red, since money going out as the plan means
// it to is no loss, and red read every expense as one; a loan's
// payments take the first of the debt greys, the colour a debt is drawn
// in below nothing on the dashboard. The milestones' rules, and the
// dots where a line meets one, are ink over the fill, so they stand out
// against any fill. Where colours are forced, which paint every
// background in the page's colour, income is filled in the system's
// text colour, as full ink is, and spending and a loan's payments in its
// grey text colour, as faint ink is.
const fills: Record<Side, string> = {
  expense: "bg-foreground/50 forced-colors:bg-[GrayText]",
  income: "bg-chart-2 dark:bg-chart-1 forced-colors:bg-[CanvasText]",
};

// Stronger fill step when two or more grouped spans overlap on the same
// portion of the track.
const overlapFills: Record<Side, string> = {
  expense: "bg-foreground/80 forced-colors:bg-[GrayText]",
  income:
    "bg-chart-1 dark:bg-positive dark:brightness-115 forced-colors:bg-[CanvasText]",
};

// The least of the span a line is drawn over, as a share of the track, so
// a single year is still seen.
const sliver = 1.2;

// Where a line (or a collapsed group of lines) sits on the plan's span:
// a bar over a track, from where each span's first year begins to where
// its last ends, through the month it ends in when it ends part way
// through, or to the plan's end when it has no last year. Contiguous
// phases in multi-span mode fuse into one pill, gaps remain track, and
// overlaps step up to a stronger fill. An end tied to a milestone
// carries a dot in ink where it meets the milestone's pin on the span
// above; multi-span mode excludes 0-year spans before placing fills and
// deduplicated tie dots. A year outside the span is held to its edge
// rather than drawn past it, and right-edge slivers clamp inside the
// overflow-hidden track. The years given to mark, the milestones', are
// ruled across the track in faint ink, over the fill. Decorative, since
// the years are written beside it: the bar is hidden from the
// accessibility tree.
export function SpanBar(props: SpanBarProps): JSX.Element {
  const { marks = [], plan, side } = props;
  const { isLoan, slices, ties } = layoutOf(props);
  return (
    <div
      aria-hidden
      className="relative h-1.5 overflow-hidden rounded-full bg-muted forced-colors:outline forced-colors:-outline-offset-1"
      data-slot="span-bar"
    >
      {slices.map((slice, index) => (
        <span
          className={cn(
            "absolute inset-y-0",
            slice.hasLeftCap && "rounded-l-full",
            slice.hasRightCap && "rounded-r-full",
            fillOf(side, isLoan, slice.isOverlap),
          )}
          data-slot="span-bar-fill"
          key={`${String(index)}-${String(slice.left)}-${String(slice.width)}-${String(slice.isOverlap)}`}
          style={{
            left: `${String(slice.left)}%`,
            width: `${String(slice.width)}%`,
          }}
        />
      ))}
      {marks.map((year) => (
        <span
          className="absolute inset-y-0 mark"
          data-slot="span-bar-mark"
          key={year}
          style={{ left: `${String(placed(year, plan))}%` }}
        />
      ))}
      {ties.map((at) => (
        <TieDot at={at} key={at} />
      ))}
    </div>
  );
}

// Where a span's right edge falls in fractional years: end of its last
// month, or the plan's end when open-ended.
function endOf(span: Span, plan: Plan): number {
  return span.lastYear === null
    ? endYear(plan)
    : span.lastYear + ((span.lastMonth ?? 11) + 1) / 12;
}

// The fill utility for a slice: loan grey on a single loan line,
// stronger overlap fill when two or more spans stack, otherwise the
// side's base fill.
function fillOf(side: Side, isLoan: boolean, isOverlap: boolean): string {
  if (isLoan) {
    return "bg-chart-5 forced-colors:bg-[GrayText]";
  }
  return isOverlap ? overlapFills[side] : fills[side];
}

// Computes the rendered slices and tie-dot positions for either a single
// line or a multi-span group.
function layoutOf(props: SpanBarProps): {
  readonly isLoan: boolean;
  readonly slices: ReturnType<typeof spanSlicesOf>;
  readonly ties: readonly number[];
} {
  const { plan } = props;
  if ("spans" in props) {
    const active = props.spans
      .filter(
        ({ firstYear, lastYear }) => lastYear === null || lastYear >= firstYear,
      )
      .map((span) => ({
        left: placed(span.firstYear, plan),
        right: placed(endOf(span, plan), plan),
        span,
      }));
    return {
      isLoan: false,
      slices: spanSlicesOf(active, sliver),
      ties: uniquePositions(
        active.flatMap(({ left, right, span }) => [
          ...(span.startsAt !== null ? [left] : []),
          ...(span.endsAt !== null ? [right] : []),
        ]),
      ),
    };
  }
  const left = placed(props.firstYear, plan);
  const right = placed(endOf(props, plan), plan);
  const width = Math.max(right - left, sliver);
  return {
    isLoan: props.isLoan === true,
    slices: [
      {
        hasLeftCap: true,
        hasRightCap: true,
        isOverlap: false,
        left: Math.min(left, 100 - width),
        width,
      },
    ],
    ties: uniquePositions([
      ...(props.startsAt !== null ? [left] : []),
      ...(props.endsAt !== null ? [right] : []),
    ]),
  };
}

// Where a tied end meets its milestone: a dot the height of the track,
// centred on the end.
function TieDot({ at }: { readonly at: number }): JSX.Element {
  return (
    <span
      className="absolute inset-y-0 w-1.5 -translate-x-1/2 rounded-full bg-foreground forced-colors:bg-[Canvas] forced-colors:outline forced-colors:-outline-offset-1"
      data-slot="span-bar-tie"
      style={{ left: `${String(at)}%` }}
    />
  );
}
