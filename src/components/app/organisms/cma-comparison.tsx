"use client";

import type { JSX, ReactNode } from "react";

import { useId } from "react";

import type { WorksheetRow } from "@/components/app/atoms/worksheet";
import type {
  CmaHouse,
  CmaMode,
  ComparedHouses,
  Deductions,
  Mapping,
  Vintages,
} from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Allocation } from "@/data/rates";
import type { Targets } from "@/data/targets";

import { Note } from "@/components/app/atoms/note";
import { Worksheet } from "@/components/app/atoms/worksheet";
import { Button } from "@/components/kit/button";
import { averageRatesOf, comparedHousesOf, houseLabel } from "@/data/cma";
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
const dashed: readonly string[] = ["—", "—", "—"];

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
        <ComparisonSection>
          <Note>
            Pull a BoE curve to compare BlackRock and BNY in real terms.
          </Note>
        </ComparisonSection>
      );
    }
    const action = jumpActionOf(compared.short, cmaMode);
    return (
      <ComparisonSection>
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
      </ComparisonSection>
    );
  }
  return (
    <ComparisonSection
      caption={`BlackRock over 20y inflation (${formatPercent(compared.blackrock.horizonInflation)}), BNY over 10y inflation (${formatPercent(compared.bny.horizonInflation)})`}
    >
      <Worksheet
        columns={columns}
        label="Sources compared, worked out"
        rows={comparisonRows(compared, cmaMode, deductions)}
      />
    </ComparisonSection>
  );
}

function comparedFigures(
  values: null | readonly [number, number],
  {
    format = formatPercent,
    places = 2,
  }: {
    readonly format?: (value: number) => string;
    readonly places?: 2 | 3;
  } = {},
): readonly string[] {
  if (values === null) {
    return dashed;
  }
  const [blackrock, bny] = values;
  return [
    format(blackrock),
    format(bny),
    formatSignedPoints(bny - blackrock, places),
  ];
}

function comparisonRows(
  compared: ComparedHouses,
  cmaMode: CmaMode,
  deductions: Deductions,
): readonly WorksheetRow[] {
  return [
    {
      figures: comparedFigures(
        compared.blackrock.held.stocks.parts.length === 0
          ? null
          : [compared.real.blackrock.stocks, compared.real.bny.stocks],
      ),
      label: "Stocks real",
    },
    {
      figures: comparedFigures(
        compared.blackrock.held.bonds.parts.length === 0
          ? null
          : [compared.real.blackrock.bonds, compared.real.bny.bonds],
      ),
      label: "Bonds real",
    },
    {
      figures: comparedFigures(
        compared.hasBothRisks
          ? [
              compared.rebalancing.blackrock.portfolio,
              compared.rebalancing.bny.portfolio,
            ]
          : null,
        { format: formatPoints, places: 3 },
      ),
      label: "Rebalancing",
    },
    {
      detail: liveDetailOf(cmaMode, compared, deductions),
      figures: comparedFigures([
        compared.real.blackrock.portfolio,
        compared.real.bny.portfolio,
      ]),
      isResult: true,
      label: "Portfolio real",
    },
    {
      figures: comparedFigures(
        compared.hasBothRisks
          ? [
              Number(compared.volatility.blackrock),
              Number(compared.volatility.bny),
            ]
          : null,
      ),
      label: "Portfolio volatility",
    },
  ];
}

function ComparisonSection({
  caption,
  children,
}: {
  readonly caption?: string;
  readonly children: ReactNode;
}): JSX.Element {
  const id = useId();
  const heading = (
    <h3 className="label text-muted-foreground" id={id}>
      Sources compared
    </h3>
  );
  return (
    <section aria-labelledby={id} className="grid gap-4">
      {caption === undefined ? (
        heading
      ) : (
        <div className="grid gap-1">
          {heading}
          <p className="text-sm text-muted-foreground">{caption}</p>
        </div>
      )}
      {children}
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
      const { results } = averageRatesOf(compared, deductions);
      return `Live: Average (${formatPercent(results.real.portfolio)})`;
    }
    case "blackrock":
    case "bny":
      return `Live: ${houseLabel(mode)}`;
    case "lower":
      return `Live: Lower of the two (${houseLabel(compared.lowerHouse)} at ${formatPercent(compared.real[compared.lowerHouse].portfolio)})`;
  }
}
