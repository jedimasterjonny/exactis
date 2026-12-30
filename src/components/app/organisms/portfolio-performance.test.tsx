import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  PortfolioIrr,
  PortfolioIrrUnavailableReason,
  PortfolioPerformance as PortfolioPerformanceData,
} from "@/data/portfolio";

import { PerformanceChart } from "@/components/app/organisms/performance-chart";

import { PortfolioPerformance } from "./portfolio-performance";

vi.mock("@/components/app/organisms/performance-chart", { spy: true });

const readyGbpIrr: PortfolioIrr = {
  currency: "GBP",
  kind: "ready",
  rate: 0.0842,
  since: "2022-04-06",
};

const twoMonthPerformance: PortfolioPerformanceData = {
  fxStatus: { kind: "none" },
  isTruncatedHistory: false,
  points: [
    {
      date: "2026-08-31",
      gain: 5000,
      invested: 50_000,
      isPartialMonth: false,
      month: { month: 7, year: 2026 },
      value: 55_000,
    },
    {
      date: "2026-09-25",
      gain: 10_000,
      invested: 50_000,
      isPartialMonth: true,
      month: { month: 8, year: 2026 },
      value: 60_000,
    },
  ],
  summary: {
    asOf: "2026-09-25",
    currentValue: 60_000,
    returnRate: 0.2,
    totalGrowth: 10_000,
    totalInvested: 50_000,
  },
  unpricedSecurities: [],
};

describe("PortfolioPerformance", () => {
  beforeEach(() => {
    vi.mocked(PerformanceChart).mockReturnValue(<></>);
  });

  it("renders the empty state without KPI tiles or provenance footer when no points exist", () => {
    render(
      <PortfolioPerformance
        irr={{ kind: "unavailable", reason: "no-transactions" }}
        label="Sect. IX.ii"
        performance={{
          fxStatus: { kind: "none" },
          isTruncatedHistory: false,
          points: [],
          summary: null,
          unpricedSecurities: [],
        }}
      />,
    );

    const card = screen.getByRole("region", { name: "Performance" });
    expect(within(card).getByText("Sect. IX.ii")).toBeInTheDocument();
    expect(
      within(card).getByText("No performance history yet"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Total invested")).not.toBeInTheDocument();
    expect(screen.queryByText("Return (IRR)")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Counts every securities and cash account/u),
    ).not.toBeInTheDocument();
  });

  it("renders KPI tiles and the short-history empty state when only one month exists", () => {
    const oneMonth: PortfolioPerformanceData = {
      ...twoMonthPerformance,
      points: twoMonthPerformance.points.slice(0, 1),
      summary: {
        asOf: "2026-08-31",
        currentValue: 55_000,
        returnRate: null,
        totalGrowth: 5000,
        totalInvested: 0,
      },
    };
    const { container } = render(
      <PortfolioPerformance
        irr={{ kind: "unavailable", reason: "needs-more-than-one-day" }}
        label="Sect. IX.ii"
        performance={oneMonth}
      />,
    );

    expect(screen.getByText("Total invested")).toBeInTheDocument();
    expect(within(container).getByText("£0")).toBeInTheDocument();
    expect(screen.getByText("Total growth")).toBeInTheDocument();
    expect(screen.getByText("+£5,000")).toBeInTheDocument();
    expect(screen.getByText("Value less net invested")).toBeInTheDocument();
    expect(screen.getByText("Current value")).toBeInTheDocument();
    expect(screen.getByText("£55,000")).toBeInTheDocument();
    expect(
      screen.getByText("As of 31 Aug 2026 · all accounts"),
    ).toBeInTheDocument();
    expect(screen.getByText("Return (IRR)")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("Needs more than one day")).toBeInTheDocument();
    expect(
      screen.getByText("Not enough history to plot yet"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The chart appears once history spans at least two months.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("application")).not.toBeInTheDocument();
  });

  it("renders KPI tiles (including negative growth and return), linked monthly chart, ECB provenance, and truncation note with zero cautions when healthy", () => {
    vi.mocked(PerformanceChart).mockRestore();
    const { rerender } = render(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: { ecbAsOf: "2026-09-24", kind: "ecb" },
          isTruncatedHistory: true,
        }}
      />,
    );

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByText("£50,000")).toBeInTheDocument();
    expect(screen.getByText("+£10,000")).toBeInTheDocument();
    expect(screen.getByText("+20.00% on net invested")).toBeInTheDocument();
    expect(screen.getByText("£60,000")).toBeInTheDocument();
    expect(
      screen.getByText("As of 25 Sep 2026 · all accounts"),
    ).toBeInTheDocument();
    expect(screen.getByText("Return (IRR)")).toBeInTheDocument();
    expect(screen.getByText("8.42%")).toBeInTheDocument();
    expect(screen.getByText("Annualised since 6 Apr 2022")).toBeInTheDocument();

    const chart = screen.getByRole("application", {
      name: "Monthly amount invested against total portfolio value",
    });
    expect(chart).toHaveAccessibleDescription(
      "Monthly net deposits and deliveries against total portfolio value across all accounts, including retired",
    );
    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toContain(
      "Counts every securities and cash account, including retired ones. Foreign holdings use ECB reference rates to 24 Sep 2026.",
    );
    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toContain(
      "The chart shows the latest 100 years; the totals above include all history.",
    );

    rerender(
      <PortfolioPerformance
        irr={{
          currency: "USD",
          kind: "ready",
          rate: -0.024,
          since: "2024-01-15",
        }}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          summary: {
            asOf: "2026-09-25",
            currentValue: 47_000,
            returnRate: -0.06,
            totalGrowth: -3000,
            totalInvested: 50_000,
          },
        }}
      />,
    );

    expect(screen.getByText("−£3,000")).toBeInTheDocument();
    expect(screen.getByText("−6.00% on net invested")).toBeInTheDocument();
    expect(screen.getByText("£47,000")).toBeInTheDocument();
    expect(screen.getByText("−2.40%")).toBeInTheDocument();
    expect(
      screen.getByText("Annualised since 15 Jan 2024 · in USD"),
    ).toBeInTheDocument();
  });

  it("formats extreme, boundary, and every unavailable IRR state in the Return (IRR) tile", () => {
    const [firstRate, ...restRates] = [
      [0, "0.00%"],
      [-0.000_04, "0.00%"],
      [-1, "−100.00%"],
      [15.4089, "1,540.89%"],
      [99.9999, "9,999.99%"],
      [150, ">9,999.99%"],
    ] as const;

    const { rerender } = render(
      <PortfolioPerformance
        irr={{
          currency: "GBP",
          kind: "ready",
          rate: firstRate[0],
          since: "2026-09-10",
        }}
        label="Sect. IX.ii"
        performance={twoMonthPerformance}
      />,
    );
    expect(screen.getByText(firstRate[1])).toBeInTheDocument();
    expect(
      screen.getByText("Annualised since 10 Sep 2026"),
    ).toBeInTheDocument();

    for (const [rate, expected] of restRates) {
      rerender(
        <PortfolioPerformance
          irr={{ currency: "GBP", kind: "ready", rate, since: "2026-09-10" }}
          label="Sect. IX.ii"
          performance={twoMonthPerformance}
        />,
      );
      expect(screen.getByText(expected)).toBeInTheDocument();
      expect(
        screen.getByText("Annualised since 10 Sep 2026"),
      ).toBeInTheDocument();
    }

    const unavailableCases: readonly (readonly [
      PortfolioIrrUnavailableReason,
      string,
    ])[] = [
      ["no-transactions", "No transactions yet"],
      ["no-cash-flows", "No cash flows yet"],
      ["needs-more-than-one-day", "Needs more than one day"],
      ["missing-fx", "Missing FX rate"],
      ["no-rate-fits", "No rate fits"],
    ];

    for (const [reason, expectedCaption] of unavailableCases) {
      rerender(
        <PortfolioPerformance
          irr={{ kind: "unavailable", reason }}
          label="Sect. IX.ii"
          performance={twoMonthPerformance}
        />,
      );
      expect(screen.getByText("—")).toBeInTheDocument();
      expect(screen.getByText(expectedCaption)).toBeInTheDocument();
    }
  });

  it("surfaces unpriced security cautions with singular/plural grammar for 1, 2, 3, and >3 names", () => {
    const { rerender } = render(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          unpricedSecurities: ["Alpha Fund"],
        }}
      />,
    );

    expect(screen.getByText("Missing historical prices")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Alpha Fund lacked quotes on one or more valuation dates and is valued at £0 where missing.",
      ),
    ).toBeInTheDocument();

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          unpricedSecurities: ["Alpha Fund", "Beta ETF"],
        }}
      />,
    );

    expect(
      screen.getByText(
        "Alpha Fund and Beta ETF lacked quotes on one or more valuation dates and are valued at £0 where missing.",
      ),
    ).toBeInTheDocument();

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          unpricedSecurities: ["Alpha Fund", "Beta ETF", "Delta Trust"],
        }}
      />,
    );

    expect(
      screen.getByText(
        "Alpha Fund, Beta ETF and Delta Trust lacked quotes on one or more valuation dates and are valued at £0 where missing.",
      ),
    ).toBeInTheDocument();

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          unpricedSecurities: [
            "Alpha Fund",
            "Beta ETF",
            "Delta Trust",
            "Gamma Bond",
          ],
        }}
      />,
    );

    expect(
      screen.getByText(
        "4 securities lacked quotes on one or more valuation dates and are valued at £0 where missing.",
      ),
    ).toBeInTheDocument();
  });

  it("surfaces every FX fallback caution variant and partial/absent ECB provenance accurately", () => {
    const { rerender } = render(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: null,
            fallbackCurrencies: ["USD"],
            isEcbUnavailable: true,
            kind: "fallback",
            latestTxFxDate: "2026-09-10",
            missingCurrencies: [],
          },
        }}
      />,
    );

    expect(
      screen.getByText("ECB exchange rates unavailable"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "USD positions use transaction exchange rates (latest 10 Sep 2026) instead of ECB reference rates.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toContain(
      "Counts every securities and cash account, including retired ones.",
    );

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: null,
            fallbackCurrencies: ["USD"],
            isEcbUnavailable: true,
            kind: "fallback",
            latestTxFxDate: "2026-09-10",
            missingCurrencies: ["XYZ"],
          },
        }}
      />,
    );

    expect(
      screen.getByText(
        "USD positions use transaction exchange rates (latest 10 Sep 2026) instead of ECB reference rates. No GBP exchange rate is available for XYZ, so those positions are valued at £0.",
      ),
    ).toBeInTheDocument();

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: null,
            fallbackCurrencies: [],
            isEcbUnavailable: true,
            kind: "fallback",
            latestTxFxDate: null,
            missingCurrencies: ["USD"],
          },
        }}
      />,
    );

    expect(
      screen.getByText(
        "No GBP exchange rate is available for USD, so those positions are valued at £0.",
      ),
    ).toBeInTheDocument();

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: "2026-09-25",
            fallbackCurrencies: ["TWD"],
            isEcbUnavailable: false,
            kind: "fallback",
            latestTxFxDate: "2026-09-12",
            missingCurrencies: ["XYZ"],
          },
        }}
      />,
    );

    expect(screen.getByText("Missing exchange rates")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No GBP exchange rate is available for XYZ, so those positions are valued at £0. Transaction exchange rates (latest 12 Sep 2026) are used for TWD.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toContain(
      "Counts every securities and cash account, including retired ones. ECB-published currencies use ECB reference rates to 25 Sep 2026.",
    );

    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: "2026-09-25",
            fallbackCurrencies: [],
            isEcbUnavailable: false,
            kind: "fallback",
            latestTxFxDate: null,
            missingCurrencies: ["XYZ"],
          },
        }}
      />,
    );

    expect(
      screen.getByText(
        "No GBP exchange rate is available for XYZ, so those positions are valued at £0.",
      ),
    ).toBeInTheDocument();

    // Non-ECB-only portfolio: ecbAsOf is null, so footer omits the ECB reference line.
    rerender(
      <PortfolioPerformance
        irr={readyGbpIrr}
        label="Sect. IX.ii"
        performance={{
          ...twoMonthPerformance,
          fxStatus: {
            ecbAsOf: null,
            fallbackCurrencies: ["TWD"],
            isEcbUnavailable: false,
            kind: "fallback",
            latestTxFxDate: "2026-09-12",
            missingCurrencies: [],
          },
        }}
      />,
    );

    expect(
      screen.getByText("Using transaction exchange rates"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Transaction exchange rates (latest 12 Sep 2026) are used for TWD, which the ECB does not publish.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toContain(
      "Counts every securities and cash account, including retired ones.",
    );
  });
});
