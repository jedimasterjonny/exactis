import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { bySlot } from "@/test/dom";

import { AllowanceBar } from "./allowance-bar";

describe("AllowanceBar", () => {
  it("draws used and planned segments within the allowance, hidden from the accessibility tree", () => {
    render(<AllowanceBar limit={20_000} planned={4000} used={12_000} />);

    const bar = screen.getByText(bySlot("allowance-bar"), { suggest: false });
    const used = screen.getByText(bySlot("allowance-bar-used"), {
      suggest: false,
    });
    const planned = screen.getByText(bySlot("allowance-bar-planned"), {
      suggest: false,
    });

    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(bar).toHaveClass("forced-colors:outline");
    expect(used).toHaveStyle({ width: "60%" });
    expect(used).toHaveClass("bg-positive", "forced-colors:bg-[CanvasText]");
    expect(planned).toHaveStyle({ left: "60%", width: "20%" });
    expect(planned).toHaveClass(
      "bg-positive/40",
      "forced-colors:bg-[GrayText]",
    );
    expect(
      screen.queryByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  it("draws a destructive overshoot segment and vertical ceiling spine when used plus planned exceeds the limit", () => {
    const { rerender } = render(
      <AllowanceBar limit={20_000} planned={5000} used={20_000} />,
    );

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "80%" });
    expect(
      screen.queryByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).toHaveStyle({ left: "80%", width: "20%" });
    expect(
      screen.getByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).toHaveClass("bg-destructive", "forced-colors:bg-[CanvasText]");
    expect(
      screen.getByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).toHaveStyle({ left: "80%" });
    expect(
      screen.getByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).toHaveClass(
      "bg-foreground",
      "ring-1",
      "ring-card",
      "forced-colors:bg-[CanvasText]",
      "forced-colors:outline",
      "forced-colors:outline-[Canvas]",
    );

    // Three-segment projected overshoot: used < limit < used + planned.
    rerender(<AllowanceBar limit={20_000} planned={10_000} used={15_000} />);

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "60%" });
    expect(
      screen.getByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).toHaveStyle({ left: "60%", width: "20%" });
    expect(
      screen.getByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).toHaveStyle({ left: "80%", width: "20%" });
    expect(
      screen.getByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).toHaveStyle({ left: "80%" });
  });

  it("preserves sliver widths on tiny segments, slight projected overshoots, near-100% fills, and extreme overshoots", () => {
    const { rerender } = render(
      <AllowanceBar limit={60_000} planned={50} used={50} />,
    );

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "1.2%" });
    expect(
      screen.getByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).toHaveStyle({ left: "1.2%", width: "1.2%" });

    // Near-100% fill without overshoot keeps the tiny planned sliver visible.
    rerender(<AllowanceBar limit={60_000} planned={50} used={59_950} />);

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "98.8%" });
    expect(
      screen.getByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).toHaveStyle({ left: "98.8%", width: "1.2%" });

    // Slight projected overshoot keeps all three segments visible (never erasing planned).
    rerender(<AllowanceBar limit={60_000} planned={600} used={59_500} />);

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "97.6%" });
    expect(
      screen.getByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).toHaveStyle({ left: "97.6%", width: "1.2%" });
    expect(
      screen.getByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).toHaveStyle({ left: "98.8%", width: "1.2%" });
    expect(
      screen.getByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).toHaveStyle({ left: "98.8%" });

    // Extreme overshoot preserves a minimum within-limit sliver so the spine stays on the track.
    rerender(<AllowanceBar limit={10_000} planned={0} used={1_000_000} />);

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "1.2%" });
    expect(
      screen.getByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).toHaveStyle({ left: "1.2%", width: "98.8%" });
    expect(
      screen.getByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).toHaveStyle({ left: "1.2%" });

    // Explicit isOver={false} suppresses overshoot for sub-penny tolerance alignment.
    rerender(
      <AllowanceBar
        isOver={false}
        limit={60_000}
        planned={0}
        used={60_000.01}
      />,
    );

    expect(
      screen.getByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).toHaveStyle({ width: "100%" });
    expect(
      screen.queryByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("allowance-bar-limit"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  it("renders an empty track for zero, negative, or non-finite values", () => {
    const { rerender } = render(
      <AllowanceBar limit={0} planned={1000} used={500} />,
    );

    expect(
      screen.getByText(bySlot("allowance-bar"), { suggest: false }),
    ).toBeEmptyDOMElement();

    rerender(<AllowanceBar limit={20_000} planned={Number.NaN} used={-100} />);

    expect(
      screen.queryByText(bySlot("allowance-bar-used"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("allowance-bar-planned"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("allowance-bar-over"), { suggest: false }),
    ).not.toBeInTheDocument();
  });
});
