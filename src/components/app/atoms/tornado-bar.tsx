import type { JSX } from "react";

interface TornadoBarProps {
  readonly baseline?: number | undefined;
  readonly ends?: readonly number[];
  readonly ticks?: readonly number[];
}

// How far a factor moves the chance of success from the plan's own
// baseline, on a fixed 0 to 100 scale: a left arm in outcome-middle
// where a change lowers the chance, a right arm in outcome-comfortable
// where a change raises it, and a vertical ink spine ringed in the
// card's colour at the baseline. When baseline is undefined (still
// drawing the run), only the muted track and ticks render. Where two
// distinct ends fall on the same side of the baseline, the bar runs to
// the further end and a hollow ringed marker pinpoints the nearer end
// rather than layering translucent fills. Faint vertical ticks rule the
// scale across the track. Under forced colours the track is outlined,
// the lower arm takes GrayText, the higher arm and baseline spine take
// CanvasText, and the spine is outlined in Canvas so it stays distinct
// against a right arm. Decorative, since the figures are written beside
// it: hidden from the accessibility tree.
export function TornadoBar({
  baseline,
  ends = [],
  ticks = [],
}: TornadoBarProps): JSX.Element {
  const base = baseline === undefined ? undefined : clamp(baseline);
  const points = base === undefined ? [] : ends.map(clamp);
  const lefts =
    base === undefined
      ? []
      : points
          .filter((point) => point < base)
          .toSorted((first, second) => first - second);
  const rights =
    base === undefined
      ? []
      : points
          .filter((point) => point > base)
          .toSorted((first, second) => second - first);
  const leftMost = lefts[0];
  const rightMost = rights[0];
  const pins = [
    ...new Set([
      ...lefts.filter((point) => point !== leftMost),
      ...rights.filter((point) => point !== rightMost),
    ]),
  ];

  return (
    <div
      aria-hidden
      className="relative h-1.5 rounded-full bg-muted forced-colors:outline"
      data-slot="tornado-bar"
    >
      {ticks.map((tick) => (
        <span
          className="absolute inset-y-0 mark"
          data-slot="tornado-bar-tick"
          key={tick}
          style={{ left: `${String(clamp(tick))}%` }}
        />
      ))}
      {base !== undefined && leftMost !== undefined && (
        <span
          className="absolute inset-y-0 rounded-l-full bg-outcome-middle motion-safe:transition-[left,width] forced-colors:bg-[GrayText]"
          data-slot="tornado-bar-low"
          style={{
            left: `${String(leftMost)}%`,
            width: `${String(base - leftMost)}%`,
          }}
        />
      )}
      {base !== undefined && rightMost !== undefined && (
        <span
          className="absolute inset-y-0 rounded-r-full bg-outcome-comfortable motion-safe:transition-[left,width] forced-colors:bg-[CanvasText]"
          data-slot="tornado-bar-high"
          style={{
            left: `${String(base)}%`,
            width: `${String(rightMost - base)}%`,
          }}
        />
      )}
      {pins.map((pin) => (
        <span
          className="absolute top-1/2 size-2 -translate-1/2 rounded-full border-2 border-foreground bg-card motion-safe:transition-[left] forced-colors:border-[CanvasText] forced-colors:bg-[Canvas]"
          data-slot="tornado-bar-pin"
          key={pin}
          style={{ left: `${String(pin)}%` }}
        />
      ))}
      {base !== undefined && (
        <span
          className="absolute top-1/2 h-3 w-0.5 -translate-1/2 rounded-full bg-foreground ring-1 ring-card motion-safe:transition-[left] forced-colors:bg-[CanvasText] forced-colors:outline forced-colors:outline-[Canvas]"
          data-slot="tornado-bar-baseline"
          style={{ left: `${String(base)}%` }}
        />
      )}
    </div>
  );
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, value));
}
