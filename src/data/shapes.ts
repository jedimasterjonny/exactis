import * as z from "zod";

import type { Kept } from "@/data/household";

import { Refusal, refusalOf, unworded } from "@/lib/answer";

// One step of the chain: a household kept in one shape, as the shape
// after it.
type Step = (document: Record<string, unknown>) => Record<string, unknown>;

// The steps from each shape to the next, in order, the first taking a
// household kept in the first shape to the second, so there is one fewer
// than there are shapes. A change to the model a household kept before
// it cannot be read under is a step appended here, which counts the
// shape up by itself. The changes made before the first shape were
// carried by rewriting the store rather than by steps. A step carries
// what it finds and leaves what it does not, refusing with a Refusal
// rather than throwing anything else, since an older version is read
// through the chain for its sources, before the rules, or as the close
// before the latest left it, and a refusal reads as no sources there,
// or as that close's balances alone, where anything else thrown fails
// the page.
//
// 1 to 2: a pension was dropped in a month short of it unless it was
// marked always funded, and is now kept paid unless it is marked
// droppable. The old mark comes off every account and nothing is marked
// droppable, since the old default was the wrong way round: every
// pension is kept paid until its owner marks the ones to drop.
//
// 2 to 3: a household may list children, and a milestone reached at an
// age may name whose age it is. One kept in the second shape lists none
// and names nobody, so the step carries it as it is. It is taken so
// that a build of the second shape refuses a household of the third
// rather than reading it with its children dropped and every age read
// as the plan's owner's, as it drops any key it does not hold, so a
// child's milestone falls in a year of the owner's, and saving it back
// that way.
//
// 3 to 4: a progress point may keep the month end's reading of the
// plan, once the month after it is closed. One kept in the third shape
// keeps none, so the step carries it as it is. It is taken for the
// reason the step to the third is: so that a build of the third shape
// refuses a household of the fourth rather than reading it with every
// reading dropped, as it drops any key it does not hold, and saving it
// back that way, since a reading is what the plan said then and nothing
// can work it out again.
//
// 4 to 5: a saving may name the Portfolio Performance securities
// account it links to, so its growth is derived from that account's own
// holdings. One kept in the fourth shape names none, so the step
// carries it as it is. It is taken so that a build of the fourth shape
// refuses a household of the fifth rather than reading it with every
// portfolio link dropped and saving it back that way.
//
// 5 to 6: a schedule line may carry an optional group name so related
// phases collapse under one row. One kept in the fifth shape names
// none, so the step carries it as it is. It is taken so that a build of
// the fifth shape refuses a household of the sixth rather than reading
// it with every group name dropped and saving it back that way.
//
// 6 to 7: a household may keep BNY Investments' 10-year GBP CMA
// vintages, its category mappings, and the active CMA mode (BlackRock,
// BNY, Average, or Lower of the two). One kept in the sixth shape holds
// none and runs on BlackRock, so the step carries it as it is. It is
// taken so that a build of the sixth shape refuses a household of the
// seventh rather than stripping BNY data and the CMA mode on save.
//
// 7 to 8: a progress point may keep a note on its month, in the
// household's own words, and the twelve months after it as the plan
// carried them once the month after it was closed, from the accounts
// as they then stood. One kept in the seventh shape keeps neither, so
// the step carries it as it is. It is taken for the reason the earlier
// steps are: so that a build of the seventh shape refuses a household
// of the eighth rather than reading it with every note and every year
// planned dropped, as it drops any key it does not hold, and saving it
// back that way, since a note is what was written then and a year
// planned is what the plan said then, and nothing can give either
// again.
const steps: readonly Step[] = [
  (document): Record<string, unknown> => {
    const { accounts } = document;
    return Array.isArray(accounts)
      ? { ...document, accounts: accounts.map(unmarked) }
      : document;
  },
  (document): Record<string, unknown> => document,
  (document): Record<string, unknown> => document,
  (document): Record<string, unknown> => document,
  (document): Record<string, unknown> => document,
  (document): Record<string, unknown> => document,
  (document): Record<string, unknown> => document,
];

// The shape a household is kept in now, which every save stamps on it:
// the one the last step reaches. A household kept before shapes were
// numbered carries no stamp and is in the first, so nothing kept then
// has to be written again to be read.
export const currentShape = steps.length + 1;

// A household as the store keeps it, read for the shape it is in, and
// nothing else, so every other key passes through to the household's own
// rules: a stamp missing is the first shape, and one present is a whole
// number from it.
const envelope = z.looseObject({
  shape: z.number().int().positive().default(1),
});

// The household as a save writes it: stamped with the shape it is kept
// in. This is the one place the stamp is written, so nothing writes a
// household in a shape it does not say.
export function stamped(kept: Kept): Kept & { readonly shape: number } {
  return { ...kept, shape: currentShape };
}

// A value kept as a household, carried from the shape it was kept in to
// this app's, with the stamp taken off, for the household's own rules to
// read: what a stored version or a file goes through where it comes in,
// before those rules are held to it, and nothing else does, since a
// household the app makes in memory carries no stamp and would read as
// the first shape, running every step again. A value that is no object
// passes through as it is, for those rules to refuse in their own words.
// A shape the steps do not reach is refused, since a newer app kept it
// and it may hold what this one cannot read, and so is a stamp that is
// no shape, in the app's words for a rule no schema words itself. The
// steps are this app's unless others are handed in, which only a test of
// the chain does, so the shape they reach is counted from the steps given
// rather than read from currentShape.
export function upcast(value: unknown, from: readonly Step[] = steps): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const parsed = envelope.safeParse(value, { error: unworded });
  if (!parsed.success) {
    throw refusalOf(parsed.error);
  }
  const { shape, ...document } = parsed.data;
  if (shape > from.length + 1) {
    throw new Refusal("This household was saved by a newer app than this one");
  }
  return from.slice(shape - 1).reduce((older, step) => step(older), document);
}

// An account kept in the first shape with the mark of a pension always
// funded taken off, and anything else as it was found.
function unmarked(account: unknown): unknown {
  return typeof account === "object" &&
    account !== null &&
    "isAlwaysFunded" in account
    ? Object.fromEntries(
        Object.entries(account).filter(([key]) => key !== "isAlwaysFunded"),
      )
    : account;
}
