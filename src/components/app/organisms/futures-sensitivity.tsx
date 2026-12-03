"use client";

import type { JSX } from "react";

import { cn } from "cn";
import { Fragment, useId, useMemo } from "react";

import type { Account } from "@/data/accounts";
import type { Plan } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";
import type { FactorSpec, Sensitivity } from "@/engine/futures";

import { Note } from "@/components/app/atoms/note";
import { TornadoBar } from "@/components/app/atoms/tornado-bar";
import { SectionCard } from "@/components/app/organisms/section-card";
import { CardContent } from "@/components/kit/card";
import { ownerNamed } from "@/data/milestones";
import { factorsOf, runLength } from "@/engine/futures";
import { formatCount } from "@/lib/count";
import { chancePoints, formatChance } from "@/lib/money";
import { chance, subsectionLabel } from "@/lib/nav";

interface FuturesSensitivityProps {
  readonly accounts: readonly Account[];
  readonly baseline?: number | undefined;
  readonly done?: number;
  readonly isCounting?: boolean;
  readonly plan: Plan;
  readonly schedule: Schedule;
  readonly sensitivity?: Sensitivity | undefined;
}

// One row displayed by the card: either a skeleton factor from
// factorsOf before counts land, or an evaluated factor from
// sensitivityIn with its floored points, deltas and displays.
interface RowData {
  readonly evaluated?: readonly {
    readonly delta: number;
    readonly display: string;
    readonly label: string;
    readonly point: number;
  }[];
  readonly group: FactorSpec["group"];
  readonly id: FactorSpec["id"];
  readonly kind: FactorSpec["kind"];
  readonly labels: readonly string[];
  readonly name: string;
  readonly swing: string;
}

const interiorTicks = [25, 50, 75] as const;

const kindLabels: Readonly<Record<FactorSpec["kind"], string>> = {
  assumption: "Assumption",
  choice: "Choice",
};

// The two-column lane grid matching MilestoneSpreads's folding
// breakpoint: factor label + full-width tornado bar in column 1,
// right-aligned signed pp deltas and endpoint chances in column 2,
// folding cleanly to one column below 56rem.
const laneGrid =
  "grid items-center gap-x-4 gap-y-2 grid-cols-[minmax(0,1fr)_14.5rem] folded:grid-cols-1";

// The noise gate in whole percentage points: a widest ranked swing at
// or below 3 points sits within the 1,000-future Wilson margin, so the
// verdict declines to crown noise as the leading factor.
const noiseFloor = 3;

// Which choices and assumptions move the chance of success most, tested
// one at a time across the same simulated market futures. Renders the
// full row skeleton from the first paint (empty tracks with ellipsis
// figures, adding the baseline spine once the run lands) so nothing
// shifts when counts arrive, overlays a progressbar inside the existing
// section gap while computing once spending shares complete, prints
// every endpoint chance and signed pp delta inline for full touch and
// keyboard parity without tooltips, and separates the one-sided State
// Pension stress test cleanly beneath the ranked tornado on the same
// fixed 0%–100% scale.
export function FuturesSensitivity({
  accounts,
  baseline,
  done = 0,
  isCounting = false,
  plan,
  schedule,
  sensitivity,
}: FuturesSensitivityProps): JSX.Element {
  const statusId = useId();
  const stressId = useId();
  const specs = useMemo(
    () => factorsOf(accounts, schedule, plan),
    [accounts, plan, schedule],
  );
  const activeBaseline = sensitivity?.baseline ?? baseline;
  const basePct =
    activeBaseline === undefined ? undefined : chancePoints(activeBaseline);
  const rows: readonly RowData[] =
    sensitivity === undefined
      ? specs.map(({ ends, group, id, kind, name, swing }) => ({
          group,
          id,
          kind,
          labels: ends.map(({ label }) => label),
          name,
          swing,
        }))
      : sensitivity.factors.map(({ ends, group, id, kind, name, swing }) => {
          const baselinePoints = chancePoints(sensitivity.baseline);
          return {
            evaluated: ends.map(({ chance: endChance, label }) => {
              const point = chancePoints(endChance);
              return {
                delta: point - baselinePoints,
                display: formatChance(endChance),
                label,
                point,
              };
            }),
            group,
            id,
            kind,
            labels: ends.map(({ label }) => label),
            name,
            swing,
          };
        });
  const ranked = rows.filter(({ group }) => group === "ranked");
  const stress = rows.filter(({ group }) => group === "stress");
  const isComplete = sensitivity !== undefined;
  const isComputing = !isComplete && isCounting;
  const [named] = ownerNamed(plan);

  return (
    <SectionCard
      label={subsectionLabel(chance, 4)}
      title="What moves the chance"
    >
      <CardContent className="@container grid gap-6">
        <div className="relative">
          {isComplete ? (
            <p className="heading text-xl text-balance">
              {verdictOf(
                sensitivity,
                chancePoints(sensitivity.baseline),
                named,
              )}
            </p>
          ) : (
            <p
              aria-hidden={isComputing}
              className="heading text-xl text-balance text-muted-foreground"
              id={statusId}
            >
              {isComputing
                ? "Trying each change across the futures…"
                : "Each change is tried once the spending shares are counted."}
            </p>
          )}
          {isComputing && (
            <div
              aria-labelledby={statusId}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={done}
              className="absolute inset-x-0 -bottom-3.5 h-1 w-full max-w-84 overflow-hidden rounded-full bg-input forced-colors:outline"
              role="progressbar"
            >
              <div
                className="h-full rounded-full bg-chart-1 ease-linear motion-safe:transition-[width] forced-colors:bg-[CanvasText]"
                data-slot="sensitivity-fill"
                style={{ width: `${String(done)}%` }}
              />
            </div>
          )}
        </div>

        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span aria-hidden className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-3 rounded-full bg-outcome-middle forced-colors:bg-[GrayText]" />
              Lower chance
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block h-3 w-0.5 rounded-full bg-foreground forced-colors:bg-[CanvasText]"
              />
              {activeBaseline === undefined
                ? "The plan"
                : `The plan · ${formatChance(activeBaseline)}`}
            </span>
            <span aria-hidden className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-3 rounded-full bg-outcome-comfortable forced-colors:bg-[CanvasText]" />
              Higher chance
            </span>
          </div>

          <div className={laneGrid}>
            <ScaleRuler />
          </div>

          <ul className="divide-y">
            {ranked.map((row) => (
              <FactorRow
                basePct={basePct}
                key={row.id}
                named={named}
                row={row}
              />
            ))}
          </ul>

          {stress.length > 0 && (
            <div className="grid gap-1 border-t pt-4">
              <h3 className="label text-muted-foreground" id={stressId}>
                Stress test
              </h3>
              <ul aria-labelledby={stressId} className="divide-y">
                {stress.map((row) => (
                  <FactorRow
                    basePct={basePct}
                    key={row.id}
                    named={named}
                    row={row}
                  />
                ))}
              </ul>
            </div>
          )}
        </div>

        <Note>
          {`Each change is tried on its own across the same ${formatCount(runLength)} futures. Inflation moves prices and nominal returns together so real portfolio returns stay unchanged.`}
        </Note>
      </CardContent>
    </SectionCard>
  );
}

function FactorRow({
  basePct,
  named,
  row,
}: {
  readonly basePct: number | undefined;
  readonly named: string | undefined;
  readonly row: RowData;
}): JSX.Element {
  const detail =
    row.id === "retirement" && named !== undefined
      ? `${kindLabels[row.kind]} · ${row.swing} · ${named}`
      : `${kindLabels[row.kind]} · ${row.swing}`;
  const endPoints =
    row.evaluated === undefined ? [] : row.evaluated.map(({ point }) => point);
  const deltas =
    row.evaluated === undefined
      ? "…"
      : row.evaluated.map(({ delta }) => formatDelta(delta)).join(" / ");
  const endpoints =
    row.evaluated === undefined
      ? row.labels.map((label) => ({ label, value: "…" }))
      : row.evaluated.map(({ display, label }) => ({ label, value: display }));

  return (
    <li className={cn(laneGrid, "py-3 first:pt-0 last:pb-0")}>
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="text-sm font-medium">{row.name}</span>
          <span className="text-xs text-muted-foreground">{detail}</span>
        </div>
        <TornadoBar baseline={basePct} ends={endPoints} ticks={interiorTicks} />
      </div>
      <div className="grid gap-0.5 text-right folded:text-left">
        <span className="figure text-sm">{deltas}</span>
        <span className="flex flex-wrap justify-end gap-x-1.5 figure text-xs text-muted-foreground folded:justify-start">
          {endpoints.map(({ label, value }, index) => (
            <Fragment key={label}>
              {index > 0 && <span aria-hidden>·</span>}
              <span className="whitespace-nowrap">{`${label}: ${value}`}</span>
            </Fragment>
          ))}
        </span>
      </div>
    </li>
  );
}

function factorSpan(
  ends: readonly { readonly chance: number }[],
  basePct: number,
): { readonly high: number; readonly low: number; readonly span: number } {
  const values = [
    basePct,
    ...ends.map(({ chance: endChance }) => chancePoints(endChance)),
  ];
  const low = Math.min(...values);
  const high = Math.max(...values);
  return { high, low, span: high - low };
}

function formatDelta(delta: number): string {
  if (delta < 0) {
    return `−${String(Math.abs(delta))}pp`;
  }
  return delta > 0 ? `+${String(delta)}pp` : "0pp";
}

function ScaleRuler(): JSX.Element {
  return (
    <div
      aria-hidden
      className="relative h-4 figure text-xs text-muted-foreground"
      data-slot="sensitivity-ruler"
    >
      <span className="absolute left-0">0%</span>
      <span className="absolute left-1/4 -translate-x-1/2">25%</span>
      <span className="absolute left-1/2 -translate-x-1/2">50%</span>
      <span className="absolute left-3/4 -translate-x-1/2">75%</span>
      <span className="absolute right-0">100%</span>
    </div>
  );
}

function verdictOf(
  sensitivity: Sensitivity,
  basePct: number,
  named: string | undefined,
): string {
  const top = sensitivity.factors.find(({ group }) => group === "ranked");
  if (top !== undefined) {
    const { high, low, span } = factorSpan(top.ends, basePct);
    if (span > noiseFloor) {
      const subject =
        top.id === "retirement" && named !== undefined
          ? `${top.name} (${named})`
          : top.name;
      return `${subject} moves the chance most — by ${String(span)} points, from ${String(low)}% to ${String(high)}%.`;
    }
  }
  const movingStress = sensitivity.factors.find(
    ({ ends, group }) =>
      group === "stress" && factorSpan(ends, basePct).span > noiseFloor,
  );
  if (movingStress !== undefined) {
    return `Apart from ${movingStress.name}, none of these changes move the chance far from ${formatChance(sensitivity.baseline)}.`;
  }
  return `None of these changes move the chance far from ${formatChance(sensitivity.baseline)}.`;
}
