import * as z from "zod";

import type { Month } from "@/data/schedule";

import { cadences } from "@/data/accounts";
import { bonusCadences } from "@/data/income";
import { bases, measures } from "@/data/milestones";
import { mostQualifyingYears } from "@/data/owners";
import { earliestYear, latestYear } from "@/data/plan";
import { lineGrowths } from "@/data/schedule";

// The pieces the model's rules and the actions' parsing are both built
// from, so a save is parsed as the model holds what it writes, and the
// two cannot drift. A "use server" module may export nothing but its
// actions, so they are kept here rather than beside them.

// A record's id: whole, and from one up.
export const recordId = z.number().int().positive();

// A month of the year, January being nought as the date gives it.
export const monthOfYear = z.number().int().min(0).max(11);

// A year a plan's dates fall in: whole, and from the earliest to the
// latest.
const inYears = `A year is from ${String(earliestYear)} to ${String(latestYear)}`;
const year = z
  .number()
  .int()
  .min(earliestYear, inYears)
  .max(latestYear, inYears);

// A name as typed less the space around it, which the forms also trim,
// and never empty.
export const named = z.string().trim().min(1);

// Text with no control character or line break in it.
const oneLine = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;

// A scenario's name: a name as above, short enough for a menu to hold,
// and with no control character or line break in it. The name is what
// the scenario's cookie carries, unsealed, into every query that reads
// the branch and every log line a failed one writes, so a cookie that is
// not such a name counts as none before it reaches either.
export const scenarioName = named.max(40).regex(oneLine);

// Why a scenario was decided as it was: one line as typed less the space
// around it, up to 200 characters and with no control character or line
// break, as a scenario's name has none. A blank reason, or none sent,
// reads as null.
export const decisionReason = z
  .string()
  .trim()
  .max(200)
  .regex(oneLine)
  .optional()
  .transform((reason) =>
    reason === undefined || reason === "" ? null : reason,
  );

// The most characters a note on a month closed holds, counted as zod
// counts a string's length, by code point.
export const longestNote = 200;

// A note on a month closed: one line as typed less the space around it,
// up to the most above and with no control character or line break, as
// a decision's reason is, refused in the rule's words wherever it is
// held.
export const noted = `A note is one line of up to ${String(longestNote)} characters`;
const noteLine = z
  .string()
  .trim()
  .max(longestNote, noted)
  .regex(oneLine, noted);

// A note as a progress point keeps it: never blank, since a point
// keeping none carries no note at all.
export const pointNote = noteLine.min(1, noted);

// A note as a close sends it: a blank one, or none sent, reads as none.
export const sentNote = noteLine
  .optional()
  .transform((note) => (note === "" ? undefined : note));

// A sum of money: whole pounds, and never below nothing.
export const pounds = z.number().int().nonnegative();

// What a line's end is tied to: retirement, or a milestone by its id.
// That the household lists the milestone is the household's to hold.
const tie = z.union([z.literal("retirement"), recordId]);

// What every line of both schedules holds: the amount, whole and never
// negative; the years whole, the last one absent for a line that runs
// to the end of the plan; the last month one of the twelve; the name;
// an optional group label, never empty when present; the milestone
// either end is tied to, or none; and the whole years after its
// milestone the last ends, never before it.
export const lineValues = {
  amount: pounds,
  cadence: z.enum(cadences),
  endsAfter: z.number().int().nonnegative(),
  endsAt: tie.nullable(),
  firstYear: z.number().int().positive(),
  group: named.exactOptional(),
  growth: z.enum(lineGrowths),
  lastMonth: monthOfYear.nullable(),
  lastYear: z.number().int().positive().nullable(),
  name: named,
  startsAt: tie.nullable(),
};

// How a salary's bonus is paid, as an income line holds it: absent for
// one paid every month, as every line kept before it was asked is,
// every quarter or once a year, and the month of the year it is paid in
// once a year, absent otherwise. That a month is named for a bonus paid
// once a year and for no other is the household's to hold, as every
// rule across the fields is.
export const bonusValues = {
  bonusCadence: z.enum(bonusCadences).exactOptional(),
  bonusMonth: monthOfYear.exactOptional(),
};

// What a condition of a milestone holds: the measure, the basis it is
// held to, and the multiple, nothing or more, so a measure may be held
// to nothing, a liquid net worth above nothing say. An age is held to
// years, since a year is what an age counts, and no sum is, and it is
// whole, since the year it falls in is born plus the age and a fraction
// of a year is no year. An age may name whose it is by their id, absent
// for the plan's owner's, and nothing else is anyone's; that the id is
// an owner's or a child's the household lists is the household's to
// hold.
const condition = z
  .object({
    measure: z.enum(measures),
    of: z.enum(bases),
    times: z.number().nonnegative(),
    whose: recordId.exactOptional(),
  })
  .refine(
    (held) => (held.measure === "age") === (held.of === "years"),
    "An age is held to years, and nothing else is",
  )
  .refine(
    (held) => held.measure !== "age" || Number.isInteger(held.times),
    "An age is whole years",
  )
  .refine(
    (held) => held.whose === undefined || held.measure === "age",
    "Only an age is someone's",
  );

// What a milestone is reached on: a condition at least, since a
// milestone with none is reached at once. An age is a milestone's only
// condition: one reached at an age falls in a year the plan says, and
// one reached when conditions hold in a year the futures say, and a
// milestone is the one or the other. Retirement is a milestone, and is
// reached on the same, save for the age it may come by, below.
const reachedOn = z.array(condition).min(1, "A milestone holds a condition");
const conditions = reachedOn.refine(
  (held) => held.length === 1 || held.every(({ measure }) => measure !== "age"),
  "An age is a milestone's only condition",
);

// What a retirement is reached on: what a milestone is, save that an
// age may stand beside conditions on the sums, as the age it comes by
// whatever they do, under Retirement on conditions. It holds one age at
// most, and last: alone for a retirement at an age, or after the sums
// for one that comes by it.
export const retirementConditions = reachedOn.refine(
  (held) => held.slice(0, -1).every(({ measure }) => measure !== "age"),
  "A retirement holds one age at most, after its conditions",
);

// What a milestone holds: the name, and what it is reached on.
export const milestoneValues = { conditions, name: named };

// What an owner holds: the name, the year they were born, whole, since
// the plan reads an age off it and a fraction of a year is no year, and
// one a plan's dates fall in,
// the years they have qualified for the State Pension on, whole, from
// nothing to the most an owner holds, and absent rather than nothing
// until they are typed, so a household kept before there were any reads
// as it was, the tax year they run through, by the year it opens in and
// one a plan's dates fall in, absent for years taken as they stand, and
// what they retire on, as a retirement is reached, an age
// being whole years and nothing or more and their own, or Retirement,
// for an owner retiring with the plan's owner. Who may retire on what,
// and that the first listed owner retires no later than the plan ends, are
// the household's to hold, since the order of the owners and the plan's
// end are kept beside them, and so is that a tax year is held only
// beside the years; that it has ended is the action's, since the clock
// is no part of what is kept.
export const ownerValues = {
  born: year,
  name: named,
  qualifiedThrough: year.exactOptional(),
  qualifyingYears: z
    .number()
    .int()
    .nonnegative()
    .max(mostQualifyingYears)
    .exactOptional(),
  retirement: z
    .union([z.literal("retirement"), retirementConditions])
    .refine(
      (held) =>
        held === "retirement" || held.every(({ whose }) => whose === undefined),
      "A retirement is at its owner's own age",
    ),
};

// What a category of the target allocation holds, as the file gave it:
// the id Portfolio Performance gives its class, never empty, the
// classes above it, its name, never empty, whether it is implemented,
// its share of the whole and what it holds in whole pounds, taken as
// nothing where it was kept before what a category holds was read, and
// what each securities account holds of it, absent where it was kept
// before that was. That the share is a part
// of the whole, and the categories add up to it, is the household's to
// hold.
export const categoryValues = {
  accounts: z
    .array(z.object({ name: z.string(), value: pounds }))
    .exactOptional(),
  classes: z.array(z.string()),
  id: z.string().min(1),
  isImplemented: z.boolean(),
  name: named,
  share: z.number(),
  value: pounds.default(0),
};

// What a securities account held in cash and was paid, as the reader
// reads it out of a Portfolio Performance file: its cash may be below
// nothing, as an account Portfolio Performance keeps may be overdrawn,
// and what was paid on a day below nothing where more was taken out.
export const portfolioValues = {
  cash: z.number().int(),
  name: z.string(),
  paid: z.array(z.object({ amount: z.number().int(), on: z.iso.date() })),
};

// A month of a year a plan's dates fall in.
export const month = z.object({
  month: monthOfYear,
  year,
}) satisfies z.ZodType<Month>;

// What a child holds: the name, and the month they were born in, one a
// plan's dates fall in, whether it has come yet or not.
export const childValues = { born: month, name: named };

// The record a save writes over, by its id, or none for a new one,
// which the household gives the next id.
export const target = recordId.nullable();
