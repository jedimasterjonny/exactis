import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Curve } from "@/data/inflation";

import { Toaster } from "@/components/kit/toast";
import { curve } from "@/data/inflation.fixture";
import { formatDay } from "@/lib/months";
import { bySlot } from "@/test/dom";

import { InflationSource } from "./inflation-source";

vi.mock("@/actions/inflation", () => ({ pullCurve: vi.fn() }));

// The card over the curve given, the reference kit's by default. A pull
// reports through the toast manager, which needs its Toaster mounted.
function renderSource(held: Curve | null = curve): void {
  render(<InflationSource curve={held} />, { wrapper: Toaster });
}

describe("InflationSource", () => {
  it("heads the card as the screen's fourth, naming the source", () => {
    renderSource();

    const card = screen.getByRole("region", { name: "Inflation source" });

    expect(within(card).getByText("Sect. VI.ii")).toHaveClass("label");
    expect(within(card).getByText("BoE implied curve")).not.toHaveClass(
      "label",
    );
    // Marked with the curve it reads, a glyph meaning that alone.
    expect(
      // eslint-disable-next-line testing-library/no-node-access -- the glyph is an icon hidden from the tree, with no role or text of its own
      within(card).getByText("BoE implied curve").querySelector("svg"),
    ).toHaveClass("lucide-chart-spline");
    expect(
      within(card).getByRole("button", { name: "Pull latest curve" }),
    ).toBeEnabled();
  });

  // The reference kit's card: 3.365% on 1 September 2026, less 0.111
  // of the wedge for the 3.42 years before February 2030 and 0.3 for
  // the premium.
  it("lays out the steps from the curve to the inflation it derives", () => {
    renderSource();

    const steps = screen.getAllByRole("listitem");

    expect(steps.map((step) => step.textContent)).toStrictEqual([
      `BoE implied inflation, 20-yearGilt curve as at ${formatDay("2026-09-01")}3.365%`,
      "RPI → CPIH wedge, pre-Feb-2030 share3.42 / 20 of the 0.65pp wedge−0.111pp",
      "Inflation risk premiumStanding assumption−0.300pp",
    ]);
    expect(
      screen.getByRole("region", { name: "Inflation source" }),
    ).toHaveTextContent("−0.300ppDerived inflation2.95%");
  });

  it("sets the curve beside the steps, the point derived from in the foreground", () => {
    renderSource();

    const panel = screen.getByRole("region", { name: "Curve, by maturity" });
    const terms = within(panel).getAllByRole("term");
    const rates = within(panel).getAllByRole("definition");

    expect(terms.map((term) => term.textContent)).toStrictEqual([
      "5y",
      "10y",
      "20y",
      "30y",
    ]);
    expect(rates.map((rate) => rate.textContent)).toStrictEqual([
      "3.512%",
      "3.441%",
      "3.365%",
      "3.298%",
    ]);
    expect(terms[2]).not.toHaveClass("text-muted-foreground");
    expect(rates[2]).not.toHaveClass("text-muted-foreground");
    expect(terms[0]).toHaveClass("text-muted-foreground");
    expect(rates[3]).toHaveClass("text-muted-foreground");
  });

  it("says no curve has been pulled before one is, and offers the pull", () => {
    renderSource(null);

    expect(screen.getByText("No curve pulled yet")).toBeInTheDocument();
    expect(screen.getByText("Pull the latest curve.")).toBeInTheDocument();
    expect(
      screen
        .getByText(bySlot("empty-icon"), { suggest: false })
        // eslint-disable-next-line testing-library/no-node-access -- the glyph is an icon hidden from the tree, with no role or text of its own
        .querySelector("svg"),
    ).toHaveClass("lucide-chart-spline");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pull latest curve" }),
    ).toBeEnabled();
  });

  it("adds a 10-year BoE inflation note and labels 10y · BNY beside 20y · plan once BNY is pulled", () => {
    render(<InflationSource curve={curve} hasBny />, { wrapper: Toaster });

    expect(screen.getAllByRole("paragraph").at(-1)).toHaveTextContent(
      /BNY's 10-year returns are deflated over 2\.92% 10-year BoE inflation/,
    );
    const panel = screen.getByRole("region", { name: "Curve, by maturity" });
    const terms = within(panel).getAllByRole("term");
    expect(terms.map((term) => term.textContent)).toStrictEqual([
      "5y",
      "10y · BNY",
      "20y · plan",
      "30y",
    ]);
    expect(terms[1]).not.toHaveClass("text-muted-foreground");
    expect(terms[2]).not.toHaveClass("text-muted-foreground");
    expect(terms[0]).toHaveClass("text-muted-foreground");
    expect(terms[3]).toHaveClass("text-muted-foreground");
  });
});
