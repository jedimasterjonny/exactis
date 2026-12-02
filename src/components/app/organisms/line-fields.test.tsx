import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LineValues } from "@/data/schedule";

import { plan } from "@/data/income.fixture";
import { markersOf } from "@/data/milestones";
import { milestones } from "@/data/milestones.fixture";
import { lineGrowths } from "@/data/schedule";
import { optionsOf } from "@/lib/options";
import { bySlot, commit } from "@/test/dom";

import { LineFields } from "./line-fields";

type Kind = "employment" | "pension";

type Line = LineValues & { readonly kind: Kind };

const kinds = optionsOf<Kind>(
  { employment: "Employment", pension: "Pension" },
  ["employment", "pension"],
);

const salary: Line = {
  amount: 1000,
  cadence: "year",
  endsAfter: 0,
  endsAt: null,
  firstYear: 2030,
  growth: "inflation",
  kind: "employment",
  lastMonth: null,
  lastYear: null,
  name: "Salary",
  startsAt: null,
};

// The milestones the fields offer: the children leaving home in 2040,
// retirement in 2084, since the fixture's plan has its owner retire at
// 92, and the downsize in 2059, in the order they come.
const markers = markersOf(milestones, plan);

// A line from the children leaving home to the year before the downsize.
const tied: Line = {
  ...salary,
  endsAt: 8,
  firstYear: 2040,
  lastYear: 2058,
  startsAt: 7,
};

// The fields as a dialog would mount them, opened on a line and shown
// the draft that mirrors them, and what the schedule says of where it
// is paid to, with spies where the schedule listens.
function renderFields(
  initial: Line,
  draft: Line = initial,
  paid?: { readonly line: LineValues; readonly says: string },
): {
  readonly onAmend: ReturnType<
    typeof vi.fn<(patch: Partial<LineValues>) => void>
  >;
  readonly onKindChange: ReturnType<typeof vi.fn<(kind: Kind) => void>>;
} {
  const onAmend = vi.fn<(patch: Partial<LineValues>) => void>();
  const onKindChange = vi.fn<(kind: Kind) => void>();
  render(
    <LineFields
      amountLabel="Base salary"
      category={{ initial: initial.kind, kinds, onChange: onKindChange }}
      draft={draft}
      initial={initial}
      milestones={markers}
      namePlaceholder="Salary…"
      onAmend={onAmend}
      paid={paid}
      plan={plan}
      side="income"
    >
      <span data-slot="parts">The parts</span>
    </LineFields>,
  );
  return { onAmend, onKindChange };
}

describe("LineFields", () => {
  it("mounts every field on the line it opened with and reports each change", () => {
    const { onAmend, onKindChange } = renderFields(salary);

    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Salary");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute(
      "placeholder",
      "Salary…",
    );
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveValue(
      "employment",
    );
    expect(screen.getByRole("textbox", { name: "Base salary" })).toHaveValue(
      "£1,000",
    );
    expect(screen.getByRole("combobox", { name: "Cadence" })).toHaveValue(
      "year",
    );
    expect(
      screen.getAllByRole("option", { name: /^(Rises|Fixed) / }),
    ).toHaveLength(lineGrowths.length);
    expect(screen.getByRole("textbox", { name: "First year" })).toHaveValue(
      "2030",
    );
    expect(
      screen.getByRole("textbox", { name: "First year" }),
    ).toHaveAccessibleDescription("Age 38");
    expect(screen.getByRole("combobox", { name: "Ends" })).toHaveValue("open");
    expect(
      screen.queryByRole("textbox", { name: "Last year" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("The parts")).toBeInTheDocument();
    expect(screen.getByText("Plan · 2026–2083")).toHaveClass("label");

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Bonus" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Category" }), {
      target: { value: "pension" },
    });
    commit(screen.getByRole("textbox", { name: "Base salary" }), "2,000");
    commit(screen.getByRole("textbox", { name: "Base salary" }), "");
    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), {
      target: { value: "month" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Growth" }), {
      target: { value: "inflation-plus-2" },
    });
    commit(screen.getByRole("textbox", { name: "First year" }), "2031");
    fireEvent.change(screen.getByRole("combobox", { name: "Ends" }), {
      target: { value: "fixed" },
    });

    expect(onKindChange).toHaveBeenCalledExactlyOnceWith("pension");
    expect(onAmend.mock.calls).toStrictEqual([
      [{ name: "Bonus" }],
      [{ amount: 2000 }],
      [{ cadence: "month" }],
      [{ growth: "inflation-plus-2" }],
      [{ firstYear: 2031 }],
      // A line that opened with no last year ends in its first year until
      // told otherwise.
      [{ endsAfter: 0, endsAt: null, lastYear: 2030 }],
    ]);
  });

  it("shows the last year's field for a line ending in a year, with its age, and reports the year and the end", () => {
    const { onAmend } = renderFields({ ...salary, lastYear: 2040 });

    expect(screen.getByRole("combobox", { name: "Ends" })).toHaveValue("fixed");
    expect(screen.getByRole("textbox", { name: "Last year" })).toHaveValue(
      "2040",
    );
    expect(
      screen.getByRole("textbox", { name: "Last year" }),
    ).toHaveAccessibleDescription("Age 48");
    expect(screen.queryByText(/Runs to 2083/)).not.toBeInTheDocument();

    commit(screen.getByRole("textbox", { name: "Last year" }), "2045");
    fireEvent.change(screen.getByRole("combobox", { name: "Ends" }), {
      target: { value: "open" },
    });

    expect(onAmend.mock.calls).toStrictEqual([
      [{ lastYear: 2045 }],
      [{ endsAfter: 0, endsAt: null, lastYear: null }],
    ]);
  });

  it("reads the ages and the bar from the draft rather than the line it opened with", () => {
    renderFields(salary, { ...salary, firstYear: 2040, lastYear: 2050 });

    expect(
      screen.getByRole("textbox", { name: "First year" }),
    ).toHaveAccessibleDescription("Age 48");
    expect(
      screen.getByRole("textbox", { name: "Last year" }),
    ).toHaveAccessibleDescription("Age 58");
  });

  it("offers the milestones for either end, the last with the plan as well, and ties an end to the one chosen", () => {
    const { onAmend } = renderFields(salary);

    expect(
      within(screen.getByRole("combobox", { name: "Starts" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual([
      "In a fixed year",
      "From Kids leave home · 2040",
      "From Downsize · 2059",
      "From Retirement · 2084",
    ]);
    expect(
      within(screen.getByRole("combobox", { name: "Ends" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual([
      "In a fixed year",
      "Until Kids leave home · 2040",
      "Until Downsize · 2059",
      "Until Retirement · 2084",
      "To the end · 2083",
    ]);
    expect(screen.getByRole("combobox", { name: "Starts" })).toHaveValue(
      "fixed",
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Starts" }), {
      target: { value: "7" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Ends" }), {
      target: { value: "retirement" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Starts" }), {
      target: { value: "fixed" },
    });

    // A line tied to end at a milestone runs to the year before it, the
    // whole of that year.
    expect(onAmend.mock.calls).toStrictEqual([
      [{ firstYear: 2040, startsAt: 7 }],
      [{ endsAt: "retirement", lastMonth: null, lastYear: 2083 }],
      [{ startsAt: null }],
    ]);
  });

  // The schedule says the line is paid to 2052, twenty-two of the plan's
  // fifty-seven years from its first in 2030, so the bar stops there and
  // the end says why in place of where an open end runs to.
  it("says where the schedule stops paying a line short of its end, and draws its bar that far", () => {
    renderFields(salary, salary, {
      line: { ...salary, endsAt: "retirement", lastYear: 2052 },
      says: "Paid to 2052.",
    });

    expect(screen.getByText("Paid to 2052.")).toHaveClass(
      "text-muted-foreground",
    );
    expect(
      screen.getByText(bySlot("span-bar-fill"), { suggest: false }),
    ).toHaveStyle({
      left: `${String((4 / 57) * 100)}%`,
      width: `${String((23 / 57) * 100)}%`,
    });
    expect(
      screen.getByText(bySlot("span-bar-tie"), { suggest: false }),
    ).toBeInTheDocument();
  });

  // The name and the category first, then when the line runs and its bar,
  // then what it pays, then what the schedule adds.
  it("lays the fields out in the order they decide the line", () => {
    renderFields(salary);

    const order = [
      screen.getByRole("combobox", { name: "Category" }),
      screen.getByRole("combobox", { name: "Ends" }),
      screen.getByText(bySlot("span-bar"), { suggest: false }),
      screen.getByRole("textbox", { name: "Base salary" }),
      screen.getByText("The parts"),
    ];

    for (const [place, field] of order.slice(1).entries()) {
      expect(
        order[place]?.compareDocumentPosition(field) ??
          Node.DOCUMENT_POSITION_PRECEDING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  // A schedule that sorts its lines into no category, as the expenses
  // do, gives the fields none, pairing the name with the optional group.
  it("offers no category for a schedule that has none", () => {
    render(
      <LineFields
        amountLabel="Amount"
        draft={salary}
        initial={salary}
        milestones={markers}
        namePlaceholder="Childcare…"
        onAmend={vi.fn<(patch: Partial<LineValues>) => void>()}
        plan={plan}
        side="expense"
      />,
    );

    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Salary");
    expect(
      screen.queryByRole("combobox", { name: "Category" }),
    ).not.toBeInTheDocument();
  });

  it("asks no year of a tied end, and the years after its milestone of the last", () => {
    const { onAmend } = renderFields(tied);

    expect(screen.getByRole("combobox", { name: "Starts" })).toHaveValue("7");
    expect(screen.getByRole("combobox", { name: "Ends" })).toHaveValue("8");
    expect(
      screen.queryByRole("textbox", { name: "First year" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Last year" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Years after" })).toHaveValue(
      "0",
    );
    expect(
      screen.getByRole("textbox", { name: "Years after" }),
    ).toHaveAccessibleDescription("Runs to 2058.");

    // Three years after the downsize in 2059 is the end of 2061.
    commit(screen.getByRole("textbox", { name: "Years after" }), "3");
    fireEvent.change(screen.getByRole("combobox", { name: "Ends" }), {
      target: { value: "fixed" },
    });

    expect(onAmend.mock.calls).toStrictEqual([
      [{ endsAfter: 3, lastYear: 2061 }],
      [{ endsAfter: 0, endsAt: null, lastYear: 2058 }],
    ]);
  });

  // The draft is three years after the downsize, and keeps them when
  // retirement, in 2084, is chosen instead; the field takes no count
  // below nothing.
  it("says where the years after a milestone run to, and keeps them for another", () => {
    const { onAmend } = renderFields(tied, {
      ...tied,
      endsAfter: 3,
      lastYear: 2061,
    });

    expect(
      screen.getByRole("textbox", { name: "Years after" }),
    ).toHaveAccessibleDescription("Runs to 2061.");

    commit(screen.getByRole("textbox", { name: "Years after" }), "-2");
    fireEvent.change(screen.getByRole("combobox", { name: "Ends" }), {
      target: { value: "retirement" },
    });

    expect(onAmend.mock.calls).toStrictEqual([
      [{ endsAfter: 0, lastYear: 2058 }],
      [{ endsAt: "retirement", lastMonth: null, lastYear: 2086 }],
    ]);
  });

  // The draft moves with the choices, so a field mounted on moving an
  // end off a milestone opens on the year the milestone gave it.
  it("opens a field freed from a milestone on the year the milestone gave it", () => {
    renderFields(tied, { ...tied, endsAt: null, startsAt: null });

    expect(screen.getByRole("textbox", { name: "First year" })).toHaveValue(
      "2040",
    );
    expect(screen.getByRole("textbox", { name: "Last year" })).toHaveValue(
      "2058",
    );
  });

  it("renders the optional Group field with datalist suggestions and reports changes", () => {
    const onAmend = vi.fn<(patch: Partial<LineValues>) => void>();
    render(
      <LineFields
        amountLabel="Amount"
        draft={{ ...salary, group: "Alex schooling" }}
        groups={["Alex schooling", "Sam schooling"]}
        initial={{ ...salary, group: "Alex schooling" }}
        milestones={markers}
        namePlaceholder="Childcare…"
        onAmend={onAmend}
        plan={plan}
        side="expense"
      />,
    );

    const group = screen.getByRole("combobox", { name: "Group" });
    expect(group).toHaveValue("Alex schooling");
    expect(group).toHaveAttribute("placeholder", "Optional");
    expect(group).toHaveAttribute("list");

    fireEvent.change(group, { target: { value: "Sam schooling" } });
    expect(onAmend).toHaveBeenCalledExactlyOnceWith({ group: "Sam schooling" });
  });
});
