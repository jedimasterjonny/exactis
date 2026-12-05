import "server-only";
import { cacheLife, cacheTag, refresh, updateTag } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";

import type { Household, Kept, KeptBalances } from "@/data/household";
import type { Before } from "@/data/moves";
import type { Month } from "@/data/schedule";
import type { Decided, Listed, Read, Version } from "@/db/household";
import type { Answer } from "@/lib/answer";
import type { KeptClose } from "@/lib/landed";

import {
  balancesIn,
  nothingKeptIn,
  soundKept,
  sourcesIn,
} from "@/data/household";
import { isDue } from "@/data/progress";
import { scenarioName } from "@/data/schemas";
import { upcast } from "@/data/shapes";
import { getDb } from "@/db/client";
import {
  keepAfter,
  listScenarios,
  readAsOf,
  readClosed,
  readCloses,
  readFirst,
  readLatest,
} from "@/db/household";
import { answerOf, Refusal, refused, saved, Stale } from "@/lib/answer";
import { closingOn, dayOf, monthBefore, thisMonth, today } from "@/lib/months";
import { forkOf, planOver } from "@/lib/plan-over";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";
import { cacheTags } from "@/store/cache";

// A scenario beside the household, as one is set against the other: the
// household as a page holds it, with the version it is; the scenario's
// latest version held to every rule, or the refusal in their words, with
// the version it is and the decision it carries, where it carries one;
// and the household making it the household would leave, or the refusal
// in their words, or null for a scenario made the household already,
// which always carries its decision.
export type Compared = (
  | { readonly decision: Decision; readonly over: null }
  | { readonly decision: Decision | null; readonly over: Answer<Held> }
) & {
  readonly household: Held & Read;
  readonly scenario: Answer<Kept>;
  readonly version: number;
};

// A decision kept on a scenario, as a page reads it: which it was, the
// day it was made on as the UK names it, and the reason given, or null
// where none was.
export interface Decision {
  readonly kind: Decided["decision"];
  readonly on: string;
  readonly reason: null | string;
}

// What a save works from: the household as it stands, the whole it makes
// on the day, and the kept household it is written back as.
export interface Held {
  readonly household: Household;
  readonly kept: Kept;
}

// The scenario a request's cookie names, and whether the store keeps
// one by that name.
export interface Opened {
  readonly isKept: boolean;
  readonly name: string;
}

// The names of the scenarios kept, as the scenario menu lists them: the
// open ones in order of name, then those decided against and those made
// the household, each the latest decided first, so the history grows
// where it pushes nothing down.
export interface Scenarios {
  readonly adopted: readonly string[];
  readonly open: readonly string[];
  readonly rejected: readonly string[];
}

// The household as the close before the latest left it, or why it cannot
// be read now, beside the household now, both as kept, with the balances
// that close set and the month they were as of where it cannot be read
// whole but they can.
export interface SinceClose {
  readonly balances: KeptBalances | null;
  readonly before: Answer<Kept>;
  readonly now: Kept;
}

// What a save makes of the household: the kept household to write, and
// what the action hands back, which is the record it wrote.
interface Amended<TResult> {
  readonly kept: Kept;
  readonly result: TResult;
}

// The branch a request has open and its latest version, or null before
// anything is kept there: the household is the scenario with no name.
interface Open {
  readonly latest: null | Version;
  readonly scenario: string;
}

// What a page reads, each read once a request however many parts of the
// page ask for it, so a page never lays one version's accounts beside
// another's lines, nor a scenario's name over the household's figures:
// the branch open, the household held there, as it stands and as it is
// kept, held to the rules once whichever a page reads, and the household
// itself, with the version it is, for the dashboard and Compare to set
// beside a scenario. Each layers per-request React cache over the
// cross-request `"use cache: remote"` helpers below, invalidated via
// `updateTag` on every write. These are for a page's reads alone: what
// an action writes from is read afresh, the cookie as much as the store,
// as amend reads it, so a write never works from a cached version. The
// names of the scenarios kept are read once a request too.
const readPage = cache(async (): Promise<Open> =>
  readOpen(false, cachedLatest),
);
const readPageHeld = cache(async (): Promise<Held> => heldIn(await readPage()));
const readBaseline = cache(async (): Promise<Held & Read> =>
  heldIn({ latest: await cachedLatest(""), scenario: "" }),
);
const readScenarios = cache(async (): Promise<Scenarios> => cachedScenarios());

// Saves the household as the edit makes it, and answers with what the
// edit says to hand back. The edit works from the latest version, and
// may await what it reads of the store before it makes the household,
// which is held to every rule before anything is written, so a save that breaks
// one is answered as a refusal in its words and leaves the store as it
// was, and anything else thrown on the way stays a failure; and the whole household
// is written as the version after the one read, in one statement, so a
// save lands whole or not at all, and a save the household changed
// under since it was read is refused rather than written over what the
// other left. The household is read and written on the branch open, so
// an edit made in a scenario is kept in the scenario, and one made from
// a page drawn in a scenario dropped since is refused rather than kept
// in the household; so is one read from a version the rules have since
// tightened past, in their words; and so is one to a scenario whose
// latest version carries a decision, since a decided scenario is kept
// as it was decided, and changed by making a new scenario from it. A
// save that names the branch its page
// was drawn on, the household as null or a scenario by name, as one held
// back a moment before it is sent does, is refused where another branch
// has been opened since, so an edit meant for a scenario never lands in
// the household, nor the other way; one naming none is kept on whichever
// is open, as a save sent as it is made is. The page the save was made
// from is drawn again from the version written; and from what is held
// now after a refusal of a save from a dialog opened on a record changed
// since, so the dialog opened again opens on that, where any other
// refusal leaves the page as it is. An action answers a POST from
// anywhere, so this checks the session for itself, as every read does.
export async function amend<TResult>(
  edit: (held: Held) => Amended<TResult> | Promise<Amended<TResult>>,
  on?: null | string,
): Promise<Answer<TResult>> {
  await requireSession();
  try {
    const open = await readOpen(true);
    const { scenario, version, ...held } = heldIn(open);
    if (on !== undefined && scenario !== (on ?? "")) {
      throw new Refusal(
        "Another branch was opened before this was saved, so nothing was; make the change again",
      );
    }
    if (open.latest?.decided !== undefined) {
      throw new Refusal(
        "This scenario is decided, so it takes no edits; make a new scenario from it to change it",
      );
    }
    const { kept, result } = await edit(held);
    await keepAfter(getDb(), { scenario, version }, soundKept(kept).kept);
    refresh();
    updateTag(cacheTags.household);
    return saved(result);
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      if (error instanceof Stale) {
        refresh();
        updateTag(cacheTags.household);
      }
      return refused(error.message);
    }
    throw error;
  }
}

// The household itself as it stands, whatever branch is open, for the
// dashboard to set a scenario beside.
export async function getBaseline(): Promise<Household> {
  await requireSession();
  return (await readBaseline()).household;
}

// The closes kept on the branch open for the twelve months before the
// month its balances are as of, oldest first, each with the month it
// closed and the household it kept as readCloses reads it, carried
// through the chain and held to every rule as the latest is, both as
// kept and as it makes it, or the refusal in their words: what the
// month end reads where the invested balances landed against. The
// session is checked first, as every read's is.
export async function getClosesBack(): Promise<readonly KeptClose[]> {
  await requireSession();
  const [{ scenario }, { kept }] = await Promise.all([
    readPage(),
    readPageHeld(),
  ]);
  return cachedClosesBefore(scenario, kept.asOf);
}

// The scenario named beside the household, as Compare sets the one
// against the other, or null for a name no scenario could have or none
// is kept under. The household is the household itself, whatever branch
// is open, read once a request as the dashboard reads it. The scenario
// is its latest version, carried through the chain and held to every
// rule, with the decision it carries. What making it the household would
// leave is planOver laid over the household's bookkeeping, the copy the
// scenario was made from read for the ids of its accounts, and
// held to every rule, as adopting it holds what it writes; or the
// scenario itself where no household is kept yet, as adopting it then
// keeps it. A refusal on the way, the scenario's or the merge's, is
// answered in its words rather than thrown, so the page can say why;
// and a scenario made the household already is laid over nothing, since
// the household runs on its plan, and an account it added would read as
// one added to the household since it was made. The session is checked
// first, as every read's is.
export async function getCompared(name: string): Promise<Compared | null> {
  await requireSession();
  const { data: scenario } = scenarioName.safeParse(name);
  if (scenario === undefined) {
    return null;
  }
  const [latest, first, household] = await Promise.all([
    cachedLatest(scenario),
    cachedFirst(scenario),
    readBaseline(),
  ]);
  if (latest === null || first === null) {
    return null;
  }
  const { decided } = latest;
  const kept = answerOf(() => soundKept(upcast(latest.household)).kept);
  const read = { household, scenario: kept, version: latest.version };
  const decision =
    decided === undefined
      ? null
      : {
          kind: decided.decision,
          on: dayOf(decided.savedAt),
          reason: decided.reason,
        };
  return decision?.kind === "adopted"
    ? { ...read, decision, over: null }
    : {
        ...read,
        decision,
        over: answerOf(() => overOf(household, kept, first.household)),
      };
}

export async function getHousehold(): Promise<Household> {
  await requireSession();
  return (await readPageHeld()).household;
}

// The scenario the cookie names, or null while the household is open,
// with whether the store keeps one by that name, which it does not once
// the scenario is deleted from another device: this one's
// pages then read the household while its cookie still names the
// scenario and every save is refused, so the banner says so and offers
// the way back.
export async function getOpened(): Promise<null | Opened> {
  await requireSession();
  const [{ scenario }, name] = await Promise.all([
    readPage(),
    openedScenario(),
  ]);
  return name === null ? null : { isKept: scenario === name, name };
}

// The name of the scenario open, or null while the household is.
export async function getScenario(): Promise<null | string> {
  await requireSession();
  const { scenario } = await readPage();
  return scenario === "" ? null : scenario;
}

// The scenarios kept, open and decided apart, as the menu lists them.
export async function getScenarios(): Promise<Scenarios> {
  await requireSession();
  return readScenarios();
}

// The household now as it is kept on the branch open, the version the
// page reads, beside the household as the close before its latest point
// left it, the month of the point before the latest, carried through
// the chain and held to every rule as the latest is, or the refusal in
// their words where it cannot be read now, with its balances and the
// month they were as of read on their own where they can be; or null
// with fewer than two points, or where no version holds the close of
// that month, as one whose points were imported does not. The session
// is checked first, as every read's is.
export async function getSinceClose(): Promise<null | SinceClose> {
  await requireSession();
  const [{ scenario }, { kept }] = await Promise.all([
    readPage(),
    readPageHeld(),
  ]);
  const month = kept.points.at(-2)?.month;
  const closed =
    month === undefined ? null : await cachedClosed(scenario, month);
  return closed === null ? null : sinceOf(closed.household, kept);
}

// The sources the CMA-derived rates rested on as the household stood so
// many days ago on the branch open, and the day that version was saved
// on, as the UK names it, to say what has moved them since; or null
// before anything is kept, or where the sources kept then break a rule
// since tightened, which leaves nothing to compare. A scenario made
// since then had no version so many days ago, so the household's is
// read, as readAsOf reads it. The vintage
// before the latest one kept then is left out, since no comparison reads
// it and the page would carry it to the browser for nothing. The session
// is checked first, as every read's is.
export async function getSourcesDaysAgo(days: number): Promise<Before | null> {
  await requireSession();
  return cachedSourcesAsOf(today(), days, (await readPage()).scenario);
}

// Whether the household's month cut last is still to be closed, for
// the navigation to badge the month end: the household's
// whatever branch is open, since a month is closed in the household
// alone, read through the page's own read while the household is open.
// The session is checked first, as every read's is. A read that fails
// says nothing is due rather than fail, since the navigation is drawn
// again around the error screen a failed read leads to, and would fail
// it in turn; the screen's own reads say what failed. What Next throws
// to steer the render, as a redirect from the session's check or the
// bail-out from prerendering a read of the request, is thrown on for
// Next to act on, as it would be uncaught.
export async function isCloseDue(): Promise<boolean> {
  try {
    await requireSession();
    const { scenario } = await readPage();
    const { points } = (
      scenario === "" ? await readPageHeld() : await readBaseline()
    ).household;
    return isDue(points, closingOn(today()));
  } catch (error: unknown) {
    unstable_rethrow(error);
    return false;
  }
}

// The closes kept on the household's own branch for the twelve months
// before the month given, read afresh, as a save reads, and as
// getClosesBack reads them: what the close of the month after keeps the
// month end's reading against, from inside the save. The session is
// checked first, as every read's is.
export async function readClosesBefore(
  month: Month,
): Promise<readonly KeptClose[]> {
  await requireSession();
  return closesBefore("", month);
}

// The household held on the branch open, with the branch, the version
// it is there and whether its latest version carries a decision, read
// afresh, as a save reads it, so a cookie naming a scenario no longer
// kept is refused as a save's is: for an action that writes from the
// household open other than through amend, as a scenario is made from
// it or a LifeStrategy retarget checks the branch before contacting
// Vanguard. The session is checked first, as every read's is.
export async function readHeld(): Promise<
  Held & Read & { readonly isDecided: boolean }
> {
  await requireSession();
  const open = await readOpen(true);
  return { ...heldIn(open), isDecided: open.latest?.decided !== undefined };
}

// The household held on the branch open as a page reads it, with the
// branch and the version it is, read afresh: a cookie naming a scenario
// no longer kept reads as the household, as a page draws it, rather than
// refused as a save's is, for the export, which hands out what the
// screen shows. The session is checked first, as every read's is.
export async function readShown(): Promise<Held & Read> {
  await requireSession();
  return heldIn(await readOpen(false));
}

// Cached cross-request store readers. Each runs inside `"use cache: remote"`
// for up to an hour and is invalidated via `updateTag` on every write.
async function cachedClosed(
  scenario: string,
  month: Month,
): Promise<null | Version> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.household);
  return readClosed(getDb(), scenario, month);
}

async function cachedClosesBefore(
  scenario: string,
  month: Month,
): Promise<readonly KeptClose[]> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.household);
  return closesBefore(scenario, month);
}

async function cachedFirst(scenario: string): Promise<null | Version> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.household);
  return readFirst(getDb(), scenario);
}

async function cachedLatest(scenario: string): Promise<null | Version> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.household);
  return readLatest(getDb(), scenario);
}

async function cachedScenarios(): Promise<Scenarios> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.scenarios);
  return scenariosOf(await listScenarios(getDb()));
}

// `_day` is part of the cache key so the entry rolls over at UK midnight
// rather than varying on every millisecond of `Date.now()`.
async function cachedSourcesAsOf(
  _day: string,
  days: number,
  scenario: string,
): Promise<Before | null> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag(cacheTags.household);
  const kept = await readAsOf(
    getDb(),
    scenario,
    new Date(Date.now() - days * 86_400_000),
  );
  const sources = kept === null ? null : sourcesIn(kept.household);
  return kept === null || sources === null
    ? null
    : {
        savedOn: dayOf(kept.savedAt),
        sources: {
          ...sources,
          bny: sources.bny && { latest: sources.bny.latest, previous: null },
          cma: sources.cma && { latest: sources.cma.latest, previous: null },
        },
      };
}

// The closes kept on a branch for the twelve months before the month
// given, oldest first, each with the month it closed and the projected
// household and kept balances landedSince reads, carried through the
// chain and held to every rule as the latest is, or the refusal in
// their words.
async function closesBefore(
  scenario: string,
  month: Month,
): Promise<readonly KeptClose[]> {
  const closes = await readCloses(getDb(), scenario, {
    from: { month: month.month, year: month.year - 1 },
    to: monthBefore(month),
  });
  return closes.map(({ household, month: closed }) => ({
    before: answerOf(() => {
      const read = soundKept(upcast(household));
      return {
        household: {
          accounts: read.household.accounts,
          plan: read.household.plan,
          schedule: read.household.schedule,
          spread: read.household.spread,
        },
        kept: { accounts: read.kept.accounts, asOf: read.kept.asOf },
      };
    }),
    month: closed,
  }));
}

// The latest version kept on a branch, carried to this shape by the
// chain, or the household before anything is saved, its balances as of
// the end of the month before this one, so that its plan starts in this
// one, which the app makes in memory and so never goes through the
// chain; held to every rule as it is today, so a version the rules have
// since tightened past is refused in their words rather than handed to
// the engine to throw on, and with the branch and the version it is,
// which a save writes the one after. The month is read at request time,
// since the session is read before anything that reads it.
function heldIn({ latest, scenario }: Open): Held & Read {
  return {
    ...soundKept(
      latest === null
        ? nothingKeptIn(monthBefore(thisMonth()))
        : upcast(latest.household),
    ),
    scenario,
    version: latest?.version ?? 0,
  };
}

// What making the scenario the household would leave, held to every
// rule: the scenario as kept laid over the household's bookkeeping, the
// copy it was made from read for its accounts' ids alone, or the scenario
// itself where no household is kept; the scenario's own refusal where
// it has one, thrown again for the caller to answer.
function overOf(
  household: Held & Read,
  scenario: Answer<Kept>,
  first: unknown,
): Held {
  if (scenario.kind === "refused") {
    throw new Refusal(scenario.reason);
  }
  return soundKept(
    household.version === 0
      ? scenario.value
      : planOver(household.kept, scenario.value, forkOf(first)),
  );
}

// Reads a branch's latest version straight from Postgres, bypassing the
// cross-request cache for actions and uncached reads.
async function readFreshLatest(scenario: string): Promise<null | Version> {
  return readLatest(getDb(), scenario);
}

// The branch open and its latest version, read through the reader given
// (afresh by default, or via `cachedLatest` for page reads): the
// scenario the cookie names where the store keeps one by that name, and
// the household where it names none. A name no scenario is kept under,
// as one deleted from another device, reads as the household for a page,
// under a banner naming it as gone; but a save from a page drawn in it
// is refused, so what was meant for a scenario is never kept in the
// household.
async function readOpen(
  isSaving: boolean,
  read: (scenario: string) => Promise<null | Version> = readFreshLatest,
): Promise<Open> {
  const name = await openedScenario();
  if (name !== null) {
    const latest = await read(name);
    if (latest !== null) {
      return { latest, scenario: name };
    }
    if (isSaving) {
      throw new Refusal("No scenario is kept under that name");
    }
  }
  return { latest: await read(""), scenario: "" };
}

// The scenarios listed, open and decided apart, the decided ones the
// latest first.
function scenariosOf(listed: readonly Listed[]): Scenarios {
  const decided = (decision: Decided["decision"]): readonly string[] =>
    listed
      .filter((row) => row.decision === decision)
      .toSorted((one, other) => other.savedAt.getTime() - one.savedAt.getTime())
      .map(({ name }) => name);
  return {
    adopted: decided("adopted"),
    open: listed
      .filter(({ decision }) => decision === null)
      .map(({ name }) => name),
    rejected: decided("rejected"),
  };
}

// The household as a close kept it, carried through the chain and held
// to every rule, or the refusal in their words with the balances it
// holds read on their own, beside the household now.
function sinceOf(household: unknown, now: Kept): SinceClose {
  const before = answerOf(() => soundKept(upcast(household)).kept);
  return {
    balances: before.kind === "refused" ? balancesIn(household) : null,
    before,
    now,
  };
}
