"use server";

import * as z from "zod";

import type { Cma, CmaHouse, Vintages } from "@/data/cma";
import type { Answer } from "@/lib/answer";

import { cmaHouses, vintageName } from "@/data/cma";
import { holdWhileLive } from "@/data/household";
import { Refusal, refused } from "@/lib/answer";
import { readBnyCma } from "@/lib/bny-workbook";
import { readCma } from "@/lib/cma-workbook";
import { download, downloadIfFound } from "@/lib/download";
import { formatDay, monthsBetween, thisMonth } from "@/lib/months";
import { requireSession } from "@/lib/session";
import { amend, readHeld } from "@/store/household";

// Where BlackRock publishes its capital market assumptions, as one
// workbook, replaced with each vintage.
const blackrockLatest =
  "https://www.blackrock.com/blk-inst-c-assets/images/tools/blackrock-investment-institute/cma/blackrock-capital-market-assumptions.xlsx";

// Overall and per-edition timeouts when probing BNY Investments' annual
// GBP workbooks across [year + 1, year, year - 1].
const bnyBudgetMs = 9000;
const bnyProbeMs = 4000;

const houseSchema = z.enum(cmaHouses).default("blackrock");

// Pulls either BlackRock's 20-year GBP CMA or BNY Investments' 10-year
// GBP CMA and keeps it as the household's latest vintage for that
// house, handing back the vintage as kept. Checks the session and
// confirms the open branch is editable before making any outbound HTTP
// request, then saves against that same branch so switching branches
// while a pull is in flight cannot land on the wrong branch.
export async function pullCma(
  house: CmaHouse = "blackrock",
): Promise<Answer<Cma>> {
  await requireSession();
  const source = houseSchema.parse(house);
  let branchOn: null | string;
  try {
    const branch = await readHeld();
    if (branch.isDecided) {
      return refused(
        "This scenario is decided, so it takes no edits; make a new scenario from it to change it",
      );
    }
    branchOn = branch.scenario === "" ? null : branch.scenario;
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      return refused(error.message);
    }
    throw error;
  }
  if (source === "blackrock") {
    const sent = await download(
      blackrockLatest,
      "BlackRock",
      "its capital market assumptions",
    );
    if (typeof sent === "string") {
      return refused(sent);
    }
    return amend(({ kept }) => {
      const pulled = readCma(sent);
      const next = {
        ...kept,
        cma: vintagesWith(kept.cma, pulled, "blackrock"),
      };
      holdWhileLive(next, {
        cannot: "this vintage cannot be kept",
        then: "pull it and map onto its classes",
      });
      return { kept: next, result: pulled };
    }, branchOn);
  }
  const found = await probeBnyWorkbook();
  if (typeof found === "string") {
    return refused(found);
  }
  return amend(({ kept }) => {
    const pulled = readBnyCma(found.bytes, found.year);
    const next = {
      ...kept,
      bny: vintagesWith(kept.bny ?? null, pulled, "bny"),
    };
    holdWhileLive(next, {
      cannot: "this vintage cannot be kept",
      then: "pull it and map onto its classes",
    });
    return { kept: next, result: pulled };
  }, branchOn);
}

function bnyUrlFor(year: number): string {
  return `https://www.bny.com/content/dam/imemea/documents/global-docs/en/BNY-Investments-${String(year)}-Capital-Market-Assumptions-GBP.xlsx`;
}

// Probes BNY Investments' annual GBP workbook URLs newest first across
// [year + 1, year, year - 1] under a bounded overall abort budget,
// stopping on the first workbook found or first non-404 error.
async function probeBnyWorkbook(): Promise<
  string | { readonly bytes: Uint8Array; readonly year: number }
> {
  const year = thisMonth().year;
  const editions = [year + 1, year, year - 1] as const;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, bnyBudgetMs);
  try {
    for (const edition of editions) {
      const sent = await downloadIfFound(bnyUrlFor(edition), {
        patience: bnyProbeMs,
        signal: controller.signal,
        what: "its capital market assumptions",
        who: "BNY Investments",
      });
      if (sent === null) {
        continue;
      }
      if (typeof sent === "string") {
        return sent;
      }
      return { bytes: sent, year: edition };
    }
    return `BNY Investments has no GBP capital market assumptions workbook for ${String(year + 1)}, ${String(year)} or ${String(year - 1)}`;
  } finally {
    clearTimeout(timer);
  }
}

// The vintages held with the one pulled as the latest: the latest held
// moved to the previous when the one pulled is later, the previous held
// kept when it is the same vintage again (refusing date regressions on
// the same vintage), and an earlier vintage refused.
function vintagesWith(
  held: null | Vintages,
  pulled: Cma,
  house: CmaHouse,
): Vintages {
  if (held === null) {
    return { latest: pulled, previous: null };
  }
  const label = house === "bny" ? "BNY Investments" : "BlackRock";
  const later = monthsBetween(held.latest.vintage, pulled.vintage);
  if (later < 0) {
    throw new Refusal(
      `${label}'s workbook is its ${vintageName(pulled, house)} vintage, before the ${vintageName(held.latest, house)} one already kept`,
    );
  }
  if (later === 0 && pulled.asOf < held.latest.asOf) {
    throw new Refusal(
      `${label}'s ${vintageName(pulled, house)} workbook is dated ${formatDay(pulled.asOf)}, before the ${formatDay(held.latest.asOf)} copy already kept`,
    );
  }
  return {
    latest: pulled,
    previous: later === 0 ? held.previous : held.latest,
  };
}
