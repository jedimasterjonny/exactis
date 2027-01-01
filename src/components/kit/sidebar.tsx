import type { ComponentProps, JSX } from "react";

import { cn } from "cn";

import { SidebarMenuButton as SidebarMenuButtonBase } from "@/components/ui/sidebar";

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";

// The registry's sidebar menu button, 44px tall below the md breakpoint
// in the phone's sheet, for a thumb, and on a touch screen at any
// width; under a mouse on desktop it keeps the registry's height. Where
// colours are forced the registry's button rests boxed in the text or
// link colour, which is the box the keyboard's focus draws, so its rest
// box is painted in the page's colour and only the focused item is
// boxed.
export function SidebarMenuButton({
  className,
  ...props
}: Readonly<ComponentProps<typeof SidebarMenuButtonBase>>): JSX.Element {
  return (
    <SidebarMenuButtonBase
      className={cn(
        "max-md:h-11 forced-colors:outline-[Canvas] pointer-coarse:h-11",
        className,
      )}
      {...props}
    />
  );
}
