"use client";

import type { JSX } from "react";

import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import { useOptimistic } from "react";

import type { Asset, Cma, CmaHouse, Mapping, Sleeve } from "@/data/cma";
import type { Target } from "@/data/targets";
import type { OptionGroup } from "@/lib/options";

import { mapCategory } from "@/actions/targets";
import { CellSelect } from "@/components/app/atoms/cell-select";
import { FoldedCell } from "@/components/app/organisms/folded-cell";
import { Badge } from "@/components/kit/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/kit/table";
import { vintageName } from "@/data/cma";
import { useSender } from "@/hooks/use-sender";
import { formatCurveRate, formatPercent } from "@/lib/money";

// What a category's class reads as: the class it is mapped onto as the
// latest vintage prices it, or its name alone where the vintage prices
// no class of that name, or nothing where it is mapped onto none.
type Mapped =
  | { readonly asset: Asset; readonly kind: "priced" }
  | { readonly kind: "none" }
  | { readonly kind: "unpriced"; readonly name: string };

// A category mapped onto a class by its name, or onto none.
interface Remapping {
  readonly asset: null | string;
  readonly category: string;
}

interface TargetTableProps {
  readonly categories: readonly Target[];
  readonly cma: Cma | null;
  readonly house?: CmaHouse;
  readonly mappings: readonly Mapping[];
  readonly otherCma?: Cma | null;
  readonly otherMappings?: readonly Mapping[];
}

// What the flag on a category nothing is assigned to says: that no fund
// is assigned to it in Portfolio Performance, in the words its owner
// assigns one in.
const unimplemented = "No fund assigned";

// The headings the select groups the classes under, by the sleeve they
// blend into.
const headings = { bonds: "Fixed income", stocks: "Equities" } as const;

// What the table heads each group of its rows: the sleeve the
// categories in it blend into, or, for those that blend into neither,
// that they are not blended.
const groupNames: Record<"none" | Sleeve, string> = {
  bonds: "Bonds",
  none: "Not blended",
  stocks: "Stocks",
};

// The categories of a target allocation, a row apiece, grouped by the
// sleeve each blends into for the active CMA house (BlackRock 20y or
// BNY 10y). Surfaces unmapped/unpriced classes, cross-house sleeve
// conflicts (caution when share > 0, muted outline when share === 0),
// and unimplemented categories.
export function TargetTable({
  categories,
  cma,
  house = "blackrock",
  mappings,
  otherCma = null,
  otherMappings = [],
}: TargetTableProps): JSX.Element {
  const [shown, show] = useOptimistic(
    mappings,
    (current: readonly Mapping[], next: Remapping) => [
      ...current.filter(({ category }) => category !== next.category),
      ...(next.asset === null ? [] : [{ ...next, asset: next.asset }]),
    ],
  );
  const { send } = useSender();
  const houseName = house === "bny" ? "BNY" : "BlackRock";
  const otherName = house === "bny" ? "BlackRock" : "BNY";
  const returnHeading = house === "bny" ? "10y return" : "20y return";

  function map(category: Target, asset: null | string): void {
    send(
      async () => {
        show({ asset, category: category.id });
        return mapCategory({ asset, category: category.id, house });
      },
      {
        failure: `${houseName} CMA class not saved`,
        success: () => ({
          description: `${category.name} onto ${asset ?? "no class"}`,
          title: `${houseName} CMA class saved`,
        }),
      },
    );
  }

  return (
    <Table>
      <TableHeader className="folded:hidden">
        <TableRow>
          <TableHead>Category</TableHead>
          <TableHead>CMA class</TableHead>
          <TableHead className="text-right">{returnHeading}</TableHead>
          <TableHead className="text-right">Target</TableHead>
        </TableRow>
      </TableHeader>
      {groupsIn(categories, cma, shown).map(
        ({ detail, members, name, rate, share }) => (
          <TableBody key={name}>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <FoldedCell figure={formatPercent(share)} name={name}>
                <span>{rate === "—" ? detail : `${rate} · ${detail}`}</span>
              </FoldedCell>
              <TableHead className="folded:hidden" scope="rowgroup">
                {name}
              </TableHead>
              <TableCell className="text-muted-foreground folded:hidden">
                {detail}
              </TableCell>
              <TableCell className="text-right figure font-medium folded:hidden">
                {rate}
              </TableCell>
              <TableCell className="text-right figure font-medium folded:hidden">
                {formatPercent(share)}
              </TableCell>
            </TableRow>
            {members.map((category) => {
              const target = formatPercent(category.share);
              const mapped = mappedOf(category, cma, shown);
              const isAsked = category.share > 0;
              const flags = [
                ...(cma === null ? [] : unblended(cma, mapped, house)).map(
                  (text) => ({ isMuted: !isAsked, text }),
                ),
                ...sleeveConflict(mapped, {
                  category,
                  cma: otherCma,
                  mappings: otherMappings,
                  name: otherName,
                }).map((text) => ({ isMuted: !isAsked, text })),
                ...(isAsked && !category.isImplemented
                  ? [{ isMuted: true, text: unimplemented }]
                  : []),
              ];
              const rate =
                mapped.kind === "priced"
                  ? formatCurveRate(mapped.asset.rate)
                  : "—";
              const choice =
                cma === null ? (
                  "—"
                ) : (
                  <CellSelect
                    groups={groupsOf(cma, mapped, house)}
                    label={`${houseName} CMA class for ${category.name}`}
                    none="No class"
                    onValueChange={(asset) => {
                      map(category, asset);
                    }}
                    value={valueOf(mapped)}
                  />
                );
              return (
                <TableRow key={category.id}>
                  <FoldedCell
                    figure={target}
                    isFigureMuted={category.share === 0}
                    name={category.name}
                  >
                    {flags.map(({ isMuted, text }) => (
                      <span
                        className={cn(!isMuted && "text-caution")}
                        key={text}
                      >
                        {text}
                      </span>
                    ))}
                    <span className="pt-1">{choice}</span>
                    <span>
                      {returnHeading} <span className="figure">{rate}</span>
                    </span>
                  </FoldedCell>
                  <TableCell className="folded:hidden">
                    <span className="flex flex-wrap items-center gap-3">
                      {category.name}
                      {flags.map(({ isMuted, text }) => (
                        <Badge
                          className={cn(isMuted && "text-muted-foreground")}
                          key={text}
                          variant={isMuted ? "outline" : "caution"}
                        >
                          <TriangleAlert aria-hidden />
                          {text}
                        </Badge>
                      ))}
                    </span>
                  </TableCell>
                  <TableCell className="folded:hidden">{choice}</TableCell>
                  <TableCell
                    className={cn(
                      "text-right figure folded:hidden",
                      mapped.kind !== "priced" && "text-muted-foreground",
                    )}
                  >
                    {rate}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right figure folded:hidden",
                      category.share === 0 && "text-muted-foreground",
                    )}
                  >
                    {target}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        ),
      )}
    </Table>
  );
}

// What a group's row says of its return: that a sleeve's is blended by
// the targets, or why it is not blended yet; and for the group not
// blended, why its categories are not.
function detailOf(
  group: "none" | Sleeve,
  cma: Cma | null,
  isBlended: boolean,
): string {
  if (group === "none") {
    return cma === null ? "No CMA pulled yet" : "No class the vintage prices";
  }
  return isBlended
    ? "Blended by target"
    : "Not blended until every share has a class";
}

// The categories in the groups the table lays them out in, each with
// its name, the share of the whole its categories hold, the return they
// blend to by their targets, or a dash where they blend to none, and
// what that return is or why there is none.
function groupsIn(
  categories: readonly Target[],
  cma: Cma | null,
  mappings: readonly Mapping[],
): readonly {
  readonly detail: string;
  readonly members: readonly Target[];
  readonly name: string;
  readonly rate: string;
  readonly share: number;
}[] {
  const priced = categories.map((category) => {
    const mapped = mappedOf(category, cma, mappings);
    return { asset: mapped.kind === "priced" ? mapped.asset : null, category };
  });
  const isBlended = priced.every(
    ({ asset, category }) => asset !== null || category.share === 0,
  );
  const bySleeve = Object.groupBy(
    priced,
    ({ asset }) => asset?.sleeve ?? "none",
  );
  return (["stocks", "bonds", "none"] as const).flatMap((group) => {
    const members = bySleeve[group] ?? [];
    const share = members.reduce(
      (sum, { category }) => sum + category.share,
      0,
    );
    const earned = members.reduce(
      (sum, { asset, category }) => sum + category.share * (asset?.rate ?? 0),
      0,
    );
    return members.length === 0
      ? []
      : [
          {
            detail: detailOf(group, cma, isBlended),
            members: members.map(({ category }) => category),
            name: groupNames[group],
            rate:
              group === "none" || !isBlended || share === 0
                ? "—"
                : formatCurveRate(earned / share),
            share,
          },
        ];
  });
}

// The classes a category can be mapped onto, under their sleeves'
// headings, each carried into sterling from another currency saying
// which, and the class it is mapped onto under a heading of its own
// where the vintage no longer prices it.
function groupsOf(
  cma: Cma,
  mapped: Mapped,
  house: CmaHouse,
): readonly OptionGroup[] {
  const sleeve = (key: keyof typeof headings): OptionGroup => ({
    label: headings[key],
    options: cma.assets
      .filter((asset) => asset.sleeve === key)
      .map(({ carriedFrom, name }) => ({
        label:
          carriedFrom === undefined ? name : `${name} (from ${carriedFrom})`,
        value: name,
      })),
  });
  return [
    ...(mapped.kind === "unpriced"
      ? [
          {
            label: unpricedLabel(cma, house),
            options: [{ label: mapped.name, value: mapped.name }],
          },
        ]
      : []),
    sleeve("stocks"),
    sleeve("bonds"),
  ];
}

// The class a category is mapped onto, as the latest vintage prices it.
function mappedOf(
  category: Target,
  cma: Cma | null,
  mappings: readonly Mapping[],
): Mapped {
  const name = mappings.find(
    (mapping) => mapping.category === category.id,
  )?.asset;
  if (name === undefined) {
    return { kind: "none" };
  }
  const asset = cma?.assets.find((priced) => priced.name === name);
  return asset === undefined
    ? { kind: "unpriced", name }
    : { asset, kind: "priced" };
}

// Flags when both houses price the category's mapped classes but assign
// them to opposite sleeves, which blocks dual-house modes.
function sleeveConflict(
  mapped: Mapped,
  other: {
    readonly category: Target;
    readonly cma: Cma | null;
    readonly mappings: readonly Mapping[];
    readonly name: string;
  },
): readonly string[] {
  if (mapped.kind !== "priced" || other.cma === null) {
    return [];
  }
  const paired = mappedOf(other.category, other.cma, other.mappings);
  if (paired.kind !== "priced" || paired.asset.sleeve === mapped.asset.sleeve) {
    return [];
  }
  return [
    `${other.name} maps to ${groupNames[paired.asset.sleeve].toLowerCase()}`,
  ];
}

// What the flag on a category the CMA cannot blend says: that it has no
// class, or that the vintage does not price the one it has; or nothing,
// for one it can.
function unblended(
  cma: Cma,
  mapped: Mapped,
  house: CmaHouse,
): readonly string[] {
  switch (mapped.kind) {
    case "none":
      return ["No CMA class"];
    case "priced":
      return [];
    case "unpriced":
      return [unpricedLabel(cma, house)];
  }
}

function unpricedLabel(cma: Cma, house: CmaHouse): string {
  return house === "bny"
    ? `Not in the ${vintageName(cma, "bny")} BNY CMA`
    : `Not in the ${vintageName(cma)} CMA`;
}

// The class a category's select shows, by its name, or none.
function valueOf(mapped: Mapped): null | string {
  switch (mapped.kind) {
    case "none":
      return null;
    case "priced":
      return mapped.asset.name;
    case "unpriced":
      return mapped.name;
  }
}
