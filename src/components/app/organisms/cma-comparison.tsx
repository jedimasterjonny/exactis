"use client";

import type { JSX } from "react";

import { useId } from "react";

import type {
  CmaHouse,
  CmaMode,
  ComparedHouses,
  Deductions,
  Mapping,
  Vintages,
} from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Allocation, Rates } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { Note } from "@/components/app/atoms/note";
import { Worksheet } from "@/components/app/atoms/worksheet";
import { Button } from "@/components/kit/button";
import { comparedHousesOf } from "@/data/cma";
import { resultsOf } from "@/data/rates";
import { formatPercent, formatPoints, formatSignedPoints } from "@/lib/money";

interface CmaComparisonProps {
  readonly bny: null | Vintages;
  readonly bnyMappings: readonly Mapping[];
  readonly cma: null | Vintages;
  readonly cmaMode: CmaMode;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly mappings: readonly Mapping[];
  readonly onOpenTargets?: ((house: CmaHouse) => void) | undefined;
  readonly split: Allocation | null;
  readonly targets: Targets;
}

const columns = ["BlackRock", "BNY", "BNY − BR"] as const;

// Side-by-side comparison of BlackRock (20y) and BNY (10y) evaluated on
// the common twenty-year plan inflation basis with identical
// partial-risk symmetry to lowerHouseOf. Omitted while either house has
// not been pulled; renders a calm note (with a house-aware sibling jump
// button to Target allocation where a mapping or sleeve fix applies)
// when the two houses cannot yet be compared.
export function CmaComparison({
  bny,
  bnyMappings,
  cma,
  cmaMode,
  curve,
  deductions,
  mappings,
  onOpenTargets,
  split,
  targets,
}: CmaComparisonProps): JSX.Element | null {
  const id = useId();
  if (bny === null || cma === null) {
    return null;
  }
  const compared = comparedHousesOf(
    { bny, bnyMappings, cma, cmaMode, curve, deductions, mappings, targets },
    split,
  );
  if ("short" in compared) {
    if (curve === null && compared.short === "No inflation curve is pulled") {
      return (
        <section aria-labelledby={id} className="grid gap-4">
          <h3 className="label text-muted-foreground" id={id}>
            Sources compared
          </h3>
          <Note>
            Pull a BoE curve to compare BlackRock and BNY in real terms.
          </Note>
        </section>
      );
    }
    const action = jumpActionOf(compared.short, cmaMode);
    return (
      <section aria-labelledby={id} className="grid gap-4">
        <h3 className="label text-muted-foreground" id={id}>
          Sources compared
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Note>{`${compared.short}.`}</Note>
          {onOpenTargets !== undefined && action !== null && (
            <Button
              onClick={() => {
                onOpenTargets(action.house);
              }}
              size="sm"
              variant="outline"
            >
              {action.label}
            </Button>
          )}
        </div>
      </section>
    );
  }
  return (
    <section aria-labelledby={id} className="grid gap-4">
      <div className="grid gap-1">
        <h3 className="label text-muted-foreground" id={id}>
          Sources compared
        </h3>
        <p className="text-sm text-muted-foreground">
          {`BlackRock over 20y inflation (${formatPercent(compared.blackrock.horizonInflation)}), BNY over 10y inflation (${formatPercent(compared.bny.horizonInflation)})`}
        </p>
      </div>
      <Worksheet
        columns={columns}
        label="Sources compared, worked out"
        rows={[
          {
            figures:
              compared.blackrock.held.stocks.parts.length === 0
                ? ["—", "—", "—"]
                : [
                    formatPercent(compared.real.blackrock.stocks),
                    formatPercent(compared.real.bny.stocks),
                    formatSignedPoints(
                      compared.real.bny.stocks - compared.real.blackrock.stocks,
                      2,
                    ),
                  ],
            label: "Stocks real",
          },
          {
            figures:
              compared.blackrock.held.bonds.parts.length === 0
                ? ["—", "—", "—"]
                : [
                    formatPercent(compared.real.blackrock.bonds),
                    formatPercent(compared.real.bny.bonds),
                    formatSignedPoints(
                      compared.real.bny.bonds - compared.real.blackrock.bonds,
                      2,
                    ),
                  ],
            label: "Bonds real",
          },
          {
            figures: compared.hasBothRisks
              ? [
                  formatPoints(compared.rebalancing.blackrock.portfolio),
                  formatPoints(compared.rebalancing.bny.portfolio),
                  formatSignedPoints(
                    compared.rebalancing.bny.portfolio -
                      compared.rebalancing.blackrock.portfolio,
                    3,
                  ),
                ]
              : ["—", "—", "—"],
            label: "Rebalancing",
          },
          {
            detail: liveDetailOf(cmaMode, compared, deductions),
            figures: [
              formatPercent(compared.real.blackrock.portfolio),
              formatPercent(compared.real.bny.portfolio),
              formatSignedPoints(
                compared.real.bny.portfolio - compared.real.blackrock.portfolio,
                2,
              ),
            ],
            isResult: true,
            label: "Portfolio real",
          },
          {
            figures: compared.hasBothRisks
              ? [
                  formatPercent(Number(compared.volatility.blackrock)),
                  formatPercent(Number(compared.volatility.bny)),
                  formatSignedPoints(
                    Number(compared.volatility.bny) -
                      Number(compared.volatility.blackrock),
                    2,
                  ),
                ]
              : ["—", "—", "—"],
            label: "Portfolio volatility",
          },
        ]}
      />
    </section>
  );
}

// Maps a comparison shortfall to the Target allocation house and label
// that fixes it, omitting the jump for non-mapping shortfalls such as
// glide-path or stand-in bond parity gaps.
function jumpActionOf(
  short: string,
  cmaMode: CmaMode,
): null | { readonly house: CmaHouse; readonly label: string } {
  if (short.includes("BlackRock CMA")) {
    return { house: "blackrock", label: "Map BlackRock classes →" };
  }
  if (short.includes("BNY CMA")) {
    return { house: "bny", label: "Map BNY classes →" };
  }
  if (short.includes("mapped to different sleeves")) {
    return {
      house: cmaMode === "bny" ? "blackrock" : "bny",
      label: "Fix on Target allocation →",
    };
  }
  return null;
}

// Describes which CMA mode is currently live and, for multi-house
// modes, the resulting real portfolio figure or winning house.
function liveDetailOf(
  mode: CmaMode,
  compared: ComparedHouses,
  deductions: Deductions,
): string {
  switch (mode) {
    case "average": {
      const avgRates: Rates = {
        bonds:
          (compared.blackrock.gross20.bonds + compared.bny.gross20.bonds) / 2 -
          deductions.fees,
        dividends: deductions.dividends,
        inflation: compared.blackrock.planInflation,
        stocks:
          (compared.blackrock.gross20.stocks + compared.bny.gross20.stocks) /
            2 -
          deductions.fees -
          deductions.dividends,
      };
      const avgRebalancing =
        (compared.rebalancing.blackrock.portfolio +
          compared.rebalancing.bny.portfolio) /
        2;
      const avgReal = resultsOf(avgRates, compared.allocation, avgRebalancing)
        .real.portfolio;
      return `Live: Average (${formatPercent(avgReal)})`;
    }
    case "blackrock":
      return "Live: BlackRock";
    case "bny":
      return "Live: BNY";
    case "lower":
      return `Live: Lower of the two (${compared.lowerHouse === "bny" ? "BNY" : "BlackRock"} at ${formatPercent(compared.real[compared.lowerHouse].portfolio)})`;
  }
}
