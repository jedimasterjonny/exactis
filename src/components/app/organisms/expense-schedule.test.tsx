import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ExpenseLine } from "@/data/expenses";
import type { Answer } from "@/lib/answer";

import { removeExpenseLine, saveExpenseLine } from "@/actions/schedule";
import { Toaster } from "@/components/kit/toast";
import { accounts } from "@/data/accounts.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { house, houseLoan } from "@/data/houses.fixture";
import { plan, retiring } from "@/data/income.fixture";
import { milestones } from "@/data/milestones.fixture";
import { saved as accepted } from "@/lib/answer";
import { commit, openEntry, openRow, pressRow } from "@/test/dom";

import { ExpenseSchedule } from "./expense-schedule";

vi.mock("@/actions/schedule", () => ({
  removeExpenseLine: vi.fn(),
  saveExpenseLine: vi.fn(),
}));

const [, , mortgagePayment, retirement] = expenseLines;

// Save reports through the toast manager, which needs its Toaster mounted.
function renderSchedule(lines: readonly ExpenseLine[] = expenseLines): void {
  render(
    <ExpenseSchedule
      accounts={accounts}
      lines={lines}
      milestones={milestones}
      plan={plan}
    />,
    { wrapper: Toaster },
  );
}

// The store's answer to a save: the line as it now has it. The schedule
// shows it only once the page re-reads, which is the router's work and
// not the schedule's, so the rows here stay as rendered.
function saved(line: ExpenseLine): void {
  vi.mocked(saveExpenseLine).mockResolvedValue(accepted(line));
}

describe("ExpenseSchedule", () => {
  it("opens with the card, its caption and its rows", () => {
    renderSchedule();

    expect(screen.getByText("Sect. IV.iii")).toHaveClass("label");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "What goes out",
    );
    expect(
      screen.getByRole("region", { name: "What goes out" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(expenseLines.length);
    // A line paying no loan carries no badge: its name says what it is.
    expect(
      screen.queryByText(/^(Core|Time-bound|Debt|Other)$/),
    ).not.toBeInTheDocument();
    // A row is drawn in its columns and again in its folded lines, only
    // one of which is on screen at any width, and opens from its name in
    // either.
    for (const name of screen.getAllByRole("button", { name: "Childcare" })) {
      expect(name).toHaveClass("font-medium");
    }
    expect(screen.getByText("£3,350")).toHaveTextContent("£3,350 / mo");
    expect(screen.getByText("£58,000")).toHaveTextContent("£58,000 / yr");
    expect(screen.getByText("2052 on")).toBeInTheDocument();
    // The card's rule is its caption, with no note beside the card.
    expect(
      screen.getByText(
        "A change is a new line. A loan's payments are set with its asset.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("paragraph")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("draws the empty state for none", () => {
    render(
      <ExpenseSchedule
        accounts={accounts}
        lines={[]}
        milestones={milestones}
        plan={plan}
      />,
    );

    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.getByText("No expenses yet")).toBeInTheDocument();
  });

  it("adds a named line ending in a year and reports it", async () => {
    renderSchedule();

    const dialog = openEntry("Add expense line");

    expect(within(dialog).getByText("New expense line")).toHaveClass(
      "text-brand",
    );
    expect(
      within(dialog).getByRole("heading", { name: "Untitled line" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(
      within(dialog).queryByRole("combobox", { name: "Category" }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Amount" })).toHaveValue(
      "£0",
    );
    expect(
      within(dialog).queryByRole("textbox", { name: "Bonus" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("combobox", { name: "Cadence" }),
    ).toHaveValue("month");
    expect(within(dialog).getByRole("combobox", { name: "Ends" })).toHaveValue(
      "fixed",
    );
    // A new expense runs ten years from the plan's first, as the
    // reference's opens.
    expect(
      within(dialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2036");

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: " Nursery " },
    });
    commit(within(dialog).getByRole("textbox", { name: "Amount" }), "1,240");
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Growth" }), {
      target: { value: "inflation-plus-2" },
    });
    commit(within(dialog).getByRole("textbox", { name: "First year" }), "2031");
    commit(within(dialog).getByRole("textbox", { name: "Last year" }), "2039");

    expect(
      within(dialog).getByRole("heading", { name: "Nursery" }),
    ).toBeInTheDocument();

    // The store's answer is held back, so the save can be seen in flight.
    const { promise, resolve: answer } =
      Promise.withResolvers<Answer<ExpenseLine>>();
    vi.mocked(saveExpenseLine).mockReturnValue(promise);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(saveExpenseLine).toHaveBeenCalledExactlyOnceWith(
      null,
      {
        amount: 1240,
        cadence: "month",
        endsAfter: 0,
        endsAt: null,
        firstYear: 2031,
        growth: "inflation-plus-2",
        lastMonth: null,
        lastYear: 2039,
        name: "Nursery",
        startsAt: null,
      },
      null,
    );
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toHaveAttribute("aria-busy", "true");

    answer(
      accepted({
        amount: 1240,
        cadence: "month",
        endsAfter: 0,
        endsAt: null,
        firstYear: 2031,
        growth: "inflation-plus-2",
        id: 20,
        lastMonth: null,
        lastYear: 2039,
        name: "Nursery",
        startsAt: null,
      }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Nursery" }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("dialog", { name: "Expense line added" }),
    ).toHaveAccessibleDescription("Nursery · 2031–2039");
  });

  // A saved line's dialog is where it is deleted from: the Delete closes
  // the dialog and asks first, holds the confirm while the store answers,
  // and closes on the answer; the row goes when the page re-reads. A new
  // line has nothing yet to delete.
  it("asks from a saved line's dialog before deleting it, the dialog closing first", async () => {
    renderSchedule();
    const { promise, resolve: answer } =
      Promise.withResolvers<Answer<undefined>>();
    vi.mocked(removeExpenseLine).mockReturnValue(promise);

    expect(
      within(openEntry("Add expense line")).queryByRole("button", {
        name: "Delete",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(openRow("Childcare")).getByRole("button", { name: "Delete" }),
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const question = screen.getByRole("alertdialog", {
      name: "Delete Childcare?",
    });
    fireEvent.click(within(question).getByRole("button", { name: "Delete" }));

    expect(removeExpenseLine).toHaveBeenCalledExactlyOnceWith(12);
    expect(
      within(question).getByRole("button", { name: "Delete" }),
    ).toHaveAttribute("aria-busy", "true");

    answer(accepted(undefined));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
  });

  it("drops a cancelled draft", () => {
    renderSchedule();

    let dialog = openEntry("Add expense line");

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Holidays" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    dialog = openEntry("Add expense line");

    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue(
      "",
    );
  });

  it("opens an open-ended line as it is and writes the edit back", async () => {
    renderSchedule();
    saved({ ...retirement, amount: 65000 });

    const dialog = openRow("Retirement living");

    expect(within(dialog).getByText("Edit expense line")).toHaveClass(
      "text-brand",
    );
    expect(within(dialog).getByRole("textbox", { name: "Amount" })).toHaveValue(
      "£58,000",
    );
    expect(
      within(dialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2052");
    expect(within(dialog).getByRole("combobox", { name: "Ends" })).toHaveValue(
      "open",
    );

    commit(within(dialog).getByRole("textbox", { name: "Amount" }), "65,000");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Retirement living" }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("dialog", { name: "Expense line updated" }),
    ).toHaveAccessibleDescription("Retirement living · 2052 on");
    expect(saveExpenseLine).toHaveBeenCalledExactlyOnceWith(
      14,
      {
        amount: 65000,
        cadence: "year",
        endsAfter: 0,
        endsAt: null,
        firstYear: 2052,
        growth: "inflation",
        lastMonth: null,
        lastYear: null,
        name: "Retirement living",
        startsAt: null,
      },
      retirement,
    );
  });

  // A line that is a loan's payments is written by the dialog of the
  // asset the loan is on, so it says it is a loan's and is locked here,
  // with the reason where its chevron would be.
  it("locks a line that is a loan's payments", () => {
    render(
      <ExpenseSchedule
        accounts={accounts}
        lines={[retirement, { ...mortgagePayment, pays: 5 }]}
        milestones={milestones}
        plan={plan}
      />,
      { wrapper: Toaster },
    );

    expect(
      screen.getAllByRole("button", { name: "Retirement living" }),
    ).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: "Mortgage payment" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "Mortgage payment" }).at(-1),
    ).toHaveAttribute("href", "/accounts");
    // The badge and the lock are drawn in the row's columns and on its
    // folded lines, the badge only for the loan's line.
    expect(screen.getByText("Loan")).toHaveAttribute(
      "data-variant",
      "secondary",
    );
    expect(screen.getByText("Loan · Fixed in pounds")).toBeInTheDocument();
    // The retirement living's folded lines name its growth alone, as its
    // column does, with no badge before it.
    expect(screen.getAllByText("Rises with inflation")).toHaveLength(2);
    expect(
      screen.getAllByRole("img", {
        name: "Set with its asset on Accounts & assets",
      }),
    ).toHaveLength(2);
  });

  // The lines paying a mortgage's two sub-accounts are drawn as the one
  // line of the mortgage, paying both, to the end of the one that runs
  // longer, where the first's line stood; a mortgage in one sub-account
  // is drawn as its own line.
  it("draws the lines paying a mortgage held in sub-accounts as the mortgage's one line", () => {
    const parted = [
      house,
      { ...houseLoan, name: "Home mortgage 1" },
      { ...houseLoan, id: 6, name: "Home mortgage 2" },
    ];
    render(
      <ExpenseSchedule
        accounts={parted}
        lines={[
          {
            ...mortgagePayment,
            amount: 2180,
            firstYear: 2026,
            lastMonth: 5,
            lastYear: 2046,
            name: "Home mortgage 1",
            pays: 5,
          },
          retirement,
          {
            ...mortgagePayment,
            amount: 400,
            firstYear: 2026,
            id: 6,
            lastMonth: 2,
            lastYear: 2052,
            name: "Home mortgage 2",
            pays: 6,
          },
        ]}
        milestones={milestones}
        plan={plan}
      />,
      { wrapper: Toaster },
    );

    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toStrictEqual([
      "Home mortgage£2,580 / moLoan · Fixed in pounds2026–Mar 2052 · Age 34–60Home mortgageLoan£2,580 / moFixed in pounds2026–Mar 2052Age 34–60",
      "Retirement living£58,000 / yrRises with inflation2052 on · Age 60–91Retirement living£58,000 / yrRises with inflation2052 onAge 60–91",
    ]);
    expect(screen.queryByText(/^Home mortgage \d/)).not.toBeInTheDocument();
  });

  // With its owner retiring at 61, the plan's retirement falls in 2053,
  // so a line ending at it runs to 2052, as the dialog says beneath the
  // choice, and one ending three years after it runs to 2055, as the
  // save sends.
  it("ties a new line's end to years after a milestone and saves the tie with the year it gives", async () => {
    render(
      <ExpenseSchedule
        accounts={accounts}
        lines={expenseLines}
        milestones={milestones}
        plan={retiring}
      />,
      { wrapper: Toaster },
    );
    saved({
      amount: 0,
      cadence: "month",
      endsAfter: 3,
      endsAt: "retirement",
      firstYear: 2026,
      growth: "inflation",
      id: 20,
      lastMonth: null,
      lastYear: 2055,
      name: "Household",
      startsAt: null,
    });

    const dialog = openEntry("Add expense line");

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Household" },
    });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Ends" }), {
      target: { value: "retirement" },
    });

    expect(
      within(dialog).getByRole("textbox", { name: "Years after" }),
    ).toHaveAccessibleDescription("Runs to 2052.");

    commit(within(dialog).getByRole("textbox", { name: "Years after" }), "3");

    expect(
      within(dialog).getByRole("textbox", { name: "Years after" }),
    ).toHaveAccessibleDescription("Runs to 2055.");

    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(saveExpenseLine).toHaveBeenCalledExactlyOnceWith(
      null,
      {
        amount: 0,
        cadence: "month",
        endsAfter: 3,
        endsAt: "retirement",
        firstYear: 2026,
        growth: "inflation",
        lastMonth: null,
        lastYear: 2055,
        name: "Household",
        startsAt: null,
      },
      null,
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Household" }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("dialog", { name: "Expense line added" }),
    ).toHaveAccessibleDescription("Household · 2026–2055");
  });

  it("trims and clears Group on save, suggests only non-loan groups, and opens valid defaults from '+ Add line'", async () => {
    const phaseOne: ExpenseLine = {
      ...retirement,
      amount: 6000,
      cadence: "year",
      firstYear: 2026,
      group: "Alex schooling",
      growth: "inflation-plus-2",
      id: 31,
      lastYear: 2029,
      name: "Alex school",
    };
    const phaseTwo: ExpenseLine = {
      ...phaseOne,
      amount: 14000,
      firstYear: 2030,
      id: 32,
      lastYear: 2033,
      name: "Alex sixth form",
    };
    const loanWithGroup: ExpenseLine = {
      ...mortgagePayment,
      group: "Hidden loan group",
      pays: 5,
    };
    const openGroupA: ExpenseLine = {
      ...retirement,
      firstYear: 2026,
      group: "Open group",
      id: 33,
      lastYear: null,
      name: "Open A",
    };
    const openGroupB: ExpenseLine = {
      ...retirement,
      firstYear: 2040,
      group: "Open group",
      id: 34,
      lastYear: 2035,
      name: "Open B",
    };

    renderSchedule([phaseOne, phaseTwo, loanWithGroup, openGroupA, openGroupB]);

    // Expand Alex schooling and click "+ Add line".
    pressRow("Alex schooling");
    fireEvent.click(
      screen.getByRole("button", { name: "Add line to Alex schooling" }),
    );

    const dialog = screen.getByRole("dialog", { name: "Untitled line" });
    const groupInput = within(dialog).getByRole("combobox", { name: "Group" });
    expect(groupInput).toHaveValue("Alex schooling");
    // Next year after 2033 is 2034, ending 2044 (10 years, clamped to plan end).
    expect(
      within(dialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2034");
    expect(
      within(dialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2044");
    expect(
      within(dialog).getByRole("combobox", { name: "Cadence" }),
    ).toHaveValue("year");
    expect(
      within(dialog).getByRole("combobox", { name: "Growth" }),
    ).toHaveValue("inflation-plus-2");

    // Datalist suggestions exclude loan lines.
    const listId = groupInput.getAttribute("list") ?? "";
    // eslint-disable-next-line testing-library/no-node-access -- datalist options have no role query in jsdom
    const datalist = document.getElementById(listId);
    // eslint-disable-next-line testing-library/no-node-access -- reading option values from datalist
    const options = datalist?.querySelectorAll("option") ?? [];
    expect(Array.from(options, (option) => option.value)).toStrictEqual([
      "Alex schooling",
      "Open group",
    ]);

    // Saving trims the group.
    saved({
      ...phaseTwo,
      firstYear: 2034,
      group: "Alex schooling",
      id: 35,
      lastYear: 2044,
      name: "Alex university",
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Alex university" },
    });
    fireEvent.change(groupInput, { target: { value: " Alex schooling " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(saveExpenseLine).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        firstYear: 2034,
        group: "Alex schooling",
        lastYear: 2044,
        name: "Alex university",
      }),
      null,
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Alex university" }),
      ).not.toBeInTheDocument();
    });

    // Clearing the group omits the group property on save.
    const edited = openRow("Alex school");
    saved({
      ...retirement,
      amount: 6000,
      cadence: "year",
      firstYear: 2026,
      growth: "inflation-plus-2",
      id: 31,
      lastYear: 2029,
      name: "Alex school",
    });
    fireEvent.change(within(edited).getByRole("combobox", { name: "Group" }), {
      target: { value: "   " },
    });
    fireEvent.click(within(edited).getByRole("button", { name: "Save" }));

    const clearedDraft = vi.mocked(saveExpenseLine).mock.calls[1]?.[1];
    expect(clearedDraft).toBeDefined();
    expect("group" in (clearedDraft ?? {})).toBe(false);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Alex school" }),
      ).not.toBeInTheDocument();
    });

    // Open-ended group falls back to blank(plan)'s years (2026–2036).
    pressRow("Open group");
    fireEvent.click(
      screen.getByRole("button", { name: "Add line to Open group" }),
    );
    const openDialog = screen.getByRole("dialog", { name: "Untitled line" });
    expect(
      within(openDialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2026");
    expect(
      within(openDialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2036");
  });

  it("falls back to blank years when all lines in an expense group run 0 years", () => {
    const zeroA: ExpenseLine = {
      ...retirement,
      firstYear: 2040,
      group: "Zero group",
      id: 41,
      lastYear: 2035,
      name: "Zero A",
    };
    const zeroB: ExpenseLine = {
      ...retirement,
      firstYear: 2045,
      group: "Zero group",
      id: 42,
      lastYear: 2040,
      name: "Zero B",
    };
    renderSchedule([zeroA, zeroB]);

    pressRow("Zero group");
    fireEvent.click(
      screen.getByRole("button", { name: "Add line to Zero group" }),
    );

    const dialog = screen.getByRole("dialog", { name: "Untitled line" });
    expect(
      within(dialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2026");
    expect(
      within(dialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2036");
  });

  // The fixture plan ends in 2083: a group ending in 2078 opens at
  // 2079 and clamps lastYear to 2083 (not 2089), and a group already
  // running through 2083 falls back to blank(plan)'s years (2026–2036).
  it("clamps '+ Add line' lastYear to the plan's end and falls back when latest ends at plan end", () => {
    const nearEndA: ExpenseLine = {
      ...retirement,
      firstYear: 2070,
      group: "Late care",
      id: 43,
      lastYear: 2074,
      name: "Care 1",
    };
    const nearEndB: ExpenseLine = {
      ...retirement,
      firstYear: 2075,
      group: "Late care",
      id: 44,
      lastYear: 2078,
      name: "Care 2",
    };
    const atEndA: ExpenseLine = {
      ...retirement,
      firstYear: 2075,
      group: "Final years",
      id: 45,
      lastYear: 2080,
      name: "Final 1",
    };
    const atEndB: ExpenseLine = {
      ...retirement,
      firstYear: 2081,
      group: "Final years",
      id: 46,
      lastYear: 2083,
      name: "Final 2",
    };
    renderSchedule([nearEndA, nearEndB, atEndA, atEndB]);

    pressRow("Late care");
    fireEvent.click(
      screen.getByRole("button", { name: "Add line to Late care" }),
    );
    const clampedDialog = screen.getByRole("dialog", { name: "Untitled line" });
    expect(
      within(clampedDialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2079");
    expect(
      within(clampedDialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2083");
    fireEvent.click(
      within(clampedDialog).getByRole("button", { name: "Cancel" }),
    );

    pressRow("Final years");
    fireEvent.click(
      screen.getByRole("button", { name: "Add line to Final years" }),
    );
    const fallbackDialog = screen.getByRole("dialog", {
      name: "Untitled line",
    });
    expect(
      within(fallbackDialog).getByRole("textbox", { name: "First year" }),
    ).toHaveValue("2026");
    expect(
      within(fallbackDialog).getByRole("textbox", { name: "Last year" }),
    ).toHaveValue("2036");
  });
});
