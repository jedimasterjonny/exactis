import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { bySlot } from "@/test/dom";

import { TornadoBar } from "./tornado-bar";

describe("TornadoBar", () => {
  it("draws diverging low and high arms around the baseline spine, hidden from the accessibility tree", () => {
    render(<TornadoBar baseline={80} ends={[64, 92]} ticks={[25, 50, 75]} />);

    expect(screen.getByText(bySlot("tornado-bar"))).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveStyle({
      left: "64%",
      width: "16%",
    });
    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveClass(
      "bg-outcome-middle",
      "forced-colors:bg-[GrayText]",
    );
    expect(screen.getByText(bySlot("tornado-bar-high"))).toHaveStyle({
      left: "80%",
      width: "12%",
    });
    expect(screen.getByText(bySlot("tornado-bar-high"))).toHaveClass(
      "bg-outcome-comfortable",
      "forced-colors:bg-[CanvasText]",
    );
    expect(screen.getByText(bySlot("tornado-bar-baseline"))).toHaveStyle({
      left: "80%",
    });
    expect(screen.getByText(bySlot("tornado-bar-baseline"))).toHaveClass(
      "bg-foreground",
      "ring-1",
      "ring-card",
      "forced-colors:bg-[CanvasText]",
      "forced-colors:outline",
      "forced-colors:outline-[Canvas]",
    );
    expect(
      screen
        .getAllByText(bySlot("tornado-bar-tick"), { suggest: false })
        .map(({ style }) => style.left),
    ).toStrictEqual(["25%", "50%", "75%"]);
    expect(
      screen.queryByText(bySlot("tornado-bar-pin"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  it("draws a single arm for a one-sided stress test and only the spine when ends are empty or equal to baseline", () => {
    const { rerender } = render(<TornadoBar baseline={88} ends={[68]} />);

    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveStyle({
      left: "68%",
      width: "20%",
    });
    expect(
      screen.queryByText(bySlot("tornado-bar-high"), { suggest: false }),
    ).not.toBeInTheDocument();

    rerender(<TornadoBar baseline={50} ends={[50, 50]} />);

    expect(
      screen.queryByText(bySlot("tornado-bar-low"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-high"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(bySlot("tornado-bar-baseline"))).toHaveStyle({
      left: "50%",
    });

    rerender(<TornadoBar baseline={75} />);

    expect(
      screen.queryByText(bySlot("tornado-bar-low"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-high"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-tick"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(bySlot("tornado-bar-baseline"))).toHaveStyle({
      left: "75%",
    });
  });

  it("renders only the muted track and ticks when baseline is undefined", () => {
    render(<TornadoBar ends={[60, 90]} ticks={[25, 50, 75]} />);

    expect(
      screen.queryByText(bySlot("tornado-bar-baseline"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-low"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-high"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(bySlot("tornado-bar-pin"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getAllByText(bySlot("tornado-bar-tick"), { suggest: false })
        .map(({ style }) => style.left),
    ).toStrictEqual(["25%", "50%", "75%"]);
  });

  it("draws the furthest arm and pinpoints distinct nearer same-side ends without spurious tip pins", () => {
    const { rerender } = render(<TornadoBar baseline={85} ends={[65, 75]} />);

    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveStyle({
      left: "65%",
      width: "20%",
    });
    const lowPin = screen.getByText(bySlot("tornado-bar-pin"), {
      suggest: false,
    });
    expect(lowPin).toHaveStyle({ left: "75%" });
    expect(lowPin).toHaveClass("motion-safe:transition-[left]");

    rerender(<TornadoBar baseline={40} ends={[55, 70]} />);

    expect(screen.getByText(bySlot("tornado-bar-high"))).toHaveStyle({
      left: "40%",
      width: "30%",
    });
    expect(
      screen
        .getAllByText(bySlot("tornado-bar-pin"), { suggest: false })
        .map(({ style }) => style.left),
    ).toStrictEqual(["55%"]);

    // Equal same-side ends draw a single arm with no spurious tip pin.
    rerender(<TornadoBar baseline={85} ends={[70, 70]} />);

    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveStyle({
      left: "70%",
      width: "15%",
    });
    expect(
      screen.queryByText(bySlot("tornado-bar-pin"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  it("clamps baseline, ends, and ticks to 0..100", () => {
    render(<TornadoBar baseline={120} ends={[-15, 150]} ticks={[-10, 110]} />);

    expect(screen.getByText(bySlot("tornado-bar-baseline"))).toHaveStyle({
      left: "100%",
    });
    expect(screen.getByText(bySlot("tornado-bar-low"))).toHaveStyle({
      left: "0%",
      width: "100%",
    });
    expect(
      screen.queryByText(bySlot("tornado-bar-high"), { suggest: false }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getAllByText(bySlot("tornado-bar-tick"), { suggest: false })
        .map(({ style }) => style.left),
    ).toStrictEqual(["0%", "100%"]);
  });
});
