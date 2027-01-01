// @vitest-environment node
import { describe, expect, it } from "vitest";

import { bnyCma, cma } from "@/data/cma.fixture";

import { cmaPullToast, cmaVintageCaption, houseTitle } from "./cma-copy";

describe("houseTitle", () => {
  it("pairs each house label with its assumption horizon", () => {
    expect(houseTitle("blackrock")).toBe("BlackRock (20y)");
    expect(houseTitle("bny")).toBe("BNY (10y)");
  });
});

describe("cmaPullToast", () => {
  it("builds failure and success toast copy for BlackRock and BNY pulls", () => {
    const blackrock = cmaPullToast("blackrock");
    const bny = cmaPullToast("bny");

    expect(blackrock.failure).toBe("BlackRock CMA not pulled");
    expect(blackrock.success(cma)).toStrictEqual({
      description: "August 2026, data as of 30 Jun 2026",
      title: "BlackRock CMA pulled",
    });

    expect(bny.failure).toBe("BNY CMA not pulled");
    expect(bny.success(bnyCma)).toStrictEqual({
      description: "2026 edition, updated 27 Jan 2026",
      title: "BNY CMA pulled",
    });
  });
});

describe("cmaVintageCaption", () => {
  it("formats short vintage captions with bare days or dated relative ages", () => {
    expect(cmaVintageCaption("blackrock", cma)).toBe(
      "Aug 2026, data 30 Jun 2026",
    );
    expect(cmaVintageCaption("bny", bnyCma)).toBe(
      "2026 edition, updated 27 Jan 2026",
    );
    expect(cmaVintageCaption("blackrock", cma, "2026-09-08")).toBe(
      "Aug 2026, data 30 Jun 2026 · 70 days old",
    );
    expect(cmaVintageCaption("bny", bnyCma, "2026-09-08")).toBe(
      "2026 edition, updated 27 Jan 2026 · 224 days old",
    );
    expect(
      cmaVintageCaption("bny", { ...bnyCma, asOf: "2026-11-15" }, "2026-10-26"),
    ).toBe("2026 edition, updated 15 Nov 2026");
  });
});
