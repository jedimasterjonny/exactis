"use server";

import * as z from "zod";

import type { CmaHouse, Mapping } from "@/data/cma";
import type { Targets } from "@/data/targets";
import type { Answer } from "@/lib/answer";

import { suggestedMappings } from "@/data/class-table";
import { cmaHouses } from "@/data/cma";
import { holdWhileLive } from "@/data/household";
import { effectiveSyncedOn } from "@/data/portfolio";
import { named, scenarioName } from "@/data/schemas";
import { getDb } from "@/db/client";
import { readLatestPortfolio } from "@/db/portfolio";
import { Refusal } from "@/lib/answer";
import { dayOf } from "@/lib/months";
import { readPortfolioTargets } from "@/lib/portfolio-file";
import { requireSession } from "@/lib/session";
import { amend } from "@/store/household";

// The branch a target sync names as the one its page was drawn on, the
// household as null or a scenario by name, or none to sync whichever
// branch is open.
const branch = scenarioName.nullable().optional();

const houseSchema = z.enum(cmaHouses).default("blackrock");

// What a mapping carries: the category by its id, the asset class it is
// mapped onto by its name (or none), and which CMA house's mapping
// table is edited.
const mapped = z.object({
  asset: named.nullable(),
  category: z.string(),
  house: houseSchema,
});

// Maps every category of the target allocation the latest CMA cannot
// blend, with no class or one it does not price, onto the class its name
// suggests for the chosen house, and hands back what it mapped. A
// category on a class the house's CMA prices is left as it was chosen.
export async function mapByName(
  house: CmaHouse = "blackrock",
): Promise<Answer<readonly Mapping[]>> {
  await requireSession();
  const source = houseSchema.parse(house);
  return amend(({ kept }) => {
    const vintages = source === "bny" ? (kept.bny ?? null) : kept.cma;
    if (vintages === null || kept.targets === null) {
      throw new Refusal(
        "Categories are mapped by name once a CMA is pulled and a target allocation synced",
      );
    }
    const existing =
      source === "bny" ? (kept.bnyMappings ?? []) : kept.mappings;
    const suggested = suggestedMappings(
      vintages.latest,
      kept.targets,
      existing,
    );
    if (suggested.length === 0) {
      throw new Refusal("No category without a class has one suggested");
    }
    const updated = [
      ...existing.filter(
        ({ category }) => !suggested.some((each) => each.category === category),
      ),
      ...suggested,
    ];
    return {
      kept:
        source === "bny"
          ? { ...kept, bnyMappings: updated }
          : { ...kept, mappings: updated },
      result: suggested,
    };
  });
}

// Maps a category of the target allocation onto an asset class the
// chosen house's latest CMA prices, over whatever class it was mapped
// onto, or onto none, and hands back every category's mapping for that
// house as kept.
export async function mapCategory(draft: {
  readonly asset: null | string;
  readonly category: string;
  readonly house?: CmaHouse;
}): Promise<Answer<readonly Mapping[]>> {
  await requireSession();
  const { asset, category, house } = mapped.parse(draft);
  return amend(({ kept }) => {
    const listed = kept.targets?.categories ?? [];
    if (!listed.some(({ id }) => id === category)) {
      throw new Refusal("A category is mapped once it is synced");
    }
    const priced = (house === "bny" ? kept.bny : kept.cma)?.latest.assets ?? [];
    if (asset !== null && !priced.some(({ name }) => name === asset)) {
      throw new Refusal(
        `The latest ${house === "bny" ? "BNY " : ""}CMA prices no ${asset}`,
      );
    }
    const existing = house === "bny" ? (kept.bnyMappings ?? []) : kept.mappings;
    const others = existing.filter((mapping) => mapping.category !== category);
    const updated = asset === null ? others : [...others, { asset, category }];
    return {
      kept:
        house === "bny"
          ? { ...kept, bnyMappings: updated }
          : { ...kept, mappings: updated },
      result: updated,
    };
  });
}

// Syncs the open branch's target allocation from the household's stored
// .portfolio file, stamping importedOn from the file's latest quote or
// transaction date (falling back to its UK save date) without modifying
// portfolio_files. When a branch is named, refuses if another branch
// was opened since the screen was drawn. Refuses before a file is
// uploaded, when the file's targets cannot be read, or when syncing
// would leave live CMA rates without a blend.
export async function syncTargetsFromPortfolio(
  on?: null | string,
): Promise<Answer<Targets>> {
  await requireSession();
  const drawnOn = branch.parse(on);
  return amend(async ({ kept }) => {
    const stored = await readLatestPortfolio(getDb());
    if (stored === null) {
      throw new Refusal("Upload a portfolio file before syncing");
    }
    const {
      categories: readCategories,
      latestQuoteDate,
      latestTransactionDate,
      portfolios: readPortfolios,
    } = readPortfolioTargets(stored.content);
    const targets: Targets = {
      categories: readCategories,
      importedOn: effectiveSyncedOn({
        latestQuoteDate,
        latestTransactionDate,
        savedOn: dayOf(stored.savedAt),
      }),
      portfolios: readPortfolios,
    };
    const next = { ...kept, targets };
    holdWhileLive(next, {
      cannot: "this allocation cannot be synced",
      then: "sync it and give its new categories a class",
    });
    return { kept: next, result: targets };
  }, drawnOn);
}
