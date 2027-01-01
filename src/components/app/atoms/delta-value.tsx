import type { JSX } from "react";

import { cn } from "cn";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";

import { formatSignedGbp, formatSignedPercentagePoints } from "@/lib/money";

export type DeltaFormat = "currency" | "points";

interface DeltaValueProps {
  readonly format?: DeltaFormat | undefined;
  readonly value: number;
}

type Direction = "down" | "flat" | "up";

// Both formatters use signDisplay: "exceptZero" and replace Intl's
// hyphen-minus with U+2212, so a delta that rounds away (or is NaN)
// carries neither "+" nor "−" and renders as a flat dash.
const formatters: Record<DeltaFormat, (value: number) => string> = {
  currency: formatSignedGbp,
  points: formatSignedPercentagePoints,
};

const toneClasses: Record<Direction, string> = {
  down: "text-destructive",
  flat: "text-muted-foreground",
  up: "text-positive",
};

// A signed change in mono figures. The sign is a real minus, U+2212, never a
// hyphen; a zero delta is a flat dash with no sign, colour or arrow. Used
// dozens of times per screen, so sign, colour and glyph are decided here once.
export function DeltaValue({
  format = "currency",
  value,
}: DeltaValueProps): JSX.Element {
  const text = formatters[format](value);
  const direction = directionOf(text);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 figure text-sm font-medium",
        toneClasses[direction],
      )}
    >
      {direction === "up" && <ArrowUpRight aria-hidden className="size-3.5" />}
      {direction === "down" && (
        <ArrowDownRight aria-hidden className="size-3.5" />
      )}
      {direction === "flat" ? "—" : text}
    </span>
  );
}

function directionOf(text: string): Direction {
  if (text.startsWith("+")) {
    return "up";
  }
  if (text.startsWith("−")) {
    return "down";
  }
  return "flat";
}
