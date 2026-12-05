import type { JSX } from "react";

import { cn } from "cn";

import type { CmaHouse } from "@/data/cma";

import { Badge } from "@/components/kit/badge";

interface HouseSwitcherProps {
  readonly onSelect: (house: CmaHouse) => void;
  readonly selected: CmaHouse;
  readonly unmapped: Readonly<Record<CmaHouse, number>>;
}

const houses: readonly { readonly house: CmaHouse; readonly label: string }[] =
  [
    { house: "blackrock", label: "BlackRock (20y)" },
    { house: "bny", label: "BNY (10y)" },
  ];

// Segmented toggle group choosing which CMA house's class mappings are
// shown on Target allocation. Each button reports its pressed state,
// meets the 44px touch floor on coarse pointers, keeps high-contrast
// highlight styling under forced colours, and surfaces any unmapped or
// unpriced positive-share categories in a caution badge.
export function HouseSwitcher({
  onSelect,
  selected,
  unmapped,
}: HouseSwitcherProps): JSX.Element {
  return (
    <div
      aria-label="CMA house"
      className="inline-flex w-fit flex-wrap items-center gap-1 rounded-lg bg-muted p-1 forced-colors:border forced-colors:border-[CanvasText]"
      role="group"
    >
      {houses.map(({ house, label }) => {
        const isSelected = house === selected;
        const count = unmapped[house];
        return (
          <button
            aria-pressed={isSelected}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-hidden pointer-coarse:min-h-11",
              isSelected
                ? "bg-card text-foreground shadow-xs forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none"
                : "text-muted-foreground hover:text-foreground",
            )}
            key={house}
            onClick={() => {
              onSelect(house);
            }}
            type="button"
          >
            {label}
            {count > 0 && (
              <>
                {" "}
                <Badge
                  className={
                    isSelected
                      ? "forced-colors:bg-[HighlightText] forced-colors:text-[Highlight]"
                      : undefined
                  }
                  variant="caution"
                >
                  {count} <span className="sr-only">unmapped</span>
                </Badge>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
