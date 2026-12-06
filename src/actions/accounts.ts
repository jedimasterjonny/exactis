"use server";

import * as z from "zod";

import type {
  Account,
  AccountDraft,
  AccountValues,
  Share,
} from "@/data/accounts";
import type { CarValues } from "@/data/cars";
import type { Kept } from "@/data/household";
import type { HouseValues } from "@/data/houses";
import type { IncomeLine } from "@/data/income";
import type { KeptPoint } from "@/data/progress";
import type { Month } from "@/data/schedule";
import type { Secured, SecuredRecords } from "@/data/secured";
import type { Answer } from "@/lib/answer";
import type { Held } from "@/store/household";

import {
  accountKinds,
  cadences,
  fundings,
  growthKinds,
  isPension,
  toAccount,
} from "@/data/accounts";
import {
  agreements,
  isSound as isSoundCar,
  toRecords as toCarRecords,
} from "@/data/cars";
import { account as heldAccount } from "@/data/household";
import { isSound, statuses, toRecords } from "@/data/houses";
import { moving } from "@/data/milestones";
import { netWorthOf, pointOf } from "@/data/progress";
import {
  month,
  named,
  noted,
  pounds,
  recordId,
  sentNote,
  target,
} from "@/data/schemas";
import { Refusal, refused } from "@/lib/answer";
import { keptOf, landedSince } from "@/lib/landed";
import {
  cutOf,
  formatMonth,
  isOnOrBefore,
  monthsBetween,
  today,
} from "@/lib/months";
import { standingOf } from "@/lib/moved";
import { plannedOf } from "@/lib/planned";
import { found, holdUnchanged, replaced, written } from "@/lib/records";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";
import { amend, readClosesBefore } from "@/store/household";

// What a car may carry, checked against the model's own list and its
// own soundness so the two cannot drift: the figures whole and never
// negative, the floor among them, the depreciation no more than losing
// everything, since below that a year's growth is not a number, the
// finance's rate no lower than nothing, a financed car owing and paying
// something, a PCP owing more than a balloon of something and a loan no
// balloon, a car owned outright owing, paying and charged nothing,
// since the form zeroes what its agreement hides, the name as typed
// less the space around it, and the loan the finance was opened from
// by its id, or none.
const car = z
  .object({
    agreement: z.enum(agreements),
    balance: pounds,
    balloon: pounds,
    depreciation: z.number().max(1),
    floor: pounds,
    loan: recordId.nullable(),
    name: named,
    payment: pounds,
    rate: z.number().nonnegative(),
    value: pounds,
  })
  .refine(isSoundCar)
  .refine(
    (draft) =>
      draft.agreement !== "outright" ||
      (draft.balance === 0 &&
        draft.balloon === 0 &&
        draft.payment === 0 &&
        draft.rate === 0),
  ) satisfies z.ZodType<CarValues>;

// What a house may carry, checked against the model's own list and its
// own soundness so the two cannot drift: the figures whole and never
// negative, the ceiling among them, the house's growth no lower than
// losing everything, as an account's rate is, each sub-account's rate
// no lower than nothing and the loan it was opened from by its id, or
// none, no two opened from one, since the dialog opens one a loan and
// two would write the same loan twice, a mortgaged house held in a
// sub-account at least, each owing and paying something, a house owned
// outright in none, since the form drops what its status hides, the
// month it was bought in and the price, which its soundness holds to
// something, the name as typed less the space around it, and a move or
// none: at a milestone by its id, in a whole year, its figures whole
// and never negative, the share borrowed no more than the whole price
// and the rate no lower than nothing. That the milestone is one the
// household lists, reached at an age, is the household's to hold.
const house = z
  .object({
    bought: z.object({ month, price: pounds }),
    ceiling: pounds,
    growth: z.number().min(-1),
    move: z
      .object({
        at: recordId,
        ceiling: pounds,
        loanToValue: z.number().min(0).max(1),
        price: pounds,
        rate: z.number().nonnegative(),
        term: z.number().int().nonnegative(),
        year: z.number().int(),
      })
      .nullable(),
    name: named,
    parts: z.array(
      z.object({
        balance: pounds,
        loan: recordId.nullable(),
        payment: pounds,
        rate: z.number().nonnegative(),
      }),
    ),
    status: z.enum(statuses),
    value: pounds,
  })
  .refine(isSound)
  .refine((draft) => draft.status === "mortgaged" || draft.parts.length === 0)
  .refine((draft) => {
    const opened = draft.parts.flatMap(({ loan }) =>
      loan === null ? [] : [loan],
    );
    return new Set(opened).size === opened.length;
  }) satisfies z.ZodType<HouseValues>;

// What a save may carry, checked against the model's own lists so the
// two cannot drift: the figures whole, a contribution, a cap and a
// balloon never negative, a rate no lower than losing everything, since
// below that a year's growth is not a number, the name as typed less
// the space around it, which the form also trims, an optional
// Portfolio Performance account name trimmed the same way or null, and
// the shares the
// salaries feeding the account sacrifice, each a fraction of the base
// at most against a line by its id, one share a line, since the dialog
// holds one and two would write the same line twice, and none against
// anything but a pension, since only a pension is fed. What holds the
// account as a whole is the household's to hold once it is written in:
// a balance below nothing only on a debt, the spare money only into an
// account that takes it, an owner on an ISA or a pension, one the
// household lists, and on nothing else, a portfolio link only on a
// saving, a fixed sum within its
// allowance on its own, a debt paying its own fixed sum paying it off,
// since the engine charges that sum to the month the loan maths says
// the payments end in and a payment the interest swallows gives it no
// such month, and the mark of an account droppable on a pension
// alone.
const values = z
  .object({
    balance: z.number().int(),
    balloon: pounds,
    cadence: z.enum(cadences),
    cap: pounds,
    contribution: pounds,
    funding: z.enum(fundings),
    growth: z.enum(growthKinds),
    isDroppable: z.boolean(),
    kind: z.enum(accountKinds),
    name: named,
    owner: recordId.nullable(),
    portfolio: named.nullable(),
    rate: z.number().min(-1),
    shares: z.array(
      z.object({ line: recordId, sacrifice: z.number().min(0).max(1) }),
    ),
  })
  .refine((draft) => isPension(draft) || draft.shares.length === 0)
  .refine(
    (draft) =>
      new Set(draft.shares.map((share) => share.line)).size ===
      draft.shares.length,
  ) satisfies z.ZodType<AccountDraft>;

// Where a save of an asset writes, over the asset with the id or as a
// new one for none, the asset with its loans as the dialog opened on
// them, or none for a new one, and the word the asset is called by.
interface Opening {
  readonly at: null | number;
  readonly noun: string;
  readonly opened: null | Secured;
}

// A record as its dialog opened on it, or none for a new one, parsed as
// the household parses its accounts so the record opened and the one
// held now compare key for key: an account, and an asset with the loans
// secured on it.
const openedAccount = heldAccount.nullable();
const openedAsset = z
  .object({ asset: heldAccount, loans: z.array(heldAccount) })
  .nullable() satisfies z.ZodType<null | Secured>;

// A month end as the worksheet sends it: the month the balances are now
// as of, each balance checked against it, by the account's id, and the
// note on the month, where one is written.
interface Closed {
  readonly asOf: Month;
  readonly balances: readonly {
    readonly balance: number;
    readonly id: number;
  }[];
  readonly note?: string;
}

// What a month end may carry: a month, and each balance whole pounds,
// each account once. The note is parsed apart, since a person can type
// one past its rule, and is refused in words rather than failing.
const closed = z.object({
  asOf: month,
  balances: z
    .array(z.object({ balance: z.number().int(), id: recordId }))
    .refine(
      (listed) => new Set(listed.map(({ id }) => id)).size === listed.length,
    ),
}) satisfies z.ZodType<Closed>;

// An order: every account's id once, so the household can place them
// all.
const order = z
  .array(recordId)
  .nonempty()
  .refine((ids) => new Set(ids).size === ids.length);

// Closes the month: moves the month the household's balances are as
// of, the one whose cut they were read on and the one before the plan
// starts in, writes the balances checked against it, each dated
// today, whether it moved or was confirmed as it stood, records the
// month's progress point off the accounts as they now stand, and hands
// back the month as the household now has it and whether its point was
// recorded. Every other balance stays as it was, with the day it was
// set, so a balance nobody checked is never taken for one somebody did,
// and none is made up for a month it was not read in. The point sums
// every account, checked or not, since once the month is closed every
// balance is as of it. It is recorded only for the month of the latest
// point kept or one after it, or for any month where none is kept, and
// is written over the latest where the months are the same and after
// it otherwise; a month before the latest moves the balances and
// records nothing, since the balances read now are not what the
// accounts held then, and the points before the latest are never
// touched. The note sent lands on the point recorded, what is sent
// being what it keeps, so a month closed again keeps the note sent with
// it or none; a month that records no point keeps no note, and one sent
// with it is refused, in words naming the latest's month, as a note
// past its rule is before anything is read, so a note is never dropped
// unsaid. A point recorded after the latest, while the balances are
// still as of the latest's month, has the latest keep the month end's
// reading of the household as it stands before this close: where the
// invested balances landed among the futures of the oldest close in the
// year before it that gives a reading, as VII.iii reads it, where the
// plan stands, and the twelve months after it as the plan carries the
// household then, as what net worth moves by from the latest's, where
// the plan gives them. The latest is still the latest when it is given
// them. The closes are read only then, once nothing above has refused,
// so a month closed again or closed back reads none and keeps nothing;
// and a month may keep a reading VII.iii never drew, since What moved's
// gate is not asked. An error of the engine's in the reading fails the
// close, as anything thrown that is no refusal does. A month not cut by
// today is refused, since its balances are read on its cut, and so is
// one before the plan's owner was born, since the plan would run from
// it; a balance against an id no account has is refused as well, and so
// is a list naming one twice, which the worksheet could not have sent.
// The month, the balances, the point and the reading land together or
// not at all, and a balance the household's rules refuse, such as one
// below nothing on anything but a debt, is refused in their words. A
// month is closed in the household alone, and refused while a scenario
// is open, since it would be lost there whichever way the scenario
// went: adopting one keeps the household's bookkeeping over the
// scenario's, and dropping one deletes it. Checked as a save is.
export async function closeBalances(
  draft: Closed,
): Promise<Answer<{ readonly asOf: Month; readonly isRecorded: boolean }>> {
  await requireSession();
  const { asOf, balances } = closed.parse(draft);
  const sent = sentNote.safeParse(draft.note);
  if (!sent.success) {
    return refused(noted);
  }
  const note = sent.data;
  const scenario = await openedScenario();
  return amend(async ({ household, kept }) => {
    if (scenario !== null) {
      throw new Refusal("Leave the scenario to close the month");
    }
    if (cutOf(asOf) > today()) {
      throw new Refusal(
        "The balances are as of a month cut by today, on its 25th or the working day before",
      );
    }
    if (asOf.year < household.plan.born) {
      throw new Refusal(
        "The balances are as of a month after the plan's owner was born",
      );
    }
    const accounts = balances.reduce<readonly Account[]>(
      (written, { balance, id }) =>
        replaced(written, {
          ...found(written, id, "account"),
          balance,
          setOn: today(),
        }),
      kept.accounts,
    );
    const latest = kept.points.at(-1);
    const isRecorded = latest === undefined || isOnOrBefore(latest.month, asOf);
    if (!isRecorded && note !== undefined) {
      throw new Refusal(
        `A month before ${formatMonth(latest.month)} records no progress point, so it keeps no note`,
      );
    }
    const held =
      latest !== undefined &&
      monthsBetween(latest.month, asOf) > 0 &&
      monthsBetween(kept.asOf, latest.month) === 0
        ? [
            ...kept.points.slice(0, -1),
            { ...latest, ...(await readingOf({ household, kept }, latest)) },
          ]
        : kept.points;
    const points = isRecorded
      ? [
          ...held.filter((point) => monthsBetween(point.month, asOf) > 0),
          { ...pointOf(accounts, asOf), ...(note !== undefined && { note }) },
        ]
      : kept.points;
    return {
      kept: { ...kept, accounts, asOf, points },
      result: { asOf, isRecorded },
    };
  });
}

// Places the accounts in the order the ids are given, which is the order
// they are listed in and the order the spare money is handed down them.
// The order must name every account and no other: one that left an
// account out would leave it with no place, and one naming an id no
// account has is a caller's mistake rather than a result. Checked as a
// save is.
export async function placeAccountsInOrder(
  ids: readonly number[],
): Promise<Answer<undefined>> {
  await requireSession();
  const placed = order.parse(ids);
  return amend(({ kept }) => {
    if (placed.length !== kept.accounts.length) {
      throw new Refusal("Not every account was placed");
    }
    return {
      kept: {
        ...kept,
        accounts: placed.map((id) => found(kept.accounts, id, "account")),
      },
      result: undefined,
    };
  });
}

// Deletes the account with that id, and what cannot stand without it: a
// house takes the loans secured on it and their payments, and a loan
// takes its payments; a salary feeding the account stops, and is
// left earned whole, giving up nothing, its employer's match and floor
// going with the pension. All of it goes together or none of it does.
// Checked as a save is.
export async function removeAccount(id: number): Promise<Answer<undefined>> {
  await requireSession();
  const at = recordId.parse(id);
  return amend(({ kept }) => {
    found(kept.accounts, at, "account");
    const gone = new Set([
      at,
      ...kept.accounts
        .filter(({ secures }) => secures === at)
        .map((loan) => loan.id),
    ]);
    return {
      kept: {
        ...kept,
        accounts: kept.accounts.filter((account) => !gone.has(account.id)),
        schedule: {
          expenses: kept.schedule.expenses.filter(
            ({ pays }) => pays === undefined || !gone.has(pays),
          ),
          income: kept.schedule.income.map((line) =>
            line.feeds === at
              ? { ...line, feeds: null, floor: 0, match: 0, sacrifice: 0 }
              : line,
          ),
        },
      },
      result: undefined,
    };
  });
}

// Writes an account: a new one when the id is null, given the
// household's next id, else over the one with that id, keeping the
// asset a loan is secured on, and hands back the account as the
// household now has it. An action answers a POST from anywhere, so it
// checks the session for itself and parses what it was sent rather than
// trusting the form; a value the form could not have sent fails loudly.
// The household holds a pension a salary feeds to staying a pension and
// a debt a line pays to staying a debt, so an edit that would make
// either anything else is refused, and the salary is unlinked or the
// payments sent away first. The shares the dialog holds for the salaries
// feeding the account are written over theirs with it, each held to a
// line feeding the account; a new account is fed by nothing, so a share
// sent with one is refused. The dialog sends the account as it opened
// on it beside the draft, and an edit of one changed since, as by a
// month end on another device, is refused rather than written back over
// the change; the shares are no part of that, since only those changed
// are sent. The account and its shares land together or not at all.
export async function saveAccount(
  id: null | number,
  draft: AccountDraft,
  opened: Account | null,
): Promise<Answer<Account>> {
  await requireSession();
  const at = target.parse(id);
  const { shares, ...parsed } = values.parse(draft);
  const asOpened = openedAccount.parse(opened);
  return amend(({ household, kept }) => {
    if (at !== null) {
      holdUnchanged(
        asOpened,
        found(household.accounts, at, "account"),
        "account",
      );
    }
    const entered = writtenIn(kept, at, parsed);
    return {
      kept: {
        ...entered.kept,
        schedule: {
          ...entered.kept.schedule,
          income: sacrificed(
            entered.kept.schedule.income,
            entered.result.id,
            shares,
          ),
        },
      },
      result: entered.result,
    };
  });
}

// Writes a car as the records it is, a new one when the id is null and
// over the car with that id otherwise: the car's own account, and for a
// financed car the loan secured on it and the line of its payments, so
// the finance appears among the accounts and its payments among the
// expenses with no more asked of the form, and hands back the car's own
// account. Checked as a save is, the payments laid from the month the
// plan starts in, the one after the balances' month, and refused where
// the car or its finance changed since the dialog opened on them.
export async function saveCar(
  id: null | number,
  draft: CarValues,
  opened: null | Secured,
): Promise<Answer<Account>> {
  await requireSession();
  const at = target.parse(id);
  const parsed = car.parse(draft);
  const asOpened = openedAsset.parse(opened);
  return amend((held) =>
    securedIn(
      held,
      { at, noun: "car", opened: asOpened },
      toCarRecords(parsed, held.household.plan),
    ),
  );
}

// Writes a house as the records it is, a new one when the id is null
// and over the house with that id otherwise: the house's own account,
// and for a mortgaged house the loan each sub-account is and the line of
// its payments, so the mortgage appears among the accounts and its
// payments among the expenses with no more asked of the form, and hands back the
// house's own account. Checked as a save is, the payments laid from the
// month the plan starts in, the one after the balances' month, and
// refused where the house or its loans changed since the dialog opened
// on them, as a pull of its prices would change it.
export async function saveHouse(
  id: null | number,
  draft: HouseValues,
  opened: null | Secured,
): Promise<Answer<Account>> {
  await requireSession();
  const at = target.parse(id);
  const parsed = house.parse(draft);
  const asOpened = openedAsset.parse(opened);
  return amend((held) =>
    securedIn(
      held,
      { at, noun: "house", opened: asOpened },
      toRecords(parsed, held.household.plan),
    ),
  );
}

// Two accounts in the order of their ids.
function byId(first: Account, second: Account): number {
  return first.id - second.id;
}

// An account as written, dated with the day its balance was set: today
// for a new one and for one whose balance the save changes, and the day
// the account had for one whose balance it leaves as it was, so a save
// of a name or a rate does not date a balance nobody looked at. An
// account undated before stays undated until its balance is set.
function dated(account: Account, listed: Account | undefined): Account {
  if (listed?.balance !== account.balance) {
    return { ...account, setOn: today() };
  }
  return listed.setOn === undefined
    ? account
    : { ...account, setOn: listed.setOn };
}

// A loan secured on an asset and the line of its payments, written over
// the loan given, which keeps its id, and so does the line paying it;
// what is added takes the next, the loan before its line.
function loanIn(
  kept: Kept,
  { account, line: paying }: SecuredRecords["loans"][number],
  {
    loan,
    secures,
  }: { readonly loan: Account | undefined; readonly secures: number },
): Kept {
  const { accounts, next, schedule } = kept;
  const debt = dated(
    { ...toAccount(account, loan?.id ?? next), secures },
    loan,
  );
  const afterDebt = loan === undefined ? next + 1 : next;
  const line = schedule.expenses.find(({ pays }) => pays === debt.id);
  const payments = { ...paying, id: line?.id ?? afterDebt, pays: debt.id };
  return {
    ...kept,
    accounts:
      loan === undefined ? [...accounts, debt] : replaced(accounts, debt),
    next: line === undefined ? afterDebt + 1 : afterDebt,
    schedule: {
      ...schedule,
      expenses:
        line === undefined
          ? [...schedule.expenses, payments]
          : replaced(schedule.expenses, payments),
    },
  };
}

// The month end's reading of the household as held, for its latest
// point, the one given, to keep: where the invested balances landed
// among the futures of the oldest close in the year before that gives a
// reading, as VII.iii reads it, read only where one does; where the plan
// stands; and the year planned, the twelve months plannedOf carries the
// household over, each what net worth moves by from the point's, kept
// only where plannedOf gives them.
async function readingOf(
  { household, kept }: Held,
  latest: KeptPoint,
): Promise<Pick<KeptPoint, "landed" | "planned" | "standing">> {
  const { landed } = landedSince(await readClosesBefore(kept.asOf), kept);
  const ahead = plannedOf(household);
  return {
    ...(landed !== null && { landed: keptOf(landed) }),
    ...(ahead.length > 0 && {
      planned: ahead.map(({ worth }) => worth - netWorthOf(latest)),
    }),
    standing: standingOf(kept),
  };
}

// The shares written over the salaries' own, each against the line it
// names, which has to be one feeding the account: a share written
// against a line feeding another, or none, would land elsewhere or
// nowhere, and is refused as a caller's mistake.
function sacrificed(
  income: readonly IncomeLine[],
  account: number,
  shares: readonly Share[],
): IncomeLine[] {
  return shares.reduce<IncomeLine[]>(
    (lines, share) => {
      const line = lines.find(({ id }) => id === share.line);
      if (line?.feeds !== account) {
        throw new Refusal("No salary feeding the account has the id");
      }
      return replaced(lines, { ...line, sacrifice: share.sacrifice });
    },
    [...income],
  );
}

// An asset and the loans secured on it, written: the asset as a new
// account when the id is null and over the one with that id otherwise,
// and hands back the asset's account. An edit finds the loans by the
// asset and writes each loan sent over the one it was opened from, by
// its id, wherever it is listed, adds one opened from none, and sends
// the loans none was opened from away with their lines; an asset with
// no loan against it now sends every loan away. An id naming no loan
// secured on the asset, as one sent away since the form was drawn or
// another account altogether, is refused, so a save never writes one
// loan's figures over another. An edit is refused as well where the
// asset or a loan secured on it changed since its dialog opened on
// them, as the household reads them, or a loan was added or sent away,
// the loans compared by id, since the order they are listed in is no
// part of what the dialog edits. The whole lands together or not at
// all.
function securedIn(
  { household, kept }: Held,
  { at, noun, opened }: Opening,
  { asset, loans }: SecuredRecords,
): { readonly kept: Kept; readonly result: Account } {
  if (at !== null) {
    holdUnchanged(
      opened && {
        ...opened,
        asset: moving(opened.asset, kept.milestones, household.plan),
        loans: opened.loans.toSorted(byId),
      },
      {
        asset: found(household.accounts, at, "account"),
        loans: household.accounts
          .filter(({ secures }) => secures === at)
          .toSorted(byId),
      },
      noun,
    );
  }
  const entered = writtenIn(kept, at, asset);
  const { accounts, schedule } = entered.kept;
  const secures = entered.result.id;
  const had = accounts.filter((account) => account.secures === secures);
  const sent = new Set(loans.map(({ loan }) => loan));
  const gone = new Set(
    had.filter(({ id }) => !sent.has(id)).map(({ id }) => id),
  );
  const left: Kept = {
    ...entered.kept,
    accounts: accounts.filter(({ id }) => !gone.has(id)),
    schedule: {
      ...schedule,
      expenses: schedule.expenses.filter(
        ({ pays }) => pays === undefined || !gone.has(pays),
      ),
    },
  };
  return {
    kept: loans.reduce((written, borrowing) => {
      const loan = had.find(({ id }) => id === borrowing.loan);
      if (borrowing.loan !== null && loan === undefined) {
        throw new Refusal("No loan secured on the asset has the id");
      }
      return loanIn(written, borrowing, { loan, secures });
    }, left),
    result: entered.result,
  };
}

// The account written into the household: added as the next when the
// id is null, else written over the one with that id in its place,
// keeping the asset a loan is secured on, since what an account
// secures is not among the values a save sends, carrying the purchase
// and the move a house and the limit an asset sends beside its values,
// and dated as below.
function writtenIn(
  kept: Kept,
  at: null | number,
  values: AccountValues & Pick<Account, "bought" | "limit" | "move">,
): { readonly kept: Kept; readonly result: Account } {
  const {
    next,
    records,
    written: account,
  } = written(
    kept.accounts,
    { at, next: kept.next, noun: "account" },
    (id, listed) =>
      dated(
        {
          ...toAccount(values, id),
          ...(listed?.secures !== undefined && { secures: listed.secures }),
        },
        listed,
      ),
  );
  return { kept: { ...kept, accounts: records, next }, result: account };
}
