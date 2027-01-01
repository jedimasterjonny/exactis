import type { JSX } from "react";

interface AllowanceBarProps {
  readonly isOver?: boolean;
  readonly limit: number;
  readonly planned: number;
  readonly used: number;
}

// Minimum visible width (in percent) for a tiny non-zero segment so a
// small deposit or overshoot does not disappear on a £60,000 track.
const sliver = 1.2;

// How much of a tax-year allowance is used so far and planned through
// 5 April, drawn on a single rounded track: used within the limit in
// solid positive, planned within the limit in translucent positive
// (GrayText under forced colours), and any overshoot past the limit in
// destructive beyond a vertical ink ceiling spine ringed in the card's
// colour so light, dark, colourblind, and forced-colour views all show
// exactly where the allowance ends. Callers with a penny tolerance can
// pass isOver to keep the bar aligned with their breach threshold.
// Non-finite or non-positive inputs clamp cleanly to zero, and a
// non-positive limit draws an empty track. Decorative, since the
// figures are written beside it: hidden from the accessibility tree.
export function AllowanceBar({
  isOver,
  limit,
  planned,
  used,
}: AllowanceBarProps): JSX.Element {
  const safeLimit = positiveOf(limit);
  const safeUsed = positiveOf(used);
  const safePlanned = positiveOf(planned);
  if (safeLimit === 0) {
    return (
      <div
        aria-hidden
        className="relative my-0.5 h-1.5 rounded-full bg-muted forced-colors:outline forced-colors:-outline-offset-1"
        data-slot="allowance-bar"
      />
    );
  }

  const total = safeUsed + safePlanned;
  const isBreached = (isOver ?? true) && total > safeLimit;
  const usedIn = Math.min(safeUsed, safeLimit);
  const plannedIn = Math.min(safePlanned, safeLimit - usedIn);

  const minLimitPct = usedIn > 0 && plannedIn > 0 ? sliver * 2 : sliver;
  const rawLimitPct = (safeLimit / total) * 100;
  const overWidth = isBreached
    ? Math.min(100 - minLimitPct, Math.max(100 - rawLimitPct, sliver))
    : 0;
  const limitPct = 100 - overWidth;

  const maxUsedWidth = plannedIn > 0 ? limitPct - sliver : limitPct;
  const usedWidth =
    usedIn > 0
      ? Math.min(
          maxUsedWidth,
          Math.max((usedIn / safeLimit) * limitPct, sliver),
        )
      : 0;
  const plannedWidth =
    plannedIn > 0
      ? Math.min(
          limitPct - usedWidth,
          Math.max((plannedIn / safeLimit) * limitPct, sliver),
        )
      : 0;

  return (
    <div
      aria-hidden
      className="relative my-0.5 h-1.5 rounded-full bg-muted forced-colors:outline forced-colors:-outline-offset-1"
      data-slot="allowance-bar"
    >
      <div className="absolute inset-0 overflow-hidden rounded-full">
        {usedWidth > 0 && (
          <span
            className="absolute inset-y-0 left-0 bg-positive forced-colors:bg-[CanvasText]"
            data-slot="allowance-bar-used"
            style={{ width: `${String(usedWidth)}%` }}
          />
        )}
        {plannedWidth > 0 && (
          <span
            className="absolute inset-y-0 bg-positive/40 forced-colors:bg-[GrayText]"
            data-slot="allowance-bar-planned"
            style={{
              left: `${String(usedWidth)}%`,
              width: `${String(plannedWidth)}%`,
            }}
          />
        )}
        {overWidth > 0 && (
          <span
            className="absolute inset-y-0 bg-destructive forced-colors:bg-[CanvasText]"
            data-slot="allowance-bar-over"
            style={{
              left: `${String(limitPct)}%`,
              width: `${String(overWidth)}%`,
            }}
          />
        )}
      </div>
      {isBreached && (
        <span
          className="absolute top-1/2 h-3 w-0.5 -translate-1/2 rounded-full bg-foreground ring-1 ring-card forced-colors:bg-[CanvasText] forced-colors:outline forced-colors:outline-[Canvas]"
          data-slot="allowance-bar-limit"
          style={{ left: `${String(limitPct)}%` }}
        />
      )}
    </div>
  );
}

function positiveOf(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}
