"use client";

import type { LucideIcon } from "lucide-react";
import type { JSX } from "react";

import { cn } from "cn";
import {
  Banknote,
  ChevronDown,
  ChevronRight,
  Flag,
  Plus,
  Receipt,
} from "lucide-react";
import { useId, useState } from "react";

import type { Marker } from "@/data/milestones";
import type { Plan } from "@/data/plan";
import type { LineValues, Side } from "@/data/schedule";
import type {
  GroupDescription,
  GroupedLine,
  NonEmptyGroupedLines,
  ScheduleGroup,
  Summary,
} from "@/lib/schedule-groups";

import { RowLock } from "@/components/app/atoms/row-lock";
import { RowOpener } from "@/components/app/atoms/row-opener";
import { SpanBar } from "@/components/app/atoms/span-bar";
import { YearAge } from "@/components/app/atoms/year-age";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { FoldedLines } from "@/components/app/molecules/folded-lines";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { yearsOf } from "@/data/milestones";
import { ageIn, endYear } from "@/data/plan";
import { cadenceAbbreviations } from "@/lib/cadence";
import { growthLabels, spanOf } from "@/lib/lines";
import { formatGbp } from "@/lib/money";
import {
  describeGroup,
  groupScheduleLines,
  soloGroupOf,
  tiesLabel,
} from "@/lib/schedule-groups";
import { laneColumns } from "@/lib/span";

// A line as the rows read it: what every line holds, with the id the row
// is keyed on.
interface Line extends LineValues {
  readonly id: number;
}

// What a row says of a line, in both the columns and the folded lines:
// see describe.
interface Row {
  readonly ages: string;
  readonly cadence: string;
  readonly growth: string;
  readonly ties: null | string;
  readonly total: string;
  readonly years: string;
}

interface ScheduleRowsProps<TLine extends Line> {
  readonly emptyDescription: string;
  readonly emptyTitle: string;
  readonly lines: readonly TLine[];
  readonly milestones: readonly Marker[];
  readonly onAddToGroup?: (
    groupName: string,
    members: NonEmptyGroupedLines<TLine>,
  ) => void;
  readonly onEdit: (line: TLine) => void;
  readonly plan: Plan;
  readonly side: Side;
  readonly summarise: (line: TLine) => Summary;
}

// The icon each schedule's empty state takes.
const icons: Record<Side, LucideIcon> = { expense: Receipt, income: Banknote };

// A schedule's rows, one per line or collapsed group of two or more
// unlocked lines sharing a trimmed case-insensitive group label: the
// name and any badge, with the line's detail beside them when its
// schedule gives one, over a bar placing the line (or combined group)
// on the plan's span; what it pays at its cadence over what it grows
// with (or "At peak" for a group whose combined active rate varies);
// the years it runs over the ages reached, to the month when it ends
// part way through a year and an open-ended line running to the end,
// the milestones ruled across every bar; and a chevron saying the row
// opens (or rotates to expand a group). Expanded groups render a
// full-bleed recessed drawer whose child bars stay aligned with the
// milestone hairlines above. A locked line stays standalone with its
// lock in the chevron's place, linking to the screen it is set on.
// While the list is too narrow to read across, as on a phone, each row
// folds into lines at the width the ledgers fold at.
export function ScheduleRows<TLine extends Line>({
  emptyDescription,
  emptyTitle,
  lines,
  milestones,
  onAddToGroup,
  onEdit,
  plan,
  side,
  summarise,
}: ScheduleRowsProps<TLine>): JSX.Element {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const panelBaseId = useId();

  if (lines.length === 0) {
    return (
      <EmptyState
        description={emptyDescription}
        icon={icons[side]}
        title={emptyTitle}
      />
    );
  }

  function toggle(key: string): void {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  const entries = groupScheduleLines(lines, summarise);

  return (
    <ul className="@container divide-y">
      {entries.map((entry) =>
        entry.kind === "line" ? (
          <LineRow
            item={entry.item}
            key={`line-${String(entry.item.line.id)}`}
            milestones={milestones}
            onEdit={onEdit}
            plan={plan}
            side={side}
          />
        ) : (
          <GroupRow
            group={entry}
            isExpanded={expanded.has(entry.key)}
            key={`group-${entry.key}`}
            milestones={milestones}
            onAddToGroup={onAddToGroup}
            onEdit={onEdit}
            onToggle={() => {
              toggle(entry.key);
            }}
            panelId={`${panelBaseId}-${encodeURIComponent(entry.key)}`}
            plan={plan}
            side={side}
          />
        ),
      )}
    </ul>
  );
}

// What a row says of a line, worked out once and drawn twice: in the
// columns while the list reads across, and on the folded lines while it
// does not.
function describe(
  line: LineValues,
  laidOut: { readonly milestones: readonly Marker[]; readonly plan: Plan },
  summary: Summary,
): Row {
  const { milestones, plan } = laidOut;
  const first = ageIn(line.firstYear, plan);
  const last = ageIn(line.lastYear ?? endYear(plan), plan);
  return {
    ages:
      last < first ? "Runs no years" : `Age ${String(first)}–${String(last)}`,
    cadence: cadenceAbbreviations[line.cadence],
    growth: growthLabels[line.growth],
    ties: tiesLabel(line, milestones),
    total: formatGbp(summary.total),
    years: spanOf(line),
  };
}

// The clickable header row for a collapsed/expanded group: scopes
// `relative` strictly to the header so its covering disclosure button
// never intercepts clicks on expanded child rows or the "+ Add line"
// footer.
function GroupHeader<TLine extends Line>({
  description,
  group,
  isExpanded,
  milestones,
  onToggle,
  panelId,
  plan,
  side,
}: {
  readonly description: GroupDescription;
  readonly group: ScheduleGroup<TLine>;
  readonly isExpanded: boolean;
  readonly milestones: readonly Marker[];
  readonly onToggle: () => void;
  readonly panelId: string;
  readonly plan: Plan;
  readonly side: Side;
}): JSX.Element {
  const bar = (
    <SpanBar
      marks={yearsOf(milestones)}
      plan={plan}
      side={side}
      spans={group.lines.map(({ paid }) => paid)}
    />
  );

  return (
    <div
      className={cn(
        "relative grid items-center gap-4 py-3 group-first/item:pt-0 folded:grid-cols-1",
        !isExpanded && "group-last/item:pb-0",
        laneColumns,
      )}
    >
      <div className="unfolded:hidden">
        <FoldedLines
          disclosure={{ controls: panelId, isExpanded }}
          figure={`${description.total} / ${description.cadence}`}
          name={group.name}
          onOpen={onToggle}
        >
          <span>
            {[description.badge?.label, description.count, description.growth]
              .filter((part) => part !== undefined)
              .join(" · ")}
          </span>
          {description.ties !== null && <Ties>{description.ties}</Ties>}
          <div className="pointer-events-none my-1">{bar}</div>
          <span>{`${description.years} · ${description.ages}`}</span>
        </FoldedLines>
      </div>
      <div className="grid min-w-0 gap-2 folded:hidden">
        <div className="flex flex-wrap items-baseline gap-2">
          <RowOpener
            controls={panelId}
            isExpanded={isExpanded}
            onOpen={onToggle}
          >
            {group.name}
          </RowOpener>
          {description.badge !== undefined && (
            <Badge className="self-center" variant={description.badge.variant}>
              {description.badge.label}
            </Badge>
          )}
          <span className="text-xs text-muted-foreground">
            {description.count}
          </span>
          {description.ties !== null && (
            <span className="text-xs text-muted-foreground">
              <Ties>{description.ties}</Ties>
            </span>
          )}
        </div>
        <div className="pointer-events-none">{bar}</div>
      </div>
      <div className="grid gap-0.5 text-right folded:hidden">
        <span className="figure font-medium">
          {description.total}
          <span className="text-xs font-normal text-muted-foreground">
            {` / ${description.cadence}`}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">
          {description.growth}
        </span>
      </div>
      <YearAge
        age={description.ages}
        className="folded:hidden"
        year={description.years}
      />
      <span className="inline-flex size-7 items-center justify-center folded:hidden">
        <ChevronDown
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground transition-transform motion-reduce:transition-none",
            isExpanded && "rotate-180",
          )}
        />
      </span>
    </div>
  );
}

// A top-level collapsible group item: renders the summary header and,
// when expanded, a full-bleed recessed drawer whose child bars stay
// flush with the top-level milestone hairlines.
function GroupRow<TLine extends Line>({
  group,
  isExpanded,
  milestones,
  onAddToGroup,
  onEdit,
  onToggle,
  panelId,
  plan,
  side,
}: {
  readonly group: ScheduleGroup<TLine>;
  readonly isExpanded: boolean;
  readonly milestones: readonly Marker[];
  readonly onAddToGroup:
    | ((groupName: string, members: NonEmptyGroupedLines<TLine>) => void)
    | undefined;
  readonly onEdit: (line: TLine) => void;
  readonly onToggle: () => void;
  readonly panelId: string;
  readonly plan: Plan;
  readonly side: Side;
}): JSX.Element {
  const description = describeGroup(group.lines, { milestones, plan });

  return (
    <li className="group/item">
      <GroupHeader
        description={description}
        group={group}
        isExpanded={isExpanded}
        milestones={milestones}
        onToggle={onToggle}
        panelId={panelId}
        plan={plan}
        side={side}
      />
      <div
        className="relative -mx-(--card-spacing) border-t bg-muted/40 px-(--card-spacing) group-last/item:-mb-(--card-spacing) group-last/item:pb-(--card-spacing) before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground/25 forced-colors:before:bg-[CanvasText]"
        hidden={!isExpanded}
        id={panelId}
      >
        {isExpanded && (
          <>
            <ul aria-label={`${group.name} lines`} className="divide-y">
              {group.lines.map((item) => (
                <LineRow
                  isSubordinate
                  item={item}
                  key={item.line.id}
                  milestones={milestones}
                  onEdit={onEdit}
                  plan={plan}
                  side={side}
                />
              ))}
            </ul>
            {onAddToGroup !== undefined && (
              <div className="border-t py-2">
                <Button
                  aria-label={`Add line to ${group.name}`}
                  onClick={() => {
                    onAddToGroup(group.name, group.lines);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <Plus aria-hidden />
                  Add line
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}

// A single schedule line row, rendered either standalone at top level
// (showing a quiet "in {group}" tag when it is the sole member of a
// group) or subordinate inside an expanded group drawer.
function LineRow<TLine extends Line>({
  isSubordinate = false,
  item,
  milestones,
  onEdit,
  plan,
  side,
}: {
  readonly isSubordinate?: boolean;
  readonly item: GroupedLine<TLine>;
  readonly milestones: readonly Marker[];
  readonly onEdit: (line: TLine) => void;
  readonly plan: Plan;
  readonly side: Side;
}): JSX.Element {
  const { line, paid, summary } = item;
  const row = describe(paid, { milestones, plan }, summary);
  const held = summary.lock;
  const soloGroup =
    !isSubordinate && held === undefined ? soloGroupOf(line) : null;
  const open = (): void => {
    onEdit(line);
  };
  const bar = (
    <SpanBar
      endsAt={paid.endsAt}
      firstYear={paid.firstYear}
      isLoan={summary.isLoan === true}
      lastMonth={paid.lastMonth}
      lastYear={paid.lastYear}
      marks={yearsOf(milestones)}
      plan={plan}
      side={side}
      startsAt={paid.startsAt}
    />
  );

  return (
    <li
      className={cn(
        "relative grid items-center gap-4 folded:grid-cols-1",
        isSubordinate ? "py-2.5" : "py-3 first:pt-0 last:pb-0",
        laneColumns,
      )}
    >
      <div className="unfolded:hidden">
        <FoldedLines
          figure={`${row.total} / ${row.cadence}`}
          isSubordinate={isSubordinate}
          name={line.name}
          {...(held === undefined
            ? { onOpen: open }
            : { href: held.at, lock: <RowLock reason={held.reason} /> })}
        >
          <span>
            {[summary.badge?.label, row.growth]
              .filter((part) => part !== undefined)
              .join(" · ")}
          </span>
          {summary.detail !== undefined && <span>{summary.detail}</span>}
          {soloGroup !== null && <span>{soloGroup}</span>}
          {row.ties !== null && <Ties>{row.ties}</Ties>}
          <div className="pointer-events-none my-1">{bar}</div>
          <span>{`${row.years} · ${row.ages}`}</span>
        </FoldedLines>
      </div>
      <div className="grid min-w-0 gap-2 folded:hidden">
        <div className="flex flex-wrap items-baseline gap-2">
          {held === undefined ? (
            <RowOpener
              onOpen={open}
              weight={isSubordinate ? "normal" : "medium"}
            >
              {line.name}
            </RowOpener>
          ) : (
            <RowOpener href={held.at}>{line.name}</RowOpener>
          )}
          {summary.badge !== undefined && (
            <Badge className="self-center" variant={summary.badge.variant}>
              {summary.badge.label}
            </Badge>
          )}
          {summary.detail !== undefined && (
            <span className="text-xs text-muted-foreground">
              {summary.detail}
            </span>
          )}
          {soloGroup !== null && (
            <span className="text-xs text-muted-foreground">{soloGroup}</span>
          )}
          {row.ties !== null && (
            <span className="text-xs text-muted-foreground">
              <Ties>{row.ties}</Ties>
            </span>
          )}
        </div>
        <div className="pointer-events-none">{bar}</div>
      </div>
      <div className="grid gap-0.5 text-right folded:hidden">
        <span
          className={cn(
            "figure",
            isSubordinate ? "font-normal" : "font-medium",
          )}
        >
          {row.total}
          <span className="text-xs font-normal text-muted-foreground">
            {` / ${row.cadence}`}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">{row.growth}</span>
      </div>
      <YearAge age={row.ages} className="folded:hidden" year={row.years} />
      <span className="inline-flex size-7 items-center justify-center folded:hidden">
        {held === undefined ? (
          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
        ) : (
          <RowLock reason={held.reason} />
        )}
      </span>
    </li>
  );
}

// The milestones a line is tied to, after a flag in ink, the colour
// the milestones are pinned in. The words set its baseline, so they sit
// on the line of the name they follow, and the flag is centred on them:
// leading with the flag, the tie took its baseline from the flag's foot
// and stood two pixels above the name's line.
function Ties({ children }: { readonly children: string }): JSX.Element {
  return (
    <span className="inline-flex items-baseline gap-1">
      <Flag aria-hidden className="size-3 self-center text-foreground" />
      {children}
    </span>
  );
}
