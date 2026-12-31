"use client";

import type { JSX } from "react";

import { useOptimistic } from "react";

import type { Drawdown, Plan } from "@/data/plan";

import { saveAges, saveDrawdown } from "@/actions/plan";
import { Note } from "@/components/app/atoms/note";
import { AgeField } from "@/components/app/molecules/age-field";
import { SelectField } from "@/components/app/molecules/select-field";
import { SectionCard } from "@/components/app/organisms/section-card";
import { CardContent } from "@/components/kit/card";
import { retiresBy, retiresOn } from "@/data/milestones";
import {
  ageIn,
  drawdowns,
  drawnFromWords,
  endAge,
  oldestAge,
} from "@/data/plan";
import { useSender } from "@/hooks/use-sender";
import { assumptions, subsectionLabel } from "@/lib/nav";
import { optionsOf } from "@/lib/options";

interface PlanAssumptionsProps {
  readonly plan: Plan;
}

// Each drawdown's label as Drawdown order offers it and as a save toast
// reports it.
const drawdownLabels: Record<Drawdown, string> = {
  "pension-before-isa": "Pension before the ISA",
  "pension-first": "Pension first",
  "pension-to-allowance": "Pension to the personal allowance",
  "pension-to-basic-rate": "Pension to the basic rate band",
  "savings-first": "Savings first",
};

// The drawdowns as Drawdown order offers them, each under its name and
// in the order the plan lists them, so a drawdown the engine holds
// cannot go unoffered or unnamed.
const orders = optionsOf<Drawdown>(drawdownLabels, drawdowns);

// The assumptions screen's horizon and drawdown settings: the age the
// plan runs to and the order it draws a shortfall in. The age is typed
// into a box with no slider, since the plan's whole span is set on
// purpose rather than watched as it moves, with the year that age falls
// in beneath it. It runs from the year after the one its owner has
// reached, or from the age they retire at, or the one after the age
// they retire by, if that is later, since a save is held to a plan with
// a year to project and a retirement within it, where they retire at an
// age or by one rather than on conditions alone, to the oldest age a
// plan may run to, a typed age outside them held to the nearer. The
// order is one of the engine's drawdowns, savings first for a plan
// naming none, with what holds a pension back beneath it and the rule
// for the chosen order in plain words below the row.
//
// Each is changed where it is shown, with no dialog, and saved alone as
// it commits or changes, showing the new value at once while the store
// is asked; an age committed back to what it already shows is not sent.
// The store's answer draws the screen again from what it kept under a
// toast, or puts the figure back and says why under a toast when
// refused.
export function PlanAssumptions({ plan }: PlanAssumptionsProps): JSX.Element {
  const [shownEnds, showEnds] = useOptimistic(endAge(plan));
  const [shownDrawdown, showDrawdown] = useOptimistic<Drawdown>(
    plan.drawdown ?? "savings-first",
  );
  const { send } = useSender();

  function saveEnds(ends: number): void {
    if (ends === shownEnds) {
      return;
    }
    send(
      async () => {
        showEnds(ends);
        return saveAges({ ends });
      },
      {
        failure: "Plan end age not saved",
        success: (saved) => ({
          description: `Projected to age ${String(saved.ends)}`,
          title: "Plan end age saved",
        }),
      },
    );
  }

  function saveOrder(chosen: Drawdown): void {
    send(
      async () => {
        showDrawdown(chosen);
        return saveDrawdown(chosen);
      },
      {
        failure: "Drawdown order not saved",
        success: (saved) => ({
          description: drawdownLabels[saved],
          title: "Drawdown order saved",
        }),
      },
    );
  }

  return (
    <SectionCard
      caption="The age the plan runs to and the order it draws a shortfall in."
      label={subsectionLabel(assumptions, 6)}
      title="Horizon & drawdown"
    >
      <CardContent className="grid gap-4">
        <div className="grid max-w-2xl items-start gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <AgeField
            hasSlider={false}
            hint={`Runs to ${String(plan.born + shownEnds)}`}
            label="Plan end age"
            max={oldestAge}
            min={Math.max(
              retiresOn(plan) === undefined
                ? plan.retires
                : (retiresBy(plan) ?? -1) + 1,
              ageIn(plan.from, plan) + 1,
            )}
            onValueCommitted={saveEnds}
            value={shownEnds}
          />
          <SelectField
            hint="A pension is drawn last before its owner's pension age, and fills no band while its owner works"
            label="Drawdown order"
            onValueChange={saveOrder}
            options={orders}
            value={shownDrawdown}
          />
        </div>
        <Note>{drawnFromWords[shownDrawdown]}</Note>
      </CardContent>
    </SectionCard>
  );
}
