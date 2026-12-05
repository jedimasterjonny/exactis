import type { ComponentProps } from "react";

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { CmaMode } from "@/data/cma";
import type { Sources } from "@/data/household";

import { derivedSet } from "@/data/cma";
import { bnyCma, bnyMappings, cma, mappings } from "@/data/cma.fixture";
import { curve } from "@/data/inflation.fixture";
import { planRate, resultsOf } from "@/data/rates";
import { targets, targetsUnder } from "@/data/targets.fixture";
import { formatPercent } from "@/lib/money";
import { worksheet } from "@/test/dom";

import { CmaWorksheet } from "./cma-worksheet";

// The worksheet's name.
const sheet = "CMA-derived rates, worked out";

// The body's own sources, as the store would keep them.
const sources: Sources = {
  bny: null,
  bnyMappings: [],
  cma: { latest: cma, previous: null },
  cmaMode: "blackrock",
  curve,
  deductions: { dividends: 0.02, fees: 0.002 },
  mappings,
  targets,
};

// Expected formatted Return, Growth, Dividend yield, and Real return
// rows derived directly from derivedSet for any dual-ready CMA mode.
function expectedTotalsFor(mode: CmaMode): string[][] {
  const derived = derivedSet(
    {
      ...sources,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cmaMode: mode,
    },
    null,
  );
  if ("short" in derived) {
    throw new Error(derived.short);
  }
  const results = resultsOf(
    derived.rates,
    derived.allocation,
    derived.rebalancing,
  );
  return [
    [
      "Return",
      formatPercent(results.nominal.stocks),
      formatPercent(results.nominal.bonds),
      formatPercent(results.nominal.portfolio),
    ],
    [
      "Growth",
      formatPercent(results.growth.stocks),
      formatPercent(results.growth.bonds),
      formatPercent(results.growth.portfolio),
    ],
    [
      "Dividend yield",
      formatPercent(results.yield.stocks),
      "—",
      formatPercent(results.yield.portfolio),
    ],
    [
      "Real return",
      formatPercent(results.real.stocks),
      formatPercent(results.real.bonds),
      formatPercent(results.real.portfolio),
    ],
  ];
}

// The body over the reference household's sources, August's vintage,
// the first of September's curve, its target allocation and mappings,
// and 0.20% of fees and a 2% yield, with no fields at its head, and
// with what is given in their place.
function renderSheet(
  given: Partial<ComponentProps<typeof CmaWorksheet>> = {},
): void {
  render(
    <CmaWorksheet
      before={null}
      cma={{ latest: cma, previous: null }}
      curve={curve}
      deductions={{ dividends: 0.02, fees: 0.002 }}
      fields={null}
      mappings={mappings}
      split={null}
      targets={targets}
      {...given}
    />,
  );
}

describe("CmaWorksheet", () => {
  // Four fifths in stocks blending to 8.044% and a fifth in bonds to
  // 4.466%, with 0.015 of a point of hedging on bonds, less 0.20% of
  // fees, 7.84% and 4.25%, which blend to 7.13%; rebalancing earns 0.205
  // of a point within stocks and 0.020 within bonds, and the portfolio
  // those in four fifths and a fifth and 0.231 between the two, 0.398,
  // so it returns 7.52%, which is the plan rate. Stocks' 2% yield leaves
  // 5.84% of growth, a fifth of which the portfolio holds none of, and
  // the portfolio's growth carries the rebalancing, so its growth and
  // yield still add up; over the curve's 2.95% the three come to 4.75%,
  // 1.26% and 4.44%. Every other portfolio figure is the sleeves' in
  // four fifths and a fifth.
  it("works the vintage out by the target allocation down to the real return, a column a sleeve and one for the portfolio", () => {
    renderSheet();

    expect(
      within(screen.getByRole("table", { name: sheet }))
        .getAllByRole("columnheader")
        .map((heading) => heading.textContent),
    ).toStrictEqual(["Stocks", "Bonds", "Portfolio"]);
    expect(worksheet(sheet)).toStrictEqual([
      ["Target weight", "80.00%", "20.00%", "100.00%"],
      ["Blended 20y GBP return", "8.044%", "4.466%", "7.328%"],
      ["GBP-hedging adjustment", "—", "−0.015pp", "−0.003pp"],
      ["Fee drag", "−0.200pp", "−0.200pp", "−0.200pp"],
      ["Rebalancing", "0.205pp", "0.020pp", "0.398pp"],
      ["Return", "7.84%", "4.25%", "7.52%"],
      ["Growth", "5.84%", "4.25%", "5.92%"],
      ["Dividend yield", "2.00%", "—", "1.60%"],
      ["Real return", "4.75%", "1.26%", "4.44%"],
    ]);
  });

  it("says beneath the real return the inflation it is over, and beneath no other row anything", () => {
    renderSheet();

    const row = (name: string): HTMLElement =>
      screen.getByRole("rowheader", { name });

    expect(row("Blended 20y GBP return")).not.toHaveAccessibleDescription();
    expect(row("Return")).not.toHaveAccessibleDescription();
    expect(row("Real return")).toHaveAccessibleDescription(
      "Over 2.95% inflation",
    );
  });

  // A vintage pulled before its volatilities were read gives no risk to
  // work the rebalancing from, so the row is left out and the return is
  // the blend alone, 7.13%, as the plan then runs.
  it("leaves the rebalancing out while the vintage gives no risk, the return the blend alone", () => {
    renderSheet({
      cma: {
        latest: {
          asOf: cma.asOf,
          assets: cma.assets.map(({ name, rate, sleeve }) => ({
            name,
            rate,
            sleeve,
          })),
          vintage: cma.vintage,
        },
        previous: null,
      },
    });

    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();
    expect(worksheet(sheet)).toContainEqual([
      "Return",
      "7.84%",
      "4.25%",
      "7.13%",
    ]);
  });

  // All in equities, bonds stand in at hedged global bonds and weigh
  // nothing, so their column is the class's own and the portfolio is
  // stocks alone, earning by rebalancing what stocks earn within
  // themselves and nothing between the sleeves; the hedging the class
  // makes moves nothing held, so there is no hedging row.
  it("works bonds out at the class standing in for them when nothing in the target allocation blends into them", () => {
    renderSheet({ targets: targetsUnder("Equity") });

    expect(worksheet(sheet)).toStrictEqual([
      ["Target weight", "100.00%", "0.00%", "100.00%"],
      ["Blended 20y GBP return", "8.044%", "4.563%", "8.044%"],
      ["Fee drag", "−0.200pp", "−0.200pp", "−0.200pp"],
      ["Rebalancing", "0.205pp", "0.000pp", "0.205pp"],
      ["Return", "7.84%", "4.34%", "8.05%"],
      ["Growth", "5.84%", "4.34%", "6.05%"],
      ["Dividend yield", "2.00%", "—", "2.00%"],
      ["Real return", "4.75%", "1.35%", "4.95%"],
    ]);
  });

  // All in bonds, stocks have no yield to pay, so the portfolio's is
  // nothing, and rebalancing earns the 0.020 of a point bonds earn
  // within themselves.
  it("dashes stocks, yield and all, when nothing blends into them", () => {
    renderSheet({ targets: targetsUnder("Bonds") });

    expect(worksheet(sheet)).toStrictEqual([
      ["Target weight", "0.00%", "100.00%", "100.00%"],
      ["Blended 20y GBP return", "—", "4.466%", "4.466%"],
      ["GBP-hedging adjustment", "—", "−0.015pp", "−0.015pp"],
      ["Fee drag", "—", "−0.200pp", "−0.200pp"],
      ["Rebalancing", "—", "0.020pp", "0.020pp"],
      ["Return", "—", "4.25%", "4.27%"],
      ["Growth", "—", "4.25%", "4.27%"],
      ["Dividend yield", "—", "—", "0.00%"],
      ["Real return", "—", "1.26%", "1.28%"],
    ]);
  });

  it("dashes the real return before a curve is pulled", () => {
    renderSheet({ curve: null });

    expect(worksheet(sheet).at(-1)).toStrictEqual([
      "Real return",
      "—",
      "—",
      "—",
    ]);
    expect(
      screen.getByRole("rowheader", { name: "Real return" }),
    ).toHaveAccessibleDescription("Once a BoE curve is pulled");
  });

  // Each category under the sleeve its class blends into, in the file's
  // order. FTSE USA asks for nothing and has no class, so it blends
  // into neither and is left out; FTSE All-Share asks for nothing too,
  // and is muted under stocks.
  it("lays every category's share of the whole beneath the worksheet under the sleeve it blends into, a share of nothing muted", () => {
    renderSheet();

    const weights = screen.getByRole("region", { name: "Target weights" });
    const stocks = within(weights).getByRole("group", { name: "Stocks" });
    const terms = within(stocks).getAllByRole("term");
    const shares = within(stocks).getAllByRole("definition");

    expect(terms.map((term) => term.textContent)).toStrictEqual([
      "FTSE Global All Cap ex-UK",
      "Global emerging markets",
      "UK equity",
      "Global small cap",
      "FTSE All-Share",
    ]);
    expect(
      within(within(weights).getByRole("group", { name: "Bonds" }))
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toStrictEqual([
      "Global bonds, hedged",
      "Index-linked gilts",
      "Short-dated gilts",
    ]);
    expect(shares[0]).toHaveTextContent("48.00%");
    expect(shares[0]).not.toHaveClass("text-muted-foreground");
    expect(shares[4]).toHaveTextContent("0.00%");
    expect(shares[4]).toHaveClass("text-muted-foreground");
    expect(terms[4]).toHaveClass("text-muted-foreground");
  });

  // The glide path holds 85% in stocks now: the sleeves blend as they
  // did, and the portfolio holds them at 85/15, coming to the plan rate
  // the plan grows at now. FTSE Global All Cap ex-UK's 48% of a
  // four-fifths sleeve is 51% of an 85% one, and global bonds' 14% of a
  // fifth is 10.5% of 15%. What moved is read at 85/15 too.
  it("works the vintage out at the glide path's split now, scaling each category's share with its sleeve's", () => {
    const split = { stocks: 0.85 };
    const derived = derivedSet(sources, split);
    const planRateNow =
      "short" in derived
        ? null
        : formatPercent(
            planRate(derived.rates, derived.allocation, derived.rebalancing),
          );
    renderSheet({
      before: {
        savedOn: "2026-09-01",
        sources: { ...sources, deductions: { dividends: 0.02, fees: 0.001 } },
      },
      split,
    });

    const rows = worksheet(sheet);
    const weights = screen.getByRole("region", { name: "Glide path weights" });

    expect(rows[0]).toStrictEqual([
      "Glide path weight",
      "85.00%",
      "15.00%",
      "100.00%",
    ]);
    expect(rows.find(([label]) => label === "Return")?.[3]).toBe(planRateNow);
    expect(
      within(
        within(weights).getByRole("group", { name: "Stocks" }),
      ).getAllByRole("definition")[0],
    ).toHaveTextContent("51.00%");
    expect(
      within(
        within(weights).getByRole("group", { name: "Bonds" }),
      ).getAllByRole("definition")[0],
    ).toHaveTextContent("10.50%");
    expect(
      worksheet(
        "What moved the rates, worked out",
        screen.getByRole("region", { name: "What moved since 1 Sep 2026" }),
      ).at(-1),
    ).toStrictEqual(["Now", planRateNow, "2.95%", expect.any(String)]);
  });

  // On the first of September the fees were a tenth of a point less, so
  // the plan rate was 7.62% where it is 7.52% now, each with the 0.398
  // of a point rebalancing earns, 4.54% real where it is 4.44%, at the
  // same 2.95% of inflation.
  it("lays out what moved the rates since the household stood a while ago, adding up down the columns", () => {
    renderSheet({
      before: {
        savedOn: "2026-09-01",
        sources: { ...sources, deductions: { dividends: 0.02, fees: 0.001 } },
      },
    });

    const moved = screen.getByRole("region", {
      name: "What moved since 1 Sep 2026",
    });

    expect(worksheet("What moved the rates, worked out", moved)).toStrictEqual([
      ["Then", "7.62%", "2.95%", "4.54%"],
      ["Fees and yield", "−0.10pp", "0.00pp", "−0.10pp"],
      ["Now", "7.52%", "2.95%", "4.44%"],
    ]);
  });

  // Since the first of September UK cash has gone from the vintage and
  // short-dated gilts have been mapped onto global aggregate bonds
  // instead: the vintage alone leaves the gilts on a class it no longer
  // prices, so the two are one row.
  it("names the sources a step takes together, where the first alone derives no rates", () => {
    const gilts = targets.categories.find(
      ({ name }) => name === "Short-dated gilts",
    );
    renderSheet({
      before: { savedOn: "2026-09-01", sources },
      cma: {
        latest: {
          ...cma,
          assets: cma.assets.filter(({ name }) => name !== "UK cash"),
        },
        previous: cma,
      },
      mappings: mappings.map((mapping) =>
        mapping.category === gilts?.id
          ? { ...mapping, asset: "Global aggregate bonds" }
          : mapping,
      ),
    });

    expect(
      screen.getByRole("rowheader", {
        name: "BlackRock CMA and Target allocation",
      }),
    ).toBeInTheDocument();
  });

  it("says nothing has moved the rates where no source has changed", () => {
    renderSheet({ before: { savedOn: "2026-09-01", sources } });

    expect(
      screen.getByRole("region", { name: "What moved since 1 Sep 2026" }),
    ).toHaveTextContent("Nothing has moved the rates since 1 Sep 2026.");
    expect(
      screen.queryByRole("table", { name: "What moved the rates, worked out" }),
    ).not.toBeInTheDocument();
  });

  it("leaves out what moved where the sources then derived no rates, or there are none to compare", () => {
    renderSheet({
      before: { savedOn: "2026-09-01", sources: { ...sources, cma: null } },
    });

    expect(
      screen.queryByRole("region", { name: /^What moved/ }),
    ).not.toBeInTheDocument();
  });

  it("sets the fields it is given at its head", () => {
    renderSheet({ fields: <span>The deductions</span> });

    expect(screen.getByText("The deductions")).toBeInTheDocument();
  });

  it("says nothing has been pulled before a vintage is", () => {
    renderSheet({ cma: null });

    expect(screen.getByText("No CMA pulled yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says nothing is worked out before there is a target allocation", () => {
    renderSheet({ targets: null });

    expect(screen.getByText("No target allocation yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Upload a portfolio file on Portfolio, or sync it on the Target allocation tab.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says what keeps the vintage from being blended, in the caution tone", () => {
    renderSheet({ mappings: mappings.slice(1) });

    expect(screen.getByRole("note")).toHaveTextContent(
      "The CMA cannot be blended yetFTSE Global All Cap ex-UK has no BlackRock CMA class. Fix it on the Target allocation tab.",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("works out BNY 10y mode with inflation re-expression, dashes curve-dependent rows when unpulled, and handles empty/caution states", () => {
    const { rerender } = render(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );

    const rows = worksheet(sheet);
    expect(rows.map(([label]) => label)).toStrictEqual([
      "Target weight",
      "Blended 10y GBP return",
      "Inflation horizon (10y → 20y)",
      "Fee drag",
      "Rebalancing",
      "Return",
      "Growth",
      "Dividend yield",
      "Real return",
    ]);
    expect(rows.slice(5)).toStrictEqual(expectedTotalsFor("bny"));
    expect(
      screen.getByRole("rowheader", { name: "Inflation horizon (10y → 20y)" }),
    ).toHaveAccessibleDescription(
      "Keeps BNY's real return intact from 2.92% (10y) to 2.95% (20y) inflation",
    );
    expect(
      screen.getByRole("region", { name: "Sources compared" }),
    ).toBeInTheDocument();

    // Without a BoE curve, dashes Inflation horizon, Rebalancing,
    // Return, Growth, and Real return while keeping 10y blend, fees,
    // and dividend yield.
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="bny"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    const noCurveRows = worksheet(sheet);
    expect(noCurveRows[2]).toStrictEqual([
      "Inflation horizon (10y → 20y)",
      "—",
      "—",
      "—",
    ]);
    expect(noCurveRows[4]).toStrictEqual(["Rebalancing", "—", "—", "—"]);
    expect(noCurveRows[5]).toStrictEqual(["Return", "—", "—", "—"]);
    expect(noCurveRows[6]).toStrictEqual(["Growth", "—", "—", "—"]);
    expect(noCurveRows[7]).toStrictEqual([
      "Dividend yield",
      "2.00%",
      "—",
      "1.60%",
    ]);
    expect(noCurveRows[8]).toStrictEqual(["Real return", "—", "—", "—"]);

    // Unrisked BNY omits rebalancing both with and without curve.
    const unriskedBny = {
      asOf: bnyCma.asOf,
      assets: bnyCma.assets.map(({ name, rate, sleeve }) => ({
        name,
        rate,
        sleeve,
      })),
      vintage: bnyCma.vintage,
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: unriskedBny, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="bny"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: unriskedBny, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={{ stocks: 0.85 }}
        targets={targets}
      />,
    );
    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();
    expect(worksheet(sheet)[0]?.[0]).toBe("Glide path weight");

    // Empty BNY, missing targets, and blend shortfall in BNY mode.
    rerender(
      <CmaWorksheet
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={null}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByText("No BNY CMA pulled yet")).toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={null}
      />,
    );
    expect(screen.getByText("No target allocation yet")).toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={[]}
        cma={null}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      /The CMA cannot be blended yet/,
    );
  });

  it("works out Average mode with hedged and unhedged detail, partial-risk symmetry, and curve/pull cautions", () => {
    const { rerender } = render(
      <CmaWorksheet
        before={{
          savedOn: "2026-09-01",
          sources: {
            ...sources,
            bny: { latest: bnyCma, previous: null },
            bnyMappings,
            cmaMode: "average",
          },
        }}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );

    expect(
      screen.getByRole("rowheader", { name: "Blended return" }),
    ).toHaveAccessibleDescription(
      "Mean of BlackRock (20y, hedged) and BNY (re-expressed to 20y)",
    );
    expect(worksheet(sheet).slice(4)).toStrictEqual(
      expectedTotalsFor("average"),
    );
    expect(
      within(screen.getByRole("table", { name: sheet })).getByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).toBeInTheDocument();

    // Verify section ordering: primary worksheet -> Target weights ->
    // Sources compared -> What moved.
    const headingsOrder = screen
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(headingsOrder).toStrictEqual([
      "Target weights",
      "Sources compared",
      "What moved since 1 Sep 2026",
    ]);

    // Unhedged targets and missing risk on one house omit ", hedged"
    // and omit Rebalancing.
    const unriskedBny = {
      asOf: bnyCma.asOf,
      assets: bnyCma.assets.map(({ name, rate, sleeve }) => ({
        name,
        rate,
        sleeve,
      })),
      vintage: bnyCma.vintage,
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: unriskedBny, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targetsUnder("Equity")}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Blended return" }),
    ).toHaveAccessibleDescription(
      "Mean of BlackRock (20y) and BNY (re-expressed to 20y)",
    );
    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();

    // Missing curve shows a dedicated Average caution.
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Pull a BoE curve to average BlackRock and BNY",
    );

    // Missing pulls and targets in dual-house modes.
    rerender(
      <CmaWorksheet
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={null}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={[]}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByText("No CMAs pulled yet")).toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={[]}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByText("No CMA pulled yet")).toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByText("No BNY CMA pulled yet")).toBeInTheDocument();

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={null}
      />,
    );
    expect(screen.getByText("No target allocation yet")).toBeInTheDocument();
  });

  it("works out Lower of the two with calm winning-house note (BNY, BlackRock, glide now, exact tie) and cautions", () => {
    const { rerender } = render(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BNY at \d+\.\d{2}% real, against BlackRock's 4\.44%\.$/,
    );
    expect(
      screen.getByRole("rowheader", { name: "Blended 10y GBP return" }),
    ).toBeInTheDocument();
    expect(worksheet(sheet).slice(5)).toStrictEqual(expectedTotalsFor("lower"));

    // With glide path, includes "now".
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={{ stocks: 0.85 }}
        targets={targets}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BNY at \d+\.\d{2}% real now, against BlackRock's \d+\.\d{2}%\.$/,
    );

    // When BlackRock is lower, renders BlackRock rows and omits
    // Rebalancing if BNY lacks risk.
    const higherUnriskedBny = {
      asOf: bnyCma.asOf,
      assets: bnyCma.assets.map(({ name, rate, sleeve }) => ({
        name,
        rate: rate + 0.05,
        sleeve,
      })),
      vintage: bnyCma.vintage,
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: higherUnriskedBny, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BlackRock at \d+\.\d{2}% real, against BNY's \d+\.\d{2}%\.$/,
    );
    expect(
      screen.getByRole("rowheader", { name: "Blended 20y GBP return" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();

    // Symmetrically, when BNY is lower and BlackRock lacks risk, BNY
    // rows omit Rebalancing so both houses were compared on equal footing.
    const unriskedBlackRock = {
      asOf: cma.asOf,
      assets: cma.assets.map(({ name, rate, sleeve }) => ({
        name,
        rate,
        sleeve,
      })),
      vintage: cma.vintage,
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: unriskedBlackRock, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Blended 10y GBP return" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("table", { name: sheet })).queryByRole(
        "rowheader",
        { name: "Rebalancing" },
      ),
    ).not.toBeInTheDocument();

    // Exact tie breaks in favour of BlackRock with tie copy.
    const sameCurve = {
      asOf: curve.asOf,
      implied: { 5: 0.03, 10: 0.03, 20: 0.03, 30: 0.03 },
    };
    const flatCma = {
      asOf: cma.asOf,
      assets: [
        {
          name: "UK large cap equities",
          rate: 0.07,
          sleeve: "stocks" as const,
        },
      ],
      vintage: cma.vintage,
    };
    const flatBny = {
      asOf: bnyCma.asOf,
      assets: [{ name: "UK Equity", rate: 0.07, sleeve: "stocks" as const }],
      vintage: bnyCma.vintage,
    };
    const oneTarget = {
      categories: [
        {
          classes: ["Equity"],
          id: "uk",
          isImplemented: true,
          name: "UK equity",
          share: 1,
          value: 1000,
        },
      ],
      importedOn: targets.importedOn,
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: flatBny, previous: null }}
        bnyMappings={[{ asset: "UK Equity", category: "uk" }]}
        cma={{ latest: flatCma, previous: null }}
        cmaMode="lower"
        curve={{
          ...sameCurve,
          // Date on/after Feb 2030 so 10y and 20y inflation match identically.
          asOf: "2030-03-01",
        }}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={[{ asset: "UK large cap equities", category: "uk" }]}
        split={null}
        targets={oneTarget}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BlackRock \(both give \d+\.\d{2}% real\)\.$/,
    );

    // Exact tie with a glide path carries "now".
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: flatBny, previous: null }}
        bnyMappings={[{ asset: "UK Equity", category: "uk" }]}
        cma={{ latest: flatCma, previous: null }}
        cmaMode="lower"
        curve={{ ...sameCurve, asOf: "2030-03-01" }}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={[{ asset: "UK large cap equities", category: "uk" }]}
        split={{ stocks: 1 }}
        targets={oneTarget}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BlackRock \(both give \d+\.\d{2}% real now\)\.$/,
    );

    // Distinct values that format identically at 2dp fall back to 3dp.
    const nearTieBny = {
      ...flatBny,
      assets: [{ name: "UK Equity", rate: 0.06997, sleeve: "stocks" as const }],
    };
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: nearTieBny, previous: null }}
        bnyMappings={[{ asset: "UK Equity", category: "uk" }]}
        cma={{ latest: flatCma, previous: null }}
        cmaMode="lower"
        curve={{ ...sameCurve, asOf: "2030-03-01" }}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={[{ asset: "UK large cap equities", category: "uk" }]}
        split={null}
        targets={oneTarget}
      />,
    );
    expect(screen.getAllByRole("paragraph")[0]).toHaveTextContent(
      /^Using BNY at \d+\.\d{3}% real, against BlackRock's \d+\.\d{3}%\.$/,
    );

    // Missing curve and blend shortfall cautions in Lower mode.
    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Pull a BoE curve to compare BlackRock and BNY",
    );

    rerender(
      <CmaWorksheet
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        fields={null}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      /The CMA cannot be blended yet/,
    );
  });
});
