import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Plan } from "@/data/plan";

import { working } from "@/data/owners.fixture";
import { bySlot } from "@/test/dom";

import { SpanBar } from "./span-bar";

// Forty years from 2026, so the span ends in 2066 and the shares are round.
const plan: Plan = {
  born: 1992,
  from: 2026,
  inflation: 0,
  month: 0,
  owners: [working],
  rate: 0.05,
  retires: 92,
  years: 40,
};

describe("SpanBar", () => {
  // Twenty whole years, 2026 to the end of 2045, are half of forty.
  it("places a line on the plan's span by its years, hidden from the tree", () => {
    render(
      <SpanBar
        endsAt={null}
        firstYear={2026}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar"))).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "0%",
      width: "50%",
    });
    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass(
      "bg-chart-2",
      "dark:bg-chart-1",
    );
  });

  it("runs an open-ended line to the plan's end, in ink on the expense side and red for a loan's payments", () => {
    const { rerender } = render(
      <SpanBar
        endsAt={null}
        firstYear={2056}
        lastMonth={null}
        lastYear={null}
        plan={plan}
        side="expense"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "75%",
      width: "25%",
    });
    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass(
      "bg-foreground/50",
    );

    rerender(
      <SpanBar
        endsAt={null}
        firstYear={2056}
        isLoan
        lastMonth={null}
        lastYear={null}
        plan={plan}
        side="expense"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass("bg-chart-5");
  });

  // A line ending in June 2042 runs half a year into 2042, which over
  // thirty-two years is 16.5 of them: 51.5625% along, a share exact in
  // binary so the style is read back as written.
  it("runs a line into its last year through the month it ends in", () => {
    render(
      <SpanBar
        endsAt={null}
        firstYear={2026}
        lastMonth={5}
        lastYear={2042}
        plan={{ ...plan, years: 32 }}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "0%",
      width: "51.5625%",
    });
  });

  // A line running the whole of 2045 meets one starting in 2046 where
  // that one begins, rather than stopping a year short of it.
  it("runs a line through the whole of its last year, to where the next begins", () => {
    const { rerender } = render(
      <SpanBar
        endsAt={null}
        firstYear={2036}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "25%",
      width: "25%",
    });

    rerender(
      <SpanBar
        endsAt={null}
        firstYear={2046}
        lastMonth={null}
        lastYear={2046}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "50%",
      width: "2.5%",
    });
  });

  it("keeps a line outside the span visible, held to its edge", () => {
    render(
      <SpanBar
        endsAt={null}
        firstYear={2000}
        lastMonth={null}
        lastYear={2010}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "0%",
      width: "1.2%",
    });
  });

  // Milestones in 2036 and 2046 rule the track a quarter and half way
  // along, over the fill, faint, whatever the line's own years.
  it("rules the years given to mark across the track, and none unless given", () => {
    const { rerender } = render(
      <SpanBar
        endsAt={null}
        firstYear={2026}
        lastMonth={null}
        lastYear={null}
        marks={[2036, 2046]}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    // Hidden from the tree, so no query is better than the slot.
    const marks = screen.getAllByText(bySlot("span-bar-mark"), {
      suggest: false,
    });

    expect(marks.map((mark) => mark.style.left)).toStrictEqual(["25%", "50%"]);
    expect(marks[0]).toHaveClass("mark");

    rerender(
      <SpanBar
        endsAt={null}
        firstYear={2026}
        lastMonth={null}
        lastYear={null}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(
      screen.queryByText(bySlot("span-bar-mark"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  // A line tied at both ends to milestones in 2036 and 2046 runs from
  // the first to the year before the second, and each tied end carries
  // a dot where it meets the milestone's pin.
  it("marks each tied end where it meets its milestone, and no end tied to none", () => {
    const { rerender } = render(
      <SpanBar
        endsAt={2}
        firstYear={2036}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="income"
        startsAt="retirement"
      />,
    );

    // Hidden from the tree, so no query is better than the slot.
    expect(
      screen
        .getAllByText(bySlot("span-bar-tie"), { suggest: false })
        .map((dot) => dot.style.left),
    ).toStrictEqual(["25%", "50%"]);
    expect(
      screen.getAllByText(bySlot("span-bar-tie"), { suggest: false })[0],
    ).toHaveClass("bg-foreground");

    rerender(
      <SpanBar
        endsAt={2}
        firstYear={2036}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(
      screen
        .getAllByText(bySlot("span-bar-tie"), { suggest: false })
        .map((dot) => dot.style.left),
    ).toStrictEqual(["50%"]);
  });

  // jsdom forces no colours, so the classes that do are what is read.
  it("outlines the track under forced colours, income in the text colour, spending and a loan in the grey text colour, and a tied end's dot hollow", () => {
    const { rerender } = render(
      <SpanBar
        endsAt={2}
        firstYear={2036}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="income"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar"))).toHaveClass(
      "forced-colors:outline",
    );
    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass(
      "forced-colors:bg-[CanvasText]",
    );
    expect(screen.getByText(bySlot("span-bar-tie"))).toHaveClass(
      "forced-colors:bg-[Canvas]",
      "forced-colors:outline",
    );

    rerender(
      <SpanBar
        endsAt={null}
        firstYear={2036}
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="expense"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass(
      "forced-colors:bg-[GrayText]",
    );

    rerender(
      <SpanBar
        endsAt={null}
        firstYear={2036}
        isLoan
        lastMonth={null}
        lastYear={2045}
        plan={plan}
        side="expense"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveClass(
      "forced-colors:bg-[GrayText]",
    );
  });

  it("clamps a right-edge single-line sliver inside the track", () => {
    render(
      <SpanBar
        endsAt={null}
        firstYear={2100}
        lastMonth={null}
        lastYear={2110}
        plan={plan}
        side="expense"
        startsAt={null}
      />,
    );

    expect(screen.getByText(bySlot("span-bar-fill"))).toHaveStyle({
      left: "98.8%",
      width: "1.2%",
    });
  });

  it("fuses contiguous spans, keeps gaps, and highlights overlapping income and expense slices without pinched seams", () => {
    const { rerender } = render(
      <SpanBar
        marks={[2046]}
        plan={plan}
        side="expense"
        spans={[
          {
            endsAt: null,
            firstYear: 2026,
            lastMonth: null,
            lastYear: 2035,
            startsAt: null,
          },
          {
            endsAt: null,
            firstYear: 2036,
            lastMonth: null,
            lastYear: 2045,
            startsAt: null,
          },
          {
            endsAt: null,
            firstYear: 2050,
            lastMonth: null,
            lastYear: 2059,
            startsAt: null,
          },
          {
            endsAt: null,
            firstYear: 2054,
            lastMonth: null,
            lastYear: null,
            startsAt: null,
          },
        ]}
      />,
    );

    const fills = screen.getAllByText(bySlot("span-bar-fill"), {
      suggest: false,
    });
    expect(fills).toHaveLength(4);
    expect(fills[0]).toHaveStyle({ left: "0%", width: "50%" });
    expect(fills[0]).toHaveClass(
      "rounded-l-full",
      "rounded-r-full",
      "bg-foreground/50",
    );
    expect(fills[1]).toHaveStyle({ left: "60%", width: "10%" });
    expect(fills[1]).toHaveClass("rounded-l-full", "bg-foreground/50");
    expect(fills[1]).not.toHaveClass("rounded-r-full");
    expect(fills[2]).toHaveStyle({ left: "70%", width: "15%" });
    expect(fills[2]).toHaveClass(
      "bg-foreground/80",
      "forced-colors:bg-[GrayText]",
    );
    expect(fills[2]).not.toHaveClass("rounded-l-full");
    expect(fills[2]).not.toHaveClass("rounded-r-full");
    expect(fills[3]).toHaveStyle({ left: "85%", width: "15%" });
    expect(fills[3]).toHaveClass("rounded-r-full", "bg-foreground/50");
    expect(fills[3]).not.toHaveClass("rounded-l-full");

    rerender(
      <SpanBar
        plan={plan}
        side="income"
        spans={[
          {
            endsAt: null,
            firstYear: 2026,
            lastMonth: null,
            lastYear: 2045,
            startsAt: null,
          },
          {
            endsAt: null,
            firstYear: 2036,
            lastMonth: null,
            lastYear: 2045,
            startsAt: null,
          },
        ]}
      />,
    );

    const incomeFills = screen.getAllByText(bySlot("span-bar-fill"), {
      suggest: false,
    });
    expect(incomeFills).toHaveLength(2);
    expect(incomeFills[1]).toHaveClass(
      "bg-chart-1",
      "dark:bg-positive",
      "dark:brightness-115",
      "forced-colors:bg-[CanvasText]",
      "rounded-r-full",
    );
    expect(incomeFills[1]).not.toHaveClass("rounded-l-full");
  });

  it("excludes 0-year spans from multi-span fills and tie dots, and deduplicates shared tie positions", () => {
    const { rerender } = render(
      <SpanBar
        plan={plan}
        side="income"
        spans={[
          {
            endsAt: 2,
            firstYear: 2036,
            lastMonth: null,
            lastYear: 2045,
            startsAt: "retirement",
          },
          {
            endsAt: 2,
            firstYear: 2036,
            lastMonth: null,
            lastYear: 2045,
            startsAt: "retirement",
          },
          {
            endsAt: 3,
            firstYear: 2056,
            lastMonth: null,
            lastYear: 2050,
            startsAt: 4,
          },
        ]}
      />,
    );

    expect(
      screen
        .getAllByText(bySlot("span-bar-tie"), { suggest: false })
        .map((dot) => dot.style.left),
    ).toStrictEqual(["25%", "50%"]);

    rerender(
      <SpanBar
        plan={plan}
        side="expense"
        spans={[
          {
            endsAt: 3,
            firstYear: 2056,
            lastMonth: null,
            lastYear: 2050,
            startsAt: 4,
          },
        ]}
      />,
    );

    expect(
      screen.queryByText(bySlot("span-bar-fill"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("span-bar-tie"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  it("renders distinct right-edge slivers clamped to the same edge without duplicate React keys", () => {
    render(
      <SpanBar
        plan={{ ...plan, years: 100 }}
        side="expense"
        spans={[
          {
            endsAt: null,
            firstYear: 2125,
            lastMonth: 1,
            lastYear: 2125,
            startsAt: null,
          },
          {
            endsAt: null,
            firstYear: 2127,
            lastMonth: null,
            lastYear: 2127,
            startsAt: null,
          },
        ]}
      />,
    );

    const fills = screen.getAllByText(bySlot("span-bar-fill"), {
      suggest: false,
    });
    expect(fills).toHaveLength(2);
    for (const fill of fills) {
      expect(fill).toHaveStyle({ left: "98.8%", width: "1.2%" });
    }
  });
});
