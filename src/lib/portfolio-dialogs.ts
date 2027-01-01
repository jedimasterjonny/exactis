import type { CashAccount } from "@/data/portfolio";
import type { Option } from "@/lib/options";

import { withSyncNote } from "@/data/portfolio";
import { counted } from "@/lib/count";

interface CurrencyOptionsInput {
  readonly current: string;
  readonly emptyLabel?: string;
  readonly isPenceAllowed?: boolean;
  readonly preserved?: string | undefined;
}

interface EditSuccessToastInput {
  readonly isInitiallyRetired: boolean;
  readonly isRetired: boolean;
  readonly kind: "account" | "security";
  readonly name: string;
  readonly syncWarning?: string | undefined;
}

const editToastLabels = {
  account: { plural: "accounts", title: "Account" },
  security: { plural: "securities", title: "Security" },
} as const;

const securityCurrencies = ["GBP", "GBX", "USD", "EUR"] as const;
const standardCurrencies = ["GBP", "USD", "EUR"] as const;

// Formats a cash account label for select options, appending its currency
// and retired status when retired.
export function cashAccountLabelOf(
  account: Pick<CashAccount, "currency" | "isRetired" | "name">,
): string {
  return account.isRetired
    ? `${account.name} (${account.currency}, retired)`
    : `${account.name} (${account.currency})`;
}

// Builds currency select options starting from the standard currency list
// (including GBX for securities), preserving any non-standard initial or
// current code in order and optionally labelling an empty code.
export function currencyOptionsOf({
  current,
  emptyLabel,
  isPenceAllowed = false,
  preserved,
}: CurrencyOptionsInput): readonly Option<string>[] {
  const codes: string[] = [
    ...(isPenceAllowed ? securityCurrencies : standardCurrencies),
  ];
  for (const extra of [preserved, current]) {
    if (extra !== undefined && !codes.includes(extra)) {
      codes.push(extra);
    }
  }
  return codes.map((code) => ({
    label: code === "" && emptyLabel !== undefined ? emptyLabel : code,
    value: code,
  }));
}

// Returns the supplied currency code when supported by the dialog, or
// GBP otherwise.
export function defaultCurrencyOf(
  code: string | undefined,
  { isPenceAllowed = false }: { readonly isPenceAllowed?: boolean } = {},
): string {
  const supported = isPenceAllowed ? securityCurrencies : standardCurrencies;
  return supported.find((currency) => currency === code) ?? "GBP";
}

// Builds the success toast for editing an account or security, tailoring
// title and description when the edit retires or restores it.
export function editSuccessToast({
  isInitiallyRetired,
  isRetired,
  kind,
  name,
  syncWarning,
}: EditSuccessToastInput): {
  readonly description: string;
  readonly title: string;
} {
  const labels = editToastLabels[kind];
  if (!isInitiallyRetired && isRetired) {
    return {
      description: withSyncNote(`${name} marked as retired`, syncWarning),
      title: `${labels.title} retired`,
    };
  }
  if (isInitiallyRetired && !isRetired) {
    return {
      description: withSyncNote(
        `${name} restored to active ${labels.plural}`,
        syncWarning,
      ),
      title: `${labels.title} restored`,
    };
  }
  return {
    description: withSyncNote(`${name} updated`, syncWarning),
    title: `${labels.title} saved`,
  };
}

// True when a share count or quote price rounds to at least one
// 10^-8-scaled Portfolio Performance unit.
export function isPositiveScaled(value: number): boolean {
  return Math.round(value * 1e8) >= 1;
}

// Lock note shown when an account or security cannot be deleted because
// transactions still reference it.
export function usedByTransactionsNote(count: number): string {
  return `Used by ${counted(count, "transaction")} — retire it instead`;
}
