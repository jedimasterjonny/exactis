"use client";

import type { JSX } from "react";

import { cn } from "cn";
import { Archive, Pencil, Plus, Wallet } from "lucide-react";
import { useId, useState } from "react";

import type {
  AccountReference,
  CashAccount,
  SecuritiesAccount,
} from "@/data/portfolio";

import { Ledger } from "@/components/app/atoms/ledger";
import { RowAction } from "@/components/app/atoms/row-action";
import {
  SheetEmpty,
  SheetGroup,
  SheetHeading,
} from "@/components/app/atoms/sheet-group";
import { EmptyState } from "@/components/app/molecules/empty-state";
import { FoldedLines } from "@/components/app/molecules/folded-lines";
import { LabelledSwitch } from "@/components/app/molecules/labelled-switch";
import { SectionCard } from "@/components/app/organisms/section-card";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { CardContent } from "@/components/kit/card";
import { accountsLayoutOf, rowFocusAction } from "@/data/portfolio";
import { counted } from "@/lib/count";
import { formatCurrency } from "@/lib/money";

interface PortfolioAccountsProps {
  readonly cashAccounts: readonly CashAccount[];
  readonly isReadOnly?: boolean;
  readonly label: string;
  readonly onAddCash: () => void;
  readonly onAddSecurities: () => void;
  readonly onEditCash?: (
    account: CashAccount,
    fallbackFocusIds: readonly string[],
  ) => void;
  readonly onEditSecurities?: (
    account: SecuritiesAccount,
    fallbackFocusIds: readonly string[],
  ) => void;
  readonly onOpenCash?: (accountId: string) => void;
  readonly onOpenSecurities?: (portfolioId: string) => void;
  readonly readOnlyId?: string | undefined;
  readonly securitiesAccounts: readonly SecuritiesAccount[];
}

// The Portfolio screen's paired accounts sheet, mirroring BalanceSheet:
// each securities account drawn level with its reference cash account
// across a 56rem container fold (or stacked beneath it on narrow
// widths), followed by standalone cash accounts and a reconciling
// sterling ledger. Shared reference cash accounts show their balance
// once on the first securities account that names them and "—" on
// subsequent rows so subtotals visibly add up. Each editable row keeps
// py-3 inside a relative min-w-0 flex-1 wrapper around FoldedLines and
// places its sibling RowAction pencil outside that wrapper so focus
// rings and touch targets never overlap.
export function PortfolioAccounts({
  cashAccounts,
  isReadOnly = false,
  label,
  onAddCash,
  onAddSecurities,
  onEditCash,
  onEditSecurities,
  onOpenCash,
  onOpenSecurities,
  readOnlyId,
  securitiesAccounts,
}: PortfolioAccountsProps): JSX.Element {
  const [isShowingRetired, setIsShowingRetired] = useState(false);
  const securitiesHeadingId = useId();

  const {
    hasRetired,
    investedTotal,
    pairs,
    refCashExcluded,
    refCashTotal,
    standaloneCash,
    standaloneCashExcluded,
    standaloneCashTotal,
    total,
  } = accountsLayoutOf(securitiesAccounts, cashAccounts, isShowingRetired);

  const isEmptyFile =
    securitiesAccounts.length === 0 && cashAccounts.length === 0;
  const isAllHidden = pairs.length === 0 && standaloneCash.length === 0;
  const visibleRowIds = [
    ...pairs.flatMap(({ reference, securities }) => [
      `securities:${securities.id}`,
      ...(reference !== null && !reference.isShared
        ? [`cash:${reference.account.id}`]
        : []),
    ]),
    ...standaloneCash.map((account) => `cash:${account.id}`),
  ];
  const editCash = rowFocusAction({
    handler: onEditCash,
    isReadOnly,
    orderedKeys: visibleRowIds,
    prefix: "cash",
  });
  const editSecurities = rowFocusAction({
    handler: onEditSecurities,
    isReadOnly,
    orderedKeys: visibleRowIds,
    prefix: "securities",
  });

  return (
    <SectionCard
      actions={
        <>
          <Button
            aria-describedby={isReadOnly ? readOnlyId : undefined}
            disabled={isReadOnly}
            onClick={onAddSecurities}
            size="sm"
            variant="outline"
          >
            <Plus aria-hidden />
            Add securities account
          </Button>
          <Button
            aria-describedby={isReadOnly ? readOnlyId : undefined}
            disabled={isReadOnly}
            onClick={onAddCash}
            size="sm"
            variant="outline"
          >
            <Plus aria-hidden />
            Add cash account
          </Button>
        </>
      }
      caption="Each securities account paired with its reference cash account"
      {...(hasRetired && {
        controls: (
          <LabelledSwitch
            className="justify-self-start"
            icon={Archive}
            isChecked={isShowingRetired}
            onCheckedChange={setIsShowingRetired}
          >
            Show retired accounts
          </LabelledSwitch>
        ),
      })}
      label={label}
      title="Accounts"
    >
      <CardContent>
        {isEmptyFile && (
          <EmptyState
            description="Add a securities or cash account to get started."
            icon={Wallet}
            title="No accounts in this file"
          />
        )}
        {!isEmptyFile && isAllHidden && (
          <EmptyState
            description="Turn on Show retired accounts to inspect them."
            icon={Wallet}
            title="All accounts in this file are retired"
          />
        )}
        {!isEmptyFile && !isAllHidden && (
          <div className="@container">
            <div className="grid gap-y-8">
              <div
                aria-labelledby={securitiesHeadingId}
                className="grid content-start"
                role="group"
              >
                <div className="grid unfolded:grid-cols-2 unfolded:gap-x-12">
                  <SheetHeading
                    figure={formatCurrency(investedTotal, "GBP")}
                    id={securitiesHeadingId}
                  >
                    Securities accounts
                  </SheetHeading>
                  <SheetHeading
                    className="folded:hidden"
                    figure={formatCurrency(refCashTotal, "GBP")}
                  >
                    Reference cash account
                  </SheetHeading>
                </div>
                <ul className="divide-y">
                  {pairs.length === 0 && (
                    <SheetEmpty>No securities accounts</SheetEmpty>
                  )}
                  {pairs.map(({ reference, securities }) => (
                    <li
                      className="grid unfolded:grid-cols-2 unfolded:gap-x-12"
                      key={securities.id}
                    >
                      <AccountRow
                        detail={securitiesDetail(securities)}
                        figure={formatCurrency(securities.marketValue, "GBP")}
                        isRetired={securities.isRetired}
                        name={securities.name}
                        onEdit={bindAction(editSecurities, securities)}
                        onOpen={
                          securities.isRetired
                            ? undefined
                            : bindAction(onOpenSecurities, securities.id)
                        }
                        rowId={`securities:${securities.id}`}
                      />
                      <ReferenceCell
                        onEditCash={editCash}
                        onOpenCash={onOpenCash}
                        reference={reference}
                      />
                    </li>
                  ))}
                </ul>
              </div>
              <SheetGroup
                figure={formatCurrency(standaloneCashTotal, "GBP")}
                title="Standalone cash accounts"
              >
                {standaloneCash.length === 0 && <SheetEmpty>None</SheetEmpty>}
                {standaloneCash.map((account) => (
                  <AccountRow
                    as="li"
                    detail={cashDetail(account)}
                    figure={formatCurrency(account.balance, account.currency)}
                    isRetired={account.isRetired}
                    key={account.id}
                    name={account.name}
                    onEdit={bindAction(editCash, account)}
                    onOpen={bindAction(onOpenCash, account.id)}
                    rowId={`cash:${account.id}`}
                  />
                ))}
              </SheetGroup>
              <div className="border-t pt-4">
                <Ledger
                  steps={[
                    {
                      figure: formatCurrency(investedTotal, "GBP"),
                      label: "Invested in securities",
                    },
                    {
                      detail: excludedDetail(refCashExcluded),
                      figure: formatCurrency(refCashTotal, "GBP"),
                      label: "Cash in reference accounts",
                    },
                    ...(standaloneCash.length > 0
                      ? [
                          {
                            detail: excludedDetail(standaloneCashExcluded),
                            figure: formatCurrency(standaloneCashTotal, "GBP"),
                            label: "Standalone cash accounts",
                          },
                        ]
                      : []),
                  ]}
                  total={formatCurrency(total, "GBP")}
                  totalName="Total portfolio"
                />
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </SectionCard>
  );
}

// One editable account row: FoldedLines inside a relative flex-1 wrapper
// so its stretched click target stays clear of the sibling edit pencil.
// Standalone cash rows render as <li>; paired cells render as <div>,
// with reference cash cells adjusting folded spacing.
function AccountRow({
  as = "div",
  detail,
  figure,
  isReference = false,
  isRetired,
  name,
  onEdit,
  onOpen,
  rowId,
}: {
  readonly as?: "div" | "li";
  readonly detail: string;
  readonly figure: string;
  readonly isReference?: boolean;
  readonly isRetired: boolean;
  readonly name: string;
  readonly onEdit: (() => void) | undefined;
  readonly onOpen: (() => void) | undefined;
  readonly rowId: string;
}): JSX.Element {
  const Tag = as;
  return (
    <Tag
      className={cn("flex items-start gap-1", isReference && "folded:pl-4")}
      data-row-id={rowId}
    >
      <div
        className={cn(
          "relative min-w-0 flex-1 py-3",
          isReference && "folded:pt-1",
        )}
      >
        <FoldedLines figure={figure} name={name} onOpen={onOpen}>
          <span>{detail}</span>
          <RetiredFlag isRetired={isRetired} />
        </FoldedLines>
      </div>
      {onEdit !== undefined && (
        <RowAction
          className={cn(
            "mt-2 shrink-0 pointer-coarse:mt-0.5",
            isReference && "folded:mt-0",
          )}
          icon={Pencil}
          name={`Edit ${name}`}
          onClick={onEdit}
        />
      )}
    </Tag>
  );
}

function bindAction<TValue>(
  handler: ((value: TValue) => void) | undefined,
  value: TValue,
): (() => void) | undefined {
  return handler === undefined
    ? undefined
    : (): void => {
        handler(value);
      };
}

// The muted detail line beneath a cash account: currency, transaction
// count, and optional note.
function cashDetail(account: CashAccount): string {
  return [
    account.currency,
    counted(account.transactionCount, "transaction"),
    account.note,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

// What the closing ledger says beneath a cash subtotal when one or more
// non-GBP accounts could not be converted into sterling.
function excludedDetail(currencies: readonly string[]): string | undefined {
  return currencies.length === 0
    ? undefined
    : `Excludes ${currencies.join(", ")} cash with no GBP exchange rate`;
}

// The right-hand half of a paired securities row: its reference cash
// account on first appearance with sibling edit pencil, a muted "—"
// reference with alignment spacer when shared with an earlier row, or a
// plain note when unlinked.
function ReferenceCell({
  onEditCash,
  onOpenCash,
  reference,
}: {
  readonly onEditCash: ((account: CashAccount) => void) | undefined;
  readonly onOpenCash: ((accountId: string) => void) | undefined;
  readonly reference: AccountReference | null;
}): JSX.Element {
  if (reference === null) {
    return (
      <div className="py-3 folded:pt-1 folded:pl-4">
        <p className="text-sm text-muted-foreground">
          No reference cash account
        </p>
      </div>
    );
  }
  const onOpen = bindAction(onOpenCash, reference.account.id);
  if (reference.isShared) {
    return (
      <div className="flex items-start gap-1 folded:pl-4">
        <div className="relative min-w-0 flex-1 py-3 folded:pt-1">
          <FoldedLines
            figure="—"
            isFigureMuted
            name={reference.account.name}
            onOpen={onOpen}
          >
            <span>Shared reference cash account</span>
          </FoldedLines>
        </div>
        {onEditCash !== undefined && (
          <span aria-hidden className="w-7 shrink-0 pointer-coarse:w-11" />
        )}
      </div>
    );
  }
  return (
    <AccountRow
      detail={cashDetail(reference.account)}
      figure={formatCurrency(
        reference.account.balance,
        reference.account.currency,
      )}
      isReference
      isRetired={reference.account.isRetired}
      name={reference.account.name}
      onEdit={bindAction(onEditCash, reference.account)}
      onOpen={onOpen}
      rowId={`cash:${reference.account.id}`}
    />
  );
}

// Outline Retired badge rendered beneath a retired account's subline.
function RetiredFlag({
  isRetired,
}: {
  readonly isRetired: boolean;
}): JSX.Element | null {
  if (!isRetired) {
    return null;
  }
  return (
    <span className="mt-0.5 flex flex-wrap gap-1.5">
      <Badge variant="outline">Retired</Badge>
    </span>
  );
}

// The muted detail line beneath a securities account: holding count and
// optional note.
function securitiesDetail(account: SecuritiesAccount): string {
  return [counted(account.holdingsCount, "holding"), account.note]
    .filter((part) => part !== undefined)
    .join(" · ");
}
