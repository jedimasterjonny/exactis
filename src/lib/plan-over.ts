import * as z from "zod";

import type { Account } from "@/data/accounts";
import type { Deductions, Mapping, Vintages } from "@/data/cma";
import type { Kept } from "@/data/household";

import { deductedBy } from "@/data/moves";
import { recordId } from "@/data/schemas";
import { upcast } from "@/data/shapes";
import { Refusal } from "@/lib/answer";
import { monthsBetween } from "@/lib/months";

// The copy a scenario was made from, its first version, read for the
// ids of its accounts and nothing else: the copy was sound when it was
// kept, and a rule tightened since would otherwise refuse an adoption it
// has no part in.
const fork = z.object({ accounts: z.array(z.object({ id: recordId })) });

// The ids of the accounts in the copy a scenario was made from, carried
// through the chain and read as fork reads them, an account listed
// twice once.
export function forkOf(copy: unknown): ReadonlySet<number> {
  return new Set(fork.parse(upcast(copy)).accounts.map(({ id }) => id));
}

// The household a scenario leaves when it is adopted: the scenario's
// plan over the household's bookkeeping. The bookkeeping is what was
// recorded of the household rather than planned for it: each account's
// balance and the day it was set, the month the balances are as of, the
// progress points, the house price index, and then, each the newer of
// the two, the household's on a tie or where the scenario holds none,
// BlackRock's CMA, BNY's CMA, and the inflation curve, taken whole as
// pulledOver says, and the holdings imported from Portfolio
// Performance, with the day, the cash and what was paid in. The rest is
// the plan, and the scenario's: the owners, the children, the accounts
// and what pays into them, the milestones, both schedules, the ages,
// the rates typed, which set and CMA source mode are live, the
// drawdown, the split, the glide path, the deductions, the target
// allocation's shares and both houses' mappings, and the next record's
// id.
export function planOver(
  household: Kept,
  scenario: Kept,
  forked: ReadonlySet<number>,
): Kept {
  if (household.accounts.some(({ id }) => !forked.has(id))) {
    throw new Refusal(
      "The household holds an account that was not in this scenario when it was made, so the scenario cannot be laid over the household; delete the account from the household first, and add it again after if it is still wanted; if this scenario holds it now, redo its changes in a new scenario made from the household instead",
    );
  }
  return {
    accounts: scenario.accounts.map((account) => {
      const kept = household.accounts.find(({ id }) => id === account.id);
      return kept === undefined ? account : balancedAs(account, kept);
    }),
    ages: scenario.ages,
    allocation: scenario.allocation,
    asOf: household.asOf,
    ...(scenario.children !== undefined && { children: scenario.children }),
    ...(scenario.cmaMode !== undefined && { cmaMode: scenario.cmaMode }),
    deductions: deductionsOver(household, scenario),
    ...(scenario.drawdown !== undefined && { drawdown: scenario.drawdown }),
    glide: scenario.glide,
    housePrices: household.housePrices,
    milestones: scenario.milestones,
    next: Math.max(household.next, scenario.next),
    owners: scenario.owners,
    points: household.points,
    rates: scenario.rates,
    rateSet: scenario.rateSet,
    schedule: scenario.schedule,
    ...pulledOver(household, scenario),
    ...targetsOver(household, scenario),
  };
}

// The CMAs (BlackRock and BNY) and the inflation curve the scenario
// leaves, as planOver says: each the newer pull of the two, taken
// whole, a CMA by its latest vintage and then the day that vintage's
// data are as of, a curve by the day it stood on, and a side holding
// none older than any; the household's on a tie.
export function pulledOver(
  household: Kept,
  scenario: Kept,
): Pick<Kept, "bny" | "cma" | "curve"> {
  const { curve } = scenario;
  const bny = isNewer(scenario.bny ?? null, household.bny ?? null)
    ? scenario.bny
    : household.bny;
  return {
    ...(bny !== undefined && { bny }),
    cma: isNewer(scenario.cma, household.cma) ? scenario.cma : household.cma,
    curve:
      curve !== null &&
      (household.curve === null || curve.asOf > household.curve.asOf)
        ? curve
        : household.curve,
  };
}

// An account of the scenario's, with the balance the household holds
// for it and the day that balance was set, where it was dated; one the
// household holds undated keeps the scenario's day, as a save leaves an
// undated balance's day as it was.
function balancedAs(account: Account, kept: Account): Account {
  return {
    ...account,
    balance: kept.balance,
    ...(kept.setOn !== undefined && { setOn: kept.setOn }),
  };
}

// The fees and yield the scenario leaves, as planOver says: the
// household's, with their day, where the scenario's read the same and
// are dated no later, an undated one earliest of all.
function deductionsOver(household: Kept, scenario: Kept): Deductions {
  return JSON.stringify(deductedBy(household)) ===
    JSON.stringify(deductedBy(scenario)) &&
    (scenario.deductions.setOn ?? "") <= (household.deductions.setOn ?? "")
    ? household.deductions
    : scenario.deductions;
}

// Whether the CMA given is a newer pull than the other, as pulledOver
// reads one.
function isNewer(ours: null | Vintages, theirs: null | Vintages): boolean {
  if (ours === null || theirs === null) {
    return theirs === null && ours !== null;
  }
  const later = monthsBetween(theirs.latest.vintage, ours.latest.vintage);
  return later > 0 || (later === 0 && ours.latest.asOf > theirs.latest.asOf);
}

// Preserves mappings from the household for categories only the
// household's import lists (at 0% share) while keeping the scenario's
// own mappings for everything else.
function mergedMappings(
  householdMappings: readonly Mapping[],
  scenarioMappings: readonly Mapping[],
  {
    ours,
    theirs,
  }: {
    readonly ours: ReadonlySet<string>;
    readonly theirs: ReadonlyMap<string, unknown>;
  },
): readonly Mapping[] {
  const mapped = new Set(scenarioMappings.map(({ category }) => category));
  return [
    ...scenarioMappings,
    ...householdMappings.filter(
      ({ category }) =>
        theirs.has(category) && !ours.has(category) && !mapped.has(category),
    ),
  ];
}

// The target allocation and both houses' mappings the scenario leaves,
// as planOver says.
function targetsOver(
  { bnyMappings, mappings, targets: held }: Kept,
  scenario: Kept,
): Pick<Kept, "bnyMappings" | "mappings" | "targets"> {
  const { targets } = scenario;
  if (targets === null) {
    return {
      ...(bnyMappings !== undefined && { bnyMappings }),
      mappings,
      targets: held,
    };
  }
  if (held === null || targets.importedOn > held.importedOn) {
    return {
      ...(scenario.bnyMappings !== undefined && {
        bnyMappings: scenario.bnyMappings,
      }),
      mappings: scenario.mappings,
      targets,
    };
  }
  const theirs = new Map(
    held.categories.map((category) => [category.id, category]),
  );
  const ours = new Set(targets.categories.map(({ id }) => id));
  if (
    targets.categories.some(({ id, share }) => share > 0 && !theirs.has(id)) ||
    held.categories.some(({ id, share }) => share > 0 && !ours.has(id))
  ) {
    throw new Refusal(
      "The household's portfolio and the scenario's do not list the same categories with a target above 0%, so the scenario's targets cannot be laid over the household's; sync from Portfolio in the scenario first, then retarget it again if it was retargeted",
    );
  }
  const mergedBny =
    scenario.bnyMappings === undefined && bnyMappings === undefined
      ? undefined
      : mergedMappings(bnyMappings ?? [], scenario.bnyMappings ?? [], {
          ours,
          theirs,
        });
  return {
    ...(mergedBny !== undefined && { bnyMappings: mergedBny }),
    mappings: mergedMappings(mappings, scenario.mappings, { ours, theirs }),
    targets: {
      ...held,
      categories: [
        ...targets.categories.flatMap(({ id, share }) => {
          const category = theirs.get(id);
          return category === undefined ? [] : [{ ...category, share }];
        }),
        ...held.categories.filter(({ id }) => !ours.has(id)),
      ],
    },
  };
}
