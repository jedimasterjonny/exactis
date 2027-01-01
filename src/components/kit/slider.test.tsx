import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { bySlot } from "@/test/dom";

import { Slider } from "./slider";

describe("Slider", () => {
  it("draws its control 44px tall on a touch screen, beside the caller's classes", () => {
    render(
      <Slider
        aria-label="Age"
        className="max-md:*:h-11"
        defaultValue={[60]}
        max={90}
        min={30}
      />,
    );

    expect(screen.getByText(bySlot("slider"), { suggest: false })).toHaveClass(
      "pointer-coarse:*:min-h-11",
      "max-md:*:h-11",
    );
  });

  // jsdom forces no colours and draws no focus, so the classes are what
  // is read.
  it("outlines its track, fills its range under forced colours, and rings its thumb while its input has focus", () => {
    render(<Slider aria-label="Age" defaultValue={[60]} max={90} min={30} />);

    expect(screen.getByText(bySlot("slider"), { suggest: false })).toHaveClass(
      "forced-colors:[&_[data-slot=slider-range]]:bg-[CanvasText]",
      "forced-colors:[&_[data-slot=slider-track]]:outline",
      "[&_[data-slot=slider-thumb]]:has-focus-visible:ring-3",
      "forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-2",
      "forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-offset-2",
      "forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-[CanvasText]",
      "forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-solid",
    );
  });
});
