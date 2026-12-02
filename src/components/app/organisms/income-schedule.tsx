"use client";

import type { JSX } from "react";

import { Plus } from "lucide-react";
import { useRef } from "react";

import type { Account } from "@/data/accounts";
import type { IncomeKind, IncomeLine, IncomeLineDraft } from "@/data/income";
import type { Milestone } from "@/data/milestones";
import type { Owner } from "@/data/owners";
import type { Plan } from "@/data/plan";
import type { Entry } from "@/hooks/use-editor";
import type { NonEmptyGroupedLines, Summary } from "@/lib/schedule-groups";

import { removeIncomeLine, saveIncomeLine } from "@/actions/schedule";
import { FieldRow } from "@/components/app/atoms/field-row";
import { ConfirmDialog } from "@/components/app/molecules/confirm-dialog";
import { SelectField } from "@/components/app/molecules/select-field";
import { EditDialog } from "@/components/app/organisms/edit-dialog";
import { EmploymentFields } from "@/components/app/organisms/employment-fields";
import { LineFields } from "@/components/app/organisms/line-fields";
import { ScheduleRows } from "@/components/app/organisms/schedule-rows";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Button } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { isPension } from "@/data/accounts";
import { asPaid, isEarned, isOpeningSound, totalOf } from "@/data/income";
import { markersOf, retirementYearOf } from "@/data/milestones";
import { earnerOf, endYear, retirementYear } from "@/data/plan";
import { useEditor } from "@/hooks/use-editor";
import { useRemover } from "@/hooks/use-remover";
import { isSound, spanOf } from "@/lib/lines";
import { formatGbp, formatPercent } from "@/lib/money";
import { assumptions, plan as planScreen, subsectionLabel } from "@/lib/nav";
import { optionsOf } from "@/lib/options";
import { firstOwnerOf, ownerOptions } from "@/lib/owners";
import {
  groupNamesOf,
  latestActiveOf,
  withTrimmedGroup,
} from "@/lib/schedule-groups";

// What the dialog holds while it is open: the line's values, which are
// flat already, with no last year for a line that runs to the end of the
// plan, and the pension the save opens, if it opens one.
type Draft = IncomeLineDraft;

interface IncomeScheduleProps {
  readonly accounts: readonly Account[];
  readonly lines: readonly IncomeLine[];
  readonly milestones: readonly Milestone[];
  readonly owners: readonly Owner[];
  readonly plan: Plan;
}

// What each kind is called, on the badge and in the dialog's choice.
const kindLabels: Record<IncomeKind, string> = {
  employment: "Employment",
  other: "Other",
  pension: "Pension",
  "self-employment": "Self-employment",
  "state-pension": "State pension",
};

// The kinds in the order the reference's dialog offers them. The State
// Pension is not among them, since its line is the household's own,
// paid on the qualifying years typed on the assumptions screen.
const kinds = optionsOf(kindLabels, [
  "employment",
  "self-employment",
  "pension",
  "other",
]);

// The plan screen's income schedule and its dialog, which enters a new
// line from the card's button or edits one from its row. The caption
// says what the card holds and the rules a reader needs to write a line
// right: pay stops at retirement, and a rise is a line of its own. The rows are the
// store's, handed down by the page, and a save goes to the store and
// comes back with the page re-read, so the card reflects it without the
// schedule holding rows of its own. The entry doubles as the dialog's
// open state, as the ledger's does. The fields are the ones every line's
// dialog takes, mounted fresh with the entry's opening values each time
// the dialog opens, and the draft mirrors what they report. Every line
// is earned by one of the owners the page hands down, chosen in the
// slot beneath the fields every line takes, a new line by the first
// listed, whose plan it is. An
// employment line's amount is its base salary, and the fields only it
// takes sit beneath the owner, shown the pensions among the
// accounts the page hands down; a salary may open a pension of its own
// with the save, belonging to one of the owners the page hands down,
// so the save holds while the one it opens is unnamed or has no owner,
// as it holds while the line is unnamed. The dialog of a saved line
// offers a Delete, which is where a row is deleted from, as an account
// is from its dialog: it asks through the confirm dialog before the line
// goes, and nothing hangs on a line, so it goes alone. It holds while a
// save is on its way, since a deletion over a save in flight would race
// it. The lines are laid out
// by the milestones the page hands down: each row names the ones its
// line is tied to, and the dialog offers them for either end. The card
// takes a numeral of its own off the screen's, since the reference
// numbers each of the schedule's cards that way: the next after the
// milestones', and the expense schedule beneath it takes the one after.
export function IncomeSchedule({
  accounts,
  lines,
  milestones,
  owners,
  plan,
}: IncomeScheduleProps): JSX.Element {
  const markers = markersOf(milestones, plan);
  const groups = groupNamesOf(
    lines.filter(({ kind }) => kind !== "state-pension"),
  );
  // The line the dialog opened on, or none for a new one, which goes
  // with the save, so the store refuses one over a line changed since.
  const openedRef = useRef<IncomeLine | null>(null);
  const { amend, dialogOf, dismiss, entry, open } = useEditor<
    Draft,
    IncomeLine
  >({
    describe: (line) => `${line.name} · ${spanOf(line)}`,
    noun: "Income line",
    save: async (id, values) =>
      saveIncomeLine(id, withTrimmedGroup(values), openedRef.current),
  });
  const { ask, doomed, questionOf } = useRemover<IncomeLine>({
    describe: (line) => line.name,
    noun: "Income line",
    remove: removeIncomeLine,
  });
  const pensions = accounts.filter(isPension);

  // Opens a new line pre-filled with the group's canonical name,
  // inheriting kind, owner, cadence, and growth from the latest active
  // member while resetting salary-specific extras and picking a valid
  // end date for that owner's retirement or non-earned kind.
  function addToGroup(
    groupName: string,
    members: NonEmptyGroupedLines<IncomeLine>,
  ): void {
    const base = blank(plan, firstOwnerOf(owners));
    const latest = latestActiveOf(members);
    const template = latest ?? members[0];
    const end = endYear(plan);
    const firstYear =
      latest !== undefined &&
      latest.paid.lastYear !== null &&
      latest.paid.lastYear + 1 <= end
        ? latest.paid.lastYear + 1
        : base.firstYear;
    const { cadence, growth, kind, owner } = template.line;
    const retirement = retirementYearOf(earnerOf(template.line, plan), plan);
    const isBeforeRetirement =
      isEarned(template.line) && firstYear < retirement;
    const endsAt =
      isBeforeRetirement && retirement === retirementYear(plan)
        ? "retirement"
        : null;
    const lastYear = isBeforeRetirement ? retirement - 1 : null;
    openedRef.current = null;
    open(
      {
        ...base,
        cadence,
        endsAt,
        firstYear,
        group: groupName,
        growth,
        kind,
        lastYear,
        owner,
      },
      null,
    );
  }

  // The category choice: an employment line's parts, how its bonus is
  // paid and its pension are
  // kept only while it is one, and come back as the line opened with
  // them when it is one again, which is what the fields mount showing.
  // A pension the line was to open goes with the category, since a
  // line opens one only while it is a salary, and no line opens with
  // one to come back to.
  function categorise(current: Entry<Draft>, kind: IncomeKind): void {
    const { initial } = current;
    const reset = {
      ...current,
      draft: retimed(current.draft, kind === "employment" ? initial : {}),
    };
    amend(reset, {
      kind,
      ...(kind === "employment"
        ? {
            bonus: initial.bonus,
            feeds: initial.feeds,
            ...(initial.floor !== undefined && { floor: initial.floor }),
            match: initial.match,
            opens: initial.opens,
            rsu: initial.rsu,
            sacrifice: initial.sacrifice,
          }
        : {
            bonus: 0,
            feeds: null,
            floor: 0,
            match: 0,
            opens: null,
            rsu: 0,
            sacrifice: 0,
          }),
    });
  }

  // The Delete a saved line's dialog offers: the dialog closes first, so
  // the question stands alone and a cancel lands back on the screen, as
  // the ledger's does. A new line has
  // nothing yet to delete, and matches no line the schedule lists.
  function deleteFrom(current: Entry<Draft>): (() => void) | undefined {
    const line = lines.find(({ id }) => id === current.id);
    return line === undefined
      ? undefined
      : (): void => {
          dismiss();
          ask(line);
        };
  }

  // A row opens its line as it is, with its id so a save writes back to
  // it. A saved line feeds its pension by id, so it opens none.
  function edit(line: IncomeLine): void {
    const { id, ...values } = line;
    openedRef.current = line;
    open({ ...values, opens: null }, id);
  }

  return (
    <>
      <SectionCard
        actions={
          <Button
            onClick={() => {
              openedRef.current = null;
              open(blank(plan, firstOwnerOf(owners)), null);
            }}
            size="sm"
          >
            <Plus aria-hidden />
            Add income line
          </Button>
        }
        caption="Pay stops at retirement. A rise is a new line."
        label={subsectionLabel(planScreen, 2)}
        title="What comes in"
      >
        <CardContent>
          <ScheduleRows
            emptyDescription="Add a salary, a pension or a side line."
            emptyTitle="No income yet"
            lines={lines}
            milestones={markers}
            onAddToGroup={addToGroup}
            onEdit={edit}
            plan={plan}
            side="income"
            summarise={(line) => summarise(line, { pensions, plan })}
          />
        </CardContent>
      </SectionCard>
      {doomed !== null && (
        <ConfirmDialog {...questionOf(doomed)}>
          It cannot be brought back.
        </ConfirmDialog>
      )}
      {entry !== null && (
        <EditDialog
          {...dialogOf(entry)}
          canSave={isSound(entry.draft) && isOpeningSound(entry.draft)}
          isWide
          onDelete={deleteFrom(entry)}
          onDismiss={dismiss}
          title={entry.draft.name.trim() || "Untitled line"}
        >
          <LineFields
            amountLabel={
              entry.draft.kind === "employment" ? "Base salary" : "Amount"
            }
            category={{
              initial: entry.initial.kind,
              kinds,
              onChange: (kind) => {
                categorise(entry, kind);
              },
            }}
            draft={entry.draft}
            groups={groups}
            initial={entry.initial}
            milestones={markers}
            namePlaceholder="Salary, consulting, state pension…"
            onAmend={(patch) => {
              amend(entry, patch);
            }}
            paid={paidOf(entry.draft, plan)}
            plan={plan}
            side="income"
          >
            <FieldRow layout="pair">
              <SelectField
                defaultValue={String(entry.initial.owner)}
                label="Owner"
                onValueChange={(owner) => {
                  amend(entry, { owner: Number(owner) });
                }}
                options={ownerOptions(owners)}
              />
            </FieldRow>
            {entry.draft.kind === "employment" && (
              <EmploymentFields
                draft={entry.draft}
                initial={entry.initial}
                onAmend={(patch) => {
                  amend(entry, patch);
                }}
                onTime={(timing) => {
                  amend({ ...entry, draft: retimed(entry.draft, timing) }, {});
                }}
                owners={owners}
                pensions={pensions}
              />
            )}
          </LineFields>
        </EditDialog>
      )}
    </>
  );
}

// A new line: a salary of nothing a year from the plan's first year,
// earned by the owner given, growing with inflation and feeding no
// pension, listed or opened, as the reference's new line opens, and
// ending at retirement, since the engine stops a salary there whatever
// its own end says, so a salary that says so is drawn where it is paid.
// One opened after the owner has retired runs with the plan instead, as
// the reference's does, rather than opening on an end before its start.
function blank(plan: Plan, owner: number): Draft {
  const retirement = retirementYear(plan);
  return {
    amount: 0,
    bonus: 0,
    cadence: "year",
    endsAfter: 0,
    endsAt: retirement > plan.from ? "retirement" : null,
    feeds: null,
    firstYear: plan.from,
    growth: "inflation",
    kind: "employment",
    lastMonth: null,
    lastYear: retirement > plan.from ? retirement - 1 : null,
    match: 0,
    name: "",
    opens: null,
    owner,
    rsu: 0,
    sacrifice: 0,
    startsAt: null,
  };
}

// What a salary's employer pays beside its sacrifice, as the row says
// it: the share it matches to, and the floor under the match, said to
// be the employer's where no match says so already; nothing where it
// pays neither.
function formatEmployer(line: IncomeLine): string {
  const floor = line.floor ?? 0;
  const matched =
    line.match > 0 ? `, matched to ${formatPercent(line.match)}` : "";
  if (floor === 0) {
    return matched;
  }
  return line.match > 0
    ? `${matched}, at least ${formatPercent(floor)}`
    : `, at least ${formatPercent(floor)} from the employer`;
}

// What a salary puts into the pension it feeds, as the row says it: the
// share of the base it gives up, with what its employer pays beside it;
// where it gives up nothing, the floor its employer pays all the same;
// and nothing where there is neither.
function formatFed(line: IncomeLine, pension: Account): readonly string[] {
  const floor = line.floor ?? 0;
  if (line.sacrifice > 0) {
    return [
      `${formatPercent(line.sacrifice)} of the base into ${pension.name}${formatEmployer(line)}`,
    ];
  }
  return floor > 0
    ? [
        `at least ${formatPercent(floor)} of the base from the employer into ${pension.name}`,
      ]
    : [];
}

// An employment line's parts, each named, leaving out one it has none
// of, and what it puts into the pension it feeds, named, when it feeds
// one among the pensions.
function formatParts(line: IncomeLine, pensions: readonly Account[]): string {
  const pension = pensions.find(({ id }) => id === line.feeds);
  return [
    `${formatGbp(line.amount)} base`,
    ...(line.bonus > 0 ? [`${formatGbp(line.bonus)} bonus`] : []),
    ...(line.rsu > 0 ? [`${formatGbp(line.rsu)} RSUs`] : []),
    ...(pension === undefined ? [] : formatFed(line, pension)),
  ].join(" · ");
}

// Whether a line is paid in parts beyond its base, which only an
// employment line with a bonus or RSUs is, or gives up a share of it,
// or is paid a floor into its pension by its employer.
function hasParts(line: IncomeLine): boolean {
  return (
    line.bonus > 0 ||
    line.rsu > 0 ||
    line.sacrifice > 0 ||
    (line.floor ?? 0) > 0
  );
}

// What the dialog says of a line stopped short of its end when the
// owner who earns it retires, as a salary or a profit is, and the line
// as it is paid, for the bar beneath; that it is never paid, for one
// starting once that owner has retired; and nothing for a line paid as
// it says.
function paidOf(
  draft: Draft,
  plan: Plan,
): undefined | { readonly line: Draft; readonly says: string } {
  const paid = asPaid(draft, plan);
  const retirement = retirementYearOf(earnerOf(draft, plan), plan);
  if (paid === draft) {
    return undefined;
  }
  return {
    line: paid,
    says:
      draft.firstYear < retirement
        ? `Paid to ${String(retirement - 1)}, when its owner retires.`
        : `Never paid; its owner retires in ${String(retirement)}.`,
  };
}

// A draft with its bonus paid as another holds it, in place of how it
// was paid: both fields taken off and whichever the other holds put
// back, since a patch can set a field a line holds only sometimes but
// cannot take one away, and a bonus moved off once a year keeps no
// month.
function retimed(
  draft: Draft,
  { bonusCadence, bonusMonth }: Pick<Draft, "bonusCadence" | "bonusMonth">,
): Draft {
  const untimed: { -readonly [TKey in keyof Draft]: Draft[TKey] } = {
    ...draft,
  };
  delete untimed.bonusCadence;
  delete untimed.bonusMonth;
  return {
    ...untimed,
    ...(bonusCadence !== undefined && { bonusCadence }),
    ...(bonusMonth !== undefined && { bonusMonth }),
  };
}

// What the rows say of an income line: its kind's badge, plain since
// every kind of income is money coming in; what it pays, the parts
// summed and before any sacrifice; for a line paid in parts beyond its
// base or giving up a share of it, the parts written out beside the
// badge, so the split is seen without opening the line; and the line as
// it is paid, which for a salary or a profit stops at retirement. A
// State Pension is locked, its name linking to the assumptions screen
// open on its tab, since the household pays it on the qualifying years
// typed there and keeps no line of it to edit or delete here.
function summarise(
  line: IncomeLine,
  {
    pensions,
    plan,
  }: { readonly pensions: readonly Account[]; readonly plan: Plan },
): Summary {
  return {
    badge: { label: kindLabels[line.kind], variant: "secondary" },
    ...(hasParts(line) && { detail: formatParts(line, pensions) }),
    ...(line.kind === "state-pension" && {
      lock: {
        at: "/assumptions?tab=state-pension",
        reason: `Set by qualifying years, on the State pension tab of ${assumptions.label}`,
      },
    }),
    paid: asPaid(line, plan),
    total: totalOf(line),
  };
}
