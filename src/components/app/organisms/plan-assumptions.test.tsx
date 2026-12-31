import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Drawdown, Plan, PlanAges } from "@/data/plan";
import type { Answer } from "@/lib/answer";

import { saveAges, saveDrawdown } from "@/actions/plan";
import { Toaster } from "@/components/kit/toast";
import { plan, retiring } from "@/data/income.fixture";
import { atAge } from "@/data/milestones";
import { working } from "@/data/owners.fixture";
import { refused, saved } from "@/lib/answer";
import { commit, field, select } from "@/test/dom";

import { PlanAssumptions } from "./plan-assumptions";

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

// The assumptions on the plan given or the fixture's retiring one,
// which runs from 2026, when its owner born in 1992 is 34, to 2083,
// when they are 91, and retires them at 61 within it. A save reports
// through the toast manager, which needs its Toaster mounted.
function renderAssumptions(held: Plan = retiring): ReturnType<typeof render> {
  return render(<PlanAssumptions plan={held} />, { wrapper: Toaster });
}

// Types an age into the card's box and leaves it, which commits it.
function typeAge(age: string): void {
  commit(field("Plan end age"), age);
}

describe("PlanAssumptions", () => {
  it("shows the plan end age with no slider, the drawdown order and its rule inside a section card", () => {
    renderAssumptions();

    const card = screen.getByRole("region", { name: "Horizon & drawdown" });
    const age = field("Plan end age", card);
    const drawn = within(card).getByRole("combobox", {
      name: "Drawdown order",
    });

    expect(within(card).getByText("Sect. VI.vi")).toHaveClass("label");
    expect(age).toHaveValue("91");
    expect(age).toHaveAccessibleDescription("Runs to 2083");
    expect(
      within(card).queryByRole("slider", { hidden: true }),
    ).not.toBeInTheDocument();
    expect(drawn).toHaveValue("savings-first");
    expect(drawn).toHaveAccessibleDescription(
      "A pension is drawn last before its owner's pension age, and fills no band while its owner works",
    );
    expect(
      within(drawn)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toStrictEqual([
      "Savings first",
      "Pension before the ISA",
      "Pension first",
      "Pension to the basic rate band",
      "Pension to the personal allowance",
    ]);
    expect(card).toHaveTextContent("Drawn from the savings, cash first.");
  });

  it("holds a typed age between the age its owner retires at and 120", async () => {
    vi.mocked(saveAges).mockResolvedValueOnce(saved({ ends: 61, retires: 61 }));
    vi.mocked(saveAges).mockResolvedValueOnce(
      saved({ ends: 120, retires: 61 }),
    );
    renderAssumptions();

    typeAge("52");
    await flush();

    typeAge("130");
    await flush();

    expect(vi.mocked(saveAges).mock.calls).toStrictEqual([
      [{ ends: 61 }],
      [{ ends: 120 }],
    ]);
  });

  // Retiring at 30, which 34 is past, the plan may end no sooner than
  // 35, the first age it has a year to project.
  it("holds the age past the one already reached when retirement is past too", async () => {
    vi.mocked(saveAges).mockResolvedValue(saved({ ends: 35, retires: 30 }));
    renderAssumptions({ ...plan, retires: 30 });

    typeAge("20");
    await flush();

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ ends: 35 });
  });

  // Retiring on twenty-five years of expenses, laid out past the plan's
  // end, the owner holds the end age to nothing but a year to project.
  it("holds the age past the one already reached alone when retirement is on conditions", async () => {
    vi.mocked(saveAges).mockResolvedValue(saved({ ends: 35, retires: 92 }));
    renderAssumptions({
      ...plan,
      owners: [
        {
          ...working,
          retirement: [{ measure: "liquid", of: "expenses", times: 25 }],
        },
      ],
      retires: 92,
    });

    typeAge("20");
    await flush();

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ ends: 35 });
  });

  // Retiring on twenty-five years of expenses, or by 60, laid out past
  // the plan's end, the plan may end no sooner than 61, the year after
  // the age they retire by.
  it("holds a typed age past the age retirement on conditions comes by", async () => {
    vi.mocked(saveAges).mockResolvedValue(saved({ ends: 61, retires: 92 }));
    renderAssumptions({
      ...plan,
      owners: [
        {
          ...working,
          retirement: [
            { measure: "liquid", of: "expenses", times: 25 },
            ...atAge(60),
          ],
        },
      ],
      retires: 92,
    });

    typeAge("55");
    await flush();

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ ends: 61 });
  });

  // Editing and returning to the same age, rounding back to it, clamping
  // back to a bound the plan already ends at, or clearing the box sends
  // nothing.
  it("sends nothing when the committed age matches what is already shown or is cleared", () => {
    const { unmount } = renderAssumptions();
    const age = field("Plan end age");

    fireEvent.change(age, { target: { value: "9" } });
    commit(age, "91");
    commit(age, "91.4");
    commit(age, "");
    unmount();

    renderAssumptions({ ...retiring, years: 27 });
    typeAge("52");

    expect(saveAges).not.toHaveBeenCalled();
  });

  // The stored plan comes back with the page rather than with the
  // answer, so the field shows the typed age and its year while the
  // store is asked, then falls back to the prop once the store answers.
  it("saves the plan end age as focus leaves it, updating the year at once and reporting it", async () => {
    const answer = Promise.withResolvers<Answer<PlanAges>>();
    vi.mocked(saveAges).mockReturnValue(answer.promise);
    renderAssumptions();
    const age = field("Plan end age");

    typeAge("97");
    await flush();

    expect(age).toHaveValue("97");
    expect(age).toHaveAccessibleDescription("Runs to 2089");
    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ ends: 97 });
    expect(saveDrawdown).not.toHaveBeenCalled();

    answer.resolve(saved({ ends: 97, retires: 61 }));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Plan end age saved" }),
    ).toHaveAccessibleDescription("Projected to age 97");
    expect(age).toHaveValue("91");
    expect(age).toHaveAccessibleDescription("Runs to 2083");
  });

  it("puts the plan end age back and says why when the store refuses it", async () => {
    vi.mocked(saveAges).mockResolvedValue(
      refused("A plan's owner retires no later than it ends"),
    );
    renderAssumptions();
    const age = field("Plan end age");

    typeAge("97");
    await flush();

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ ends: 97 });
    expect(
      screen.getByRole("dialog", { name: "Plan end age not saved" }),
    ).toHaveAccessibleDescription(
      "A plan's owner retires no later than it ends",
    );
    expect(age).toHaveValue("91");
    expect(age).toHaveAccessibleDescription("Runs to 2083");
  });

  it("shows the plan's chosen drawdown and rule when one is set", () => {
    renderAssumptions({ ...retiring, drawdown: "pension-before-isa" });

    expect(select("Drawdown order")).toHaveValue("pension-before-isa");
    expect(
      screen.getByRole("region", { name: "Horizon & drawdown" }),
    ).toHaveTextContent(
      "Drawn from the savings, cash first, and a pension its owner can draw before the ISA.",
    );
  });

  it("saves a drawdown change at once, updates its rule and reports it without saving the age", async () => {
    const answer = Promise.withResolvers<Answer<Drawdown>>();
    vi.mocked(saveDrawdown).mockReturnValue(answer.promise);
    renderAssumptions();
    const card = screen.getByRole("region", { name: "Horizon & drawdown" });
    const drawn = select("Drawdown order");

    fireEvent.change(drawn, { target: { value: "pension-first" } });
    await flush();

    expect(drawn).toHaveValue("pension-first");
    expect(card).toHaveTextContent(
      "Drawn from the savings, a pension its owner can draw first, then cash.",
    );
    expect(saveDrawdown).toHaveBeenCalledExactlyOnceWith("pension-first");
    expect(saveAges).not.toHaveBeenCalled();

    answer.resolve(saved("pension-first"));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Drawdown order saved" }),
    ).toHaveAccessibleDescription("Pension first");
    expect(drawn).toHaveValue("savings-first");
    expect(card).toHaveTextContent("Drawn from the savings, cash first.");
  });

  it("puts the drawdown back and says why when the store refuses it", async () => {
    vi.mocked(saveDrawdown).mockResolvedValue(refused("No household is kept"));
    renderAssumptions();
    const drawn = select("Drawdown order");

    fireEvent.change(drawn, { target: { value: "pension-first" } });
    await flush();

    expect(saveDrawdown).toHaveBeenCalledExactlyOnceWith("pension-first");
    expect(
      screen.getByRole("dialog", { name: "Drawdown order not saved" }),
    ).toHaveAccessibleDescription("No household is kept");
    expect(drawn).toHaveValue("savings-first");
  });
});
