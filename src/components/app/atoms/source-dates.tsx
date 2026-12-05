import type { JSX } from "react";

import type { Deductions, Vintages } from "@/data/cma";
import type { Curve } from "@/data/inflation";
import type { Targets } from "@/data/targets";

import { vintageMonth } from "@/data/cma";
import { formatDated, formatDay } from "@/lib/months";

interface SourceDatesProps {
  readonly bny?: null | Vintages;
  readonly cma: null | Vintages;
  readonly curve: Curve | null;
  readonly deductions: Deductions;
  readonly targets: null | Targets;
  readonly today: string;
}

// The things the rates rest on, in one strip, each with the day it was
// brought in on and how old that is: BlackRock's vintage and the day
// its data are as of, BNY's annual edition once one has been pulled,
// the Bank's curve, the target allocation synced, and the fees and
// yield, the only two nothing pulled moves. A source not brought in yet
// says so, and so do fees and yield kept before the day was. BNY is
// omitted while unpulled so households running on BlackRock alone keep
// the four-column strip. The day it is is given rather than read, so
// the strip draws the same on the server as in a test.
export function SourceDates({
  bny = null,
  cma,
  curve,
  deductions,
  targets,
  today,
}: SourceDatesProps): JSX.Element {
  const dated = (day: string): string =>
    day > today ? formatDay(day) : formatDated(day, today);
  const sources = [
    {
      name: "BlackRock CMA",
      value:
        cma === null
          ? "Not pulled yet"
          : `${vintageMonth(cma.latest)}, data ${dated(cma.latest.asOf)}`,
    },
    ...(bny === null
      ? []
      : [
          {
            name: "BNY CMA",
            value: `${vintageMonth(bny.latest, "bny")} edition, updated ${dated(bny.latest.asOf)}`,
          },
        ]),
    {
      name: "BoE curve",
      value: curve === null ? "Not pulled yet" : dated(curve.asOf),
    },
    {
      name: "Target allocation",
      value:
        targets === null
          ? "Not synced yet"
          : `Synced ${dated(targets.importedOn)}`,
    },
    {
      name: "Fees and yield",
      value:
        deductions.setOn === undefined
          ? "Not dated"
          : `Set ${dated(deductions.setOn)}`,
    },
  ];
  return (
    <dl
      className={
        bny === null
          ? "grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4"
          : "grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
      }
    >
      {sources.map(({ name, value }) => (
        <div className="grid gap-1" key={name}>
          <dt className="label text-muted-foreground">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
