import type { ComponentProps, JSX } from "react";

import { cn } from "cn";

import { Button } from "@/components/kit/button";
import { AlertDialogCancel as AlertDialogCancelBase } from "@/components/ui/alert-dialog";

export {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// The action is the kit's button rather than the registry's, so a
// confirm can spin while what it confirms is on its way, as every other
// button here can. Upstream's action is the registry button with its
// slot named and nothing more, which is all this restores.
export function AlertDialogAction(
  props: ComponentProps<typeof Button>,
): JSX.Element {
  return <Button data-slot="alert-dialog-action" {...props} />;
}

// The registry's cancel draws the registry's button rather than the
// kit's, so it misses the kit button's 44px touch floor. Merging those
// classes here brings it in line with AlertDialogAction on a touch
// screen while keeping its size under a mouse.
export function AlertDialogCancel({
  className,
  ...props
}: Readonly<ComponentProps<typeof AlertDialogCancelBase>>): JSX.Element {
  return (
    <AlertDialogCancelBase
      className={cn(
        "pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        className,
      )}
      {...props}
    />
  );
}
