"use client";

import type { JSX } from "react";

import { Plus } from "lucide-react";
import { useRef } from "react";

import type { Account } from "@/data/accounts";
import type { ExpenseLine } from "@/data/expenses";
import type { Milestone } from "@/data/milestones";
import type { Plan } from "@/data/plan";
import type { LineValues } from "@/data/schedule";
import type { Entry } from "@/hooks/use-editor";
import type { NonEmptyGroupedLines, Summary } from "@/lib/schedule-groups";

import { removeExpenseLine, saveExpenseLine } from "@/actions/schedule";
import { ConfirmDialog } from "@/components/app/molecules/confirm-dialog";
import { EditDialog } from "@/components/app/organisms/edit-dialog";
import { LineFields } from "@/components/app/organisms/line-fields";
import { ScheduleRows } from "@/components/app/organisms/schedule-rows";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Button } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { drawnAsMortgages, mortgageLine } from "@/data/houses";
import { markersOf } from "@/data/milestones";
import { endYear } from "@/data/plan";
import { useEditor } from "@/hooks/use-editor";
import { useRemover } from "@/hooks/use-remover";
import { isSound, spanOf } from "@/lib/lines";
import {
  accountsAndAssets,
  plan as planScreen,
  subsectionLabel,
} from "@/lib/nav";
import {
  groupNamesOf,
  latestActiveOf,
  withTrimmedGroup,
} from "@/lib/schedule-groups";

// What the dialog holds while it is open: the line's values, which are
// flat already, with no last year for a line that runs to the end of the
// plan.
type Draft = LineValues;

interface ExpenseScheduleProps {
  readonly accounts: readonly Account[];
  readonly lines: readonly ExpenseLine[];
  readonly milestones: readonly Milestone[];
  readonly plan: Plan;
}

// The plan screen's expense schedule and its dialog, beneath the income
// schedule and built as it is, its caption saying what it holds and how
// a line is written: the rows are the store's, handed down by
// the page, a save goes to the store and comes back with the page
// re-read, the entry doubles as the dialog's open state, and the fields
// are the ones every line's dialog takes, with no category, since what
// the money is for is the line's name to say, and nothing to add beneath
// them, since an expense is paid in no parts. The dialog of a saved line
// offers a Delete that asks through the confirm dialog before the line
// goes, as the income schedule's does, and holds while a save is on its
// way. Its lines are laid out by the milestones the page hands down, as
// the income schedule's are, and the lines paying a mortgage held in more
// than one sub-account are drawn as the one line of the mortgage, which
// the accounts the page hands down say. The card takes the next numeral
// off the screen's after the income card's.
export function ExpenseSchedule({
  accounts,
  lines,
  milestones,
  plan,
}: ExpenseScheduleProps): JSX.Element {
  const markers = markersOf(milestones, plan);
  const drawn = drawnAsMortgages(lines, accounts, {
    debtOf: ({ pays }) => pays,
    merged: (paying, mortgage) =>
      mortgageLine(paying, mortgage, { month: plan.month, year: plan.from }),
  });
  const groups = groupNamesOf(lines.filter(({ pays }) => pays === undefined));
  // The line the dialog opened on, or none for a new one, which goes
  // with the save, so the store refuses one over a line changed since.
  const openedRef = useRef<ExpenseLine | null>(null);
  const { amend, dialogOf, dismiss, entry, open } = useEditor<
    Draft,
    ExpenseLine
  >({
    describe: (line) => `${line.name} · ${spanOf(line)}`,
    noun: "Expense line",
    save: async (id, values) =>
      saveExpenseLine(id, withTrimmedGroup(values), openedRef.current),
  });
  const { ask, doomed, questionOf } = useRemover<ExpenseLine>({
    describe: (line) => line.name,
    noun: "Expense line",
    remove: removeExpenseLine,
  });

  // Opens a new line pre-filled with the group's canonical name,
  // cadence/growth inherited from the latest active member, and a valid
  // next chronological span (falling back to blank's years when the
  // group has no bounded active end before the plan's end).
  function addToGroup(
    groupName: string,
    members: NonEmptyGroupedLines<ExpenseLine>,
  ): void {
    const base = blank(plan);
    const latest = latestActiveOf(members);
    const template = latest ?? members[0];
    const end = endYear(plan);
    const nextYear =
      latest !== undefined &&
      latest.paid.lastYear !== null &&
      latest.paid.lastYear + 1 <= end
        ? latest.paid.lastYear + 1
        : null;
    openedRef.current = null;
    open(
      {
        ...base,
        cadence: template.line.cadence,
        growth: template.line.growth,
        ...(nextYear !== null && {
          firstYear: nextYear,
          lastYear: Math.min(nextYear + 10, end),
        }),
        group: groupName,
      },
      null,
    );
  }

  // The Delete a saved line's dialog offers, which closes the dialog
  // first, so the question stands alone and a cancel lands back on the
  // screen. A new line has nothing yet to delete, and matches no line
  // the schedule lists.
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
  // it.
  function edit(line: ExpenseLine): void {
    const { id, ...values } = line;
    openedRef.current = line;
    open(values, id);
  }

  return (
    <>
      <SectionCard
        actions={
          <Button
            onClick={() => {
              openedRef.current = null;
              open(blank(plan), null);
            }}
            size="sm"
          >
            <Plus aria-hidden />
            Add expense line
          </Button>
        }
        caption="A change is a new line. A loan's payments are set with its asset."
        label={subsectionLabel(planScreen, 3)}
        title="What goes out"
      >
        <CardContent>
          <ScheduleRows
            emptyDescription="Add spending, childcare or a loan's payments."
            emptyTitle="No expenses yet"
            lines={drawn}
            milestones={markers}
            onAddToGroup={addToGroup}
            onEdit={edit}
            plan={plan}
            side="expense"
            summarise={summarise}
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
          canSave={isSound(entry.draft)}
          isWide
          onDelete={deleteFrom(entry)}
          onDismiss={dismiss}
          title={entry.draft.name.trim() || "Untitled line"}
        >
          <LineFields
            amountLabel="Amount"
            draft={entry.draft}
            groups={groups}
            initial={entry.initial}
            milestones={markers}
            namePlaceholder="Childcare, mortgage, care…"
            onAmend={(patch) => {
              amend(entry, patch);
            }}
            plan={plan}
            side="expense"
          />
        </EditDialog>
      )}
    </>
  );
}

// A new line: a cost of nothing a month, running ten years from the
// plan's first, growing with inflation and tied to no milestone, as the
// reference's new expense line opens.
function blank(plan: Plan): Draft {
  return {
    amount: 0,
    cadence: "month",
    endsAfter: 0,
    endsAt: null,
    firstYear: plan.from,
    growth: "inflation",
    lastMonth: null,
    lastYear: plan.from + 10,
    name: "",
    startsAt: null,
  };
}

// What the rows say of an expense line: what it pays, which is its
// amount, since an expense is paid in no parts. A line that is a loan's
// payments says so on its badge, its bar drawn in the debt's red, and
// is locked, its name linking to the accounts screen, since the dialog
// of the
// asset the loan is on writes it from the loan and would write over an
// edit made here; any other line has no badge, its name saying what it
// is for.
function summarise(line: ExpenseLine): Summary {
  return line.pays === undefined
    ? { total: line.amount }
    : {
        badge: { label: "Loan", variant: "secondary" },
        isLoan: true,
        lock: {
          at: accountsAndAssets.href,
          reason: `Set with its asset on ${accountsAndAssets.label}`,
        },
        total: line.amount,
      };
}
