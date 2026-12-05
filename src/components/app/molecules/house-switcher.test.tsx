import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CmaHouse } from "@/data/cma";

import { HouseSwitcher } from "./house-switcher";

describe("HouseSwitcher", () => {
  it("renders both houses as pressed toggle buttons in an accessible group and switches on click", () => {
    const onSelect = vi.fn<(house: CmaHouse) => void>();
    render(
      <HouseSwitcher
        onSelect={onSelect}
        selected="blackrock"
        unmapped={{ blackrock: 0, bny: 0 }}
      />,
    );

    const group = screen.getByRole("group", { name: "CMA house" });
    expect(group).toHaveClass(
      "forced-colors:border",
      "forced-colors:border-[CanvasText]",
    );
    const blackrock = within(group).getByRole("button", {
      name: "BlackRock (20y)",
    });
    const bny = within(group).getByRole("button", { name: "BNY (10y)" });

    expect(blackrock).toHaveAttribute("aria-pressed", "true");
    expect(blackrock).toHaveClass(
      "pointer-coarse:min-h-11",
      "forced-colors:bg-[Highlight]",
    );
    expect(bny).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(bny);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("bny");
  });

  it("shows a caution badge with screen-reader context for each house with unmapped categories", () => {
    render(
      <HouseSwitcher
        onSelect={vi.fn<(house: CmaHouse) => void>()}
        selected="bny"
        unmapped={{ blackrock: 1, bny: 3 }}
      />,
    );

    const blackrock = screen.getByRole("button", {
      name: "BlackRock (20y) 1 unmapped",
    });
    const bny = screen.getByRole("button", { name: "BNY (10y) 3 unmapped" });

    expect(blackrock).toHaveAttribute("aria-pressed", "false");
    expect(bny).toHaveAttribute("aria-pressed", "true");
    expect(within(bny).getByText("3")).toHaveAttribute(
      "data-variant",
      "caution",
    );
    expect(within(bny).getByText("3")).toHaveClass(
      "forced-colors:bg-[HighlightText]",
      "forced-colors:text-[Highlight]",
    );
    expect(within(blackrock).getByText("1")).not.toHaveClass(
      "forced-colors:bg-[HighlightText]",
    );
  });
});
