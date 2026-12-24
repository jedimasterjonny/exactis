import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { PortfolioPerformance } from "@/data/portfolio";

import { PerformanceChart } from "./performance-chart";

type PerformancePoint = PortfolioPerformance["points"][number];

function drawn(className: string): HTMLElement[] {
  return screen.queryAllByText(
    (_content, element) => element?.classList.contains(className) === true,
    { suggest: false },
  );
}

function xTicks(): string[] {
  return drawn("recharts-cartesian-axis-tick-value")
    .map(({ textContent }) => textContent)
    .filter((text) => !text.includes("£"));
}

function yTicks(): string[] {
  return drawn("recharts-cartesian-axis-tick-value")
    .map(({ textContent }) => textContent)
    .filter((text) => text.includes("£"));
}

// 14 months crossing two Januaries (Jan 2025 through Feb 2026).
const multiYearPoints: readonly PerformancePoint[] = Array.from(
  { length: 14 },
  (_, index): PerformancePoint => {
    const month = index % 12;
    const year = 2025 + Math.floor(index / 12);
    const invested = 10_000 + index * 1000;
    const value = 10_500 + index * 1200;
    return {
      date: `${String(year)}-${String(month + 1).padStart(2, "0")}-28`,
      gain: value - invested,
      invested,
      isPartialMonth: index === 13,
      month: { month, year },
      value,
    };
  },
);

// 4 months crossing only a single January (Nov 2025 through Feb 2026),
// covering positive, flat, negative, and non-positive-invested tooltips.
const singleJanuaryPoints: readonly PerformancePoint[] = [
  {
    date: "2025-11-30",
    gain: 2000,
    invested: 10_000,
    isPartialMonth: false,
    month: { month: 10, year: 2025 },
    value: 12_000,
  },
  {
    date: "2025-12-31",
    gain: 0,
    invested: 12_000,
    isPartialMonth: false,
    month: { month: 11, year: 2025 },
    value: 12_000,
  },
  {
    date: "2026-01-31",
    gain: -1500,
    invested: 15_000,
    isPartialMonth: false,
    month: { month: 0, year: 2026 },
    value: 13_500,
  },
  {
    date: "2026-02-18",
    gain: 500,
    invested: -2000,
    isPartialMonth: true,
    month: { month: 1, year: 2026 },
    value: -1500,
  },
];

describe("PerformanceChart", () => {
  it("renders inline key, year-only X-axis ticks when at least two Januaries appear, and omits zero rule when non-negative", () => {
    render(
      <>
        <p id="chart-desc">Monthly summary</p>
        <PerformanceChart
          aria-describedby="chart-desc"
          points={multiYearPoints}
        />
      </>,
    );

    const key = screen.getByRole("list", { name: "Key" });
    expect(
      within(key)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toStrictEqual(["Portfolio value", "Amount invested"]);

    const surface = screen.getByRole("application", {
      name: "Monthly amount invested against total portfolio value",
    });
    expect(surface).toHaveClass("recharts-surface");
    expect(surface).toHaveAccessibleDescription("Monthly summary");
    expect(xTicks()).toStrictEqual(["2025", "2026"]);
    expect(drawn("recharts-reference-line-line")).toHaveLength(0);
  });

  it("keeps monthly X-axis ticks when fewer than two Januaries appear, draws zero rule on negative domains, and announces tooltip rows", async () => {
    render(<PerformanceChart points={singleJanuaryPoints} />);

    expect(xTicks()).toStrictEqual([
      "Nov 2025",
      "Dec 2025",
      "2026",
      "Feb 2026",
    ]);
    expect(drawn("recharts-reference-line-line")).toHaveLength(1);

    const chart = screen.getByRole("application");
    chart.focus();

    // Index 0: Nov 2025 (positive growth & positive return).
    const firstTip = await screen.findByRole("status");
    expect(within(firstTip).getByText("Nov 2025")).toBeInTheDocument();
    expect(within(firstTip).queryByText(/^As of/)).not.toBeInTheDocument();
    expect(within(firstTip).getByText("£12,000")).toBeInTheDocument();
    expect(within(firstTip).getByText("£10,000")).toBeInTheDocument();
    expect(within(firstTip).getByText("+£2,000")).toHaveClass("text-positive");
    expect(within(firstTip).getByText("+20.00%")).toHaveClass("text-positive");

    // Index 1: Dec 2025 (zero growth -> muted neutral tone).
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    const flatTip = screen.getByRole("status");
    expect(within(flatTip).getByText("Dec 2025")).toBeInTheDocument();
    expect(within(flatTip).getByText("£0")).toHaveClass(
      "text-muted-foreground",
    );
    expect(within(flatTip).getByText("0.00%")).toHaveClass(
      "text-muted-foreground",
    );

    // Index 2: Jan 2026 (negative growth -> destructive tone).
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    const lossTip = screen.getByRole("status");
    expect(within(lossTip).getByText("Jan 2026")).toBeInTheDocument();
    expect(within(lossTip).getByText("−£1,500")).toHaveClass(
      "text-destructive",
    );
    expect(within(lossTip).getByText("−10.00%")).toHaveClass(
      "text-destructive",
    );

    // Index 3: Feb 2026 (partial month + negative invested -> shows As of date, omits Return).
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    const partialTip = screen.getByRole("status");
    expect(within(partialTip).getByText("Feb 2026")).toBeInTheDocument();
    expect(
      within(partialTip).getByText("As of 18 Feb 2026"),
    ).toBeInTheDocument();
    expect(within(partialTip).getByText("+£500")).toHaveClass("text-positive");
    expect(within(partialTip).queryByText("Return")).not.toBeInTheDocument();
  });

  it("enforces at least a £4 axis span on all-zero and sub-£4 negative histories so rounded Y-axis ticks stay distinct", () => {
    const allZero: readonly PerformancePoint[] = [
      {
        date: "2026-08-31",
        gain: 0,
        invested: 0,
        isPartialMonth: false,
        month: { month: 7, year: 2026 },
        value: 0,
      },
      {
        date: "2026-09-30",
        gain: 0,
        invested: 0,
        isPartialMonth: false,
        month: { month: 8, year: 2026 },
        value: 0,
      },
    ];
    const { rerender } = render(<PerformanceChart points={allZero} />);

    expect(yTicks()).toStrictEqual(["£0", "£1", "£2", "£3", "£4"]);
    expect(drawn("recharts-reference-line-line")).toHaveLength(0);

    const smallNegative: readonly PerformancePoint[] = [
      {
        date: "2026-08-31",
        gain: -1,
        invested: 0,
        isPartialMonth: false,
        month: { month: 7, year: 2026 },
        value: -1,
      },
      {
        date: "2026-09-30",
        gain: -2,
        invested: 0,
        isPartialMonth: false,
        month: { month: 8, year: 2026 },
        value: -2,
      },
    ];
    rerender(<PerformanceChart points={smallNegative} />);

    expect(yTicks()).toStrictEqual(["−£4", "−£3", "−£2", "−£1", "£0"]);
    expect(drawn("recharts-reference-line-line")).toHaveLength(1);
  });
});
