import type { JSX } from "react";

import { cn } from "cn";

interface ProgressBarProps {
  readonly "aria-labelledby": string;
  readonly className?: string;
  readonly fillSlot?: string;
  readonly value: number;
}

// A determinate progress bar on a 0 to 100 percentage scale: a rounded
// track named by an external label element and a fill in the series
// colour whose width transitions linearly as work completes. Values
// outside 0 to 100 are held to the ends of the track so aria-valuenow
// and width stay valid. Where colours are forced, the track is outlined
// and the fill takes the system's text colour.
export function ProgressBar({
  "aria-labelledby": labelledBy,
  className,
  fillSlot = "progress-bar-fill",
  value,
}: ProgressBarProps): JSX.Element {
  const clamped = Math.min(100, Math.max(0, value));
  return (
    <div
      aria-labelledby={labelledBy}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={clamped}
      className={cn(
        "h-1 w-full max-w-84 overflow-hidden rounded-full bg-input forced-colors:outline",
        className,
      )}
      role="progressbar"
    >
      <div
        className="h-full rounded-full bg-chart-1 ease-linear motion-safe:transition-[width] forced-colors:bg-[CanvasText]"
        data-slot={fillSlot}
        style={{ width: `${String(clamped)}%` }}
      />
    </div>
  );
}
