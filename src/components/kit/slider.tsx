import type { ComponentProps, JSX } from "react";

import { cn } from "cn";

import { Slider as SliderBase } from "@/components/ui/slider";

// The registry's slider, its control 44px tall on a touch screen, the
// height a finger needs; under a mouse it keeps the registry's height.
// Where colours are forced, the track is outlined and the range filled
// in the system's text colour, since forcing paints both as the page,
// leaving the thumb with no scale. The keyboard's focus sits on the
// range input inside the thumb, which the registry's ring on the thumb's
// own focus never meets, so the thumb is ringed while that input holds
// it, and outlined in the system's text colour where colours are forced,
// which draw no ring.
export function Slider({
  className,
  ...props
}: Readonly<ComponentProps<typeof SliderBase>>): JSX.Element {
  return (
    <SliderBase
      className={cn(
        "pointer-coarse:*:min-h-11 forced-colors:[&_[data-slot=slider-range]]:bg-[CanvasText] [&_[data-slot=slider-thumb]]:has-focus-visible:ring-3 forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-2 forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-offset-2 forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-[CanvasText] forced-colors:[&_[data-slot=slider-thumb]]:has-focus-visible:outline-solid forced-colors:[&_[data-slot=slider-track]]:outline",
        className,
      )}
      {...props}
    />
  );
}
