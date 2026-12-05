import type { Metadata } from "next";
import type { JSX } from "react";

import type { Household } from "@/data/household";

import { PlanAssumptions } from "@/components/app/organisms/plan-assumptions";
import { ScenarioMenu } from "@/components/app/organisms/scenario-menu";
import { Screen } from "@/components/app/templates/screen";
import { Badge } from "@/components/kit/badge";
import { lowerHouseOf, vintageMonth } from "@/data/cma";
import { endAge } from "@/data/plan";
import { dashboard, sectionLabel } from "@/lib/nav";
import {
  getBaseline,
  getHousehold,
  getScenario,
  getScenarios,
} from "@/store/household";

import { ProjectionBoard } from "./projection-board";

export const metadata: Metadata = { title: dashboard.label };

// The dashboard, over the accounts, the lines, the milestones, the plan
// and the spread its rates carry, read from the store behind the
// session: titled with the age the plan runs to, which the assumptions
// in the header set, then the sentence saying whether the plan lasts at
// its own rates, then the tiles, then the projection. The board holds
// the sentence, since it follows the age dragged there, and every
// tile: the milestone tile, since the milestone it reads is chosen
// on it and the retirement age set there; the chance of success,
// since the futures it is read over are the board's to draw, once, for
// the tiles and the chart alike, as the screen of that name draws them,
// with the milestones reached when conditions hold beside it, each at
// the median year the futures reach it; and the net worth entering the
// plan's last year, since it reads the projection the board runs as
// the age is dragged. The badge names the set of rates the plan runs
// on as the store holds it, the CMA's vintage with it when that set is
// live, since the manual method's worst failure was a plan running on
// a set nobody knew was live. The kit's verdict and its legacy tile are
// gone rather than standing in: nothing here grades the plan but the
// chance of success, and nothing models an estate. It reads the store
// from its header down, since the header is titled with the age the
// plan runs to, so the whole of it renders behind the loading screen
// beside it rather than the chart alone. The scenarios' menu sits in the
// header beside the assumptions, given the scenario open and every one
// kept, open and decided apart, read with the household. While a
// scenario is open the household
// itself is read too, and the board sets the scenario against it: its
// accounts, milestones, plan, lines and spread, which is all the board
// projects, rather than the whole household carried to the browser.
export default async function Dashboard(): Promise<JSX.Element> {
  const [household, scenario, scenarios] = await Promise.all([
    getHousehold(),
    getScenario(),
    getScenarios(),
  ]);
  const { accounts, milestones, plan, schedule, spread } = household;
  const baseline = scenario === null ? undefined : await getBaseline();
  const age = String(endAge(plan));
  const rates = ratesBadgeOf(household);
  return (
    <Screen
      actions={
        <>
          <ScenarioMenu scenario={scenario} scenarios={scenarios} />
          <PlanAssumptions plan={plan} />
        </>
      }
      label={sectionLabel(dashboard)}
      meta={
        <>
          <Badge
            className="h-auto max-w-full whitespace-normal"
            variant="secondary"
          >
            {rates}
          </Badge>
          {"Figures in today's money"}
        </>
      }
      title={`${dashboard.title} ${age}`}
    >
      <ProjectionBoard
        accounts={accounts}
        against={
          baseline && {
            accounts: baseline.accounts,
            milestones: baseline.milestones,
            plan: baseline.plan,
            schedule: baseline.schedule,
            spread: baseline.spread,
          }
        }
        milestones={milestones}
        plan={plan}
        scenario={scenario}
        schedule={schedule}
        spread={spread}
      />
    </Screen>
  );
}

// Names the active rate set and, when CMA-derived rates are live, the
// active CMA mode and house vintage(s), locking Lower of the two at the
// household's opening split just as householdOf does. The store refuses
// a live CMA household missing its required vintage(s), so the date
// needed for the active mode is always present.
function ratesBadgeOf(household: Household): string {
  const { bny, cma, cmaMode, glide, rateSet, split } = household;
  if (rateSet !== "cma") {
    return "Custom rates";
  }
  const brDate = cma === null ? "" : vintageMonth(cma.latest);
  const bnyDate = bny === null ? "" : vintageMonth(bny.latest, "bny");
  switch (cmaMode) {
    case "average":
      return `CMA-derived rates · Average (${brDate}, ${bnyDate})`;
    case "blackrock":
      return `CMA-derived rates · BlackRock ${brDate}`;
    case "bny":
      return `CMA-derived rates · BNY ${bnyDate}`;
    case "lower": {
      const winner = lowerHouseOf(household, glide.length > 0 ? split : null);
      const chosen =
        winner === "bny" ? `BNY ${bnyDate}` : `BlackRock ${brDate}`;
      return `CMA-derived rates · Lower (${chosen})`;
    }
  }
}
