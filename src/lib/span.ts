import type { Plan } from "@/data/plan";

import { endYear } from "@/data/plan";

interface RawSlice {
  readonly end: number;
  readonly isOverlap: boolean;
  readonly start: number;
}

interface SpanInterval {
  readonly left: number;
  readonly right: number;
}

interface SpanSlice {
  readonly hasLeftCap: boolean;
  readonly hasRightCap: boolean;
  readonly isOverlap: boolean;
  readonly left: number;
  readonly width: number;
}

// The columns a row on the plan's span is laid out in, by the milestones
// and by both schedules alike: the name over the row's bar, the figure,
// the years, and the row's chevron or lock. Every column but the first is a fixed
// width, so every bar on the screen is as wide as every other and a year
// falls in the same place on each. The action column was sized by what
// it held, so a row with a pencil and a bin drew its bar narrower, by
// the bin, than a row with a pencil or a lock alone, and the plan's end
// fell about three years apart from one row to the next.
export const laneColumns = "grid-cols-[minmax(0,1fr)_9rem_11rem_1.75rem]";

// Tolerance for comparing percentage positions along the track, so
// contiguous phases whose computed edges differ by floating-point noise
// fuse into one pill and coincident tie dots collapse into one.
const epsilon = 1e-9;

// The years a ruler over the plan's span marks: each decade the span
// reaches past its first year, 2030 to 2080 for a plan from 2026 to 2083,
// so the marks fall at round years, and at round ages for an owner born
// in a round year, and stand far enough apart to read on a phone.
export function decadesOf(plan: Plan): number[] {
  const first = Math.floor(plan.from / 10) * 10 + 10;
  return Array.from(
    { length: Math.max(0, Math.floor((endYear(plan) - first) / 10) + 1) },
    (_, index) => first + index * 10,
  );
}

// A year's place along the plan's span, as a percentage from its start,
// held within it, so a year outside the span is placed at its edge
// rather than past it. A year is placed where it begins, and a fraction
// of one is placed that far into it. Whatever is drawn over the span
// places its years here, so a bar and a mark on the same span meet
// where their years do.
export function placed(year: number, plan: Plan): number {
  const share = (year - plan.from) / (endYear(plan) - plan.from);
  return Math.min(Math.max(share, 0), 1) * 100;
}

// Turns placed [left, right] percentage intervals into non-overlapping
// slices sorted along the track. Contiguous single-coverage intervals
// coalesce into one slice, overlapping regions (two or more active
// intervals) are marked with isOverlap, and touching single + overlap
// slices only round their outer caps (hasLeftCap / hasRightCap) so
// transitions meet cleanly without pinched seams. Isolated narrow slices
// (and uncovered edge points clamped to 0% or 100%) expand to at least
// sliver% wide and clamp left inside [0, 100 - width] so they stay inside
// an overflow-hidden track.
export function spanSlicesOf(
  intervals: readonly SpanInterval[],
  sliver: number,
): SpanSlice[] {
  const merged = sweepSlices(intervals);
  const points = uniquePositions(
    intervals
      .filter(({ left, right }) => right - left <= epsilon)
      .map(({ left }) => left),
  ).filter(
    (point) =>
      !merged.some(
        ({ end, start }) => point >= start - epsilon && point <= end + epsilon,
      ),
  );
  const combined = [
    ...merged,
    ...points.map((point): RawSlice => ({
      end: point,
      isOverlap: false,
      start: point,
    })),
  ].toSorted((a, b) => a.start - b.start);

  return combined.map((slice, index) => {
    const previous = combined[index - 1];
    const next = combined[index + 1];
    const hasLeftCap =
      previous === undefined || slice.start - previous.end > epsilon;
    const hasRightCap = next === undefined || next.start - slice.end > epsilon;
    const isIsolated = hasLeftCap && hasRightCap;
    const rawWidth = slice.end - slice.start;
    const width = isIsolated ? Math.max(rawWidth, sliver) : rawWidth;
    const left = isIsolated ? Math.min(slice.start, 100 - width) : slice.start;
    return { hasLeftCap, hasRightCap, isOverlap: slice.isOverlap, left, width };
  });
}

// Sorted percentage positions deduplicated within floating-point noise.
export function uniquePositions(positions: readonly number[]): number[] {
  const sorted = positions.toSorted((a, b) => a - b);
  const kept: number[] = [];
  for (const position of sorted) {
    const previous = kept.at(-1);
    if (previous === undefined || position - previous > epsilon) {
      kept.push(position);
    }
  }
  return kept;
}

// Appends a raw slice, fusing it with the previous one when both share
// the same overlap state and touch within epsilon.
function pushOrMerge(slices: RawSlice[], next: RawSlice): void {
  const previous = slices.at(-1);
  if (
    previous?.isOverlap === next.isOverlap &&
    next.start - previous.end <= epsilon
  ) {
    slices[slices.length - 1] = {
      end: next.end,
      isOverlap: previous.isOverlap,
      start: previous.start,
    };
    return;
  }
  slices.push(next);
}

// Sweep-line over positive-width intervals, emitting coalesced slices
// labelled with whether two or more intervals cover them simultaneously.
function sweepSlices(intervals: readonly SpanInterval[]): RawSlice[] {
  const events: { readonly at: number; readonly delta: -1 | 1 }[] = [];
  for (const { left, right } of intervals) {
    if (right - left > epsilon) {
      events.push({ at: left, delta: 1 }, { at: right, delta: -1 });
    }
  }
  events.sort((a, b) => a.at - b.at);
  const slices: RawSlice[] = [];
  let active = 0;
  let previousAt: number | undefined;

  for (const event of events) {
    if (
      previousAt !== undefined &&
      active > 0 &&
      event.at - previousAt > epsilon
    ) {
      pushOrMerge(slices, {
        end: event.at,
        isOverlap: active >= 2,
        start: previousAt,
      });
    }
    active += event.delta;
    previousAt = event.at;
  }
  return slices;
}
