import type { Mapping, Vintages } from "@/data/cma";
import type { Sources } from "@/data/household";
import type { Allocation } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { derivedSet, usesBlackRock, usesBny } from "@/data/cma";
import { resultsOf } from "@/data/rates";

// The sources the CMA-derived rates rested on some while ago, to say
// what has moved them since, and the day the household stood so.
export interface Before {
  readonly savedOn: string;
  readonly sources: Sources;
}

// What moved the CMA-derived rates from one household's sources to
// another's: the figures they came to before and after, and a step for
// each source that changed, or for two or more taken together, in the
// order they are taken, with how far it moved each figure. The steps
// add up to the move in all.
export interface Moves {
  readonly before: Standing;
  readonly now: Standing;
  readonly steps: readonly Step[];
}

// A source the CMA-derived rates rest on, by what names it.
export type Source =
  "bny" | "cma" | "cmaMode" | "curve" | "deductions" | "targets";

// The figures the plan runs on that a change of source can move: the
// plan rate, the inflation, and the plan rate over it, each a fraction
// a year.
interface Standing {
  readonly inflation: number;
  readonly planRate: number;
  readonly real: number;
}

// The sources a step took, one or more, and how far it moved each
// figure.
interface Step {
  readonly by: Standing;
  readonly sources: readonly Source[];
}

// Context passed to each step's reader: the running post-previous-steps
// sources and the target sources, so steps for BlackRock, BNY, and
// their mappings are gated on whether that house participates in the
// running or final CMA mode.
interface StepContext {
  readonly current: Sources;
  readonly target: Sources;
}

// Each source as the steps take it: what of it is compared, so a change
// that could move no rate is not counted as one, and how a set of
// sources takes it from another. CMA mode comes first so subsequent
// steps gate cleanly on the running post-Step-1 mode; each CMA is
// compared canonically by its latest vintage's name-sorted assets and
// correlations (permuting BNY's correlation matrix into the same sorted
// order), since neither the previous vintage nor the day it was
// published moves a rate; the curve whole, since the day it stood on
// sets how much of RPI's wedge comes off and, whenever BNY participates,
// moves the nominal plan rate via 10y -> 20y Fisher re-expression as
// well as inflation and the real return; the target allocation and
// active mappings; and the fees and yield.
const steps: readonly {
  readonly read: (side: Sources, context: StepContext) => unknown;
  readonly source: Source;
  readonly take: (into: Sources, from: Sources) => Sources;
}[] = [
  {
    read: ({ cmaMode }) => cmaMode,
    source: "cmaMode",
    take: (into, { cmaMode }) => ({ ...into, cmaMode }),
  },
  {
    read: ({ cma }, { current, target }) =>
      usesBlackRock(current.cmaMode) || usesBlackRock(target.cmaMode)
        ? canonicalCma(cma)
        : null,
    source: "cma",
    take: (into, { cma }) => ({ ...into, cma }),
  },
  {
    read: ({ bny }, { current, target }) =>
      usesBny(current.cmaMode) || usesBny(target.cmaMode)
        ? canonicalCma(bny)
        : null,
    source: "bny",
    take: (into, { bny }) => ({ ...into, bny }),
  },
  {
    read: ({ curve }) => curve,
    source: "curve",
    take: (into, { curve }) => ({ ...into, curve }),
  },
  {
    read: (side, { current, target }) => ({
      ...(usesBny(current.cmaMode) || usesBny(target.cmaMode)
        ? { bnyClasses: sortedMappings(side.bnyMappings) }
        : {}),
      ...(usesBlackRock(current.cmaMode) || usesBlackRock(target.cmaMode)
        ? { classes: sortedMappings(side.mappings) }
        : {}),
      shares: sharesBy(side.targets),
    }),
    source: "targets",
    take: (into, { bnyMappings, mappings, targets }) => ({
      ...into,
      bnyMappings,
      mappings,
      targets,
    }),
  },
  {
    read: deductedBy,
    source: "deductions",
    take: (into, { deductions }) => ({ ...into, deductions }),
  },
];

// The target allocation as a rate reads it: each category's share and
// the class it is mapped onto for each house, by id, since neither an
// import's day, nor a name, nor the order a mapping was made in moves a
// rate.
export function blendedBy({
  bnyMappings = [],
  mappings,
  targets,
}: {
  readonly bnyMappings?: readonly Mapping[];
  readonly mappings: readonly Mapping[];
  readonly targets: null | Targets;
}): unknown {
  return {
    bnyClasses: sortedMappings(bnyMappings),
    classes: sortedMappings(mappings),
    shares: sharesBy(targets),
  };
}

// The fees and yield as a rate reads them, without the day they were
// set, since confirming them still right moves no rate.
export function deductedBy({
  deductions: { dividends, fees },
}: Pick<Sources, "deductions">): unknown {
  return { dividends, fees };
}

// What moved the CMA-derived rates from the sources before to the
// sources now: each source that changed taken in turn (CMA source mode,
// BlackRock CMA, BNY CMA, curve, target allocation with active
// mappings, and fees and yield), and what each moved over what the ones
// taken before it had made. Taken in another order a source's share of
// the move could differ, where two moved together, but the shares would
// still add up to the move in all. A source that derives no rates taken
// alone is taken together with the ones after it until they derive
// some, and the step names them all. There is nothing to say where the
// sources before derive no rates, or the sources now. Given a split,
// the glide path's now, every standing holds it rather than its own
// target allocation's.
export function movesBetween(
  before: Sources,
  now: Sources,
  split: Allocation | null = null,
): Moves | null {
  const standingOf = (sources: Sources): null | Standing =>
    standingAt(sources, split);
  const first = standingOf(before);
  if (first === null) {
    return null;
  }
  const taken: Step[] = [];
  let pending: Source[] = [];
  let sources = before;
  let standing = first;
  for (const { read, source, take } of steps) {
    const context: StepContext = { current: sources, target: now };
    if (
      JSON.stringify(read(sources, context)) !==
      JSON.stringify(read(now, context))
    ) {
      sources = take(sources, now);
      pending = [...pending, source];
      const next = standingOf(sources);
      if (next !== null) {
        taken.push({ by: apart(next, standing), sources: pending });
        pending = [];
        standing = next;
      }
    }
  }
  return pending.length === 0
    ? { before: first, now: standing, steps: taken }
    : null;
}

// Target allocation category shares alone, sorted by category id, so
// retarget checks ignore CMA class mappings on either house.
export function sharesBy(targets: null | Targets): unknown {
  return (targets?.categories ?? [])
    .toSorted((one, other) => one.id.localeCompare(other.id))
    .map(({ id, share }) => [id, share]);
}

// How far one standing is from another, figure by figure.
function apart(to: Standing, from: Standing): Standing {
  return {
    inflation: to.inflation - from.inflation,
    planRate: to.planRate - from.planRate,
    real: to.real - from.real,
  };
}

// Canonicalizes a vintage's latest asset list and correlations in
// name-sorted order, permuting both rows and columns of a correlation
// matrix into that same order so pure asset reordering never shows as a
// change.
function canonicalCma(vintages: null | Vintages): unknown {
  if (vintages === null) {
    return null;
  }
  const { assets, correlation, correlations } = vintages.latest;
  const ordered = assets
    .map((asset, index) => ({ asset, index }))
    .toSorted((one, other) => one.asset.name.localeCompare(other.asset.name));
  const indices = ordered.map(({ index }) => index);
  return {
    assets: ordered.map(({ asset }) => asset),
    correlation,
    correlations:
      correlations === undefined
        ? undefined
        : canonicalMatrix(indices, correlations),
  };
}

function canonicalMatrix(
  order: readonly number[],
  matrix: readonly (readonly number[])[],
): readonly (readonly number[])[] {
  return order.map((rowIndex) =>
    matrix
      .filter((_, index) => index === rowIndex)
      .flatMap((row) =>
        order.flatMap((colIndex) =>
          row.filter((_, index) => index === colIndex),
        ),
      ),
  );
}

function sortedMappings(
  list: readonly Mapping[],
): readonly (readonly [string, string])[] {
  return list
    .toSorted((one, other) => one.category.localeCompare(other.category))
    .map(({ asset, category }) => [category, asset]);
}

// What a set of sources comes to at the split given, or at its own
// target allocation's given none, or null while they derive no rates.
function standingAt(
  sources: Sources,
  split: Allocation | null,
): null | Standing {
  const derived = derivedSet(sources, split);
  if ("short" in derived) {
    return null;
  }
  const { nominal, real } = resultsOf(
    derived.rates,
    derived.allocation,
    derived.rebalancing,
  );
  return {
    inflation: derived.rates.inflation,
    planRate: nominal.portfolio,
    real: real.portfolio,
  };
}
