"use client";

import type { JSX } from "react";

import { useId, useMemo } from "react";

import type { Account } from "@/data/accounts";
import type { Milestone } from "@/data/milestones";
import type { Plan, Spread } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";
import type { Breaks, Future } from "@/engine/futures";

import { Caution } from "@/components/app/molecules/caution";
import { FuturesBreaks } from "@/components/app/organisms/futures-breaks";
import { FuturesCount } from "@/components/app/organisms/futures-count";
import { FuturesDrawn } from "@/components/app/organisms/futures-drawn";
import { FuturesFan } from "@/components/app/organisms/futures-fan";
import { FuturesOutcomes } from "@/components/app/organisms/futures-outcomes";
import { FuturesSensitivity } from "@/components/app/organisms/futures-sensitivity";
import { FuturesWall } from "@/components/app/organisms/futures-wall";
import { MilestoneSpreads } from "@/components/app/organisms/milestone-spreads";
import { ageIn } from "@/data/plan";
import {
  futureOf,
  gradingOf,
  outcomesOf,
  readingOf,
  runLength,
} from "@/engine/futures";
import { project } from "@/engine/projection";
import {
  useBreaks,
  useLastingAt,
  useLastingOn,
  usePool,
  useSensitivity,
} from "@/hooks/use-futures";

interface ChanceBoardProps {
  readonly accounts: readonly Account[];
  readonly futures: readonly Future[];
  readonly isDone: boolean;
  readonly milestones: readonly Milestone[];
  readonly plan: Plan;
  readonly schedule: Schedule;
  readonly spread: Spread;
}

// What the plan's futures come to, as many as have come in: graded,
// where the plan breaks, searched once the whole run has come in, with
// how many last on each share of the spending and a retirement age to
// try there, the run fanned over the plan's years, with how many have
// run out of money by each year's end beneath it once the run is whole,
// every milestone and when the run reaches it, which choices and
// assumptions move the chance most (FuturesSensitivity, computed once
// the spending shares land), and the count beneath them. The screen
// reads the run and hands the futures down, since its header reads them
// too, so the board reads none of its own. The plan at its own rates is
// read as a future, for what it is worth at the end beside the middle
// future and as its owner retires, which the futures that last are
// graded against. A plan that falls short even at its own rates is said
// to before what the futures come to, since the chance then reads how
// often the markets would carry a plan that does not work as it stands.
// The fan is described by the sentence saying how many futures last,
// through an id of the board's own. What the run was drawn from follows
// the count, and every future of the run as a cell of its own, with one
// lived through, closes the screen, beneath every card a landing could
// move. BreaksSection and SensitivitySection hold their own worker
// progress hooks so progress ticks and retirement-age tries never
// re-render the fan, milestones or wall.
export function ChanceBoard({
  accounts,
  futures,
  isDone,
  milestones,
  plan,
  schedule,
  spread,
}: ChanceBoardProps): JSX.Element {
  const reading = readingOf(futures);
  const asProjected = useMemo(
    () =>
      futureOf(project(accounts, schedule, plan), { accounts, plan, schedule }),
    [accounts, plan, schedule],
  );
  const projected = readingOf([asProjected]);
  const headlineId = useId();
  const grading = useMemo(
    () => gradingOf(asProjected, plan),
    [asProjected, plan],
  );
  const pool = usePool(accounts, schedule, { plan, spread });
  const breaks = useBreaks(pool, {
    futures: isDone ? futures : undefined,
    plan,
  });
  return (
    <>
      <AtItsRates future={asProjected} plan={plan} />
      <FuturesOutcomes
        count={runLength}
        grading={grading}
        headlineId={headlineId}
        outcomes={outcomesOf(futures, grading)}
        plan={plan}
        reading={reading}
      />
      <BreaksSection breaks={breaks} isDone={isDone} plan={plan} pool={pool} />
      <FuturesFan
        aria-describedby={headlineId}
        futures={futures}
        isDone={isDone}
        milestones={milestones}
        plan={plan}
      />
      <MilestoneSpreads
        futures={futures}
        milestones={milestones}
        plan={plan}
        schedule={schedule}
      />
      <SensitivitySection
        accounts={accounts}
        baseline={isDone ? reading.chance : undefined}
        breaks={breaks}
        plan={plan}
        pool={pool}
        schedule={schedule}
      />
      <FuturesCount
        count={runLength}
        plan={plan}
        projected={projected.middle}
        reading={reading}
      />
      <FuturesDrawn plan={plan} spread={spread} />
      <FuturesWall
        count={runLength}
        futures={futures}
        grading={grading}
        isDone={isDone}
        milestones={milestones}
        plan={plan}
        projected={asProjected}
        spread={spread}
      />
    </>
  );
}

// What the plan comes to at its own rates, where it falls short at them:
// running out, said with the year it does, lasting only by drawing a
// pension before it can be drawn, or never reaching the conditions its
// owner retires on, each of which the futures count as falling short,
// said so the chance is not read as the markets' doing alone. Nothing
// where the plan lasts at its own rates.
function AtItsRates({
  future,
  plan,
}: {
  readonly future: Future;
  readonly plan: Plan;
}): JSX.Element | null {
  if (future.ranOut !== null) {
    return (
      <Caution
        title={`The plan runs out at ${String(ageIn(future.ranOut, plan))} even at its own rates`}
      />
    );
  }
  if (future.fell !== null) {
    return (
      <Caution
        title={`The plan lasts at its own rates only by drawing a pension early, at ${String(ageIn(future.fell, plan))}`}
      />
    );
  }
  if (future.retired === null) {
    return (
      <Caution title="The plan never reaches its retirement's conditions at its own rates" />
    );
  }
  return null;
}

function BreaksSection({
  breaks,
  isDone,
  plan,
  pool,
}: {
  readonly breaks: Breaks | undefined;
  readonly isDone: boolean;
  readonly plan: Plan;
  readonly pool: ReturnType<typeof usePool>;
}): JSX.Element {
  const tried = useLastingAt(pool, { breaks, plan });
  const { done, lasting } = useLastingOn(pool, { breaks });
  return isDone ? (
    <FuturesBreaks
      plan={plan}
      searched={{ breaks, done, lasting }}
      tried={tried}
    />
  ) : (
    <FuturesBreaks plan={plan} />
  );
}

function SensitivitySection({
  accounts,
  baseline,
  breaks,
  plan,
  pool,
  schedule,
}: {
  readonly accounts: readonly Account[];
  readonly baseline: number | undefined;
  readonly breaks: Breaks | undefined;
  readonly plan: Plan;
  readonly pool: ReturnType<typeof usePool>;
  readonly schedule: Schedule;
}): JSX.Element {
  const { done, isCounting, sensitivity } = useSensitivity(pool, {
    accounts,
    breaks,
    plan,
    schedule,
  });
  return (
    <FuturesSensitivity
      accounts={accounts}
      baseline={baseline}
      done={done}
      isCounting={isCounting}
      plan={plan}
      schedule={schedule}
      sensitivity={sensitivity}
    />
  );
}
