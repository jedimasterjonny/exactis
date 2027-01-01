import type { Cma, CmaHouse } from "@/data/cma";

import {
  houseHorizon,
  houseLabel,
  vintageMonth,
  vintageName,
} from "@/data/cma";
import { formatDated, formatDay } from "@/lib/months";

// Toast copy passed to useSender when pulling a house's CMA workbook.
export function cmaPullToast(house: CmaHouse): {
  readonly failure: string;
  readonly success: (pulled: Cma) => {
    readonly description: string;
    readonly title: string;
  };
} {
  const label = houseLabel(house);
  return {
    failure: `${label} CMA not pulled`,
    success: (pulled) => ({
      description:
        house === "bny"
          ? `${vintageName(pulled, "bny")} edition, updated ${formatDay(pulled.asOf)}`
          : `${vintageName(pulled, "blackrock")}, data as of ${formatDay(pulled.asOf)}`,
      title: `${label} CMA pulled`,
    }),
  };
}

// Short vintage and data-date line shared by source strips and the pull
// menu, appending relative age when today is given.
export function cmaVintageCaption(
  house: CmaHouse,
  cma: Cma,
  today?: string,
): string {
  const dated =
    today === undefined ? formatDay(cma.asOf) : formatDated(cma.asOf, today);
  return house === "bny"
    ? `${vintageMonth(cma, "bny")} edition, updated ${dated}`
    : `${vintageMonth(cma, "blackrock")}, data ${dated}`;
}

// House name with its assumption horizon, e.g. "BlackRock (20y)" or
// "BNY (10y)".
export function houseTitle(house: CmaHouse): string {
  return `${houseLabel(house)} (${String(houseHorizon[house])}y)`;
}
