import type { ComponentProps } from "react";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Cma, Mapping } from "@/data/cma";
import type { Targets } from "@/data/targets";

import { CurveChart } from "@/components/app/organisms/curve-chart";
import { curve } from "@/data/inflation.fixture";
import { allocation, rates } from "@/data/rates.fixture";

import { AssumptionsScreen } from "./assumptions-screen";

const slimBlackRock: Cma = {
  asOf: "2026-06-30",
  assets: [
    {
      name: "UK large cap equities",
      rate: 0.075,
      risk: { volatility: 0.16 },
      sleeve: "stocks",
    },
    {
      name: "Global aggregate bonds (GBP hedged)",
      rate: 0.042,
      risk: { volatility: 0.05 },
      sleeve: "bonds",
    },
  ],
  correlations: [
    [1, 0.2],
    [0.2, 1],
  ],
  vintage: { month: 7, year: 2026 },
};

const slimBny: Cma = {
  asOf: "2026-01-27",
  assets: [
    {
      name: "UK Equity",
      rate: 0.072,
      risk: { volatility: 0.14 },
      sleeve: "stocks",
    },
    {
      name: "Global Aggregate (Hedged)",
      rate: 0.041,
      risk: { volatility: 0.045 },
      sleeve: "bonds",
    },
  ],
  correlations: [
    [1, 0.12],
    [0.12, 1],
  ],
  vintage: { month: 0, year: 2026 },
};

const slimTargets: Targets = {
  categories: [
    {
      classes: ["Equity"],
      id: "equity",
      isImplemented: true,
      name: "UK equity",
      share: 0.8,
      value: 80_000,
    },
    {
      classes: ["Bonds"],
      id: "bonds",
      isImplemented: true,
      name: "Global bonds, hedged",
      share: 0.2,
      value: 20_000,
    },
  ],
  importedOn: "2026-09-07",
};

const slimMappings: readonly Mapping[] = [
  { asset: "UK large cap equities", category: "equity" },
  { asset: "Global aggregate bonds (GBP hedged)", category: "bonds" },
];

const slimBnyMappings: readonly Mapping[] = [
  { asset: "UK Equity", category: "equity" },
  { asset: "Global Aggregate (Hedged)", category: "bonds" },
];

const baseProps: ComponentProps<typeof AssumptionsScreen> = {
  allocation,
  before: null,
  bny: { latest: slimBny, previous: null },
  bnyMappings: slimBnyMappings,
  branch: null,
  cma: { latest: slimBlackRock, previous: null },
  cmaMode: "blackrock",
  curve,
  deductions: { dividends: 0.02, fees: 0.002 },
  glideTab: <div>Glide content</div>,
  hasGlide: false,
  mappings: slimMappings,
  open: undefined,
  planTab: <div>Plan content</div>,
  portfolioStatus: {
    fileName: "northstar.portfolio",
    kind: "synced",
    version: 1,
  },
  rates,
  rateSet: "cma",
  split: allocation,
  statePensionTab: <div>State pension content</div>,
  targets: slimTargets,
};

describe("AssumptionsScreen", () => {
  beforeEach(() => {
    vi.mocked(CurveChart).mockReturnValue(<></>);
  });

  it("maps initial ?tab= slugs to controlled tabs and defaults unknown slugs to Rates", () => {
    const { unmount } = render(
      <AssumptionsScreen {...baseProps} open="target-allocation" />,
    );
    expect(
      within(screen.getByRole("tablist")).getByRole("tab", {
        name: "Target allocation",
      }),
    ).toHaveAttribute("aria-selected", "true");
    unmount();

    const { unmount: unmountPlan } = render(
      <AssumptionsScreen {...baseProps} open="horizon-and-drawdown" />,
    );
    expect(
      within(screen.getByRole("tablist")).getByRole("tab", {
        name: "Horizon & drawdown",
      }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByRole("tabpanel")).getByText("Plan content"),
    ).toBeInTheDocument();
    unmountPlan();

    render(<AssumptionsScreen {...baseProps} open="unknown" />);
    expect(
      within(screen.getByRole("tablist")).getByRole("tab", { name: "Rates" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("jumps from Map BNY classes to Target allocation with BNY selected and clears pickedHouse when BNY becomes null", () => {
    const { rerender } = render(
      <AssumptionsScreen {...baseProps} bnyMappings={[]} />,
    );

    const tabs = screen.getByRole("tablist");

    fireEvent.click(
      within(screen.getByRole("tabpanel")).getByRole("button", {
        name: "Map BNY classes →",
      }),
    );

    expect(
      within(tabs).getByRole("tab", { name: "Target allocation" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(
        within(screen.getByRole("tabpanel")).getByRole("group", {
          name: "CMA house",
        }),
      ).getByRole("button", { name: /^BNY \(10y\)/ }),
    ).toHaveAttribute("aria-pressed", "true");

    // Switching to a branch where BNY is not pulled clears pickedHouse.
    rerender(<AssumptionsScreen {...baseProps} bny={null} bnyMappings={[]} />);
    expect(
      within(screen.getByRole("tabpanel")).queryByRole("group", {
        name: "CMA house",
      }),
    ).not.toBeInTheDocument();

    // Switching back to a branch where BNY is pulled and fully mapped
    // re-derives the default house (BlackRock) instead of retaining the
    // cleared manual pick.
    rerender(<AssumptionsScreen {...baseProps} />);
    expect(
      within(
        within(screen.getByRole("tabpanel")).getByRole("group", {
          name: "CMA house",
        }),
      ).getByRole("button", { name: "BlackRock (20y)" }),
    ).toHaveAttribute("aria-pressed", "true");

    // Jumping from Map BlackRock classes selects BlackRock on Target
    // allocation.
    rerender(
      <AssumptionsScreen
        {...baseProps}
        cmaMode="bny"
        mappings={[]}
        open="rates"
      />,
    );
    fireEvent.click(within(tabs).getByRole("tab", { name: "Rates" }));
    fireEvent.click(
      within(screen.getByRole("tabpanel")).getByRole("button", {
        name: "Map BlackRock classes →",
      }),
    );
    expect(
      within(tabs).getByRole("tab", { name: "Target allocation" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(
        within(screen.getByRole("tabpanel")).getByRole("group", {
          name: "CMA house",
        }),
      ).getByRole("button", { name: /^BlackRock \(20y\)/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
