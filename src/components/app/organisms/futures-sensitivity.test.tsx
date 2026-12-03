import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Account } from "@/data/accounts";
import type { Plan } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";
import type { Sensitivity } from "@/engine/futures";

import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { atAge } from "@/data/milestones";
import { owners } from "@/data/owners.fixture";
import { statePensionLines } from "@/data/state-pension";
import { bySlot } from "@/test/dom";

import { FuturesSensitivity } from "./futures-sensitivity";

const owner = {
  ...owners[0],
  born: 1986,
  id: 1,
  name: "Me",
  qualifyingYears: 35,
  retirement: atAge(60),
};

const partner = {
  ...owners[0],
  born: 1988,
  id: 2,
  name: "Alex",
  retirement: atAge(55),
};

const plan: Plan = {
  born: owner.born,
  from: 2026,
  inflation: 0.025,
  month: 0,
  owners: [owner],
  rate: 0.06,
  retires: 60,
  years: 45,
};

const isa: Account = {
  balance: 200_000,
  growth: { kind: "plan" },
  id: 10,
  kind: "tax-free",
  name: "ISA",
  owner: owner.id,
};

const schedule: Schedule = {
  expenses: [
    {
      ...expenseLines[0],
      amount: 24_000,
      cadence: "year",
      firstYear: 2026,
      lastYear: null,
    },
  ],
  income: [
    {
      ...incomeLines[0],
      amount: 50_000,
      bonus: 0,
      firstYear: 2026,
      lastYear: null,
      owner: owner.id,
      rsu: 0,
    },
    ...statePensionLines(owner, plan),
  ],
};

function card(): HTMLElement {
  return screen.getByRole("region", { name: "What moves the chance" });
}

function paragraphs(): HTMLElement[] {
  return within(card()).getAllByRole("paragraph");
}

describe("FuturesSensitivity", () => {
  it("renders the full row skeleton in waiting state at Sect. II.iv with no spine before baseline lands and accessible stress heading", () => {
    const { rerender } = render(
      <FuturesSensitivity accounts={[isa]} plan={plan} schedule={schedule} />,
    );

    expect(within(card()).getByText("Sect. II.iv")).toHaveClass("label");
    expect(paragraphs()[0]).toHaveTextContent(
      "Each change is tried once the spending shares are counted.",
    );
    expect(within(card()).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(card()).getByText("The plan")).toBeInTheDocument();
    expect(within(card()).getByText("Lower chance")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(within(card()).getByText("Higher chance")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(
      within(card()).queryByText(bySlot("tornado-bar-baseline"), {
        suggest: false,
      }),
    ).not.toBeInTheDocument();
    const stressHeading = within(card()).getByRole("heading", {
      level: 3,
      name: "Stress test",
    });
    expect(stressHeading).toHaveClass("label");
    const stressList = within(card()).getByRole("list", {
      name: "Stress test",
    });
    expect(within(stressList).getByText("State Pension")).toBeInTheDocument();
    expect(
      within(stressList).getByText("Assumption · Removed"),
    ).toBeInTheDocument();
    expect(within(stressList).getByText("Without: …")).toBeInTheDocument();
    expect(within(card()).getByText("Portfolio return")).toBeInTheDocument();
    expect(within(card()).getAllByText("−1pp: …")[0]).toHaveClass(
      "whitespace-nowrap",
    );
    expect(within(card()).getAllByText("+1pp: …")[0]).toHaveClass(
      "whitespace-nowrap",
    );
    expect(within(card()).getAllByText("…")).toHaveLength(7);
    expect(
      within(card()).getAllByText(bySlot("tornado-bar"), { suggest: false }),
    ).toHaveLength(7);

    // Once baseline lands (before sensitivity completes), the legend and
    // baseline spines appear immediately.
    rerender(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.88}
        plan={plan}
        schedule={schedule}
      />,
    );

    expect(within(card()).getByText("The plan · 88%")).toBeInTheDocument();
    expect(
      within(card()).getAllByText(bySlot("tornado-bar-baseline"), {
        suggest: false,
      }),
    ).toHaveLength(7);
  });

  it("shows the computing status and accessible progressbar while trying changes", () => {
    render(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.88}
        done={42}
        isCounting
        plan={plan}
        schedule={schedule}
      />,
    );

    const bar = within(card()).getByRole("progressbar", {
      name: "Trying each change across the futures…",
    });

    expect(bar).toHaveValue(42);
    expect(bar).toHaveClass("absolute");
    expect(
      within(bar).getByText(bySlot("sensitivity-fill"), { suggest: false }),
    ).toHaveStyle({ width: "42%" });
  });

  it("renders ranked tornado bars, inline endpoints and pp deltas, leading verdict, and separate stress test once complete", () => {
    const sensitivity: Sensitivity = {
      baseline: 0.881,
      factors: [
        {
          ends: [
            { chance: 0.729, label: "−1pp", lasted: 729 },
            { chance: 0.964, label: "+1pp", lasted: 964 },
          ],
          group: "ranked",
          id: "return",
          kind: "assumption",
          name: "Portfolio return",
          swing: "−1pp / +1pp a year",
        },
        {
          ends: [
            { chance: 0.885, label: "+1pp", lasted: 885 },
            { chance: 0.882, label: "−1pp", lasted: 882 },
          ],
          group: "ranked",
          id: "inflation",
          kind: "assumption",
          name: "Inflation",
          swing: "+1pp / −1pp a year",
        },
        {
          ends: [{ chance: 0.701, label: "Without", lasted: 701 }],
          group: "stress",
          id: "state-pension",
          kind: "assumption",
          name: "State Pension",
          swing: "Removed",
        },
      ],
      run: 1000,
    };

    render(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.881}
        plan={plan}
        schedule={schedule}
        sensitivity={sensitivity}
      />,
    );

    expect(within(card()).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(card()).getByText("The plan · 88%")).toBeInTheDocument();
    expect(paragraphs()[0]).toHaveTextContent(
      "Portfolio return moves the chance most — by 24 points, from 72% to 96%.",
    );
    // Floored percentage points: 72 - 88 = -16pp, 96 - 88 = +8pp
    expect(within(card()).getByText("−16pp / +8pp")).toBeInTheDocument();
    expect(within(card()).getByText("−1pp: 72%")).toHaveClass(
      "whitespace-nowrap",
    );
    expect(within(card()).getByText("+1pp: 96%")).toHaveClass(
      "whitespace-nowrap",
    );
    // 88 - 88 = 0pp on both sides
    expect(within(card()).getByText("0pp / 0pp")).toBeInTheDocument();
    // Stress test separated beneath with accessible heading and list
    const stressList = within(card()).getByRole("list", {
      name: "Stress test",
    });
    expect(within(stressList).getByText("−18pp")).toBeInTheDocument();
    expect(within(stressList).getByText("Without: 70%")).toBeInTheDocument();
    expect(paragraphs().at(-1)).toHaveTextContent(
      /Inflation moves prices and nominal returns together/,
    );
  });

  it("gates the verdict within the 3-point noise floor and qualifies when a stress test still moves the chance", () => {
    const quietReturn: Sensitivity["factors"][number] = {
      ends: [
        { chance: 0.88, label: "−1pp", lasted: 880 },
        { chance: 0.91, label: "+1pp", lasted: 910 },
      ],
      group: "ranked",
      id: "return",
      kind: "assumption",
      name: "Portfolio return",
      swing: "−1pp / +1pp a year",
    };
    const quiet: Sensitivity = {
      baseline: 0.9,
      factors: [
        quietReturn,
        {
          ends: [{ chance: 0.88, label: "Without", lasted: 880 }],
          group: "stress",
          id: "state-pension",
          kind: "assumption",
          name: "State Pension",
          swing: "Removed",
        },
      ],
      run: 1000,
    };

    const { rerender } = render(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.9}
        plan={plan}
        schedule={{ expenses: [], income: [] }}
        sensitivity={quiet}
      />,
    );

    expect(paragraphs()[0]).toHaveTextContent(
      "None of these changes move the chance far from 90%.",
    );

    // When all ranked nudges sit within the noise floor but State Pension
    // moves the chance past it, qualify the verdict explicitly.
    rerender(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.9}
        plan={plan}
        schedule={{ expenses: [], income: [] }}
        sensitivity={{
          baseline: 0.9,
          factors: [
            quietReturn,
            {
              ends: [{ chance: 0.7, label: "Without", lasted: 700 }],
              group: "stress",
              id: "state-pension",
              kind: "assumption",
              name: "State Pension",
              swing: "Removed",
            },
          ],
          run: 1000,
        }}
      />,
    );

    expect(paragraphs()[0]).toHaveTextContent(
      "Apart from State Pension, none of these changes move the chance far from 90%.",
    );

    rerender(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.9}
        plan={plan}
        schedule={{ expenses: [], income: [] }}
        sensitivity={{ baseline: 0.9, factors: [], run: 1000 }}
      />,
    );

    expect(paragraphs()[0]).toHaveTextContent(
      "None of these changes move the chance far from 90%.",
    );
  });

  it("names the plan owner on Retirement age when another owner retires at their own age", () => {
    const multiPlan: Plan = { ...plan, owners: [owner, partner] };
    const sensitivity: Sensitivity = {
      baseline: 0.8,
      factors: [
        {
          ends: [
            { chance: 0.72, label: "−2 yrs", lasted: 720 },
            { chance: 0.9, label: "+2 yrs", lasted: 900 },
          ],
          group: "ranked",
          id: "retirement",
          kind: "choice",
          name: "Retirement age",
          swing: "−2 / +2 yrs",
        },
      ],
      run: 1000,
    };

    render(
      <FuturesSensitivity
        accounts={[isa]}
        baseline={0.8}
        plan={multiPlan}
        schedule={{ expenses: [], income: [] }}
        sensitivity={sensitivity}
      />,
    );

    expect(
      within(card()).getByText("Choice · −2 / +2 yrs · Me"),
    ).toBeInTheDocument();
    expect(paragraphs()[0]).toHaveTextContent(
      "Retirement age (Me) moves the chance most — by 18 points, from 72% to 90%.",
    );
  });
});
