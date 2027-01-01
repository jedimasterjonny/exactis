import type { JSX, ReactNode } from "react";

import { cn } from "cn";

interface ChartTipHeaderProps {
  readonly detail?: string | undefined;
  readonly title: string;
}

interface ChartTipProps {
  readonly children: ReactNode;
  readonly className?: string;
}

interface ChartTipRowProps {
  readonly className?: string;
  readonly isEmphasized?: boolean;
  readonly label: string;
  readonly swatch?: ReactNode;
  readonly value: string;
  readonly valueClassName?: string;
}

// The popover frame every chart's tooltip sits in, announced as a status
// so a screen reader reads it out as the pointer or arrow keys step. The
// frame only: the grid, gap and width inside it are each tooltip's own,
// merged through cn so callers can layer layout classes cleanly.
export function ChartTip({ children, className }: ChartTipProps): JSX.Element {
  return (
    <div
      className={cn(
        "rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md",
        className,
      )}
      role="status"
    >
      {children}
    </div>
  );
}

// A tooltip's opening lines: the point's heading in medium weight, with
// an optional muted line beneath for a note, status or milestone list.
// An empty detail is omitted as an absent one is, so a formatted list of
// no items leaves no blank line behind.
export function ChartTipHeader({
  detail = "",
  title,
}: ChartTipHeaderProps): JSX.Element {
  return (
    <span className="grid gap-0.5">
      <span className="font-medium">{title}</span>
      {detail !== "" && <span className="text-muted-foreground">{detail}</span>}
    </span>
  );
}

// One labelled reading inside a tooltip: an optional caller-owned swatch
// kept as the label's immediate sibling, the label (muted by default, or
// emphasized in foreground ink), and the figure pushed to the right.
export function ChartTipRow({
  className,
  isEmphasized = false,
  label,
  swatch,
  value,
  valueClassName,
}: ChartTipRowProps): JSX.Element {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      {swatch}
      <span className={isEmphasized ? "font-medium" : "text-muted-foreground"}>
        {label}
      </span>
      <span className={cn("ml-auto figure font-medium", valueClassName)}>
        {value}
      </span>
    </span>
  );
}
