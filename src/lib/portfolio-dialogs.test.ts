import { describe, expect, it } from "vitest";

import {
  cashAccountLabelOf,
  currencyOptionsOf,
  defaultCurrencyOf,
  editSuccessToast,
  isPositiveScaled,
  usedByTransactionsNote,
} from "./portfolio-dialogs";

describe("cashAccountLabelOf", () => {
  it("formats active and retired cash account labels with their currency", () => {
    expect(
      cashAccountLabelOf({
        currency: "GBP",
        isRetired: false,
        name: "ISA Cash",
      }),
    ).toBe("ISA Cash (GBP)");
    expect(
      cashAccountLabelOf({
        currency: "USD",
        isRetired: true,
        name: "Old Settlement Cash",
      }),
    ).toBe("Old Settlement Cash (USD, retired)");
  });
});

describe("defaultCurrencyOf", () => {
  it("returns supported currencies, allows GBX only when pence are enabled, and falls back to GBP", () => {
    expect(defaultCurrencyOf("EUR")).toBe("EUR");
    expect(defaultCurrencyOf("USD", {})).toBe("USD");
    expect(defaultCurrencyOf("GBX")).toBe("GBP");
    expect(defaultCurrencyOf("GBX", { isPenceAllowed: false })).toBe("GBP");
    expect(defaultCurrencyOf("GBX", { isPenceAllowed: true })).toBe("GBX");
    expect(defaultCurrencyOf("CHF")).toBe("GBP");
    expect(defaultCurrencyOf(undefined, { isPenceAllowed: true })).toBe("GBP");
  });
});

describe("currencyOptionsOf", () => {
  it("returns standard or security currency lists in order without duplicating supported codes", () => {
    expect(currencyOptionsOf({ current: "GBP" })).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
    ]);
    expect(
      currencyOptionsOf({ current: "GBX", isPenceAllowed: true }),
    ).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "GBX", value: "GBX" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
    ]);
  });

  it("appends non-standard preserved and current codes in order without duplicates", () => {
    expect(
      currencyOptionsOf({ current: "CHF", preserved: "CHF" }),
    ).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
      { label: "CHF", value: "CHF" },
    ]);
    expect(
      currencyOptionsOf({ current: "GBP", preserved: "CHF" }),
    ).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
      { label: "CHF", value: "CHF" },
    ]);
    expect(
      currencyOptionsOf({ current: "JPY", preserved: "CHF" }),
    ).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
      { label: "CHF", value: "CHF" },
      { label: "JPY", value: "JPY" },
    ]);
  });

  it("renders an empty currency code using emptyLabel when supplied and verbatim otherwise", () => {
    expect(
      currencyOptionsOf({
        current: "",
        emptyLabel: "None",
        isPenceAllowed: true,
      }),
    ).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "GBX", value: "GBX" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
      { label: "None", value: "" },
    ]);
    expect(currencyOptionsOf({ current: "" })).toStrictEqual([
      { label: "GBP", value: "GBP" },
      { label: "USD", value: "USD" },
      { label: "EUR", value: "EUR" },
      { label: "", value: "" },
    ]);
  });
});

describe("editSuccessToast", () => {
  it("formats retired, restored, and unchanged save toasts for accounts and securities with optional sync warnings", () => {
    expect(
      editSuccessToast({
        isInitiallyRetired: false,
        isRetired: true,
        kind: "account",
        name: "Reserve Cash",
      }),
    ).toStrictEqual({
      description: "Reserve Cash marked as retired",
      title: "Account retired",
    });

    expect(
      editSuccessToast({
        isInitiallyRetired: true,
        isRetired: false,
        kind: "account",
        name: "Reserve Cash",
        syncWarning: "No Asset Allocation taxonomy",
      }),
    ).toStrictEqual({
      description:
        "Reserve Cash restored to active accounts. Targets not synced: No Asset Allocation taxonomy",
      title: "Account restored",
    });

    expect(
      editSuccessToast({
        isInitiallyRetired: false,
        isRetired: false,
        kind: "account",
        name: "Reserve Cash",
        syncWarning: undefined,
      }),
    ).toStrictEqual({
      description: "Reserve Cash updated",
      title: "Account saved",
    });

    expect(
      editSuccessToast({
        isInitiallyRetired: false,
        isRetired: true,
        kind: "security",
        name: "Global Equity Index",
      }),
    ).toStrictEqual({
      description: "Global Equity Index marked as retired",
      title: "Security retired",
    });

    expect(
      editSuccessToast({
        isInitiallyRetired: true,
        isRetired: false,
        kind: "security",
        name: "Global Equity Index",
      }),
    ).toStrictEqual({
      description: "Global Equity Index restored to active securities",
      title: "Security restored",
    });

    expect(
      editSuccessToast({
        isInitiallyRetired: true,
        isRetired: true,
        kind: "security",
        name: "Global Equity Index",
        syncWarning: "Targets locked",
      }),
    ).toStrictEqual({
      description:
        "Global Equity Index updated. Targets not synced: Targets locked",
      title: "Security saved",
    });
  });
});

describe("isPositiveScaled", () => {
  it("checks whether a number rounds to at least one 10^-8 unit", () => {
    expect(isPositiveScaled(-1)).toBe(false);
    expect(isPositiveScaled(0)).toBe(false);
    expect(isPositiveScaled(4e-9)).toBe(false);
    expect(isPositiveScaled(5e-9)).toBe(true);
    expect(isPositiveScaled(1e-8)).toBe(true);
    expect(isPositiveScaled(214.015)).toBe(true);
  });
});

describe("usedByTransactionsNote", () => {
  it("formats singular and plural transaction lock notes", () => {
    expect(usedByTransactionsNote(1)).toBe(
      "Used by 1 transaction — retire it instead",
    );
    expect(usedByTransactionsNote(3)).toBe(
      "Used by 3 transactions — retire it instead",
    );
  });
});
