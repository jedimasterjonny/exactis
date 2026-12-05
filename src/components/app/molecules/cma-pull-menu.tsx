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
import { vintageMonth, vintageName } from "@/data/cma";
import { useSender } from "@/hooks/use-sender";
import { formatDay } from "@/lib/months";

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
    const label = house === "bny" ? "BNY" : "BlackRock";
    setIsOpen(false);
    setPullingHouse(house);
    sendPull(async () => pullCma(house), {
      failure: `${label} CMA not pulled`,
      success: (pulled) => ({
        description:
          house === "bny"
            ? `${vintageName(pulled, "bny")} edition, updated ${formatDay(pulled.asOf)}`
            : `${vintageName(pulled, "blackrock")}, data as of ${formatDay(pulled.asOf)}`,
        title: `${label} CMA pulled`,
      }),
    });
  }

  const busyLabel =
    pullingHouse === "bny" ? "Pulling BNY…" : "Pulling BlackRock…";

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
        <DropdownMenuItem
          className="flex-col items-start gap-0.5"
          onClick={() => {
            pull("blackrock");
          }}
        >
          BlackRock (20y)
          <span className="text-xs text-muted-foreground">
            {cma === null
              ? "Not pulled yet"
              : `${vintageMonth(cma.latest, "blackrock")}, data ${formatDay(cma.latest.asOf)}`}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="flex-col items-start gap-0.5"
          onClick={() => {
            pull("bny");
          }}
        >
          BNY (10y)
          <span className="text-xs text-muted-foreground">
            {bny === null
              ? "Not pulled yet"
              : `${vintageMonth(bny.latest, "bny")} edition, updated ${formatDay(bny.latest.asOf)}`}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
