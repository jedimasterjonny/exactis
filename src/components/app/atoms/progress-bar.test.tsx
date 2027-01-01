import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { bySlot } from "@/test/dom";

import { ProgressBar } from "./progress-bar";

describe("ProgressBar", () => {
  it("renders a labelled progressbar with its fill width set to the percentage", () => {
    render(
      <>
        <p aria-hidden id="progress-label">
          Working through the plan…
        </p>
        <ProgressBar aria-labelledby="progress-label" value={37} />
      </>,
    );

    const bar = screen.getByRole("progressbar", {
      name: "Working through the plan…",
      value: { max: 100, min: 0, now: 37 },
    });
    const fill = within(bar).getByText(bySlot("progress-bar-fill"), {
      suggest: false,
    });

    expect(fill).toHaveStyle({ width: "37%" });
    expect(fill).toHaveClass("ease-linear", "motion-safe:transition-[width]");
  });

  it("clamps values outside 0 to 100 on both aria-valuenow and fill width", () => {
    const { rerender } = render(
      <>
        <p aria-hidden id="clamped-label">
          Clamped progress
        </p>
        <ProgressBar aria-labelledby="clamped-label" value={-15} />
      </>,
    );

    const bar = screen.getByRole("progressbar", {
      name: "Clamped progress",
      value: { max: 100, min: 0, now: 0 },
    });
    expect(
      within(bar).getByText(bySlot("progress-bar-fill"), { suggest: false }),
    ).toHaveStyle({ width: "0%" });

    rerender(
      <>
        <p aria-hidden id="clamped-label">
          Clamped progress
        </p>
        <ProgressBar aria-labelledby="clamped-label" value={140} />
      </>,
    );

    expect(bar).toHaveValue(100);
    expect(
      within(bar).getByText(bySlot("progress-bar-fill"), { suggest: false }),
    ).toHaveStyle({ width: "100%" });
  });

  it("merges caller classes onto the track and forwards a custom fill data-slot", () => {
    render(
      <>
        <p aria-hidden id="custom-label">
          Custom slot
        </p>
        <ProgressBar
          aria-labelledby="custom-label"
          className="absolute inset-x-0 -bottom-3.5 max-w-none"
          fillSlot="custom-fill"
          value={64}
        />
      </>,
    );

    const bar = screen.getByRole("progressbar", { name: "Custom slot" });

    expect(bar).toHaveClass(
      "absolute",
      "inset-x-0",
      "-bottom-3.5",
      "max-w-none",
    );
    expect(bar).not.toHaveClass("max-w-84");
    expect(
      within(bar).getByText(bySlot("custom-fill"), { suggest: false }),
    ).toHaveStyle({ width: "64%" });
  });

  // jsdom forces no colours, so the classes that do are what is read.
  it("outlines the track and fills in the text colour under forced colours", () => {
    render(
      <>
        <p aria-hidden id="forced-label">
          Forced colours
        </p>
        <ProgressBar aria-labelledby="forced-label" value={50} />
      </>,
    );

    const bar = screen.getByRole("progressbar", { name: "Forced colours" });

    expect(bar).toHaveClass("forced-colors:outline");
    expect(
      within(bar).getByText(bySlot("progress-bar-fill"), { suggest: false }),
    ).toHaveClass("forced-colors:bg-[CanvasText]");
  });
});
