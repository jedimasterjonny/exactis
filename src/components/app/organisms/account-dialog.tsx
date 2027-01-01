"use client";

import type { JSX } from "react";

import type { PortfolioOptions } from "@/components/app/organisms/account-fields";
import type {
  Account,
  AccountDraft,
  AccountKind,
  Funding,
  Share,
} from "@/data/accounts";
import type { IncomeLine } from "@/data/income";
import type { Owner } from "@/data/owners";
import type { Month } from "@/data/schedule";
import type { Entry } from "@/hooks/use-editor";

import { saveAccount } from "@/actions/accounts";
import { AccountFields } from "@/components/app/organisms/account-fields";
import { EditDialog } from "@/components/app/organisms/edit-dialog";
import { SacrificeFields } from "@/components/app/organisms/sacrifice-fields";
import { isOwned, isPension, takesSpare, toValues } from "@/data/accounts";
import { useMountedEditor } from "@/hooks/use-editor";
import { feeding } from "@/lib/feeders";
import { listed } from "@/lib/list";
import { ownerFor } from "@/lib/owners";
import { isWithinAllowance } from "@/lib/tax";

interface AccountDialogProps {
  readonly account: Account | null;
  readonly kind?: AccountKind;
  readonly lines: readonly IncomeLine[];
  readonly onDelete?: ((account: Account) => void) | undefined;
  readonly onDismiss: () => void;
  readonly onSaved: (account: Account) => void;
  readonly opens: Month;
  readonly owners: readonly Owner[];
  readonly portfolio?: PortfolioOptions | undefined;
}

// What the dialog holds while it is open: the account's values, flat, so
// the rate sits beside the growth choice and the sum and the cap beside
// the contribution choice, each reset to what it opened with when its
// choice changes, and the field always mounts showing what the draft
// holds; and the share each salary feeding the account sacrifices,
// which is none for a new account.
type Draft = AccountDraft;

const blank: Draft = {
  balance: 0,
  balloon: 0,
  cadence: "year",
  cap: 0,
  contribution: 0,
  funding: "fixed",
  growth: "plan",
  isDroppable: false,
  kind: "tax-deferred",
  name: "",
  owner: null,
  portfolio: null,
  rate: 0,
  shares: [],
};

// The dialog an account is entered or edited in, which takes the account
// as the record it is and lets the store write it. It is open for as
// long as it is mounted, so the ledger renders it while it holds an
// account to open on, or a new one of the kind it is given, a pension
// unless told otherwise, and the entry mounts from that; the
// entry doubles as the open state, as the progress editor's point does,
// so nothing is left to show once a save has dropped it. The fields are
// uncontrolled and mount fresh with the entry's opening values, and the
// draft mirrors what they report. The income lines are handed down for
// the salaries feeding the account: the treatment is held while one
// does, since the store refuses to make such a pension anything else,
// and each salary's share of its base is edited in the fields' slot
// beside the growth and written with the account, so the sacrifice is
// changed from the pension's side as it is from the salary's, and the
// account's own contribution is said to be on top of it; an account
// nothing feeds shows neither. Only a share that was changed here goes
// to the store, since a share sent as it opened would write over an
// edit made to the salary on the plan screen meanwhile; the account the
// dialog opened on goes with the save, so the store refuses a save over
// an account changed meanwhile rather than writing it back. The owners are
// handed down for an ISA or a pension to name its own, a new one
// opening on the first, and Portfolio options are handed down for a
// saving to link to a Portfolio Performance securities account and
// preview its bespoke CMA rate. The save holds while the account is unnamed,
// while it is a wrapper with no owner, which is only while the plan has
// none to give it, while it states a fixed sum past its allowance on its
// own, which the amount's hint says the most of, or while it is on its
// way to the store, and a store
// that refuses leaves the dialog open and says why,
// as the editor hook does, rather than handing the route the rejection.
// The caller is told when the account has been saved, so the screen can
// close the dialog and bring the account's own tab forward. Given a
// delete handler, the dialog of an account the store holds offers a
// Delete, which reports the account for the caller to ask about and
// holds while a save is on its way; a new account has nothing yet to
// delete and is offered none.
export function AccountDialog({
  account,
  kind = blank.kind,
  lines,
  onDelete,
  onDismiss,
  onSaved,
  opens,
  owners,
  portfolio,
}: AccountDialogProps): JSX.Element | null {
  const feeders = account === null ? [] : feeding(account.id, lines);
  const opening = openingOf(account ?? kind, feeders, owners);
  const { amend, dialogOf, entry } = useMountedEditor({
    describe: (saved) => saved.name,
    noun: "Account",
    onSaved,
    opening,
    save: async (id, draft) =>
      saveAccount(
        id,
        { ...draft, shares: changedOf(draft.shares, opening.initial.shares) },
        account,
      ),
  });

  // The contribution choice: the fields the new choice shows mount with
  // what the account opened with, so the draft takes the same, and the
  // fields the choice leaves behind go back to nothing.
  function fund(current: Entry<Draft>, funding: Funding): void {
    amend(current, fundedBy(current, funding));
  }

  // The treatment choice: a real asset or a debt is paid only a fixed sum, so the
  // contribution choice leaves with it and an account paid the spare
  // money is paid a fixed sum instead, as it opened. The choice comes
  // back when a wrapper, a GIA or cash is chosen again, as the account
  // opened with it, which is what the choice mounts showing. A change that
  // stays on one side leaves the choice where it is. The owner goes with
  // a treatment nobody owns and comes back with a wrapper's, as below.
  // Whether the account is droppable goes with any treatment but a
  // pension's and comes back as the account opened with it, which is
  // what the choice mounts showing when a pension is chosen again. The
  // growth goes to a fixed rate with a debt and comes back as the
  // account opened with it where the debt took it away, as below. Any
  // Portfolio link goes with a non-saving treatment and comes back as
  // the account opened with it when returning to a saving, as below.
  function treat(current: Entry<Draft>, kind: AccountKind): void {
    const willTakeSpare = takesSpare({ kind });
    const treated = {
      ...grownBy(current, kind),
      isDroppable: isPension({ kind }) && current.initial.isDroppable,
      kind,
      owner: ownerAfter(current, kind, owners),
      portfolio: portfolioAfter(current, kind),
    };
    if (!willTakeSpare && current.draft.funding === "spare") {
      amend(current, { ...treated, ...fundedBy(current, "fixed") });
    } else if (
      willTakeSpare &&
      !takesSpare(current.draft) &&
      current.initial.funding !== current.draft.funding
    ) {
      amend(current, {
        ...treated,
        ...fundedBy(current, current.initial.funding),
      });
    } else {
      amend(current, treated);
    }
  }

  return entry === null ? null : (
    <EditDialog
      {...dialogOf(entry)}
      canSave={
        entry.draft.name.trim() !== "" &&
        (!isOwned(entry.draft) || entry.draft.owner !== null) &&
        isWithinAllowance(entry.draft)
      }
      isWide
      onDelete={
        account === null || onDelete === undefined
          ? undefined
          : (): void => {
              onDelete(account);
            }
      }
      onDismiss={onDismiss}
      title={entry.draft.name.trim() || "Untitled account"}
    >
      <AccountFields
        draft={entry.draft}
        initial={entry.initial}
        isFed={feeders.length > 0}
        kindLock={kindLockOf(feeders)}
        onAmend={(patch) => {
          amend(entry, patch);
        }}
        onFundingChange={(funding) => {
          fund(entry, funding);
        }}
        onKindChange={(kind) => {
          treat(entry, kind);
        }}
        owners={owners}
        portfolio={portfolio}
      >
        {feeders.length > 0 && (
          <SacrificeFields
            draft={entry.draft.shares}
            feeders={feeders}
            initial={entry.initial.shares}
            lines={lines}
            onAmend={(shares) => {
              amend(entry, { shares });
            }}
            opens={opens}
          />
        )}
      </AccountFields>
    </EditDialog>
  );
}

// The shares the save sends: those that differ from what the account
// opened with, by line and by share. The store writes every share it
// is sent, so one sent as it opened would write the opening back over
// whatever the salary holds now; one changed here is the user's last
// word on it and goes.
function changedOf(
  shares: readonly Share[],
  initial: readonly Share[],
): Share[] {
  return shares.filter(
    (share) =>
      !initial.some(
        (held) =>
          held.line === share.line && held.sacrifice === share.sacrifice,
      ),
  );
}

// The draft as a contribution choice leaves it: the fields the choice
// shows at what the account opened with, since that is what they mount
// showing, and the fields it hides at nothing.
function fundedBy(current: Entry<Draft>, funding: Funding): Partial<Draft> {
  return funding === "fixed"
    ? {
        cadence: current.initial.cadence,
        cap: 0,
        contribution: current.initial.contribution,
        funding,
      }
    : { cadence: "year", cap: current.initial.cap, contribution: 0, funding };
}

// The growth a treatment leaves the draft with. A debt is charged a
// lender's rate and never the plan's, so it is put on a fixed rate, and
// the rate stays, since its field does: it mounts showing what the
// account opened with, which is what the draft holds while the growth
// is the plan's. An account made something else goes back to the growth
// it opened with where the debt took it away, which is what the choice
// mounts showing, and to the rate it opened with, since the rate's field
// leaves with the growth; one opened on a fixed rate keeps the rate
// typed for it, since its field stays. A change that stays off a debt
// leaves both where they are.
function grownBy(current: Entry<Draft>, kind: AccountKind): Partial<Draft> {
  if (kind === "debt") {
    return { growth: "fixed" };
  }
  return current.draft.kind === "debt" &&
    current.draft.growth !== current.initial.growth
    ? { growth: current.initial.growth, rate: current.initial.rate }
    : {};
}

// Why the treatment of the account being edited is held, if it is: a
// pension a salary feeds stays a pension until the salary is unlinked,
// and the reason names the salaries. An account nothing feeds
// is held to nothing, and a new one is fed by nothing, since the store
// has not given it an id yet: the dialog answers for it rather than
// asking the feeders, since a line feeding no pension holds null where
// an id would be, and the two nulls must not meet.
function kindLockOf(feeders: readonly IncomeLine[]): string | undefined {
  return feeders.length === 0
    ? undefined
    : `Fed by ${listed.format(feeders.map((line) => line.name))}`;
}

// The entry the dialog mounts open on: the account as it is, under its
// id so a save writes back to it, with the share each salary feeding
// it sacrifices, or a blank draft of the kind given under none for a
// new one, which the store gives an id of its own, a pension or an ISA
// belonging to the first owner and anything else to nobody.
function openingOf(
  account: Account | AccountKind,
  feeders: readonly IncomeLine[],
  owners: readonly Owner[],
): Entry<Draft> {
  if (typeof account === "string") {
    const draft = {
      ...blank,
      kind: account,
      owner: isOwned({ kind: account }) ? ownerFor(null, owners) : null,
    };
    return { draft, id: null, initial: draft };
  }
  const draft = {
    ...toValues(account),
    shares: feeders.map((line) => ({
      line: line.id,
      sacrifice: line.sacrifice,
    })),
  };
  return { draft, id: account.id, initial: draft };
}

// The owner the draft is left with by a treatment: none for a kind
// nobody owns; the one it has for a wrapper made another, since the
// owner field stays where it is; and for an account made a wrapper the
// one the field mounts showing, the account's own or the first owner.
function ownerAfter(
  current: Entry<Draft>,
  kind: AccountKind,
  owners: readonly Owner[],
): null | number {
  if (!isOwned({ kind })) {
    return null;
  }
  return isOwned(current.draft)
    ? current.draft.owner
    : ownerFor(current.initial.owner, owners);
}

// The portfolio link the draft is left with by a treatment: none for a
// kind that takes no spare money; the one it has for a saving made
// another, since the Portfolio account field stays mounted; and for a
// non-saving made a saving, the one the field mounts showing.
function portfolioAfter(
  current: Entry<Draft>,
  kind: AccountKind,
): null | string {
  if (!takesSpare({ kind })) {
    return null;
  }
  return takesSpare(current.draft)
    ? current.draft.portfolio
    : current.initial.portfolio;
}
