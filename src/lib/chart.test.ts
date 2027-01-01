// @vitest-environment node
import { describe, expect, it } from "vitest";

import { formatAxisGbp } from "@/lib/money";

import {
  axisWidth,
  defaultMargin,
  gbpYAxisProps,
  hollowInkDot,
  rightMargin,
  ringedDot,
  solidInkDot,
  yearXAxisProps,
} from "./chart";

describe("chart presets", () => {
  it("defines held GBP axis width and aligned default margins", () => {
    expect(axisWidth).toBe(57);
    expect(rightMargin).toBe(12);
    expect(defaultMargin).toStrictEqual({
      bottom: 0,
      left: 0,
      right: rightMargin,
      top: 8,
    });
  });

  it("defines shared year XAxis props", () => {
    expect(yearXAxisProps).toStrictEqual({
      axisLine: false,
      dataKey: "year",
      minTickGap: 40,
      tickLine: false,
      tickMargin: 8,
    });
  });

  it("builds GBP YAxis props from an axis domain and ticks", () => {
    const axis = {
      domain: [-250_000, 6_000_000] as [number, number],
      ticks: [0, 1_500_000, 3_000_000, 4_500_000, 6_000_000],
    };

    expect(gbpYAxisProps(axis)).toStrictEqual({
      axisLine: false,
      domain: [-250_000, 6_000_000],
      tickFormatter: formatAxisGbp,
      tickLine: false,
      ticks: [0, 1_500_000, 3_000_000, 4_500_000, 6_000_000],
      width: axisWidth,
    });
  });

  it("defines static ringed, solid ink, and hollow ink dot presets", () => {
    expect(ringedDot).toStrictEqual({
      r: 4,
      stroke: "var(--card)",
      strokeWidth: 2,
    });
    expect(solidInkDot).toStrictEqual({
      fill: "var(--foreground)",
      r: 4,
      stroke: "var(--card)",
      strokeWidth: 2,
    });
    expect(hollowInkDot).toStrictEqual({
      fill: "var(--card)",
      r: 4,
      stroke: "var(--foreground)",
      strokeWidth: 2,
    });
  });
});
