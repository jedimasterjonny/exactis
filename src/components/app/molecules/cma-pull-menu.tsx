"use client";

import type { JSX } from "react";

import { ChevronDown, Download } from "lucide-react";
import { useState } from "react";

import type { CmaHouse, Vintages } from "@/data/cma";

import { pullCma } from "@/actions/cma";
import { Button } from "@/components/kit/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/kit/dropdown-menu";
import { houseLabel } from "@/data/cma";
import { useSender } from "@/hooks/use-sender";
import { cmaPullToast, cmaVintageCaption, houseTitle } from "@/lib/cma-copy";

interface CmaPullMenuProps {
  readonly bny: null | Vintages;
  readonly cma: null | Vintages;
}

// Compact pull menu in the rates header offering both BlackRock (20y)
// and BNY (10y) workbook pulls with their current vintage dates. While
// a pull is in flight the menu stays closed and the trigger spins via
// isBusy (aria-disabled rather than native disabled) so keyboard focus
// returns to and stays on the trigger.
export function CmaPullMenu({ bny, cma }: CmaPullMenuProps): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [pullingHouse, setPullingHouse] = useState<CmaHouse>("blackrock");
  const { isSending: isPulling, send: sendPull } = useSender();

  function pull(house: CmaHouse): void {
    setIsOpen(false);
    setPullingHouse(house);
    sendPull(async () => pullCma(house), cmaPullToast(house));
  }

  const busyLabel = `Pulling ${houseLabel(pullingHouse)}…`;

  return (
    <DropdownMenu onOpenChange={setIsOpen} open={!isPulling && isOpen}>
      <DropdownMenuTrigger
        render={<Button isBusy={isPulling} size="sm" variant="outline" />}
      >
        <Download aria-hidden />
        {isPulling ? busyLabel : "Pull CMA"}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-80">
        {(
          [
            { house: "blackrock", vintages: cma },
            { house: "bny", vintages: bny },
          ] as const
        ).map(({ house, vintages }) => (
          <DropdownMenuItem
            className="flex-col items-start gap-0.5"
            key={house}
            onClick={() => {
              pull(house);
            }}
          >
            {houseTitle(house)}
            <span className="text-xs text-muted-foreground">
              {vintages === null
                ? "Not pulled yet"
                : cmaVintageCaption(house, vintages.latest)}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
