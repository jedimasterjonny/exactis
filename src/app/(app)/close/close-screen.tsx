import type { JSX, ReactNode } from "react";

import { Briefcase, CalendarCheck, History } from "lucide-react";
import Link from "next/link";
import { Suspense, use, useId } from "react";

import type { WorksheetRow } from "@/components/app/atoms/worksheet";
import type { TrackRow } from "@/components/app/organisms/track-record";
import type { Household, Kept } from "@/data/household";
import type { Plan } from "@/data/plan";
import type { KeptPoint } from "@/data/progress";
import type { Month } from "@/data/schedule";
import type { Targets } from "@/data/targets";
import type { TaxYearAllowances as TaxYearAllowancesData } from "@/lib/allowances";
import type { Answer } from "@/lib/answer";
import type { KeptClose, Landed, Passed } from "@/lib/landed";
import type { Group, Moved, RateSource, Standing } from "@/lib/moved";
import type { MonthEndPortfolio } from "@/lib/portfolio-balances";
import type { PortfolioFreshness } from "@/lib/sources";
import type { SinceClose } from "@/store/household";

import { KeptNote } from "@/components/app/atoms/kept-note";
import { Ledger } from "@/components/app/atoms/ledger";
import { Note } from "@/components/app/atoms/note";
import { PortfolioSync } from "@/components/app/atoms/portfolio-sync";
import { StepBar } from "@/components/app/atoms/step-bar";
import { Worksheet } from "@/components/app/atoms/worksheet";
import { Caution } from "@/components/app/molecules/caution";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { MonthEnd } from "@/components/app/organisms/month-end";
import { SectionCard } from "@/components/app/organisms/section-card";
import { SourcePulls } from "@/components/app/organisms/source-pulls";
import { TaxYearAllowances } from "@/components/app/organisms/tax-year-allowances";
import {
  TrackRecord,
  TrackRecordPending,
} from "@/components/app/organisms/track-record";
import { Screen } from "@/components/app/templates/screen";
import { buttonVariants } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { ageIn, risenBy } from "@/data/plan";
import { isDue } from "@/data/progress";
import { runLength } from "@/engine/futures";
import { laidOut } from "@/engine/projection";
import { answerOf, refused } from "@/lib/answer";
import { counted, formatCount } from "@/lib/count";
import { bandOf, keptOf, landedSince } from "@/lib/landed";
import { listed } from "@/lib/list";
import { formatGbp, formatSignedGbp, formatWholePercent } from "@/lib/money";
import {
  cutOf,
  formatDay,
  formatMonth,
  formatMonthShort,
  formatMonthSpan,
  monthAfter,
  monthName,
  monthsBack,
  monthsBetween,
} from "@/lib/months";
import {
  areaNames,
  movedOver,
  movedSince,
  sourceNames,
  standingOf,
} from "@/lib/moved";
import {
  cogitator,
  monthEnd,
  portfolio as portfolioScreen,
  sectionLabel,
  subsectionLabel,
} from "@/lib/nav";
import { formatPortfolioDates, isPortfolioFreshFor } from "@/lib/sources";

// How the household's owned portfolio file stands for the month end:
// its freshness dates together with whether its target allocation is
// refused, synced (carrying the synced targets for trade offers), or
// unsynced (with an optional live-CMA sync blocker).
export type ClosePortfolio = PortfolioFreshness &
  (
    | { readonly blockedReason?: string; readonly kind: "unsynced" }
    | { readonly kind: "refused"; readonly reason: string }
    | { readonly kind: "synced"; readonly targets: Targets }
  );

// A band of the futures as the card where the invested balances landed
// gives it, to three significant figures, so a small pot's band over a
// month is not rounded onto a single figure.
const banded = new Intl.NumberFormat("en-GB", {
  currency: "GBP",
  maximumSignificantDigits: 3,
  style: "currency",
});

// Why a close is passed over, as the note naming it says.
const passedWhy: Record<Passed["kind"], string> = {
  short: "its plan has no spread to draw futures from",
  unchecked: "no invested balance was checked at both it and this one",
  unreadable: "it is in a form this app cannot read",
};

// What each group of the walk is called as a row of what moved.
const groupNames: Record<Group, string> = {
  balances: "Balances against the plan",
  changes: "Your changes",
  rates: "Rates and their sources",
};

// The sources each tab of the assumptions screen holds, in its order.
const tabs: readonly (readonly RateSource[])[] = [
  ["rateSet", "cmaMode", "rates", "cma", "bny", "curve", "deductions"],
  ["targets"],
  ["glide"],
];

interface CloseScreenProps {
  readonly allowances?: null | TaxYearAllowancesData;
  readonly closes: null | Promise<readonly KeptClose[]>;
  readonly household: Household;
  readonly isInScenario: boolean;
  readonly isUpdating: boolean;
  readonly month: Month;
  readonly portfolio: ClosePortfolio | null;
  readonly portfolioBalances?: MonthEndPortfolio | undefined;
  readonly since: null | SinceClose;
  readonly today: string;
}

// What moved the plan since the close before the latest, the month that
// close's balances were as of, and whether they alone were read, laid
// over the household now.
interface Compared {
  readonly asOf: Month;
  readonly isLaid: boolean;
  readonly moved: Moved;
}

// A month of the track record, with the point kept for it, the latest's
// with the readings VII.iii reads now, or null for a month not closed.
interface Entry {
  readonly month: Month;
  readonly point: KeptPoint | null;
}

// Where a month falls in the track record: its first, its latest, or
// one between.
type Place = "between" | "first" | "latest";

// Where the plan stood at a month end, as a point keeps it.
type PointStanding = NonNullable<KeptPoint["standing"]>;

// The liquid worth a walk of what moved reaches, from its lowest to its
// highest, and whether its steps are drawn as bars on that scale.
interface Span {
  readonly hi: number;
  readonly isDrawn: boolean;
  readonly lo: number;
}

// A standing kept at a month end, with the month it was kept at and
// its liquid worth carried into today's money.
interface Stood {
  readonly liquid: number;
  readonly month: Month;
  readonly standing: PointStanding;
}

// The month end: the month whose balances were cut last closed onto the
// household, and once it is, what moved the plan since the close before.
// The title gives the answer. Until the month is closed, which its latest
// progress point says, the screen is the worksheet that closes it,
// opening on that month, headed by the sources its balances rest on to
// pull first, and says since when a month has been due: the
// cut of the month after the latest point's, or that none is closed yet
// with no point kept. Once it is, the balances the close set against those it
// closed from, with what the plan paid in beside what Portfolio says
// was, where it says, and beneath them, ruled off, the note the latest
// point keeps, where it keeps one; what moved the plan since the close
// before as the steps movedSince takes, drawn as a waterfall of
// the liquid worth where two steps or more moved it, the caption saying
// the order they are taken in and a note the ends of the scale, with a
// note where the plan now ends before the age the worth is held at that
// every row reads it where the plan ends, and where the retirement the
// month end expected is before the plan starts that every row reads it
// where the plan starts, and where a step moved
// retirement that the worth is still read at the same age, and what the
// plan paid into
// the ISAs and the GIAs, offered to the cogitator, and between the two
// where the invested balances landed among the futures of a close in
// the year before and the track record of that reading month by month,
// once the closes given are read, in a boundary of its own so the rest
// is drawn first, which holds the track record's height while it waits
// where a reading is kept; with the next close
// due and what mostly moved said in the meta line, and the balances to
// update in the header, which opens the same worksheet on the month
// closed, for a close to be made again or another month picked, with the
// way back, the worksheet's note opening on the latest point's where the
// month picked is its month. A close before the latest kept in a form
// this app cannot read whole is compared by the balances it set alone,
// carried on by the plan
// now, which takes in the rates and the household's changes since, and
// the screen says so. A household with no close before the latest, one
// whose balances cannot be read either, one the rules refuse moved on
// now, or one whose balances have since been closed back onto that
// close's month or before it, has nothing to compare with, and says why,
// with the latest point's note beneath, as the balances would have it.
// A month is closed in the household alone, so while a scenario is open
// the screen says to leave it, and nothing else, rather than lay the
// scenario's balances out to be refused. The month cut last and the day
// are given rather than read, as the household and the close before the
// latest are.
export function CloseScreen({
  allowances = null,
  closes,
  household,
  isInScenario,
  isUpdating,
  month: due,
  portfolio,
  portfolioBalances,
  since,
  today,
}: CloseScreenProps): JSX.Element {
  const label = sectionLabel(monthEnd);
  if (isInScenario) {
    return (
      <Screen label={label} title={monthEnd.title}>
        <EmptyState
          description="Leave the scenario to close the month."
          icon={CalendarCheck}
          title="A month is closed in the household"
        />
      </Screen>
    );
  }
  const latest = household.points.at(-1);
  const isOpen = isDue(household.points, due);
  const month = monthName(due.month, "long");
  const after = monthAfter(due);
  const next = `${monthName(after.month, "long")} closes from ${cutDay(after)}`;
  if (latest === undefined || isOpen || isUpdating) {
    const { plan, schedule } = laidOut(
      household.accounts,
      household.schedule,
      household.plan,
    );
    return (
      <Screen
        {...(!isOpen && {
          actions: (
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={monthEnd.href}
            >
              What moved
            </Link>
          ),
        })}
        label={label}
        meta={isOpen ? dueSince(latest?.month) : next}
        title={isOpen ? `${month} isn't closed yet` : `${month} is closed`}
      >
        <MonthEnd
          accounts={household.accounts}
          isUpdating={isUpdating}
          latest={latest}
          month={due}
          plan={plan}
          portfolio={portfolioBalances}
          schedule={schedule}
          sources={
            <SourcePulls
              household={household}
              month={due}
              portfolio={portfolio}
              today={today}
            />
          }
          today={today}
        />
      </Screen>
    );
  }
  const compared = comparedOf(since, month);
  const { note } = latest;
  const noted = note !== undefined && (
    <KeptNote className="border-t pt-4" note={note} />
  );
  const update = (
    <Link
      className={buttonVariants({ size: "sm" })}
      href={`${monthEnd.href}?update`}
    >
      <CalendarCheck aria-hidden />
      Update balances
    </Link>
  );
  if (compared?.kind !== "saved") {
    return (
      <Screen
        actions={update}
        label={label}
        meta={next}
        title={`${month} is closed`}
      >
        <SectionCard label={subsectionLabel(monthEnd, 1)} title="What moved">
          <CardContent className="grid gap-4">
            <EmptyState
              description={
                compared === null
                  ? "What moved shows from the next close, once there is a close before it to compare with."
                  : compared.reason
              }
              icon={History}
              title="Nothing to compare with"
            />
            {noted}
          </CardContent>
        </SectionCard>
        <AllowancesCard
          allowances={allowances}
          label={subsectionLabel(monthEnd, 2)}
          ownerCount={household.owners.length}
        />
      </Screen>
    );
  }
  const { asOf, isLaid, moved } = compared.value;
  const { plan } = household;
  const span = spanOf(moved);
  const rows = rowsOf(compared.value, plan, span);
  const most = rows
    .slice(1, -1)
    .toSorted((one, other) => Math.abs(other.liquid) - Math.abs(one.liquid))[0];
  return (
    <Screen
      actions={update}
      label={label}
      meta={
        most === undefined
          ? next
          : `Mostly ${most.row.label.toLowerCase()} · ${next}`
      }
      title={titleOf(moved, month, plan)}
    >
      <SectionCard
        {...(moved.balances.unchecked > 0 && {
          caption: `${counted(moved.balances.unchecked, "balance")} left as it stood`,
        })}
        label={subsectionLabel(monthEnd, 1)}
        title={`Balances on ${formatDay(cutOf(due))}`}
      >
        <CardContent className="grid gap-4">
          <Ledger
            steps={[
              {
                detail: formatDay(cutOf(asOf)),
                figure: formatGbp(moved.balances.stood),
                label: "As the balances stood",
              },
              {
                ...(moved.balances.actual.length > 0 && {
                  detail: `${formatGbp(moved.balances.planned)} planned · ${moved.balances.actual.join(", ")} from Portfolio`,
                }),
                figure: formatGbp(moved.balances.paid),
                label: "Paid in",
              },
              {
                detail: "Markets, interest and the unexpected",
                figure: formatGbp(moved.balances.moved),
                label: "Moved",
              },
            ]}
            total={formatGbp(moved.balances.now)}
            totalName={`As the balances stand on ${formatDay(cutOf(due))}`}
          />
          {noted}
        </CardContent>
      </SectionCard>
      <SectionCard
        caption={captionOf(asOf, span)}
        label={subsectionLabel(monthEnd, 2)}
        title="What moved"
      >
        <CardContent className="grid gap-4">
          <Worksheet
            columns={["Retires at", `Liquid at ${String(moved.age)}`]}
            label="What moved the plan, worked out"
            rows={rows.map(({ row }) => row)}
          />
          {isLaid && (
            <Note>
              {`The close before ${month}'s was kept in a form this app cannot read, so its balances are carried on by today's plan, rates and your changes since included: without that close's plan, what they moved cannot be told apart.`}
            </Note>
          )}
          <Note>
            Each row is worked out after the ones above it. Liquid net worth
            leaves out the property, the vehicles and a pension its owner cannot
            yet draw, in today&apos;s money.
          </Note>
          {notesOf(moved, span).map((note) => (
            <Note key={note}>{note}</Note>
          ))}
        </CardContent>
      </SectionCard>
      {closes !== null && since !== null && (
        <Suspense
          fallback={
            <>
              <LandedCard>
                <p className="text-sm text-muted-foreground">
                  Drawing the futures…
                </p>
              </LandedCard>
              {household.points.some(({ landed }) => landed !== undefined) && (
                <RecordCard>
                  <TrackRecordPending />
                </RecordCard>
              )}
            </>
          }
        >
          <LandedSince
            closes={closes}
            from={asOf}
            inflation={plan.inflation}
            now={since.now}
          />
        </Suspense>
      )}
      <AllowancesCard
        allowances={allowances}
        label={subsectionLabel(monthEnd, 5)}
        ownerCount={household.owners.length}
      />
      <Trades
        label={tradesLabelOf(allowances)}
        month={due}
        moved={moved}
        portfolio={portfolio}
      />
    </Screen>
  );
}

// What a reading says of where the invested balances landed: above a
// share of the futures, or above or below every one of them.
function aboveOf(share: number): string {
  if (share === 0) {
    return "Below every one of the futures";
  }
  return share === 1
    ? "Above every one of the futures"
    : `Above ${formatWholePercent(share)} of the futures`;
}

function AllowancesCard({
  allowances,
  label,
  ownerCount,
}: {
  readonly allowances: null | TaxYearAllowancesData;
  readonly label: string;
  readonly ownerCount: number;
}): JSX.Element | null {
  if (allowances === null) {
    return null;
  }
  return (
    <TaxYearAllowances
      allowances={allowances}
      isCompact
      label={label}
      ownerCount={ownerCount}
    />
  );
}

// The caption of what moved: since the close it compares with, and,
// where the steps are drawn, the order the walk takes them in, which
// holds whichever of them took a row.
function captionOf(asOf: Month, { isDrawn }: Span): string {
  const since = `Since the close of ${formatMonth(asOf)}`;
  return isDrawn
    ? `${since}, taking the balances first, then the rates, then your changes`
    : since;
}

// What moved the plan since the close before the latest, with the month
// that close's balances were as of, and whether they alone were read,
// laid over the household now, as where that close was kept in a form
// this app cannot read whole; or why there is nothing to compare, said
// whole: that close was kept in a form this app cannot read, its
// balances among it, without the rules it breaks, since a version kept
// is history and nothing on the page can mend it; or it cannot be moved
// on now, in the rules' words; or the balances have been closed back
// onto its month or before it, as closing an earlier month again takes
// them, leaving no month between; or null where there is no such close.
function comparedOf(
  since: null | SinceClose,
  month: string,
): Answer<Compared> | null {
  if (since === null) {
    return null;
  }
  const { balances, before, now } = since;
  const closed = before.kind === "saved" ? before.value : balances;
  if (closed === null) {
    return refused(
      `The close before ${month}'s was kept in a form this app cannot read, so what moved shows from the next close.`,
    );
  }
  if (monthsBetween(closed.asOf, now.asOf) < 1) {
    return refused(
      `The balances are as of ${formatMonth(now.asOf)}, no later than the close before ${month}'s, so no month between them is left to compare.`,
    );
  }
  const answer = answerOf(() => ({
    asOf: closed.asOf,
    isLaid: before.kind === "refused",
    moved:
      before.kind === "saved"
        ? movedSince(before.value, now)
        : movedOver(closed, now),
  }));
  return answer.kind === "refused"
    ? refused(
        `The close before ${month}'s cannot be read now: ${answer.reason}.`,
      )
    : answer;
}

// The day a month's balances are cut on, as the meta line says it: "25
// September".
function cutDay(month: Month): string {
  return `${cutOf(month).slice(8)} ${monthName(month.month, "long")}`;
}

// What a group's row rests on: for the balances, how far they stand from
// what the month end expected, what was paid in, against what the plan
// paid where any of it is what Portfolio says was, and what
// moved them, and how many were left as they stood; for the rates, the sources that
// changed, a tab of the assumptions screen at a time; for the household's
// own changes, the records that changed.
function detailOf(group: Group, moved: Moved): string {
  switch (group) {
    case "balances": {
      const { actual, expected, now, paid, planned, unchecked } =
        moved.balances;
      const apart = now - expected;
      return [
        `${formatGbp(Math.abs(apart))} ${apart < 0 ? "below" : "above"} what was expected`,
        actual.length > 0
          ? `${formatGbp(paid)} paid in against ${formatGbp(planned)} planned`
          : `${formatGbp(paid)} paid in`,
        `${formatGbp(moved.balances.moved)} moved`,
        ...(unchecked > 0
          ? [`${counted(unchecked, "balance")} left unchecked`]
          : []),
      ].join(" · ");
    }
    case "changes":
      return moved.changes.map((area) => areaNames[area]).join(", ");
    case "rates":
      return tabs
        .map((tab) => tab.filter((source) => moved.rates.includes(source)))
        .filter((changed) => changed.length > 0)
        .map((changed) =>
          changed.map((source) => sourceNames[source]).join(", "),
        )
        .join(" · ");
  }
}

// Since when a month has been due to close: the cut of the month after
// the latest point's, which is when it could first be closed; or, before
// any point is kept, that no month is closed yet.
function dueSince(latest: Month | undefined): string {
  return latest === undefined
    ? "No month closed yet"
    : `Due since ${cutDay(monthAfter(latest))}`;
}

// Why no close in the year before the latest gives a reading, in one
// sentence: none was closed, none checked an invested balance at both it
// and this close, or none can be read.
function emptyOf(passed: readonly Passed[], latest: Month): string {
  const year = `the year before ${formatMonth(latest)}`;
  if (passed.length === 0) {
    return `No month in ${year} was closed here, so this shows from the next close.`;
  }
  return passed.every(({ kind }) => kind === "unchecked")
    ? "No invested balance was checked at both this close and one in the year before it."
    : `No close in ${year} can be read, so this shows from the next close.`;
}

// A standing's figures: the age the plan's owner retires at, or never,
// and the liquid worth.
function figuresOf(standing: Standing, plan: Plan): readonly string[] {
  return [
    standing.retired === null ? "Never" : String(ageIn(standing.retired, plan)),
    formatGbp(standing.liquid),
  ];
}

// The headline of the track record, which sets the standing kept at the
// close given, its liquid worth carried into today's money, against the
// standing now: how far retirement has moved since, into or out of
// reach, or that it is still where it was, with how far the liquid
// worth at the same age has moved, to the pound, where it is read at
// the same age.
function headlineOf(
  { liquid, month, standing }: Stood,
  now: PointStanding,
): string {
  const since = `Since ${formatMonth(month)}'s close, retirement`;
  if (standing.retires === now.retires) {
    const still =
      now.retires === null
        ? "is still out of reach"
        : `is still at ${String(now.retires)}`;
    if (standing.age !== now.age) {
      return `${since} ${still}.`;
    }
    const apart = Math.round(now.liquid - liquid);
    const worth = `${since} ${still}, and the liquid worth at ${String(now.age)} is`;
    if (apart === 0) {
      return `${worth} where it was.`;
    }
    const side = apart < 0 ? "lower" : "higher";
    return `${worth} ${formatGbp(Math.abs(apart))} ${side}.`;
  }
  if (now.retires === null) {
    return `${since} has moved out of reach.`;
  }
  return standing.retires === null
    ? `${since} has come within reach, at ${String(now.retires)}.`
    : `${since} has moved ${shiftOf(now.retires - standing.retires).toLowerCase()}, to ${String(now.retires)}.`;
}

// What the invested balances are, with how many of them were left out.
function investedOf(left: number): string {
  const invested =
    "Invested balances are the accounts on the plan or Portfolio rate that were checked at both closes, as their statements give them.";
  if (left === 0) {
    return invested;
  }
  return left === 1
    ? `${invested} 1 of them was not checked at both and is left out.`
    : `${invested} ${String(left)} of them were not checked at both and are left out.`;
}

// A month as an ISO date writes it, its year and its month from one:
// "2026-08".
function keyOf({ month, year }: Month): string {
  return `${String(year)}-${String(month + 1).padStart(2, "0")}`;
}

// The card where the invested balances landed, under the caption given.
function LandedCard({
  caption,
  children,
}: {
  readonly caption?: string;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <SectionCard
      {...(caption !== undefined && { caption })}
      label={subsectionLabel(monthEnd, 3)}
      title="Where the invested balances landed"
    >
      <CardContent className="grid gap-4">{children}</CardContent>
    </SectionCard>
  );
}

// Where the invested balances landed among the futures of the oldest
// close in the year before the latest that gives a reading, once the
// closes given are read, against the household now: a verdict with the
// horizon in it, naming the close and the band of its futures the
// balances landed in; the balances against the middle future and the
// middle half and middle 80% of the run; what the balances are, and how
// many were left out; how paid in is counted, as Portfolio gives it for
// the accounts it names, or as the plan paid it, saying so where the
// portfolio file was last updated before this close; that the plan
// draws on the savings, where it does in any of the months; and each
// close passed over on the way, and why. Where no close gives a reading
// it says so in one sentence: none was closed in the year, none checked
// an invested balance at both it and this close, or none can be read,
// each passed over said after it. Beside it, from the same reading, the
// track record of the month ends before it, with what moved compared
// from the close given.
function LandedSince({
  closes,
  from,
  inflation,
  now,
}: {
  readonly closes: Promise<readonly KeptClose[]>;
  readonly from: Month;
  readonly inflation: number;
  readonly now: Kept;
}): JSX.Element {
  const { landed, passed } = landedSince(use(closes), now);
  const passedOver = passed.map((each) => (
    <Note key={keyOf(each.month)}>{passedOverOf(each)}</Note>
  ));
  const record = (
    <TrackRecordSince
      from={from}
      inflation={inflation}
      landed={landed}
      now={now}
    />
  );
  if (landed === null) {
    return (
      <>
        <LandedCard>
          <p className="text-sm text-muted-foreground">
            {emptyOf(passed, now.asOf)}
          </p>
          {passed.some(({ kind }) => kind !== "unchecked") && passedOver}
        </LandedCard>
        {record}
      </>
    );
  }
  const { actual, asOf, bands } = landed;
  return (
    <>
      <LandedCard caption={`Since the close of ${formatMonth(asOf)}`}>
        <p className="heading text-xl text-balance">
          {`Over ${formatMonthSpan(landed.months)} since ${formatMonth(asOf)}'s close, the invested balances landed in the ${bandOf(landed)} of the futures its plan drew.`}
        </p>
        <p className="text-sm text-muted-foreground">
          {`${formatGbp(actual)} invested on ${formatDay(cutOf(now.asOf))}. The middle future of the ${formatCount(runLength)} came to ${banded.format(bands.middle)}; the middle half ran from ${banded.format(bands.bottomQuarter)} to ${banded.format(bands.topQuarter)}, and the middle 80% from ${banded.format(bands.bottomTenth)} to ${banded.format(bands.topTenth)}.`}
        </p>
        <Note>{investedOf(landed.left)}</Note>
        <Note>{paidInOf(landed, now)}</Note>
        {landed.isDrawing && (
          <Note>
            The plan draws on the savings in at least one of these months, but
            the futures here draw nothing, so the invested balances can land
            lower among them than the markets alone would put them.
          </Note>
        )}
        {passedOver}
      </LandedCard>
      {record}
    </>
  );
}

// Why a month of the track record has no reading, as the crosshair and
// the table say it: the latest has none for the reason VII.iii gives, a
// month not closed has none, and one closed with none is where the
// record starts, at the first, or one none was kept for.
function missingOf({ point }: Entry, place: Place): string {
  if (place === "latest") {
    return "No reading this month, for the reason given above";
  }
  if (point === null) {
    return "Not closed, so no reading";
  }
  return place === "first"
    ? "Where the record starts"
    : "Closed, but no reading was kept";
}

// The notes beneath what moved after the one every walk carries: where
// the plan now ends before the age the liquid worth is held at, the end
// the month end expected or the retirement, that every row reads it
// where the plan now ends; where the retirement the month end expected
// is before the age the plan starts at, that every row reads it where
// the plan starts; where the steps are drawn, what each bar runs
// between and the ends of its scale; and where a step moved retirement,
// that the liquid worth is still read at the same age.
function notesOf(
  { age, expected, fixed, steps }: Moved,
  { hi, isDrawn, lo }: Span,
): readonly string[] {
  const at = String(age);
  const standings = [expected, ...steps.map(({ standing }) => standing)];
  const ends =
    expected.retired === null
      ? `The month end expected the plan to run to ${String(fixed)}, but it now ends at ${at}, so every row reads the liquid worth at ${at}.`
      : `The month end expected retirement at ${String(fixed)}, but the plan now ends at ${at}, so every row reads the liquid worth at ${at}.`;
  return [
    ...(age < fixed ? [ends] : []),
    ...(age > fixed
      ? [
          `The month end expected retirement at ${String(fixed)}, but the plan starts at ${at}, so every row reads the liquid worth at ${at}.`,
        ]
      : []),
    ...(isDrawn
      ? [
          `Each bar runs from where the row above left the liquid worth at ${at} to the dot where its own row leaves it, on a scale from the lowest it reaches, ${formatGbp(lo)}, to the highest, ${formatGbp(hi)}.`,
        ]
      : []),
    ...(standings
      .slice(1)
      .some(({ retired }, index) => retired !== standings[index]?.retired)
      ? [
          `Where a row moves retirement, the liquid worth is still read at ${at}, so that row's figure also takes in the drawing on the savings starting sooner, later or not at all.`,
        ]
      : []),
  ];
}

// How a reading counts what was paid in: as Portfolio gives it for the
// accounts it names, with how far that is from what the plan paid, or
// that it is the same to the pound, and as the plan paid it for the
// rest; or as the plan paid it, saying so where the portfolio file was
// last updated before this close.
function paidInOf({ beyond, paidBy, read }: Landed, now: Kept): string {
  if (paidBy.length === 0) {
    const { targets } = now;
    return targets !== null && targets.importedOn < cutOf(now.asOf)
      ? "The futures count paid in as the plan paid it, since the portfolio file was last updated before this close."
      : "The futures count paid in as the plan paid it.";
  }
  const side = beyond < 0 ? "less" : "more";
  const against =
    Math.round(beyond) === 0
      ? "the same as the plan paid"
      : `${formatGbp(Math.abs(beyond))} ${side} than the plan paid`;
  const rest =
    paidBy.length < read ? ", and as the plan paid for the rest" : "";
  return `The futures count paid in as Portfolio gives it for ${listed.format(paidBy)}, ${against}${rest}.`;
}

// Why a close was passed over, as its note says it.
function passedOverOf({ kind, month }: Passed): string {
  return `${formatMonth(month)}'s close is passed over, since ${passedWhy[kind]}.`;
}

// The card of the track record, under the caption given, held to the
// screen's width in one column as the fan's card is, since the plot's
// box widens to keep its ratio over its floor and a column sized to
// what it holds would widen with it past a phone's edge; and letting the
// crosshair run past its edge.
function RecordCard({
  caption,
  children,
}: {
  readonly caption?: string;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <SectionCard
      {...(caption !== undefined && { caption })}
      className="min-w-0 overflow-visible"
      label={subsectionLabel(monthEnd, 4)}
      title="Track record"
    >
      <CardContent className="grid grid-cols-1 gap-4">{children}</CardContent>
    </SectionCard>
  );
}

// The months of the track record: from the earliest point keeping a
// standing to the latest, each with its point, and each month between
// two points with none. The latest always keeps one, so the record is
// never empty.
function recordOf(points: readonly KeptPoint[]): readonly Entry[] {
  const kept = points.slice(
    points.findIndex(({ standing }) => standing !== undefined),
  );
  return kept.flatMap((point, index): Entry[] => {
    const before = kept[index - 1];
    if (before === undefined) {
      return [{ month: point.month, point }];
    }
    const steps = monthsBetween(before.month, point.month);
    return [
      ...Array.from({ length: steps - 1 }, (_, gap) => ({
        month: monthsBack(point.month, steps - 1 - gap),
        point: null,
      })),
      { month: point.month, point },
    ];
  });
}

// The rows of what moved: the standing the month end expected, by the
// plan now where the balances alone were laid over it, a row a step with
// how far it moved the retirement and the liquid worth, and the standing
// now, each with how far it moved the liquid worth beside it, for the
// meta line to say which moved it most; and, where the span is drawn,
// each with a bar on its scale, a pin at the worth the row leaves, and
// a step's bar from where the row above left it.
function rowsOf(
  { asOf, isLaid, moved }: Compared,
  plan: Plan,
  { hi, isDrawn, lo }: Span,
): readonly { readonly liquid: number; readonly row: WorksheetRow }[] {
  const place = (liquid: number): number => (100 * (liquid - lo)) / (hi - lo);
  let standing = moved.expected;
  const steps = moved.steps.map(({ groups, standing: next }) => {
    const from = standing;
    standing = next;
    const [first, ...rest] = groups.map((group) => groupNames[group]);
    return {
      liquid: next.liquid - from.liquid,
      row: {
        ...(isDrawn && {
          bar: <StepBar from={place(from.liquid)} to={place(next.liquid)} />,
        }),
        detail: groups.map((group) => detailOf(group, moved)).join(" · "),
        figures: [
          yearsMoved(from, next, plan),
          formatSignedGbp(next.liquid - from.liquid),
        ],
        label: [first, ...rest.map((name) => name.toLowerCase())].join(" and "),
      },
    };
  });
  return [
    {
      liquid: 0,
      row: {
        ...(isDrawn && { bar: <StepBar to={place(moved.expected.liquid)} /> }),
        detail: `${formatMonth(asOf)}'s balances carried ${counted(moved.months, "month")} on as ${isLaid ? "today's plan expects" : "the plan expected"}`,
        figures: figuresOf(moved.expected, plan),
        label: "As the month end expected",
      },
    },
    ...steps,
    {
      liquid: 0,
      row: {
        ...(isDrawn && { bar: <StepBar to={place(moved.now.liquid)} /> }),
        figures: figuresOf(moved.now, plan),
        isResult: true,
        label: "Now",
      },
    },
  ];
}

// How far a retirement moved by the years given, in words: a year or
// more sooner or later.
function shiftOf(years: number): string {
  const count = Math.abs(years);
  const span = count === 1 ? "A year" : `${String(count)} years`;
  return `${span} ${years < 0 ? "sooner" : "later"}`;
}

// The span of the liquid worth a walk reaches, over the standing
// expected and each step's, the standing now being the last of them;
// drawn where there are two steps or more to compare, since one always
// fills the track, and they span more than nothing.
function spanOf({ expected, steps }: Moved): Span {
  const worths = [
    expected.liquid,
    ...steps.map(({ standing }) => standing.liquid),
  ];
  const hi = Math.max(...worths);
  const lo = Math.min(...worths);
  return { hi, isDrawn: steps.length > 1 && hi > lo, lo };
}

// Trade actions and uninvested cash note for a fresh, synced portfolio
// target allocation: offers each listed securities account's uninvested
// cash, or falls back to what the plan paid in when no account cash was
// read.
function syncedTradesOf(
  month: Month,
  moved: Moved,
  targets: Targets,
): { readonly action: ReactNode; readonly detail: ReactNode } {
  const held = targets.portfolios ?? [];
  const uninvested =
    held.length === 0 ? undefined : held.filter(({ cash }) => cash > 0);
  const listed = new Set(
    targets.categories.flatMap((category) =>
      (category.accounts ?? []).map(({ name }) => name),
    ),
  );
  const action =
    uninvested === undefined
      ? moved.invested > 0 && (
          <Link
            className={buttonVariants({ size: "sm" })}
            href={`${cogitator.href}?amount=${String(moved.invested)}&from=${keyOf(month)}`}
          >
            {`Work out trades for ${formatGbp(moved.invested)}`}
          </Link>
        )
      : uninvested
          .filter(({ name }) => listed.has(name))
          .map(({ cash, name }) => (
            <Link
              className={buttonVariants({ size: "sm" })}
              href={`${cogitator.href}?${new URLSearchParams({ account: name, amount: String(cash), from: keyOf(month) }).toString()}`}
              key={name}
            >
              {`Work out trades for ${formatGbp(cash)} in ${name}`}
            </Link>
          ));
  return {
    action,
    detail: uninvested !== undefined && (
      <p>
        {uninvested.length === 0
          ? "The portfolio holds no cash uninvested."
          : `The portfolio holds ${uninvested.map(({ cash, name }) => [formatGbp(cash), name].join(" in ")).join(", ")} uninvested.`}
      </p>
    ),
  };
}

// The title, which gives the answer: how far the close moved the
// retirement, where it did; and otherwise how far the balances closed
// from what the plan expected, or that they closed on it, with where
// the retirement still stands.
function titleOf(moved: Moved, month: string, plan: Plan): string {
  const { balances, expected, now } = moved;
  if (now.retired === null && expected.retired !== null) {
    return `${month}'s close put retirement out of reach`;
  }
  if (now.retired !== null && now.retired !== expected.retired) {
    const age = String(ageIn(now.retired, plan));
    return expected.retired === null
      ? `${month}'s close brought retirement within reach, at ${age}`
      : `${month}'s close brought retirement ${yearsMoved(expected, now, plan).toLowerCase()}, to ${age}`;
  }
  const still =
    now.retired === null
      ? "retirement still out of reach"
      : `retirement still at ${String(ageIn(now.retired, plan))}`;
  const apart = balances.now - balances.expected;
  if (apart === 0) {
    return `${month} went to plan; ${still}`;
  }
  const side = apart > 0 ? "ahead of" : "behind";
  return `${month} closed ${formatGbp(Math.abs(apart))} ${side} plan; ${still}`;
}

// The track record of where the invested balances landed at each month
// end, the latest read now as VII.iii reads it and the rest as kept when
// the month after each closed, with where the plan stood; drawn once
// any month end gives a reading, and otherwise left out, since VII.iii
// says why there is none. With one reading it says that the record
// starts there and when it is charted from. With two or more it opens
// on how retirement has moved since the oldest standing kept in the
// year before the latest, where that is older than the close what moved
// compares from, so it never says what moved says, with what that
// counts; then the readings, charted; what a sound record looks like,
// which readings look back less than a year where one does, that a
// reading is kept as it stood, and that the plan draws on the savings
// where a reading drew; and every reading as a table, folded, newest
// first, the fold 44px tall on a touch screen. Each liquid worth kept
// is carried into today's money at the plan's inflation, from the money
// of the month after its own.
function TrackRecordSince({
  from,
  inflation,
  landed,
  now,
}: {
  readonly from: Month;
  readonly inflation: number;
  readonly landed: Landed | null;
  readonly now: Kept;
}): JSX.Element | null {
  const live = {
    ...(landed !== null && { landed: keptOf(landed) }),
    standing: standingOf(now),
  };
  const entries = recordOf(
    now.points.map((point, index) =>
      index === now.points.length - 1 ? { ...point, ...live } : point,
    ),
  );
  const readings = entries.flatMap(({ point }) =>
    point?.landed === undefined ? [] : [point.landed],
  );
  if (readings.length === 0) {
    return null;
  }
  const { month: first } = entries.reduce((found) => found);
  const { month: latest } = entries.reduce((_, entry) => entry);
  const next = monthName(monthAfter(latest).month, "long");
  if (readings.length === 1) {
    return (
      <RecordCard>
        <p className="text-sm text-muted-foreground">
          {`The track record starts with this reading. Each month end keeps where the invested balances landed, and from ${next}'s close they are charted here, with how retirement has moved since ${formatMonth(first)}'s close.`}
        </p>
      </RecordCard>
    );
  }
  const carry = (month: Month, { liquid }: PointStanding): number =>
    liquid *
    risenBy(inflation, { from: month.year, month: month.month }, now.asOf);
  const standings = entries.flatMap(({ month, point }): Stood[] =>
    point?.standing === undefined
      ? []
      : [
          {
            liquid: carry(month, point.standing),
            month,
            standing: point.standing,
          },
        ],
  );
  const oldest = standings.find(
    ({ month }) => monthsBetween(month, latest) <= 12,
  );
  const isMoved = oldest !== undefined && monthsBetween(oldest.month, from) > 0;
  const placeOf = (index: number): Place => {
    if (index === entries.length - 1) {
      return "latest";
    }
    return index === 0 ? "first" : "between";
  };
  const views = entries.map((entry, index) =>
    viewOf(entry, placeOf(index), carry),
  );
  const isOneAge =
    new Set(standings.map(({ standing }) => standing.age)).size === 1;
  const moving =
    landed === null
      ? ""
      : ` ${monthName(latest.month, "long")}'s is the one above, and moves with its balances or updates to the portfolio file until ${next} closes.`;
  return (
    <RecordCard caption="Middle half and middle 80% of the futures, with a reading each month end">
      {isMoved && (
        <div className="grid gap-1">
          <p className="heading text-xl text-balance">
            {headlineOf(oldest, live.standing)}
          </p>
          <p className="text-sm text-muted-foreground">
            This counts your own changes to the plan as well as the markets. The
            chart sets the markets apart: where the invested balances landed at
            each month end.
          </p>
        </div>
      )}
      <TrackRecord
        rows={views.map(({ row }) => row)}
        title={`Where the invested balances landed among the futures at each month end since ${formatMonth(first)}`}
      />
      <Note>
        Over the years, a plan whose rates hold up lands in each band about as
        often as the band is tall: half the time in the middle half, and one
        time in ten in the top tenth, as in the bottom. Each reading looks back
        up to a year, so neighbouring readings share most of their months, and a
        run of low ones is one lean stretch of the markets, not a lean month
        after another.
      </Note>
      {readings.some(({ months }) => months < 12) && (
        <Note>
          Hollow readings look back less than a year, as every one in the first
          year must, or where the close a year before was not kept or could not
          be read.
        </Note>
      )}
      <Note>
        {`Each reading is kept as it stood when the month after it closed, and is not read again.${moving} Earlier liquid worth is carried into today's money at the plan's inflation.`}
      </Note>
      {readings.some(({ isDrawing }) => isDrawing) && (
        <Note>
          The plan draws on the savings in some of these months, but the futures
          draw nothing, so readings over those months land lower among them than
          the markets alone would put them.
        </Note>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium pointer-coarse:py-3">
          Every reading, as a table
        </summary>
        <div className="pt-3">
          <Worksheet
            columns={[
              "Landed in",
              "Retires at",
              isOneAge
                ? `Liquid at ${String(live.standing.age)}`
                : "Liquid at that age",
            ]}
            label="Every reading kept, newest first"
            rows={views
              .flatMap(({ table }) => (table === null ? [] : [table]))
              .toReversed()}
          />
        </div>
      </details>
    </RecordCard>
  );
}

// The offer of trades to the cogitator after a month closes: always
// says what the plan paid into the ISAs and GIA and offers to choose an
// amount; guides to upload, open, update or sync the owned portfolio
// file when it is missing, refused, stale for the month's cut or
// unsynced; and once fresh and synced, offers each listed securities
// account's uninvested cash or what the plan paid in.
function Trades({
  label,
  month,
  moved,
  portfolio,
}: {
  readonly label: string;
  readonly month: Month;
  readonly moved: Moved;
  readonly portfolio: ClosePortfolio | null;
}): JSX.Element {
  const blockedId = useId();
  const months =
    moved.months === 1
      ? `in ${formatMonth(month)}`
      : `in the ${String(moved.months)} months to ${formatMonth(month)}`;
  const paid = moved.invested === 0 ? "nothing" : formatGbp(moved.invested);
  const { action, detail } = tradesStateOf({
    blockedId,
    month,
    moved,
    portfolio,
  });
  return (
    <SectionCard
      actions={
        <>
          {action}
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={cogitator.href}
          >
            Choose an amount
          </Link>
        </>
      }
      label={label}
      title="Trades"
    >
      <CardContent className="grid gap-4">
        <p>{`The plan paid ${paid} into the ISAs and GIA ${months}.`}</p>
        {detail}
      </CardContent>
    </SectionCard>
  );
}

function tradesLabelOf(allowances: null | TaxYearAllowancesData): string {
  return subsectionLabel(monthEnd, allowances === null ? 5 : 6);
}

// The primary action and status detail for the Trades card across all
// five portfolio states: missing, refused, stale, unsynced (with or
// without a live-CMA blocker), and fresh & synced.
function tradesStateOf({
  blockedId,
  month,
  moved,
  portfolio,
}: {
  readonly blockedId: string;
  readonly month: Month;
  readonly moved: Moved;
  readonly portfolio: ClosePortfolio | null;
}): { readonly action: ReactNode; readonly detail: ReactNode } {
  if (portfolio === null) {
    return {
      action: (
        <Link
          className={buttonVariants({ size: "sm" })}
          href={portfolioScreen.href}
        >
          <Briefcase aria-hidden />
          Upload on Portfolio
        </Link>
      ),
      detail: <Note>Upload a portfolio file on Portfolio first.</Note>,
    };
  }
  if (portfolio.kind === "refused") {
    return {
      action: (
        <Link
          className={buttonVariants({ size: "sm" })}
          href={portfolioScreen.href}
        >
          <Briefcase aria-hidden />
          Open Portfolio
        </Link>
      ),
      detail: (
        <Caution title="Portfolio targets could not be read">
          {portfolio.reason}
        </Caution>
      ),
    };
  }
  if (!isPortfolioFreshFor(portfolio, month)) {
    return {
      action: (
        <Link
          className={buttonVariants({ size: "sm" })}
          href={portfolioScreen.href}
        >
          <Briefcase aria-hidden />
          Update on Portfolio
        </Link>
      ),
      detail: (
        <Note>
          {`${formatPortfolioDates(portfolio)}. Update on Portfolio for ${formatDay(cutOf(month))} first.`}
        </Note>
      ),
    };
  }
  if (portfolio.kind === "unsynced") {
    const { blockedReason } = portfolio;
    return {
      action: (
        <PortfolioSync
          {...(blockedReason !== undefined && {
            describedBy: blockedId,
            isDisabled: true,
          })}
          branch={null}
          variant="default"
        />
      ),
      detail:
        blockedReason !== undefined ? (
          <Caution id={blockedId} title="Target allocation could not be synced">
            {blockedReason}
          </Caution>
        ) : (
          <Note>Sync the latest portfolio file before working out trades.</Note>
        ),
    };
  }
  return syncedTradesOf(month, moved, portfolio.targets);
}

// What a month of the track record says: in the crosshair, its reading,
// above a share of the futures in the band they named and over the
// months since the close it was read from, where it has one, or why it
// has none, and where the plan stood, retiring and liquid, where it kept
// that; and, for a month closed, the same as a row of the table, the
// band set first. The latest says that its reading is the one above.
// The liquid worth is carried into today's money as given.
function viewOf(
  entry: Entry,
  place: Place,
  carry: (month: Month, standing: PointStanding) => number,
): { readonly row: TrackRow; readonly table: null | WorksheetRow } {
  const { month, point } = entry;
  const standing = point?.standing;
  const stands =
    standing === undefined
      ? null
      : {
          liquid: formatGbp(carry(month, standing)),
          name: `Liquid at ${String(standing.age)}`,
          retires:
            standing.retires === null ? "Never" : String(standing.retires),
        };
  const figures =
    stands === null
      ? []
      : [
          ["Retires at", stands.retires] as const,
          [stands.name, stands.liquid] as const,
        ];
  const kept = stands === null ? ["—", "—"] : [stands.retires, stands.liquid];
  const label = formatMonthShort(month);
  const landed = point?.landed;
  if (landed === undefined) {
    const note = missingOf(entry, place);
    return {
      row: { figures, isShort: false, lines: [], month, note, share: null },
      table:
        point === null
          ? null
          : {
              detail: note,
              figures: [place === "first" ? "—" : "No reading", ...kept],
              label,
            },
    };
  }
  const close = monthsBack(month, landed.months);
  const above = aboveOf(landed.share);
  return {
    row: {
      figures,
      isShort: landed.months < 12,
      lines: [
        `${above}, in the ${landed.band}`,
        `Over ${formatMonthSpan(landed.months)} since ${formatMonthShort(close)}'s close`,
      ],
      month,
      note: place === "latest" ? "This month's, as read above" : null,
      share: landed.share,
    },
    table: {
      detail: `${above}, over ${formatMonthSpan(landed.months)} since ${formatMonth(close)}'s close`,
      figures: [
        `${landed.band.charAt(0).toUpperCase()}${landed.band.slice(1)}`,
        ...kept,
      ],
      label,
    },
  };
}

// How far a step moved the retirement, in words rather than a signed
// figure: a year or more sooner or later, unchanged, into never or out
// of it to an age.
function yearsMoved(from: Standing, to: Standing, plan: Plan): string {
  if (from.retired === to.retired) {
    return "Unchanged";
  }
  if (to.retired === null) {
    return "Now never";
  }
  if (from.retired === null) {
    return `Now at ${String(ageIn(to.retired, plan))}`;
  }
  return shiftOf(to.retired - from.retired);
}
