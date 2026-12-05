import type { ComponentProps } from "react";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Toaster } from "@/components/kit/toast";
import { bnyCma, bnyMappings, cma, mappings } from "@/data/cma.fixture";
import { curve } from "@/data/inflation.fixture";
import { allocation, rates } from "@/data/rates.fixture";
import { targets } from "@/data/targets.fixture";

import { AssumptionsScreen } from "./assumptions-screen";

vi.mock("@/actions/cma", () => ({ pullCma: vi.fn() }));
vi.mock("@/actions/inflation", () => ({ pullCurve: vi.fn() }));
vi.mock("@/actions/lifestrategy", () => ({
  retargetFromLifeStrategy: vi.fn(),
}));
vi.mock("@/actions/plan", () => ({
  saveAllocation: vi.fn(),
  saveCmaMode: vi.fn(),
  saveDeductions: vi.fn(),
  saveRates: vi.fn(),
  saveRateSet: vi.fn(),
}));
vi.mock("@/actions/targets", () => ({
  mapByName: vi.fn(),
  mapCategory: vi.fn(),
  syncTargetsFromPortfolio: vi.fn(),
}));

const baseProps: ComponentProps<typeof AssumptionsScreen> = {
  allocation,
  before: null,
  bny: { latest: bnyCma, previous: null },
  bnyMappings,
  branch: null,
  cma: { latest: cma, previous: null },
  cmaMode: "blackrock",
  curve,
  deductions: { dividends: 0.02, fees: 0.002 },
  glideTab: <div>Glide content</div>,
  hasGlide: false,
  mappings,
  open: undefined,
  portfolioStatus: {
    fileName: "northstar.portfolio",
    kind: "synced",
    version: 1,
  },
  rates,
  rateSet: "cma",
  split: allocation,
  statePensionTab: <div>State pension content</div>,
  targets,
};

describe("AssumptionsScreen", () => {
  it("maps initial ?tab= slugs to controlled tabs and defaults unknown slugs to Rates", () => {
    const { unmount } = render(
      <AssumptionsScreen {...baseProps} open="target-allocation" />,
      { wrapper: Toaster },
    );
    expect(
      screen.getByRole("tab", { name: "Target allocation" }),
    ).toHaveAttribute("aria-selected", "true");
    unmount();

    render(<AssumptionsScreen {...baseProps} open="unknown" />, {
      wrapper: Toaster,
    });
    expect(screen.getByRole("tab", { name: "Rates" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("jumps from Map BNY classes to Target allocation with BNY selected and clears pickedHouse when BNY becomes null", () => {
    const { rerender } = render(
      <AssumptionsScreen {...baseProps} bnyMappings={[]} />,
      { wrapper: Toaster },
    );

    fireEvent.click(screen.getByRole("button", { name: "Map BNY classes →" }));

    expect(
      screen.getByRole("tab", { name: "Target allocation" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByRole("group", { name: "CMA house" })).getByRole(
        "button",
        { name: /^BNY \(10y\)/ },
      ),
    ).toHaveAttribute("aria-pressed", "true");

    // Switching to a branch where BNY is not pulled clears pickedHouse.
    rerender(<AssumptionsScreen {...baseProps} bny={null} bnyMappings={[]} />);
    expect(
      screen.queryByRole("group", { name: "CMA house" }),
    ).not.toBeInTheDocument();

    // Switching back to a branch where BNY is pulled and fully mapped
    // re-derives the default house (BlackRock) instead of retaining the
    // cleared manual pick.
    rerender(<AssumptionsScreen {...baseProps} />);
    expect(
      within(screen.getByRole("group", { name: "CMA house" })).getByRole(
        "button",
        { name: "BlackRock (20y)" },
      ),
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
    fireEvent.click(screen.getByRole("tab", { name: "Rates" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Map BlackRock classes →" }),
    );
    expect(
      screen.getByRole("tab", { name: "Target allocation" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByRole("group", { name: "CMA house" })).getByRole(
        "button",
        { name: /^BlackRock \(20y\)/ },
      ),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
