import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ChartTip, ChartTipHeader, ChartTipRow } from "./chart-tip";

describe("ChartTip", () => {
  it("renders a status frame with the popover styling and merges caller classes", () => {
    render(
      <ChartTip className="grid min-w-48 gap-1.5">
        <span>Content</span>
      </ChartTip>,
    );

    const tip = screen.getByRole("status");

    expect(tip).toHaveClass(
      "grid min-w-48 gap-1.5 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md",
      { exact: true },
    );
    expect(within(tip).getByText("Content")).toBeInTheDocument();
  });

  it("renders a header with its title alone when detail is omitted or empty and with muted detail when given", () => {
    const { rerender } = render(
      <ChartTip>
        <ChartTipHeader title="May 2025" />
      </ChartTip>,
    );

    const tip = screen.getByRole("status");
    const heading = within(tip).getByText("May 2025");

    expect(heading).toHaveClass("font-medium", { exact: true });
    // eslint-disable-next-line testing-library/no-node-access -- verifying the header omits a second line when detail is undefined
    expect(heading.nextElementSibling).toBeNull();

    rerender(
      <ChartTip>
        <ChartTipHeader detail="" title="May 2025" />
      </ChartTip>,
    );

    const emptyHeading = within(tip).getByText("May 2025");

    // eslint-disable-next-line testing-library/no-node-access -- verifying the header omits a second line when detail is an empty string
    expect(emptyHeading.nextElementSibling).toBeNull();

    rerender(
      <ChartTip>
        <ChartTipHeader detail="As of 14 May" title="May 2025" />
      </ChartTip>,
    );

    const detail = within(tip).getByText("As of 14 May");

    expect(detail).toHaveClass("text-muted-foreground", { exact: true });
  });

  it("renders default and emphasized rows with optional swatches, row separators and value tones", () => {
    render(
      <ChartTip className="grid min-w-48 gap-1.5">
        <ChartTipRow
          label="ISAs"
          swatch={
            <span
              aria-hidden
              className="h-0.5 w-3 rounded-full bg-chart-1 forced-color-adjust-none"
            />
          }
          value="£120,000"
        />
        <ChartTipRow
          className="border-t pt-1.5"
          isEmphasized
          label="Total growth"
          value="+£8,500"
          valueClassName="text-positive"
        />
      </ChartTip>,
    );

    const tip = screen.getByRole("status");
    const mutedLabel = within(tip).getByText("ISAs");
    const plainValue = within(tip).getByText("£120,000");

    expect(mutedLabel).toHaveClass("text-muted-foreground", { exact: true });
    // eslint-disable-next-line testing-library/no-node-access -- asserting the caller's swatch stays the label's immediate preceding sibling
    expect(mutedLabel.previousElementSibling).toHaveClass(
      "h-0.5 w-3 rounded-full bg-chart-1 forced-color-adjust-none",
      { exact: true },
    );
    expect(plainValue).toHaveClass("ml-auto figure font-medium", {
      exact: true,
    });

    const strongLabel = within(tip).getByText("Total growth");
    const tonedValue = within(tip).getByText("+£8,500");

    expect(strongLabel).toHaveClass("font-medium", { exact: true });
    // eslint-disable-next-line testing-library/no-node-access -- asserting no swatch element is rendered when swatch is omitted
    expect(strongLabel.previousElementSibling).toBeNull();
    // eslint-disable-next-line testing-library/no-node-access -- asserting the row container merges caller separator classes
    expect(strongLabel.parentElement).toHaveClass(
      "flex items-center gap-2 border-t pt-1.5",
      { exact: true },
    );
    expect(tonedValue).toHaveClass("ml-auto figure font-medium text-positive", {
      exact: true,
    });
  });
});
