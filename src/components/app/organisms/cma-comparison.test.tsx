import type { ComponentProps } from "react";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CmaHouse, ComparedHouses } from "@/data/cma";

import { comparedHousesOf } from "@/data/cma";
import { bnyCma, bnyMappings, cma, mappings } from "@/data/cma.fixture";
import { curve } from "@/data/inflation.fixture";
import { targets, targetsUnder } from "@/data/targets.fixture";
import { formatPercent, formatPoints, formatSignedPoints } from "@/lib/money";
import { worksheet } from "@/test/dom";

import { CmaComparison } from "./cma-comparison";

const sheet = "Sources compared, worked out";
const deductions = { dividends: 0.02, fees: 0.002 };

function mustCompare(): ComparedHouses {
  const result = comparedHousesOf(
    {
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cma: { latest: cma, previous: null },
      cmaMode: "blackrock",
      curve,
      deductions,
      mappings,
      targets,
    },
    null,
  );
  if ("short" in result) {
    throw new Error(result.short);
  }
  return result;
}

function renderComparison(
  given: Partial<ComponentProps<typeof CmaComparison>> = {},
): void {
  render(
    <CmaComparison
      bny={{ latest: bnyCma, previous: null }}
      bnyMappings={bnyMappings}
      cma={{ latest: cma, previous: null }}
      cmaMode="blackrock"
      curve={curve}
      deductions={deductions}
      mappings={mappings}
      split={null}
      targets={targets}
      {...given}
    />,
  );
}

describe("CmaComparison", () => {
  it("omits itself while either BNY or BlackRock has not been pulled", () => {
    const { container, rerender } = render(
      <CmaComparison
        bny={null}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="bny"
        curve={curve}
        deductions={deductions}
        mappings={[]}
        split={null}
        targets={targets}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a calm note and house-aware sibling jump button for BNY, BlackRock, and sleeve-conflict shortfalls", () => {
    const onOpenTargets = vi.fn<(house: CmaHouse) => void>();
    const { rerender } = render(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={onOpenTargets}
        split={null}
        targets={targets}
      />,
    );

    const section = screen.getByRole("region", { name: "Sources compared" });
    const bnyButton = within(section).getByRole("button", {
      name: "Map BNY classes →",
    });

    expect(section).toHaveTextContent(
      /has no BNY CMA class|have no BNY CMA class/,
    );
    expect(
      within(within(section).getByRole("paragraph")).queryByRole("button"),
    ).not.toBeInTheDocument();

    fireEvent.click(bnyButton);
    expect(onOpenTargets).toHaveBeenCalledExactlyOnceWith("bny");

    // BlackRock unmapped -> "Map BlackRock classes →" targeting blackrock.
    onOpenTargets.mockClear();
    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="bny"
        curve={curve}
        deductions={deductions}
        mappings={[]}
        onOpenTargets={onOpenTargets}
        split={null}
        targets={targets}
      />,
    );
    fireEvent.click(
      within(section).getByRole("button", { name: "Map BlackRock classes →" }),
    );
    expect(onOpenTargets).toHaveBeenCalledExactlyOnceWith("blackrock");

    // Sleeve conflict -> "Fix on Target allocation →", targeting the other
    // house in bny mode and bny otherwise.
    const ukId =
      targets.categories.find(({ name }) => name === "UK equity")?.id ?? "";
    const conflictingBny = bnyMappings.map((mapping) =>
      mapping.category === ukId
        ? { ...mapping, asset: "UK Gilt 3-5 Year" }
        : mapping,
    );
    onOpenTargets.mockClear();
    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={conflictingBny}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={onOpenTargets}
        split={null}
        targets={targets}
      />,
    );
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Fix on Target allocation →",
      }),
    );
    expect(onOpenTargets).toHaveBeenCalledExactlyOnceWith("bny");

    onOpenTargets.mockClear();
    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={conflictingBny}
        cma={{ latest: cma, previous: null }}
        cmaMode="bny"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={onOpenTargets}
        split={null}
        targets={targets}
      />,
    );
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Fix on Target allocation →",
      }),
    );
    expect(onOpenTargets).toHaveBeenCalledExactlyOnceWith("blackrock");
  });

  it("omits the jump button for glide-path and stand-in bond parity shortfalls", () => {
    const noGlobalBonds = {
      ...cma,
      assets: cma.assets.filter(
        ({ name }) => !name.startsWith("Global aggregate bonds"),
      ),
    };
    const bnyStocks = bnyCma.assets.slice(0, 5);
    const bnyStocksMatrix = (bnyCma.correlations ?? [])
      .slice(0, 5)
      .map((row) => row.slice(0, 5));
    const { rerender } = render(
      <CmaComparison
        bny={{
          latest: {
            ...bnyCma,
            assets: bnyStocks,
            correlations: bnyStocksMatrix,
          },
          previous: null,
        }}
        bnyMappings={bnyMappings}
        cma={{ latest: noGlobalBonds, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={vi.fn<(house: CmaHouse) => void>()}
        split={{ stocks: 0.8 }}
        targets={targetsUnder("Equity")}
      />,
    );

    const section = screen.getByRole("region", { name: "Sources compared" });
    expect(section).toHaveTextContent(/The glide path holds bonds/);
    expect(within(section).queryByRole("button")).not.toBeInTheDocument();

    // Stand-in bond parity shortfall (BlackRock has stand-in, BNY does not).
    rerender(
      <CmaComparison
        bny={{
          latest: {
            ...bnyCma,
            assets: bnyStocks,
            correlations: bnyStocksMatrix,
          },
          previous: null,
        }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        onOpenTargets={vi.fn<(house: CmaHouse) => void>()}
        split={null}
        targets={targetsUnder("Equity")}
      />,
    );
    expect(section).toHaveTextContent(/stand-in bond class/);
    expect(within(section).queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders a one-line note when both houses blend and no BoE curve is pulled", () => {
    renderComparison({
      curve: null,
      onOpenTargets: vi.fn<(house: CmaHouse) => void>(),
    });

    const section = screen.getByRole("region", { name: "Sources compared" });
    expect(section).toHaveTextContent(
      "Pull a BoE curve to compare BlackRock and BNY in real terms.",
    );
    expect(within(section).queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders the five-row side-by-side comparison table with matched inflation captions and live mode details", () => {
    const compared = mustCompare();

    renderComparison();

    const section = screen.getByRole("region", { name: "Sources compared" });
    expect(section).toHaveTextContent(
      `BlackRock over 20y inflation (${formatPercent(compared.blackrock.horizonInflation)}), BNY over 10y inflation (${formatPercent(compared.bny.horizonInflation)})`,
    );
    expect(
      within(screen.getByRole("table", { name: sheet }))
        .getAllByRole("columnheader")
        .map((heading) => heading.textContent),
    ).toStrictEqual(["BlackRock", "BNY", "BNY − BR"]);
    expect(worksheet(sheet)).toStrictEqual([
      [
        "Stocks real",
        formatPercent(compared.real.blackrock.stocks),
        formatPercent(compared.real.bny.stocks),
        formatSignedPoints(
          compared.real.bny.stocks - compared.real.blackrock.stocks,
          2,
        ),
      ],
      [
        "Bonds real",
        formatPercent(compared.real.blackrock.bonds),
        formatPercent(compared.real.bny.bonds),
        formatSignedPoints(
          compared.real.bny.bonds - compared.real.blackrock.bonds,
          2,
        ),
      ],
      [
        "Rebalancing",
        formatPoints(compared.rebalancing.blackrock.portfolio),
        formatPoints(compared.rebalancing.bny.portfolio),
        formatSignedPoints(
          compared.rebalancing.bny.portfolio -
            compared.rebalancing.blackrock.portfolio,
          3,
        ),
      ],
      [
        "Portfolio real",
        formatPercent(compared.real.blackrock.portfolio),
        formatPercent(compared.real.bny.portfolio),
        formatSignedPoints(
          compared.real.bny.portfolio - compared.real.blackrock.portfolio,
          2,
        ),
      ],
      [
        "Portfolio volatility",
        formatPercent(Number(compared.volatility.blackrock)),
        formatPercent(Number(compared.volatility.bny)),
        formatSignedPoints(
          Number(compared.volatility.bny) -
            Number(compared.volatility.blackrock),
          2,
        ),
      ],
    ]);
    expect(
      screen.getByRole("rowheader", { name: "Portfolio real" }),
    ).toHaveAccessibleDescription("Live: BlackRock");
  });

  it("names each live CMA mode accurately on Portfolio real, including Lower picking either house", () => {
    const { rerender } = render(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="bny"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Portfolio real" }),
    ).toHaveAccessibleDescription("Live: BNY");

    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Portfolio real" }),
    ).toHaveAccessibleDescription(/^Live: Average \(\d+\.\d{2}%\)$/);

    rerender(
      <CmaComparison
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Portfolio real" }),
    ).toHaveAccessibleDescription(
      /^Live: Lower of the two \(BNY at \d+\.\d{2}%\)$/,
    );

    const higherBny = {
      ...bnyCma,
      assets: bnyCma.assets.map((asset) => ({
        ...asset,
        rate: asset.rate + 0.05,
      })),
    };
    rerender(
      <CmaComparison
        bny={{ latest: higherBny, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="lower"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targets}
      />,
    );
    expect(
      screen.getByRole("rowheader", { name: "Portfolio real" }),
    ).toHaveAccessibleDescription(
      /^Live: Lower of the two \(BlackRock at \d+\.\d{2}%\)$/,
    );
  });

  it("dashes empty sleeves and dashes rebalancing and volatility when either house lacks risk", () => {
    const noRiskCma = {
      asOf: cma.asOf,
      assets: cma.assets.map(({ name, rate, sleeve }) => ({
        name,
        rate,
        sleeve,
      })),
      vintage: cma.vintage,
    };
    renderComparison({
      cma: { latest: noRiskCma, previous: null },
      targets: targetsUnder("Bonds"),
    });

    const rows = worksheet(sheet);
    expect(rows[0]).toStrictEqual(["Stocks real", "—", "—", "—"]);
    expect(rows[2]).toStrictEqual(["Rebalancing", "—", "—", "—"]);
    expect(rows[4]).toStrictEqual(["Portfolio volatility", "—", "—", "—"]);

    const noBondStandInCma = {
      ...noRiskCma,
      assets: noRiskCma.assets.filter(
        ({ name }) => !name.startsWith("Global aggregate bonds"),
      ),
    };
    const bnyStocksOnly = {
      ...bnyCma,
      assets: bnyCma.assets.slice(0, 5),
      correlations: (bnyCma.correlations ?? [])
        .slice(0, 5)
        .map((row) => row.slice(0, 5)),
    };
    render(
      <CmaComparison
        bny={{ latest: bnyStocksOnly, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: noBondStandInCma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={deductions}
        mappings={mappings}
        split={null}
        targets={targetsUnder("Equity")}
      />,
    );
    const tables = screen.getAllByRole("table", { name: sheet });
    expect(
      within(tables[1] ?? document.body)
        .getAllByRole("row")
        .map((row) =>
          within(row)
            .queryAllByRole("rowheader")
            .concat(within(row).queryAllByRole("cell"))
            .map((cell) => cell.textContent),
        )[2],
    ).toStrictEqual(["Bonds real", "—", "—", "—"]);
  });
});
