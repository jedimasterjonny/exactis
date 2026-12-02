import type { Route } from "next";

import type { Cadence } from "@/data/accounts";
import type { Marker } from "@/data/milestones";
import type { Plan } from "@/data/plan";
import type { LineGrowth, LineValues, Tie } from "@/data/schedule";

import { ageIn, endYear } from "@/data/plan";
import { cadenceAbbreviations, yearly } from "@/lib/cadence";
import { counted } from "@/lib/count";
import { endsAfterItStarts, growthLabels, spanOf } from "@/lib/lines";
import { formatGbp } from "@/lib/money";

// What a collapsed group header displays in both desktop columns and
// folded lines.
export interface GroupDescription {
  readonly ages: string;
  readonly badge: Summary["badge"];
  readonly cadence: string;
  readonly count: string;
  readonly growth: string;
  readonly ties: null | string;
  readonly total: string;
  readonly years: string;
}

// A line paired with its schedule summary and the span as actually paid
// (e.g., an earned line capped at its owner's retirement).
export interface GroupedLine<TLine extends ScheduleLine> {
  readonly line: TLine;
  readonly paid: LineValues;
  readonly summary: Summary;
}

export type NonEmptyGroupedLines<TLine extends ScheduleLine> = readonly [
  GroupedLine<TLine>,
  ...GroupedLine<TLine>[],
];

export interface ScheduleGroup<TLine extends ScheduleLine> {
  readonly key: string;
  readonly kind: "group";
  readonly lines: NonEmptyGroupedLines<TLine>;
  readonly name: string;
}

// What a schedule says of a line that the rows cannot read off it: the
// badge its kind takes, if it has one, what it pays at its cadence, any
// detail to write beside the badge, whether it is a loan's payments,
// which its bar is drawn in the debt grey for, why it is held here and
// the screen it is set on, for a line edited elsewhere, and the line as
// it is paid where that stops short of where it says it ends, which the
// row draws in its place.
export interface Summary {
  readonly badge?: { readonly label: string; readonly variant: Tone };
  readonly detail?: string;
  readonly isLoan?: boolean;
  readonly lock?: { readonly at: Route; readonly reason: string };
  readonly paid?: LineValues;
  readonly total: number;
}

interface RateDelta {
  count: number;
  rate: number;
}

type ScheduleEntry<TLine extends ScheduleLine> =
  | ScheduleGroup<TLine>
  | { readonly item: GroupedLine<TLine>; readonly kind: "line" };

interface ScheduleLine extends LineValues {
  readonly id: number;
}

type Tone = "caution" | "destructive" | "secondary";

// Summarises a collapsed group for its header row: combined active peak
// run-rate across active periods (retaining a shared cadence or
// normalising mixed cadences to yearly), "At peak" whenever the active
// combined rate varies across periods (including active £0 phases) else
// the shared growth label or "Mixed growth", earliest-to-latest active
// span, shared badge only when every member agrees, and outer milestone
// ties only when all earliest-starting or all latest-ending active lines
// agree (with no end tie on an open-ended group). An all-0-year group
// displays £0 / yr and "Runs no years".
export function describeGroup<TLine extends ScheduleLine>(
  members: NonEmptyGroupedLines<TLine>,
  laidOut: { readonly milestones: readonly Marker[]; readonly plan: Plan },
): GroupDescription {
  const { milestones, plan } = laidOut;
  const badge = sharedBadge(members);
  const count = counted(members.length, "line");
  const active = members.filter(({ paid }) => endsAfterItStarts(paid));
  const [firstActive, ...restActive] = active;
  if (firstActive === undefined) {
    return {
      ages: "Runs no years",
      badge,
      cadence: cadenceAbbreviations.year,
      count,
      growth: sharedGrowth(members, members[0].line.growth),
      ties: null,
      total: formatGbp(0),
      years: "—",
    };
  }

  const cadence: Cadence = active.every(({ line }) => line.cadence === "month")
    ? "month"
    : "year";
  const { max, min } = activeRateRange(active, cadence);
  const growth =
    min === max ? sharedGrowth(active, firstActive.line.growth) : "At peak";
  const earliest = earliestActive(firstActive, restActive);
  const firstYear = earliest[0].paid.firstYear;
  const startsAt = sharedStartTie(earliest);
  const end = resolveGroupEnd(firstActive, restActive);
  const firstAge = ageIn(firstYear, plan);
  const lastAge = ageIn(end.lastYear ?? endYear(plan), plan);

  return {
    ages:
      lastAge < firstAge
        ? "Runs no years"
        : `Age ${String(firstAge)}–${String(lastAge)}`,
    badge,
    cadence: cadenceAbbreviations[cadence],
    count,
    growth,
    ties: tiesLabel({ ...end, startsAt }, milestones),
    total: formatGbp(max),
    years: spanOf({ ...firstActive.paid, ...end, firstYear }),
  };
}

// Distinct group labels across a schedule's editable lines, trimmed and
// deduplicated case-insensitively (keeping first-seen casing), for
// datalist suggestions in the line dialog.
export function groupNamesOf(
  lines: readonly { readonly group?: string }[],
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const { group } of lines) {
    const trimmed = group?.trim() ?? "";
    if (trimmed === "") {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(trimmed);
    }
  }
  return names;
}

// Collapses unlocked lines sharing a trimmed, case-insensitive group
// label (of two or more members) into a single top-level group placed
// at its earliest-inserted member's position, with children sorted
// chronologically by paid span. Locked rows and single-line groups
// remain standalone top-level rows.
export function groupScheduleLines<TLine extends ScheduleLine>(
  lines: readonly TLine[],
  summarise: (line: TLine) => Summary,
): ScheduleEntry<TLine>[] {
  const items: GroupedLine<TLine>[] = lines.map((line) => {
    const summary = summarise(line);
    return { line, paid: summary.paid ?? line, summary };
  });
  const buckets = new Map<
    string,
    {
      readonly first: GroupedLine<TLine>;
      readonly key: string;
      readonly name: string;
      readonly rest: GroupedLine<TLine>[];
    }
  >();
  for (const item of items) {
    const trimmed = groupLabelOf(item);
    if (trimmed === null) {
      continue;
    }
    const key = trimmed.toLowerCase();
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, { first: item, key, name: trimmed, rest: [] });
    } else {
      bucket.rest.push(item);
    }
  }

  const entries: ScheduleEntry<TLine>[] = [];
  const emitted = new Set<string>();
  for (const item of items) {
    const trimmed = groupLabelOf(item);
    const bucket =
      trimmed === null ? undefined : buckets.get(trimmed.toLowerCase());
    if (bucket === undefined || bucket.rest.length === 0) {
      entries.push({ item, kind: "line" });
      continue;
    }
    if (!emitted.has(bucket.key)) {
      emitted.add(bucket.key);
      entries.push({
        key: bucket.key,
        kind: "group",
        lines: sortedNonEmpty(bucket.first, bucket.rest, compareMembers),
        name: bucket.name,
      });
    }
  }
  return entries;
}

// The active group member whose paid span ends latest (open-ended
// beating bounded, and whole-year beating an explicit month in the same
// year), or undefined when every member runs 0 years.
export function latestActiveOf<TLine extends ScheduleLine>(
  members: readonly GroupedLine<TLine>[],
): GroupedLine<TLine> | undefined {
  const active = members.filter(({ paid }) => endsAfterItStarts(paid));
  const [first, ...rest] = active;
  if (first === undefined) {
    return undefined;
  }
  return rest.reduce(
    (best, candidate) =>
      compareEnds(candidate.paid, best.paid) > 0 ? candidate : best,
    first,
  );
}

// Quiet "in {group}" label for a standalone unlocked line carrying a
// group label of its own, suppressed when trimmed group matches the
// line's name case-insensitively.
export function soloGroupOf(line: LineValues): null | string {
  const group = line.group?.trim() ?? "";
  if (group === "" || group.toLowerCase() === line.name.trim().toLowerCase()) {
    return null;
  }
  return `in ${group}`;
}

// Formats a line's (or collapsed group's) milestone ties as "From X",
// "Until Y", "X to Y", or "Until N years after Y", and null when
// neither end is tied.
export function tiesLabel(
  line: Pick<LineValues, "endsAfter" | "endsAt" | "startsAt">,
  milestones: readonly Marker[],
): null | string {
  const from = nameOf(line.startsAt, milestones);
  const until = afterOf(nameOf(line.endsAt, milestones), line.endsAfter);
  if (from === null) {
    return until === null ? null : `Until ${until}`;
  }
  return until === null ? `From ${from}` : `${from} to ${until}`;
}

// Returns a draft with group trimmed when non-empty, or omitted when
// blank or absent, matching exactOptionalPropertyTypes and
// named.exactOptional().
export function withTrimmedGroup<TLine extends LineValues>(
  draft: TLine,
): TLine {
  const trimmed = draft.group?.trim() ?? "";
  const copy: { -readonly [TKey in keyof TLine]: TLine[TKey] } = { ...draft };
  if (trimmed === "") {
    delete copy.group;
    return copy;
  }
  return { ...copy, group: trimmed };
}

// Sweep-line over integer months to find the minimum and maximum
// combined run-rate across all active periods (where activeCount > 0,
// so active £0 phases lower min while gaps between active periods do
// not).
function activeRateRange<TLine extends ScheduleLine>(
  active: readonly GroupedLine<TLine>[],
  cadence: Cadence,
): { readonly max: number; readonly min: number } {
  const changes = new Map<number, RateDelta>();
  for (const { line, paid, summary } of active) {
    const rate =
      cadence === "month" ? summary.total : yearly(summary.total, line.cadence);
    addRateDelta(changes, paid.firstYear * 12, { count: 1, rate });
    if (paid.lastYear !== null) {
      const endExclusive = paid.lastYear * 12 + (paid.lastMonth ?? 11) + 1;
      addRateDelta(changes, endExclusive, { count: -1, rate: -rate });
    }
  }

  let activeCount = 0;
  let current = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const [, delta] of [...changes.entries()].toSorted(
    ([a], [b]) => a - b,
  )) {
    activeCount += delta.count;
    current += delta.rate;
    if (activeCount > 0) {
      min = Math.min(min, current);
      max = Math.max(max, current);
    }
  }
  return { max, min };
}

function addRateDelta(
  changes: Map<number, RateDelta>,
  at: number,
  delta: { readonly count: number; readonly rate: number },
): void {
  const existing = changes.get(at);
  if (existing === undefined) {
    changes.set(at, { count: delta.count, rate: delta.rate });
    return;
  }
  existing.count += delta.count;
  existing.rate += delta.rate;
}

function afterOf(name: null | string, after: number): null | string {
  if (name === null || after === 0) {
    return name;
  }
  return `${counted(after, "year")} after ${name}`;
}

// Compares two span ends: bounded ends ascend by (lastYear, lastMonth),
// with whole-year (lastMonth === null) sorting after explicit Dec (11),
// and open-ended (lastYear === null) sorting last.
function compareEnds(
  a: Pick<LineValues, "lastMonth" | "lastYear">,
  b: Pick<LineValues, "lastMonth" | "lastYear">,
): number {
  if (a.lastYear === null && b.lastYear === null) {
    return 0;
  }
  if (a.lastYear === null) {
    return 1;
  }
  if (b.lastYear === null) {
    return -1;
  }
  return (
    a.lastYear * 13 +
    (a.lastMonth ?? 12) -
    (b.lastYear * 13 + (b.lastMonth ?? 12))
  );
}

// Chronological child sort: firstYear asc, end asc (open-ended last),
// then id asc as a deterministic tie-breaker.
function compareMembers<TLine extends ScheduleLine>(
  a: GroupedLine<TLine>,
  b: GroupedLine<TLine>,
): number {
  if (a.paid.firstYear !== b.paid.firstYear) {
    return a.paid.firstYear - b.paid.firstYear;
  }
  const endDiff = compareEnds(a.paid, b.paid);
  return endDiff === 0 ? a.line.id - b.line.id : endDiff;
}

function earliestActive<TLine extends ScheduleLine>(
  first: GroupedLine<TLine>,
  rest: readonly GroupedLine<TLine>[],
): NonEmptyGroupedLines<TLine> {
  let minYear = first.paid.firstYear;
  let tied: [GroupedLine<TLine>, ...GroupedLine<TLine>[]] = [first];
  for (const candidate of rest) {
    if (candidate.paid.firstYear < minYear) {
      minYear = candidate.paid.firstYear;
      tied = [candidate];
    } else if (candidate.paid.firstYear === minYear) {
      tied.push(candidate);
    }
  }
  return tied;
}

function groupLabelOf<TLine extends ScheduleLine>(
  item: GroupedLine<TLine>,
): null | string {
  if (item.summary.lock !== undefined) {
    return null;
  }
  const trimmed = item.line.group?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function nameOf(tie: null | Tie, milestones: readonly Marker[]): null | string {
  return milestones.find(({ id }) => id === tie)?.name ?? null;
}

// Resolves a group's outer end span and outer end tie: an open-ended
// active member clears the end tie; otherwise all bounded active
// members ending in the same latest calendar month (lastYear,
// lastMonth ?? 11) must agree on endsAt and endsAfter to show an outer
// end tie, while whole-year formatting (lastMonth: null) is preferred
// whenever any co-latest member runs the full year.
function resolveGroupEnd<TLine extends ScheduleLine>(
  first: GroupedLine<TLine>,
  rest: readonly GroupedLine<TLine>[],
): Pick<LineValues, "endsAfter" | "endsAt" | "lastMonth" | "lastYear"> {
  if (first.paid.lastYear === null) {
    return { endsAfter: 0, endsAt: null, lastMonth: null, lastYear: null };
  }
  let maxEnd = first.paid.lastYear * 12 + (first.paid.lastMonth ?? 11);
  let maxYear = first.paid.lastYear;
  let latest: [GroupedLine<TLine>, ...GroupedLine<TLine>[]] = [first];
  for (const candidate of rest) {
    const { lastMonth, lastYear } = candidate.paid;
    if (lastYear === null) {
      return { endsAfter: 0, endsAt: null, lastMonth: null, lastYear: null };
    }
    const endMonth = lastYear * 12 + (lastMonth ?? 11);
    if (endMonth > maxEnd) {
      maxEnd = endMonth;
      maxYear = lastYear;
      latest = [candidate];
    } else if (endMonth === maxEnd) {
      latest.push(candidate);
    }
  }
  const [winner] = latest;
  const hasSharedEndTie =
    winner.paid.endsAt !== null &&
    latest.every(
      ({ paid }) =>
        paid.endsAt === winner.paid.endsAt &&
        paid.endsAfter === winner.paid.endsAfter,
    );
  const lastMonth = latest.some(({ paid }) => paid.lastMonth === null)
    ? null
    : winner.paid.lastMonth;
  return {
    endsAfter: hasSharedEndTie ? winner.paid.endsAfter : 0,
    endsAt: hasSharedEndTie ? winner.paid.endsAt : null,
    lastMonth,
    lastYear: maxYear,
  };
}

function sharedBadge<TLine extends ScheduleLine>(
  members: NonEmptyGroupedLines<TLine>,
): Summary["badge"] {
  const first = members[0].summary.badge;
  if (first === undefined) {
    return undefined;
  }
  return members.every(
    ({ summary }) =>
      summary.badge?.label === first.label &&
      summary.badge.variant === first.variant,
  )
    ? first
    : undefined;
}

function sharedGrowth<TLine extends ScheduleLine>(
  members: readonly GroupedLine<TLine>[],
  first: LineGrowth,
): string {
  return members.every(({ line }) => line.growth === first)
    ? growthLabels[first]
    : "Mixed growth";
}

function sharedStartTie<TLine extends ScheduleLine>(
  earliest: NonEmptyGroupedLines<TLine>,
): null | Tie {
  const first = earliest[0].paid.startsAt;
  if (first === null) {
    return null;
  }
  return earliest.every(({ paid }) => paid.startsAt === first) ? first : null;
}

// Sorts a non-empty collection into a non-empty tuple by pulling out
// the minimum element first and sorting the tail.
function sortedNonEmpty<TValue>(
  first: TValue,
  rest: readonly TValue[],
  compare: (a: TValue, b: TValue) => number,
): [TValue, ...TValue[]] {
  let head = first;
  const tail: TValue[] = [];
  for (const item of rest) {
    if (compare(item, head) < 0) {
      tail.push(head);
      head = item;
    } else {
      tail.push(item);
    }
  }
  tail.sort(compare);
  return [head, ...tail];
}
