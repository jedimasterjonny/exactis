import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Holding,
  PortfolioPerformance,
  PortfolioSnapshot,
} from "@/data/portfolio";
import type { OwnedPortfolio } from "@/store/portfolio";

import {
  addPortfolioSecurity,
  addPortfolioTransaction,
  uploadPortfolio,
} from "@/actions/portfolio";
import { PerformanceChart } from "@/components/app/organisms/performance-chart";
import { Toaster } from "@/components/kit/toast";
import { saved } from "@/lib/answer";
import { samplePortfolioFile } from "@/lib/portfolio-file.fixture";
import { commit } from "@/test/dom";

import { PortfolioScreen } from "./portfolio-screen";

vi.mock("@/actions/portfolio", () => ({
  addPortfolioAccount: vi.fn(),
  addPortfolioSecurity: vi.fn(),
  addPortfolioTransaction: vi.fn(),
  deletePortfolioAccount: vi.fn(),
  deletePortfolioSecurity: vi.fn(),
  deletePortfolioTransaction: vi.fn(),
  editPortfolioAccount: vi.fn(),
  editPortfolioSecurity: vi.fn(),
  editPortfolioTransaction: vi.fn(),
  fetchPortfolioQuotes: vi.fn(),
  updatePortfolioQuotes: vi.fn(),
  uploadPortfolio: vi.fn(),
}));
vi.mock("@/components/app/organisms/performance-chart", { spy: true });
vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

const gbpFile = samplePortfolioFile("GBP");
const routerReplace = vi.fn<ReturnType<typeof useRouter>["replace"]>();

const multiAccountSnapshot: PortfolioSnapshot = {
  baseCurrency: "GBP",
  cashAccounts: [
    {
      balance: 1500,
      balanceGbp: 1500,
      currency: "GBP",
      id: "cash-isa",
      isRetired: false,
      name: "Northstar ISA Cash",
      transactionCount: 2,
    },
    {
      balance: 900,
      balanceGbp: 900,
      currency: "GBP",
      id: "cash-gia",
      isRetired: false,
      name: "Dealing Cash",
      transactionCount: 1,
    },
  ],
  categories: [
    {
      id: "cat-equity",
      name: "Global Equity",
      securityIds: ["sec-alpha", "sec-beta", "sec-gamma", "sec-retired"],
    },
    {
      id: "cat-gilts",
      name: "UK Gilts",
      securityIds: ["sec-gilt", "sec-retired"],
    },
    { id: "cat-empty", name: "Commodities", securityIds: ["sec-retired"] },
    {
      id: "cat-mixed",
      name: "Mixed Sleeve",
      securityIds: ["sec-gilt", "sec-gamma"],
    },
    {
      id: "cat-unheld",
      name: "Unheld Sleeve",
      securityIds: ["sec-gamma", "sec-delta"],
    },
  ],
  fileName: "multi.portfolio",
  gbpRates: Object.fromEntries([
    ["GBP", 1],
    ["GBX", 0.01],
  ]),
  holdings: [
    {
      category: "Global Equity",
      categoryId: "cat-global",
      currency: "GBP",
      gbpRate: 1,
      id: "sec-alpha",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 120,
      latestPriceDate: "2026-09-22",
      name: "Alpha World Equity",
      shares: 10,
      sharesByAccount: [
        { portfolioId: "port-isa", shares: 10 },
        { portfolioId: "port-gia", shares: 0 },
      ],
      transactionCount: 1,
    },
    {
      category: "Global Equity",
      categoryId: "cat-global",
      currency: "GBP",
      gbpRate: 1,
      id: "sec-beta",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 80,
      latestPriceDate: "2026-09-22",
      name: "Beta Core Equity",
      shares: 5,
      sharesByAccount: [{ portfolioId: "port-isa", shares: 5 }],
      transactionCount: 1,
    },
    {
      category: "Global Equity",
      categoryId: "cat-global",
      currency: "GBP",
      gbpRate: 1,
      id: "sec-gamma",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 60,
      latestPriceDate: "2026-09-22",
      name: "Gamma Unheld Equity",
      shares: 0,
      sharesByAccount: [],
      transactionCount: 0,
    },
    {
      category: "Unheld Sleeve",
      categoryId: "cat-unheld",
      currency: "GBP",
      gbpRate: 1,
      id: "sec-delta",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 40,
      latestPriceDate: "2026-09-22",
      name: "Delta Reserve Equity",
      shares: 0,
      sharesByAccount: [],
      transactionCount: 0,
    },
    {
      category: "UK Gilts",
      categoryId: "cat-gilts",
      currency: "GBP",
      gbpRate: 1,
      id: "sec-gilt",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 50,
      latestPriceDate: "2026-09-22",
      name: "Sovereign Gilts Fund",
      shares: 8,
      sharesByAccount: [{ portfolioId: "port-gia", shares: 8 }],
      transactionCount: 1,
    },
    {
      currency: "GBP",
      gbpRate: 1,
      id: "sec-retired",
      isRetired: true,
      isSplitCategory: false,
      latestPrice: 50,
      latestPriceDate: "2026-09-22",
      name: "Retired Index Fund",
      shares: 0,
      sharesByAccount: [],
      transactionCount: 0,
    },
  ],
  latestQuoteDate: "2026-09-22",
  securitiesAccounts: [
    {
      holdingsCount: 2,
      id: "port-isa",
      isRetired: false,
      marketValue: 1600,
      name: "Northstar ISA",
      referenceAccountId: "cash-isa",
      transactionCount: 2,
    },
    {
      holdingsCount: 1,
      id: "port-gia",
      isRetired: false,
      marketValue: 400,
      name: "Dealing Account",
      referenceAccountId: "cash-gia",
      transactionCount: 1,
    },
    {
      holdingsCount: 0,
      id: "port-old",
      isRetired: true,
      marketValue: 0,
      name: "Closed Brokerage",
      transactionCount: 0,
    },
  ],
  totalCash: 2400,
  totalInvested: 2000,
  transactions: [],
};

const emptyPerformance: PortfolioPerformance = {
  fxStatus: { kind: "none" },
  isTruncatedHistory: false,
  points: [],
  summary: null,
  unpricedSecurities: [],
};

const ownedMulti: OwnedPortfolio = {
  irr: { kind: "unavailable", reason: "no-transactions" },
  performance: emptyPerformance,
  savedOn: "2026-09-24",
  snapshot: multiAccountSnapshot,
  version: 1,
};

const ownedSingleAccountWithCategories: OwnedPortfolio = {
  irr: { kind: "unavailable", reason: "no-transactions" },
  performance: emptyPerformance,
  savedOn: "2026-09-24",
  snapshot: {
    ...multiAccountSnapshot,
    securitiesAccounts: multiAccountSnapshot.securitiesAccounts.filter(
      (account) => account.id === "port-gia" || account.isRetired,
    ),
  },
  version: 1,
};

const ownedMinimal: OwnedPortfolio = {
  irr: { kind: "unavailable", reason: "no-transactions" },
  performance: emptyPerformance,
  savedOn: "2026-09-24",
  snapshot: {
    ...multiAccountSnapshot,
    categories: [],
    holdings: multiAccountSnapshot.holdings.slice(0, 1),
  },
  version: 1,
};

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("PortfolioScreen handoffs", () => {
  beforeEach(() => {
    vi.mocked(PerformanceChart).mockReturnValue(<></>);
    vi.mocked(useRouter).mockReturnValue({
      back: vi.fn<() => void>(),
      bfcacheId: "",
      forward: vi.fn<() => void>(),
      prefetch: vi.fn<() => void>(),
      push: vi.fn<() => void>(),
      refresh: vi.fn<() => void>(),
      replace: routerReplace,
    });
  });

  it("opens on Transactions with prefilled trade handoff fields for a matching account and security", () => {
    const { unmount } = render(
      <PortfolioScreen
        initialTab="Accounts"
        initialTrade={{
          amount: 1250,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(
      screen.getByRole("tab", { hidden: true, name: "Transactions" }),
    ).toHaveAttribute("aria-selected", "true");
    const purchaseDialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    expect(
      within(purchaseDialog).getByRole("combobox", { name: "Type" }),
    ).toHaveValue("purchase");
    expect(
      within(purchaseDialog).getByRole("combobox", {
        name: "Securities account",
      }),
    ).toHaveValue("port-isa");
    expect(
      within(purchaseDialog).getByRole("combobox", { name: "Cash account" }),
    ).toHaveValue("cash-isa");
    expect(
      within(purchaseDialog).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("sec-alpha");
    expect(
      within(purchaseDialog).getByRole("textbox", { name: "Total paid" }),
    ).toHaveValue("£1,250.00");
    const sharesInput = within(purchaseDialog).getByRole("textbox", {
      name: "Shares",
    });
    expect(sharesInput).toHaveValue("");
    expect(sharesInput).toHaveAccessibleDescription("Enter executed shares");

    unmount();

    render(
      <PortfolioScreen
        initialTrade={{
          amount: 800.5,
          portfolioId: "port-gia",
          securityId: "sec-gilt",
          type: "sale",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const saleDialog = screen.getByRole("dialog", {
      name: "Sale · Sovereign Gilts Fund",
    });
    expect(
      within(saleDialog).getByRole("combobox", { name: "Type" }),
    ).toHaveValue("sale");
    expect(
      within(saleDialog).getByRole("combobox", { name: "Securities account" }),
    ).toHaveValue("port-gia");
    expect(
      within(saleDialog).getByRole("combobox", { name: "Cash account" }),
    ).toHaveValue("cash-gia");
    expect(
      within(saleDialog).getByRole("textbox", { name: "Net proceeds" }),
    ).toHaveValue("£800.50");
  });

  it("handles missing, retired, or unknown portfolioId and securityId handoff targets safely", () => {
    // Missing portfolioId with >1 active securities accounts -> explicit blank + hint; omitted securityId -> first holding.
    const { unmount: unmountMissingPortfolio } = render(
      <PortfolioScreen
        initialTrade={{ amount: 500, type: "purchase" }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const missingDialog = screen.getByRole("dialog");
    const missingPortfolioSelect = within(missingDialog).getByRole("combobox", {
      name: "Securities account",
    });
    expect(missingPortfolioSelect).toHaveValue("");
    expect(
      within(missingPortfolioSelect).getByRole("option", {
        name: "Select an account",
      }),
    ).toBeInTheDocument();
    expect(missingPortfolioSelect).toHaveAccessibleDescription(
      "Choose the account for this trade",
    );
    expect(
      within(missingDialog).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("sec-alpha");
    unmountMissingPortfolio();

    // Retired portfolioId and retired securityId with >1 active securities accounts -> both explicitly blank.
    const { unmount: unmountRetired } = render(
      <PortfolioScreen
        initialTrade={{
          portfolioId: "port-old",
          securityId: "sec-retired",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const retiredDialog = screen.getByRole("dialog");
    const retiredPortfolio = within(retiredDialog).getByRole("combobox", {
      name: "Securities account",
    });
    expect(retiredPortfolio).toHaveValue("");
    expect(retiredPortfolio).toHaveAccessibleDescription(
      "Choose the account for this trade",
    );
    const retiredSecuritySelect = within(retiredDialog).getByRole("combobox", {
      name: "Security",
    });
    expect(retiredSecuritySelect).toHaveValue("");
    expect(
      within(retiredSecuritySelect).getByRole("option", {
        name: "Select a security",
      }),
    ).toBeInTheDocument();
    unmountRetired();

    // Stale or retired portfolioId with a single active securities account stays explicitly unselected.
    const { unmount: unmountStaleSingle } = render(
      <PortfolioScreen
        initialTrade={{
          portfolioId: "port-unknown",
          securityId: "sec-unknown",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedSingleAccountWithCategories}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const staleDialog = screen.getByRole("dialog");
    const staleSinglePortfolio = within(staleDialog).getByRole("combobox", {
      name: "Securities account",
    });
    expect(staleSinglePortfolio).toHaveValue("");
    expect(
      within(staleSinglePortfolio).getByRole("option", {
        name: "Select an account",
      }),
    ).toBeInTheDocument();
    expect(staleSinglePortfolio).toHaveAccessibleDescription(
      "Choose the account for this trade",
    );
    expect(
      within(staleDialog).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("");
    unmountStaleSingle();

    // Omitted portfolioId with a single active securities account still auto-selects the sole active account.
    render(
      <PortfolioScreen
        initialTrade={{ securityId: "sec-unknown", type: "purchase" }}
        isInScenario={false}
        owned={ownedSingleAccountWithCategories}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const soleDialog = screen.getByRole("dialog");
    const solePortfolio = within(soleDialog).getByRole("combobox", {
      name: "Securities account",
    });
    expect(solePortfolio).toHaveValue("port-gia");
    expect(solePortfolio).toHaveAccessibleDescription("");
    expect(
      within(soleDialog).getByRole("combobox", { name: "Cash account" }),
    ).toHaveValue("cash-gia");
    expect(
      within(soleDialog).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("");
  });

  it("resolves categoryId handoffs across multi-security, single-security, empty, and unknown categories", () => {
    // Multiple active securities in category -> grouped optgroup, category title, and category hint.
    const { unmount: unmountMulti } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 1000,
          categoryId: "cat-equity",
          portfolioId: "port-isa",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const multiDialog = screen.getByRole("dialog", {
      name: "Purchase · Global Equity",
    });
    const multiSecurity = within(multiDialog).getByRole("combobox", {
      name: "Security",
    });
    expect(multiSecurity).toHaveValue("");
    expect(multiSecurity).toHaveAccessibleDescription(
      "Choose a security in Global Equity",
    );
    expect(
      within(
        within(multiSecurity).getByRole("group", { name: "Global Equity" }),
      )
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual([
      "Alpha World Equity",
      "Beta Core Equity",
      "Gamma Unheld Equity",
    ]);
    unmountMulti();

    // Exactly 1 active security in category -> auto-selected without optgroup.
    const { unmount: unmountSingle } = render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-gilts",
          portfolioId: "port-gia",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const singleDialog = screen.getByRole("dialog", {
      name: "Purchase · Sovereign Gilts Fund",
    });
    const singleSecurity = within(singleDialog).getByRole("combobox", {
      name: "Security",
    });
    expect(singleSecurity).toHaveValue("sec-gilt");
    expect(within(singleSecurity).queryByRole("group")).not.toBeInTheDocument();
    unmountSingle();

    // 0 active securities in category -> flat select (no optgroup) + explanatory hint.
    const { unmount: unmountEmpty } = render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-empty",
          portfolioId: "port-isa",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const emptyDialog = screen.getByRole("dialog", {
      name: "Purchase · Commodities",
    });
    const emptySecurity = within(emptyDialog).getByRole("combobox", {
      name: "Security",
    });
    expect(emptySecurity).toHaveValue("");
    expect(within(emptySecurity).queryByRole("group")).not.toBeInTheDocument();
    expect(emptySecurity).toHaveAccessibleDescription(
      "No active security assigned to Commodities",
    );
    unmountEmpty();

    // Unknown categoryId -> explicit blank security without suggestedCategory.
    render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-missing",
          portfolioId: "port-isa",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const unknownDialog = screen.getByRole("dialog", { name: "New purchase" });
    const unknownSecurity = within(unknownDialog).getByRole("combobox", {
      name: "Security",
    });
    expect(unknownSecurity).toHaveValue("");
    expect(
      within(unknownSecurity).queryByRole("group"),
    ).not.toBeInTheDocument();
    expect(unknownSecurity).toHaveAccessibleDescription("");
  });

  it("narrows sale categoryId handoffs to held securities in the account or across accounts and falls back when unheld", () => {
    // (a1) portfolioId set + single held security in that account -> auto-selects it.
    const { unmount: unmountSingleHeldInAccount } = render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-mixed",
          portfolioId: "port-gia",
          type: "sale",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const singleHeldDialog = screen.getByRole("dialog", {
      name: "Sale · Sovereign Gilts Fund",
    });
    expect(
      within(singleHeldDialog).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("sec-gilt");
    unmountSingleHeldInAccount();

    // (a2) portfolioId set + multiple held securities in that account -> grouped to only held ones.
    const { unmount: unmountMultiHeldInAccount } = render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-equity",
          portfolioId: "port-isa",
          type: "sale",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const multiHeldSelect = within(
      screen.getByRole("dialog", { name: "Sale · Global Equity" }),
    ).getByRole("combobox", { name: "Security" });
    expect(
      within(
        within(multiHeldSelect).getByRole("group", { name: "Global Equity" }),
      )
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual(["Alpha World Equity", "Beta Core Equity"]);
    unmountMultiHeldInAccount();

    // (b1) No portfolioId (>1 active accounts -> portfolioId === "") -> narrows across accounts by shares > 0.
    const { unmount: unmountBlankPortfolio } = render(
      <PortfolioScreen
        initialTrade={{ categoryId: "cat-mixed", type: "sale" }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("combobox", {
        name: "Security",
      }),
    ).toHaveValue("sec-gilt");
    unmountBlankPortfolio();

    // (b2) No portfolioId (1 active account -> portfolioId === undefined) -> narrows by shares > 0.
    const { unmount: unmountUndefinedPortfolio } = render(
      <PortfolioScreen
        initialTrade={{ categoryId: "cat-mixed", type: "sale" }}
        isInScenario={false}
        owned={ownedSingleAccountWithCategories}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("combobox", {
        name: "Security",
      }),
    ).toHaveValue("sec-gilt");
    unmountUndefinedPortfolio();

    // (c1) Fallback when 0 held in chosen portfolioId (including a 0-share lot in sharesByAccount).
    const { unmount: unmountFallbackAccount } = render(
      <PortfolioScreen
        initialTrade={{
          categoryId: "cat-equity",
          portfolioId: "port-gia",
          type: "sale",
        }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const fallbackAccountSelect = within(
      screen.getByRole("dialog", { name: "Sale · Global Equity" }),
    ).getByRole("combobox", { name: "Security" });
    expect(
      within(
        within(fallbackAccountSelect).getByRole("group", {
          name: "Global Equity",
        }),
      )
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual([
      "Alpha World Equity",
      "Beta Core Equity",
      "Gamma Unheld Equity",
    ]);
    unmountFallbackAccount();

    // (c2) Fallback when 0 held overall across accounts.
    render(
      <PortfolioScreen
        initialTrade={{ categoryId: "cat-unheld", type: "sale" }}
        isInScenario={false}
        owned={ownedMulti}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const fallbackOverallSelect = within(
      screen.getByRole("dialog", { name: "Sale · Unheld Sleeve" }),
    ).getByRole("combobox", { name: "Security" });
    expect(
      within(
        within(fallbackOverallSelect).getByRole("group", {
          name: "Unheld Sleeve",
        }),
      )
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toStrictEqual(["Delta Reserve Equity", "Gamma Unheld Equity"]);
  });

  it("clears URL and focuses h1 on handoff dismiss, save, or scenario flip, and never re-opens after file replacement", async () => {
    vi.mocked(addPortfolioTransaction).mockResolvedValue(
      saved({ id: "tx-handoff", savedOn: "2026-09-25", version: 2 }),
    );
    vi.mocked(uploadPortfolio).mockResolvedValue(
      saved({ fileName: "multi.portfolio", savedOn: "2026-09-25", version: 2 }),
    );

    // Dismissing a handoff dialog calls router.replace, focuses h1, leaves manual Add transaction clean, and never re-opens on replace.
    const { unmount: unmountDismiss } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 750,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const handoffDismissDialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    fireEvent.click(
      within(handoffDismissDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(handoffDismissDialog).not.toBeInTheDocument();
    expect(routerReplace).toHaveBeenCalledExactlyOnceWith(
      "/portfolio?tab=transactions",
      { scroll: false },
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();

    // Opening manual Add transaction afterwards mounts cleanly with key="manual" and does not touch router or h1 on dismiss.
    const txPanel = screen.getByRole("tabpanel");
    const addButton = within(txPanel).getByRole("button", {
      name: "Add transaction",
    });
    addButton.focus();
    fireEvent.click(addButton);
    const manualDialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    expect(
      within(manualDialog).getByRole("textbox", { name: "Total paid" }),
    ).toHaveValue("");
    expect(
      within(manualDialog).getByRole("textbox", { name: "Shares" }),
    ).toHaveAccessibleDescription("");

    fireEvent.click(
      within(manualDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(manualDialog).not.toBeInTheDocument();
    expect(routerReplace).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus();

    // Replacing the portfolio file afterwards remounts tabs without re-opening the dismissed handoff dialog.
    fireEvent.change(screen.getByLabelText("Portfolio Performance file"), {
      target: { files: [new File([gbpFile], "multi.portfolio")] },
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Replace",
      }),
    );
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Portfolio file replaced" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Alpha World Equity" }),
    ).not.toBeInTheDocument();
    unmountDismiss();

    // Saving a handoff dialog submits the prefilled trade, clears URL, focuses h1, and never re-opens on replace.
    routerReplace.mockClear();
    const { unmount: unmountSave } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 600,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const saveDialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    commit(within(saveDialog).getByRole("textbox", { name: "Shares" }), "5");
    fireEvent.click(within(saveDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(addPortfolioTransaction).toHaveBeenCalledExactlyOnceWith(1, {
      accountId: "cash-isa",
      amount: 600,
      currency: "GBP",
      date: "2026-09-25",
      fees: 0,
      portfolioId: "port-isa",
      securityId: "sec-alpha",
      shares: 5,
      taxes: 0,
      type: "purchase",
    });
    expect(saveDialog).not.toBeInTheDocument();
    expect(routerReplace).toHaveBeenCalledExactlyOnceWith(
      "/portfolio?tab=transactions",
      { scroll: false },
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();

    fireEvent.change(screen.getByLabelText("Portfolio Performance file"), {
      target: { files: [new File([gbpFile], "multi.portfolio")] },
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Replace",
      }),
    );
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Portfolio file replaced" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Alpha World Equity" }),
    ).not.toBeInTheDocument();
    unmountSave();

    // Flipping isInScenario from false to true closes the handoff dialog, clears URL, focuses h1, and never re-opens after leaving scenario and replacing the file.
    routerReplace.mockClear();
    const { rerender } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 400,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const scenarioHandoffDialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    expect(scenarioHandoffDialog).toBeInTheDocument();

    rerender(
      <PortfolioScreen
        initialTrade={{
          amount: 400,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario
        owned={ownedMinimal}
        today="2026-09-25"
      />,
    );

    expect(scenarioHandoffDialog).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(routerReplace).toHaveBeenCalledExactlyOnceWith(
      "/portfolio?tab=transactions",
      { scroll: false },
    );

    rerender(
      <PortfolioScreen
        initialTrade={{
          amount: 400,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Alpha World Equity" }),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Portfolio Performance file"), {
      target: { files: [new File([gbpFile], "multi.portfolio")] },
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Replace",
      }),
    );
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Portfolio file replaced" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Alpha World Equity" }),
    ).not.toBeInTheDocument();
  });

  it("strips suppressed trade handoff params on empty-state and scenario arrival so later uploads or replacements never pop open a stale dialog", async () => {
    vi.mocked(uploadPortfolio).mockResolvedValue(
      saved({ fileName: "multi.portfolio", savedOn: "2026-09-25", version: 2 }),
    );

    // Arriving with owned === null and initialTrade strips URL to /portfolio; first upload focuses h1 without opening the stale handoff.
    const { rerender: rerenderEmpty, unmount: unmountEmpty } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 500,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={null}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(routerReplace).toHaveBeenCalledExactlyOnceWith("/portfolio", {
      scroll: false,
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerenderEmpty(
      <PortfolioScreen
        initialTrade={{
          amount: 500,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Holdings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(routerReplace).toHaveBeenCalledTimes(1);
    unmountEmpty();

    // Arriving with isInScenario === true and initialTrade strips URL to /portfolio?tab=transactions; leaving scenario and replacing never opens the stale handoff.
    routerReplace.mockClear();
    const { rerender: rerenderScenario } = render(
      <PortfolioScreen
        initialTrade={{
          amount: 500,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario
        owned={ownedMinimal}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(routerReplace).toHaveBeenCalledExactlyOnceWith(
      "/portfolio?tab=transactions",
      { scroll: false },
    );
    expect(screen.getByRole("tab", { name: "Transactions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerenderScenario(
      <PortfolioScreen
        initialTrade={{
          amount: 500,
          portfolioId: "port-isa",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={ownedMinimal}
        today="2026-09-25"
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Portfolio Performance file"), {
      target: { files: [new File([gbpFile], "multi.portfolio")] },
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Replace",
      }),
    );
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Portfolio file replaced" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Alpha World Equity" }),
    ).not.toBeInTheDocument();
    expect(routerReplace).toHaveBeenCalledTimes(1);
  });

  it("passes gbpRates and handoffAmountGbp into PortfolioTransactionDialog when a Cogitator trade lands on a non-GBP account", () => {
    const usdOwned: OwnedPortfolio = {
      ...ownedMinimal,
      snapshot: {
        ...ownedMinimal.snapshot,
        cashAccounts: [
          {
            balance: 1000,
            balanceGbp: 800,
            currency: "USD",
            id: "cash-usd",
            isRetired: false,
            name: "Dollar Cash",
            transactionCount: 1,
          },
        ],
        gbpRates: Object.fromEntries([
          ["GBP", 1],
          ["USD", 0.8],
        ]),
        securitiesAccounts: [
          {
            holdingsCount: 0,
            id: "port-usd",
            isRetired: false,
            marketValue: 0,
            name: "Dollar Brokerage",
            referenceAccountId: "cash-usd",
            transactionCount: 0,
          },
        ],
      },
    };

    render(
      <PortfolioScreen
        initialTrade={{
          amount: 400,
          portfolioId: "port-usd",
          securityId: "sec-alpha",
          type: "purchase",
        }}
        isInScenario={false}
        owned={usdOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const dialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    const note = within(dialog).getByRole("note");
    expect(note).toHaveTextContent("Cogitator trade is £400");
    expect(note).toHaveTextContent("about US$500.00 at the last known rate");
    expect(
      within(dialog).getByRole("textbox", { name: "Total paid" }),
    ).toHaveValue("");
  });

  it("hands off a newly added security into an opening purchase or inbound delivery, restores focus cleanly, and clears stale handoffs", async () => {
    vi.mocked(addPortfolioSecurity)
      .mockResolvedValueOnce(
        saved({ id: "sec-plain", savedOn: "2026-09-25", version: 2 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-filtered", savedOn: "2026-09-25", version: 3 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-multi", savedOn: "2026-09-25", version: 5 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-delivery", savedOn: "2026-09-25", version: 6 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-tab-abort", savedOn: "2026-09-25", version: 7 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-overlay-abort", savedOn: "2026-09-25", version: 8 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-missing", savedOn: "2026-09-25", version: 9 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-scenario", savedOn: "2026-09-25", version: 10 }),
      );
    vi.mocked(addPortfolioTransaction).mockResolvedValue(
      saved({ id: "tx-opening", savedOn: "2026-09-25", version: 4 }),
    );

    const makeHolding = (id: string, name: string): Holding => ({
      currency: "GBP",
      gbpRate: 1,
      id,
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 100,
      latestPriceDate: "2026-09-25",
      name,
      shares: 0,
      sharesByAccount: [],
      transactionCount: 0,
    });

    const leanOwned: OwnedPortfolio = {
      ...ownedMulti,
      snapshot: {
        ...ownedMulti.snapshot,
        categories: [],
        holdings: ownedMulti.snapshot.holdings.slice(0, 1),
      },
    };

    const { rerender } = render(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={leanOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const holdingsPanel = screen.getByRole("tabpanel");
    const addSecurityButton = within(holdingsPanel).getByRole("button", {
      name: "Add security",
    });

    async function addSecurityWithTrade(name: string): Promise<void> {
      fireEvent.click(addSecurityButton);
      const secDialog = screen.getByRole("dialog", {
        name: "Untitled security",
      });
      fireEvent.change(
        within(secDialog).getByRole("textbox", { name: "Security name" }),
        { target: { value: name } },
      );
      fireEvent.click(
        within(secDialog).getByRole("switch", { name: "Record opening trade" }),
      );
      fireEvent.click(
        within(secDialog).getByRole("button", { name: "Save & add trade" }),
      );
      await flush();
      expect(secDialog).not.toBeInTheDocument();
    }

    // 1. Switch OFF: closes security dialog, turns on zero-share rows, and focuses the new holding row once version arrives.
    fireEvent.click(addSecurityButton);
    const plainDialog = screen.getByRole("dialog", {
      name: "Untitled security",
    });
    fireEvent.change(
      within(plainDialog).getByRole("textbox", { name: "Security name" }),
      { target: { value: "Plain Index Fund" } },
    );
    fireEvent.click(within(plainDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(plainDialog).not.toBeInTheDocument();
    const ownedV2: OwnedPortfolio = {
      ...leanOwned,
      snapshot: {
        ...leanOwned.snapshot,
        holdings: [
          ...leanOwned.snapshot.holdings,
          makeHolding("sec-plain", "Plain Index Fund"),
        ],
      },
      version: 2,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV2}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(
      within(holdingsPanel).getByRole("button", { name: "Plain Index Fund" }),
    ).toHaveFocus();
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Plain Index Fund" }),
    ).not.toBeInTheDocument();

    // 2. Switch ON while filtered to Northstar ISA -> waits for version 3, opens prefilled purchase, saves, and restores focus after version 4 without URL rewrite.
    fireEvent.change(
      within(holdingsPanel).getByRole("combobox", { name: "Account" }),
      { target: { value: "port-isa" } },
    );
    await addSecurityWithTrade("Filtered Equity ETF");
    // Still at version 2 -> opening dialog has not opened prematurely.
    expect(
      screen.queryByRole("dialog", { name: "Purchase · Filtered Equity ETF" }),
    ).not.toBeInTheDocument();

    const ownedV3: OwnedPortfolio = {
      ...leanOwned,
      snapshot: {
        ...leanOwned.snapshot,
        holdings: [
          ...leanOwned.snapshot.holdings,
          makeHolding("sec-filtered", "Filtered Equity ETF"),
        ],
      },
      version: 3,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV3}
        today="2026-09-25"
      />,
    );
    const openingPurchase = screen.getByRole("dialog", {
      name: "Purchase · Filtered Equity ETF",
    });
    expect(
      within(openingPurchase).getByRole("combobox", {
        name: "Securities account",
      }),
    ).toHaveValue("port-isa");
    expect(
      within(openingPurchase).getByRole("combobox", { name: "Cash account" }),
    ).toHaveValue("cash-isa");
    expect(
      within(openingPurchase).getByRole("combobox", { name: "Security" }),
    ).toHaveValue("sec-filtered");

    commit(
      within(openingPurchase).getByRole("textbox", { name: "Shares" }),
      "5",
    );
    commit(
      within(openingPurchase).getByRole("textbox", { name: "Total paid" }),
      "500",
    );
    fireEvent.click(
      within(openingPurchase).getByRole("button", { name: "Save" }),
    );
    await flush();
    expect(openingPurchase).not.toBeInTheDocument();
    const ownedV4: OwnedPortfolio = { ...ownedV3, version: 4 };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV4}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(
      within(holdingsPanel).getByRole("button", {
        name: "Filtered Equity ETF",
      }),
    ).toHaveFocus();
    expect(routerReplace).not.toHaveBeenCalled();

    // 3. Switch ON unfiltered across multiple accounts -> blank account + hint; dismiss focuses the new holding row at current version without URL rewrite.
    await addSecurityWithTrade("Multi Account Fund");
    const ownedV5: OwnedPortfolio = {
      ...leanOwned,
      snapshot: {
        ...leanOwned.snapshot,
        holdings: [
          ...leanOwned.snapshot.holdings,
          makeHolding("sec-multi", "Multi Account Fund"),
        ],
      },
      version: 5,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV5}
        today="2026-09-25"
      />,
    );
    const multiOpening = screen.getByRole("dialog", {
      name: "Purchase · Multi Account Fund",
    });
    const multiAccountSelect = within(multiOpening).getByRole("combobox", {
      name: "Securities account",
    });
    expect(multiAccountSelect).toHaveValue("");
    expect(multiAccountSelect).toHaveAccessibleDescription(
      "Choose the account for this trade",
    );
    fireEvent.click(
      within(multiOpening).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(
      within(holdingsPanel).getByRole("button", { name: "Multi Account Fund" }),
    ).toHaveFocus();
    expect(routerReplace).not.toHaveBeenCalled();

    // 4. Zero active cash accounts -> falls back to inbound-delivery with unselected account hint.
    const noCashV5: OwnedPortfolio = {
      ...leanOwned,
      snapshot: { ...leanOwned.snapshot, cashAccounts: [] },
      version: 5,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={noCashV5}
        today="2026-09-25"
      />,
    );
    await addSecurityWithTrade("Delivery Only Fund");
    const noCashV6: OwnedPortfolio = {
      ...noCashV5,
      snapshot: {
        ...noCashV5.snapshot,
        holdings: [
          ...noCashV5.snapshot.holdings,
          makeHolding("sec-delivery", "Delivery Only Fund"),
        ],
      },
      version: 6,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={noCashV6}
        today="2026-09-25"
      />,
    );
    const deliveryDialog = screen.getByRole("dialog", {
      name: "Inbound delivery · Delivery Only Fund",
    });
    expect(
      within(deliveryDialog).getByRole("combobox", {
        name: "Securities account",
      }),
    ).toHaveAccessibleDescription("Choose the account for this trade");
    fireEvent.click(
      within(deliveryDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(deliveryDialog).not.toBeInTheDocument();

    // 5a. Switching tab during refresh cancels pending opening handoff.
    await addSecurityWithTrade("Tab Abort Fund");
    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    fireEvent.click(screen.getByRole("tab", { name: "Holdings" }));
    const ownedV7: OwnedPortfolio = {
      ...noCashV5,
      snapshot: {
        ...noCashV5.snapshot,
        holdings: [
          ...noCashV5.snapshot.holdings,
          makeHolding("sec-tab-abort", "Tab Abort Fund"),
        ],
      },
      version: 7,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV7}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: /Tab Abort Fund/u }),
    ).not.toBeInTheDocument();

    // 5b. Opening another overlay during refresh cancels pending opening handoff.
    await addSecurityWithTrade("Overlay Abort Fund");
    fireEvent.click(
      within(holdingsPanel).getByRole("button", { name: "Update quotes" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Update quotes" })).getByRole(
        "button",
        { name: "Cancel" },
      ),
    );
    const ownedV8: OwnedPortfolio = {
      ...noCashV5,
      snapshot: {
        ...noCashV5.snapshot,
        holdings: [
          ...noCashV5.snapshot.holdings,
          makeHolding("sec-overlay-abort", "Overlay Abort Fund"),
        ],
      },
      version: 8,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV8}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: /Overlay Abort Fund/u }),
    ).not.toBeInTheDocument();

    // 5c. Refreshed snapshot missing the security clears pending opening handoff cleanly.
    await addSecurityWithTrade("Missing Fund");
    const ownedV9: OwnedPortfolio = { ...noCashV5, version: 9 };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV9}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: /Missing Fund/u }),
    ).not.toBeInTheDocument();

    // 5d. Entering a scenario during refresh clears pending opening handoff so leaving never ghost-opens it.
    await addSecurityWithTrade("Scenario Abort Fund");
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario
        owned={ownedV9}
        today="2026-09-25"
      />,
    );
    const ownedV10: OwnedPortfolio = {
      ...noCashV5,
      snapshot: {
        ...noCashV5.snapshot,
        holdings: [
          ...noCashV5.snapshot.holdings,
          makeHolding("sec-scenario", "Scenario Abort Fund"),
        ],
      },
      version: 10,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedV10}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: /Scenario Abort Fund/u }),
    ).not.toBeInTheDocument();

    // 6. Single active securities account auto-selects it without a prompt hint.
    vi.mocked(addPortfolioSecurity).mockResolvedValueOnce(
      saved({ id: "sec-single", savedOn: "2026-09-25", version: 11 }),
    );
    const singleAccountV10: OwnedPortfolio = {
      ...leanOwned,
      snapshot: {
        ...leanOwned.snapshot,
        securitiesAccounts: leanOwned.snapshot.securitiesAccounts.slice(0, 1),
      },
      version: 10,
    };
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={singleAccountV10}
        today="2026-09-25"
      />,
    );
    await addSecurityWithTrade("Single Account Fund");
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={{
          ...singleAccountV10,
          snapshot: {
            ...singleAccountV10.snapshot,
            holdings: [
              ...singleAccountV10.snapshot.holdings,
              makeHolding("sec-single", "Single Account Fund"),
            ],
          },
          version: 11,
        }}
        today="2026-09-25"
      />,
    );
    const singleOpening = screen.getByRole("dialog", {
      name: "Purchase · Single Account Fund",
    });
    const singleAccountSelect = within(singleOpening).getByRole("combobox", {
      name: "Securities account",
    });
    expect(singleAccountSelect).toHaveValue("port-isa");
    expect(singleAccountSelect).toHaveAccessibleDescription("");
  });
});
