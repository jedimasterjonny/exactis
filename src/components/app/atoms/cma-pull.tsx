"use client";

import type { JSX } from "react";

import { Download } from "lucide-react";

import type { CmaHouse } from "@/data/cma";

import { pullCma } from "@/actions/cma";
import { Button } from "@/components/kit/button";
import { houseLabel } from "@/data/cma";
import { useSender } from "@/hooks/use-sender";
import { cmaPullToast } from "@/lib/cma-copy";

interface CmaPullProps {
  readonly house: CmaHouse;
}

// The button pulling a house's workbook of capital market assumptions
// on Month end. The pull spins while it is on its way, and the store's
// answer draws the screen again from the vintage kept, under a toast
// saying which vintage/edition and date were pulled, or why it failed.
export function CmaPull({ house }: CmaPullProps): JSX.Element {
  const { isSending: isPulling, send: sendPull } = useSender();
  const label = houseLabel(house);

  function pull(): void {
    sendPull(async () => pullCma(house), cmaPullToast(house));
  }

  return (
    <Button isBusy={isPulling} onClick={pull} size="sm" variant="outline">
      <Download aria-hidden />
      {`Pull ${label} CMA`}
    </Button>
  );
}
