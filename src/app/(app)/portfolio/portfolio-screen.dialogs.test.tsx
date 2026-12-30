import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PortfolioPerformance, PortfolioSnapshot } from "@/data/portfolio";
import type { OwnedPortfolio } from "@/store/portfolio";

import {
  addPortfolioAccount,
  addPortfolioSecurity,
  addPortfolioTransaction,
  deletePortfolioAccount,
  deletePortfolioSecurity,
  deletePortfolioTransaction,
  editPortfolioAccount,
  editPortfolioSecurity,
  editPortfolioTransaction,
  updatePortfolioQuotes,
  uploadPortfolio,
} from "@/actions/portfolio";
import { PerformanceChart } from "@/components/app/organisms/performance-chart";
import { Toaster } from "@/components/kit/toast";
import { saved } from "@/lib/answer";
import { readPortfolioView } from "@/lib/portfolio-file";
import {
  portfolioFile,
  samplePortfolioFile,
} from "@/lib/portfolio-file.fixture";
import { evaluatePortfolioPerformance } from "@/lib/portfolio-performance";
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

const emptyPerformance: PortfolioPerformance = {
  fxStatus: { kind: "none" },
  isTruncatedHistory: false,
  points: [],
  summary: null,
  unpricedSecurities: [],
};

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

const ownedMulti: OwnedPortfolio = {
  irr: { kind: "unavailable", reason: "no-transactions" },
  performance: emptyPerformance,
  savedOn: "2026-09-24",
  snapshot: multiAccountSnapshot,
  version: 1,
};

function ownedOf(
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
  version = 1,
): OwnedPortfolio {
  const view = readPortfolioView(bytes, name, "2026-09-25");
  return {
    irr: view.irr,
    performance: evaluatePortfolioPerformance(view.basis, null),
    savedOn: "2026-09-24",
    snapshot: view.snapshot,
    version,
  };
}

const ownedGbp = ownedOf(gbpFile, "northstar.portfolio");

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("PortfolioScreen dialogs", () => {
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

  it("saves accounts and securities via server actions, reveals zero-share holdings after adding a security, and resets filters on file replace", async () => {
    vi.mocked(addPortfolioSecurity).mockResolvedValue(
      saved({ id: "sec-new", savedOn: "2026-09-25", version: 2 }),
    );
    vi.mocked(addPortfolioAccount).mockResolvedValue(
      saved({ id: "acc-new", savedOn: "2026-09-25", version: 3 }),
    );
    vi.mocked(uploadPortfolio).mockResolvedValue(
      saved({
        fileName: "northstar.portfolio",
        savedOn: "2026-09-25",
        version: 4,
      }),
    );

    const fileWithZero = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-world"],
          [3, "Global Equity Index"],
          [4, "GBP"],
          [
            13,
            [
              [1, 20_718],
              [2, 12_500_000_000],
            ],
          ],
        ],
      ],
      [
        2,
        [
          [1, "sec-zero"],
          [3, "Zero Share Fund"],
          [4, "GBP"],
        ],
      ],
      [
        3,
        [
          [1, "cash-isa"],
          [2, "Northstar ISA Cash"],
          [3, "GBP"],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
          [5, "cash-isa"],
        ],
      ],
      [
        5,
        [
          [1, "tx-1"],
          [2, 2],
          [4, "port-isa"],
          [9, [[1, 1_789_100_000]]],
          [10, "GBP"],
          [11, 125_000],
          [12, 1_000_000_000],
          [14, "sec-world"],
        ],
      ],
      [12, "GBP"],
    ]);
    const ownedZeroV1 = ownedOf(fileWithZero, "northstar.portfolio", 1);
    const ownedZeroV2: OwnedPortfolio = { ...ownedZeroV1, version: 2 };

    const { rerender } = render(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedZeroV1}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const holdingsPanel = screen.getByRole("tabpanel");
    const addSecurityButton = within(holdingsPanel).getByRole("button", {
      name: "Add security",
    });

    // Open and cancel Add security first.
    fireEvent.click(addSecurityButton);
    const cancelledSecDialog = screen.getByRole("dialog");
    expect(cancelledSecDialog).toBeInTheDocument();
    fireEvent.click(
      within(cancelledSecDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(cancelledSecDialog).not.toBeInTheDocument();

    // Apply an account filter, then save a security; filter clears and Show zero-share turns ON.
    fireEvent.change(
      within(holdingsPanel).getByRole("combobox", { name: "Account" }),
      { target: { value: "port-isa" } },
    );
    fireEvent.click(addSecurityButton);
    const addSecDialog = screen.getByRole("dialog");
    fireEvent.change(
      within(addSecDialog).getByRole("textbox", { name: "Security name" }),
      { target: { value: "UK Gilts Fund" } },
    );
    fireEvent.click(within(addSecDialog).getByRole("button", { name: "Save" }));
    await flush();

    expect(addPortfolioSecurity).toHaveBeenCalledExactlyOnceWith(1, {
      currency: "GBP",
      latestPrice: null,
      name: "UK Gilts Fund",
    });
    expect(addSecDialog).not.toBeInTheDocument();
    expect(
      within(holdingsPanel).getByRole("combobox", { name: "Account" }),
    ).toHaveValue("");
    expect(
      within(holdingsPanel).getByRole("switch", {
        name: "Show zero-share securities",
      }),
    ).toBeChecked();

    // A single-entry version advance with the same filename preserves the zero-share switch state.
    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedZeroV2}
        today="2026-09-25"
      />,
    );
    expect(
      within(holdingsPanel).getByRole("switch", {
        name: "Show zero-share securities",
      }),
    ).toBeChecked();

    // Replacing the file via PortfolioUpload (even with the same filename) resets view state cleanly.
    fireEvent.change(screen.getByLabelText("Portfolio Performance file"), {
      target: { files: [new File([fileWithZero], "northstar.portfolio")] },
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Replace",
      }),
    );
    await flush();
    expect(
      within(screen.getByRole("tabpanel")).getByRole("switch", {
        name: "Show zero-share securities",
      }),
    ).not.toBeChecked();

    // Switch to Accounts tab to exercise Add securities / Add cash dialogs (cancel + save).
    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    const accountsPanel = screen.getByRole("tabpanel");
    fireEvent.click(
      within(accountsPanel).getByRole("button", {
        name: "Add securities account",
      }),
    );
    const secAccDialog = screen.getByRole("dialog", {
      name: "Untitled account",
    });
    fireEvent.click(
      within(secAccDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(secAccDialog).not.toBeInTheDocument();

    fireEvent.click(
      within(accountsPanel).getByRole("button", { name: "Add cash account" }),
    );
    const cashDialog = screen.getByRole("dialog", { name: "Untitled account" });
    fireEvent.change(
      within(cashDialog).getByRole("textbox", { name: "Name" }),
      { target: { value: "Dollar Reserve" } },
    );
    fireEvent.click(within(cashDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(addPortfolioAccount).toHaveBeenCalledWith(2, {
      currency: "GBP",
      kind: "cash",
      name: "Dollar Reserve",
    });
    expect(cashDialog).not.toBeInTheDocument();
  });

  it("saves transactions and selectively clears only conflicting filters while keeping matching filters intact", async () => {
    vi.mocked(addPortfolioTransaction).mockResolvedValue(
      saved({ id: "tx-saved", savedOn: "2026-09-25", version: 2 }),
    );

    render(
      <PortfolioScreen
        initialTab="Transactions"
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const txPanel = screen.getByRole("tabpanel");
    const addTxButton = within(txPanel).getByRole("button", {
      name: "Add transaction",
    });
    const txAccount = within(txPanel).getByRole("combobox", {
      name: "Account",
    });
    const txType = within(txPanel).getByRole("combobox", { name: "Type" });
    const txSecurity = within(txPanel).getByRole("combobox", {
      name: "Security",
    });

    // Open and cancel Add transaction first.
    fireEvent.click(addTxButton);
    const cancelDialog = screen.getByRole("dialog", {
      name: "Purchase · Global Equity Index",
    });
    expect(cancelDialog).toBeInTheDocument();
    fireEvent.click(
      within(cancelDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(cancelDialog).not.toBeInTheDocument();

    // Set filters matching a Purchase on port-isa + sec-world: saving a matching purchase keeps all three filters!
    fireEvent.change(txAccount, { target: { value: "port-isa" } });
    fireEvent.change(txType, { target: { value: "purchase" } });
    fireEvent.change(txSecurity, { target: { value: "sec-world" } });

    fireEvent.click(addTxButton);
    const purchaseDialog = screen.getByRole("dialog", {
      name: "Purchase · Global Equity Index",
    });
    commit(
      within(purchaseDialog).getByRole("textbox", { name: "Shares" }),
      "5",
    );
    commit(
      within(purchaseDialog).getByRole("textbox", { name: "Total paid" }),
      "625",
    );
    fireEvent.click(
      within(purchaseDialog).getByRole("button", { name: "Save" }),
    );
    await flush();

    expect(purchaseDialog).not.toBeInTheDocument();
    expect(txAccount).toHaveValue("port-isa");
    expect(txType).toHaveValue("purchase");
    expect(txSecurity).toHaveValue("sec-world");

    // Now save a cash-transfer from cash-isa to cash-reserve: conflicts with port-isa, purchase, and sec-world -> clears all three!
    fireEvent.click(addTxButton);
    const xferDialog = screen.getByRole("dialog", {
      name: "Purchase · Global Equity Index",
    });
    fireEvent.change(
      within(xferDialog).getByRole("combobox", { name: "Type" }),
      { target: { value: "cash-transfer" } },
    );
    commit(within(xferDialog).getByRole("textbox", { name: "Amount" }), "100");
    fireEvent.click(within(xferDialog).getByRole("button", { name: "Save" }));
    await flush();

    expect(txAccount).toHaveValue("");
    expect(txType).toHaveValue("");
    expect(txSecurity).toHaveValue("");

    // Set Account filter to cash-reserve (receiving end of cash-transfer): saving a cash-transfer to cash-reserve preserves the Account filter!
    fireEvent.change(txAccount, { target: { value: "cash-reserve" } });
    fireEvent.click(addTxButton);
    const xferDialog2 = screen.getByRole("dialog", {
      name: "Purchase · Global Equity Index",
    });
    fireEvent.change(
      within(xferDialog2).getByRole("combobox", { name: "Type" }),
      { target: { value: "cash-transfer" } },
    );
    commit(within(xferDialog2).getByRole("textbox", { name: "Amount" }), "50");
    fireEvent.click(within(xferDialog2).getByRole("button", { name: "Save" }));
    await flush();

    expect(xferDialog2).not.toBeInTheDocument();
    expect(txAccount).toHaveValue("cash-reserve");
  });

  it("opens, cancels, saves, and scenario-resets Update quotes without ghost-reopening after leaving a scenario", async () => {
    vi.mocked(updatePortfolioQuotes).mockResolvedValue(
      saved({ savedOn: "2026-09-25", updatedCount: 1, version: 2 }),
    );

    const { rerender } = render(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const holdingsPanel = screen.getByRole("tabpanel");
    const updateQuotesButton = within(holdingsPanel).getByRole("button", {
      name: "Update quotes",
    });

    fireEvent.click(updateQuotesButton);
    const cancelQuotesDialog = screen.getByRole("dialog", {
      name: "Update quotes",
    });
    expect(cancelQuotesDialog).toBeInTheDocument();
    fireEvent.click(
      within(cancelQuotesDialog).getByRole("button", { name: "Cancel" }),
    );
    await flush();
    expect(cancelQuotesDialog).not.toBeInTheDocument();

    fireEvent.click(updateQuotesButton);
    const quotesDialog = screen.getByRole("dialog", { name: "Update quotes" });
    commit(
      within(quotesDialog).getByRole("textbox", {
        name: "Global Equity Index (GBP)",
      }),
      "130.5",
    );
    fireEvent.click(within(quotesDialog).getByRole("button", { name: "Save" }));
    await flush();

    expect(updatePortfolioQuotes).toHaveBeenCalledExactlyOnceWith(1, {
      date: "2026-09-25",
      quotes: [{ price: 130.5, securityId: "sec-world" }],
    });
    expect(quotesDialog).not.toBeInTheDocument();

    // Entering and then leaving scenario mode closes Update quotes permanently without ghost-reopening.
    fireEvent.click(updateQuotesButton);
    const scenarioQuotesDialog = screen.getByRole("dialog", {
      name: "Update quotes",
    });
    expect(scenarioQuotesDialog).toBeInTheDocument();

    rerender(
      <PortfolioScreen isInScenario owned={ownedGbp} today="2026-09-25" />,
    );
    await flush();
    expect(scenarioQuotesDialog).not.toBeInTheDocument();

    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: "Update quotes" }),
    ).not.toBeInTheDocument();
  });

  it("edits, retires, and deletes accounts and securities, preserves Holdings filters on edit, and restores focus to visible surviving rows or h1", async () => {
    vi.mocked(editPortfolioAccount).mockResolvedValue(
      saved({ id: "port-gia", savedOn: "2026-09-25", version: 2 }),
    );
    vi.mocked(deletePortfolioAccount).mockResolvedValue(
      saved({ id: "cash-spare", savedOn: "2026-09-25", version: 3 }),
    );
    vi.mocked(editPortfolioSecurity)
      .mockResolvedValueOnce(
        saved({ id: "sec-alpha", savedOn: "2026-09-25", version: 4 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-beta", savedOn: "2026-09-25", version: 5 }),
      );
    vi.mocked(deletePortfolioSecurity)
      .mockResolvedValueOnce(
        saved({ id: "sec-gamma", savedOn: "2026-09-25", version: 6 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-delta", savedOn: "2026-09-25", version: 7 }),
      );

    const editableOwned: OwnedPortfolio = {
      irr: ownedMulti.irr,
      performance: emptyPerformance,
      savedOn: "2026-09-24",
      snapshot: {
        ...multiAccountSnapshot,
        cashAccounts: [
          ...multiAccountSnapshot.cashAccounts,
          {
            balance: 0,
            balanceGbp: 0,
            currency: "GBP",
            id: "cash-spare",
            isRetired: false,
            name: "Spare Cash",
            transactionCount: 0,
          },
        ],
      },
      version: 1,
    };

    const { rerender } = render(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={editableOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const accountsPanel = screen.getByRole("tabpanel");

    // 1. Edit and retire Dealing Account, then dismiss and re-open Spare Cash to delete via ConfirmDialog.
    fireEvent.click(
      within(accountsPanel).getByRole("button", {
        name: "Edit Dealing Account",
      }),
    );
    const editAccDialog = screen.getByRole("dialog", {
      name: "Dealing Account",
    });
    fireEvent.click(
      within(editAccDialog).getByRole("switch", { name: "Retired" }),
    );
    fireEvent.click(
      within(editAccDialog).getByRole("button", { name: "Save" }),
    );
    await flush();
    expect(editAccDialog).not.toBeInTheDocument();
    expect(editPortfolioAccount).toHaveBeenCalledWith(1, {
      id: "port-gia",
      isRetired: true,
      kind: "securities",
      name: "Dealing Account",
      referenceAccountId: "cash-gia",
    });

    const afterRetireAccount: OwnedPortfolio = {
      ...editableOwned,
      snapshot: {
        ...editableOwned.snapshot,
        securitiesAccounts: editableOwned.snapshot.securitiesAccounts.map(
          (a) => (a.id === "port-gia" ? { ...a, isRetired: true } : a),
        ),
      },
      version: 2,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={afterRetireAccount}
        today="2026-09-25"
      />,
    );
    // Focus restores onto surviving neighbour row (cash-gia's button) after Base UI's unmount microtask.
    await flush();
    expect(
      within(accountsPanel).getByRole("button", { name: "Dealing Cash" }),
    ).toHaveFocus();

    // Open Spare Cash, cancel dialog, edit without retiring (no focus shift), then delete via ConfirmDialog (cancel restores focus to Spare Cash, then confirm).
    const editSpareButton = within(accountsPanel).getByRole("button", {
      name: "Edit Spare Cash",
    });
    fireEvent.click(editSpareButton);
    const cancelSpareDialog = screen.getByRole("dialog", {
      name: "Spare Cash",
    });
    fireEvent.click(
      within(cancelSpareDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(cancelSpareDialog).not.toBeInTheDocument();

    fireEvent.click(editSpareButton);
    const saveSpareDialog = screen.getByRole("dialog", { name: "Spare Cash" });
    fireEvent.click(
      within(saveSpareDialog).getByRole("button", { name: "Save" }),
    );
    await flush();
    expect(saveSpareDialog).not.toBeInTheDocument();
    expect(editPortfolioAccount).toHaveBeenCalledTimes(2);

    fireEvent.click(editSpareButton);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Spare Cash" })).getByRole(
        "button",
        { name: "Delete" },
      ),
    );
    const confirmAcc = screen.getByRole("alertdialog", {
      name: "Delete Spare Cash?",
    });
    expect(confirmAcc).toHaveTextContent("It cannot be brought back.");
    fireEvent.click(within(confirmAcc).getByRole("button", { name: "Cancel" }));
    await flush();
    expect(
      within(accountsPanel).getByRole("button", { name: "Spare Cash" }),
    ).toHaveFocus();

    fireEvent.click(editSpareButton);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Spare Cash" })).getByRole(
        "button",
        { name: "Delete" },
      ),
    );
    const confirmAccDelete = screen.getByRole("alertdialog", {
      name: "Delete Spare Cash?",
    });
    fireEvent.click(
      within(confirmAccDelete).getByRole("button", { name: "Delete" }),
    );
    await flush();
    expect(confirmAccDelete).not.toBeInTheDocument();
    expect(deletePortfolioAccount).toHaveBeenCalledWith(2, {
      id: "cash-spare",
      kind: "cash",
    });

    const afterDeleteAccount: OwnedPortfolio = {
      ...afterRetireAccount,
      snapshot: {
        ...afterRetireAccount.snapshot,
        cashAccounts: afterRetireAccount.snapshot.cashAccounts.filter(
          (a) => a.id !== "cash-spare",
        ),
      },
      version: 3,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={afterDeleteAccount}
        today="2026-09-25"
      />,
    );

    // 2. Switch to Holdings, filter to Northstar ISA, edit Alpha World Equity -> filter stays preserved!
    fireEvent.click(screen.getByRole("tab", { name: "Holdings" }));
    const holdingsPanel = screen.getByRole("tabpanel");
    const holdingsAccountFilter = within(holdingsPanel).getByRole("combobox", {
      name: "Account",
    });
    fireEvent.change(holdingsAccountFilter, { target: { value: "port-isa" } });
    const editAlphaButton = within(holdingsPanel).getByRole("button", {
      name: "Edit Alpha World Equity",
    });
    fireEvent.click(editAlphaButton);
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Alpha World Equity" }),
      ).getByRole("button", { name: "Cancel" }),
    );
    fireEvent.click(editAlphaButton);
    const alphaDialog = screen.getByRole("dialog", {
      name: "Alpha World Equity",
    });
    fireEvent.click(within(alphaDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(alphaDialog).not.toBeInTheDocument();
    expect(editPortfolioSecurity).toHaveBeenCalledWith(3, {
      id: "sec-alpha",
      isRetired: false,
      name: "Alpha World Equity",
    });
    expect(holdingsAccountFilter).toHaveValue("port-isa");

    // Retire Beta Core Equity to cover security retire focus restoration.
    const afterAlphaEdit: OwnedPortfolio = {
      ...afterDeleteAccount,
      version: 4,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={afterAlphaEdit}
        today="2026-09-25"
      />,
    );
    fireEvent.click(
      within(holdingsPanel).getByRole("button", {
        name: "Edit Beta Core Equity",
      }),
    );
    const betaDialog = screen.getByRole("dialog", { name: "Beta Core Equity" });
    fireEvent.click(
      within(betaDialog).getByRole("switch", { name: "Retired" }),
    );
    fireEvent.click(within(betaDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(betaDialog).not.toBeInTheDocument();
    expect(editPortfolioSecurity).toHaveBeenLastCalledWith(4, {
      id: "sec-beta",
      isRetired: true,
      name: "Beta Core Equity",
    });
    const afterBetaRetire: OwnedPortfolio = {
      ...afterAlphaEdit,
      snapshot: {
        ...afterAlphaEdit.snapshot,
        holdings: afterAlphaEdit.snapshot.holdings.map((holding) =>
          holding.id === "sec-beta"
            ? { ...holding, isRetired: true, shares: 0, sharesByAccount: [] }
            : holding,
        ),
      },
      version: 5,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={afterBetaRetire}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(
      within(holdingsPanel).getByRole("button", { name: "Alpha World Equity" }),
    ).toHaveFocus();

    // 3. Show zero-share securities, cancel table-bin ConfirmDialog (no edit-origin focus override),
    // delete Gamma from table bin (skipping display:none, visibility:hidden, and inert buttons),
    // then delete Delta from inside PortfolioSecurityDialog, falling back to h1 when no target survives.
    fireEvent.change(holdingsAccountFilter, { target: { value: "" } });
    fireEvent.click(
      within(holdingsPanel).getByRole("switch", {
        name: "Show zero-share securities",
      }),
    );

    // Hide every button inside Retired Index Fund via display:none, visibility:hidden, and inert,
    // and hide Delta's folded opener so focus picks Delta's visible Edit button instead.
    within(holdingsPanel).getByRole("button", {
      name: "Retired Index Fund",
    }).style.display = "none";
    within(holdingsPanel).getByRole("button", {
      name: "Edit Retired Index Fund",
    }).style.visibility = "hidden";
    within(holdingsPanel)
      .getByRole("button", { name: "Delete Retired Index Fund" })
      .setAttribute("inert", "");
    within(holdingsPanel).getByRole("button", {
      name: "Delta Reserve Equity",
    }).style.display = "none";

    const deleteGammaButton = within(holdingsPanel).getByRole("button", {
      name: "Delete Gamma Unheld Equity",
    });
    fireEvent.click(deleteGammaButton);
    fireEvent.click(
      within(
        screen.getByRole("alertdialog", {
          name: "Delete Gamma Unheld Equity?",
        }),
      ).getByRole("button", { name: "Cancel" }),
    );

    fireEvent.click(deleteGammaButton);
    const confirmSec = screen.getByRole("alertdialog", {
      name: "Delete Gamma Unheld Equity?",
    });
    expect(confirmSec).toHaveTextContent("It cannot be brought back.");
    fireEvent.click(within(confirmSec).getByRole("button", { name: "Delete" }));
    await flush();
    expect(confirmSec).not.toBeInTheDocument();
    expect(deletePortfolioSecurity).toHaveBeenCalledWith(5, {
      id: "sec-gamma",
    });

    const afterDeleteGamma: OwnedPortfolio = {
      ...afterBetaRetire,
      snapshot: {
        ...afterBetaRetire.snapshot,
        holdings: afterBetaRetire.snapshot.holdings.filter(
          (h) => h.id !== "sec-gamma",
        ),
      },
      version: 6,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={afterDeleteGamma}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(
      within(holdingsPanel).getByRole("button", {
        name: "Edit Delta Reserve Equity",
      }),
    ).toHaveFocus();

    // Delete Delta from inside Edit dialog when it is the ONLY remaining holding -> focus falls back to h1.
    const onlyDelta: OwnedPortfolio = {
      ...afterDeleteGamma,
      snapshot: {
        ...afterDeleteGamma.snapshot,
        holdings: afterDeleteGamma.snapshot.holdings.filter(
          (h) => h.id === "sec-delta",
        ),
      },
      version: 6,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={onlyDelta}
        today="2026-09-25"
      />,
    );
    fireEvent.click(
      within(holdingsPanel).getByRole("button", {
        name: "Edit Delta Reserve Equity",
      }),
    );
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Delta Reserve Equity" }),
      ).getByRole("button", { name: "Delete" }),
    );
    const confirmDelta = screen.getByRole("alertdialog", {
      name: "Delete Delta Reserve Equity?",
    });
    fireEvent.click(
      within(confirmDelta).getByRole("button", { name: "Delete" }),
    );
    await flush();
    expect(confirmDelta).not.toBeInTheDocument();
    expect(deletePortfolioSecurity).toHaveBeenCalledWith(6, {
      id: "sec-delta",
    });

    const emptyHoldings: OwnedPortfolio = {
      ...onlyDelta,
      snapshot: { ...onlyDelta.snapshot, holdings: [] },
      version: 7,
    };
    rerender(
      <PortfolioScreen
        initialTab="accounts"
        isInScenario={false}
        owned={emptyHoldings}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("drops pending focus on tab switch or scenario entry and cancels queued microtask on unmount", async () => {
    vi.mocked(deletePortfolioSecurity).mockResolvedValue(
      saved({ id: "sec-gamma", savedOn: "2026-09-25", version: 2 }),
    );
    const smallOwned: OwnedPortfolio = {
      ...ownedMulti,
      snapshot: {
        ...multiAccountSnapshot,
        categories: [],
        holdings: multiAccountSnapshot.holdings.filter(
          (h) => h.id === "sec-alpha" || h.id === "sec-gamma",
        ),
        securitiesAccounts: multiAccountSnapshot.securitiesAccounts.slice(0, 1),
      },
    };
    const { rerender, unmount } = render(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={smallOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const holdingsPanel = screen.getByRole("tabpanel");
    fireEvent.click(
      within(holdingsPanel).getByRole("switch", {
        name: "Show zero-share securities",
      }),
    );
    const deleteGammaButton = within(holdingsPanel).getByRole("button", {
      name: "Delete Gamma Unheld Equity",
    });
    fireEvent.click(deleteGammaButton);
    const confirmGamma1 = screen.getByRole("alertdialog", {
      name: "Delete Gamma Unheld Equity?",
    });
    fireEvent.click(
      within(confirmGamma1).getByRole("button", { name: "Delete" }),
    );
    await flush();
    expect(confirmGamma1).not.toBeInTheDocument();

    // Switch tabs before version 2 arrives -> pending focus is discarded and does not steal focus back to Holdings.
    const accountsTab = screen.getByRole("tab", { name: "Accounts" });
    accountsTab.focus();
    fireEvent.click(accountsTab);
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={{ ...smallOwned, version: 2 }}
        today="2026-09-25"
      />,
    );
    await Promise.resolve();
    expect(accountsTab).toHaveFocus();

    // Unmounting immediately after scheduling a queued focus microtask cancels the restore cleanly.
    fireEvent.click(screen.getByRole("tab", { name: "Holdings" }));
    fireEvent.click(deleteGammaButton);
    const confirmGamma2 = screen.getByRole("alertdialog", {
      name: "Delete Gamma Unheld Equity?",
    });
    fireEvent.click(
      within(confirmGamma2).getByRole("button", { name: "Delete" }),
    );
    await flush();
    expect(confirmGamma2).not.toBeInTheDocument();
    rerender(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={{ ...smallOwned, version: 3 }}
        today="2026-09-25"
      />,
    );
    unmount();
    await Promise.resolve();
  });

  it("edits and deletes transactions, restores focus to surviving rows, and closes edit dialog when a scenario opens", async () => {
    vi.mocked(editPortfolioTransaction).mockResolvedValue(
      saved({ id: "tx-1", savedOn: "2026-09-25", version: 2 }),
    );
    vi.mocked(deletePortfolioTransaction)
      .mockResolvedValueOnce(
        saved({ id: "tx-1", savedOn: "2026-09-25", version: 3 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "tx-2", savedOn: "2026-09-25", version: 4 }),
      );

    const txOwned: OwnedPortfolio = {
      irr: ownedMulti.irr,
      performance: emptyPerformance,
      savedOn: "2026-09-24",
      snapshot: {
        ...multiAccountSnapshot,
        cashAccounts: multiAccountSnapshot.cashAccounts.slice(0, 1),
        categories: [],
        holdings: multiAccountSnapshot.holdings.slice(0, 1),
        securitiesAccounts: multiAccountSnapshot.securitiesAccounts.slice(0, 1),
        transactions: [
          {
            accountId: "cash-isa",
            accountName: "ISA Cash",
            amount: 500,
            currency: "GBP",
            date: "2026-09-22",
            fees: 0,
            id: "tx-1",
            portfolioId: "port-isa",
            portfolioName: "Northstar ISA",
            securityId: "sec-alpha",
            securityName: "Alpha World Equity",
            shares: 5,
            taxes: 0,
            timestamp: 1_790_000_000,
            type: "purchase",
          },
          {
            amount: 100,
            currency: "GBP",
            date: "2026-09-20",
            fees: 0,
            id: "tx-2",
            shares: 0,
            taxes: 0,
            timestamp: 1_789_900_000,
            type: "deposit",
          },
        ],
      },
      version: 1,
    };

    const { rerender } = render(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario={false}
        owned={txOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const txPanel = screen.getByRole("tabpanel");
    const editTx1Button = within(txPanel).getByRole("button", {
      name: "Edit Purchase · Alpha World Equity · 22 Sep 2026",
    });

    // Open Edit transaction dialog, cancel, reopen, save.
    fireEvent.click(editTx1Button);
    const cancelTx1Dialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    fireEvent.click(
      within(cancelTx1Dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(cancelTx1Dialog).not.toBeInTheDocument();

    fireEvent.click(editTx1Button);
    const saveTx1Dialog = screen.getByRole("dialog", {
      name: "Purchase · Alpha World Equity",
    });
    fireEvent.click(
      within(saveTx1Dialog).getByRole("button", { name: "Save" }),
    );
    await flush();
    expect(saveTx1Dialog).not.toBeInTheDocument();
    expect(editPortfolioTransaction).toHaveBeenCalledWith(1, {
      accountId: "cash-isa",
      amount: 500,
      currency: "GBP",
      date: "2026-09-22",
      fees: 0,
      id: "tx-1",
      portfolioId: "port-isa",
      securityId: "sec-alpha",
      shares: 5,
      taxes: 0,
      type: "purchase",
    });

    const v2Owned: OwnedPortfolio = { ...txOwned, version: 2 };
    rerender(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario={false}
        owned={v2Owned}
        today="2026-09-25"
      />,
    );

    // Delete tx-1 from inside Edit dialog -> ConfirmDialog cancel restores focus to tx-1, then confirm -> focus restores to tx-2.
    fireEvent.click(editTx1Button);
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Purchase · Alpha World Equity" }),
      ).getByRole("button", { name: "Delete" }),
    );
    const cancelBuy = screen.getByRole("alertdialog", {
      name: "Delete purchase?",
    });
    fireEvent.click(within(cancelBuy).getByRole("button", { name: "Cancel" }));
    await flush();
    expect(
      within(txPanel).getByRole("button", {
        name: "Purchase · Alpha World Equity",
      }),
    ).toHaveFocus();

    fireEvent.click(editTx1Button);
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Purchase · Alpha World Equity" }),
      ).getByRole("button", { name: "Delete" }),
    );
    const confirmBuy = screen.getByRole("alertdialog", {
      name: "Delete purchase?",
    });
    expect(confirmBuy).toHaveTextContent(
      "Removes Purchase · Alpha World Equity · 22 Sep 2026 from the portfolio file. It cannot be brought back.",
    );
    fireEvent.click(within(confirmBuy).getByRole("button", { name: "Delete" }));
    await flush();
    expect(confirmBuy).not.toBeInTheDocument();
    expect(deletePortfolioTransaction).toHaveBeenCalledWith(2, { id: "tx-1" });

    const v3Owned: OwnedPortfolio = {
      ...v2Owned,
      snapshot: {
        ...v2Owned.snapshot,
        transactions: v2Owned.snapshot.transactions.filter(
          (tx) => tx.id !== "tx-1",
        ),
      },
      version: 3,
    };
    rerender(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario={false}
        owned={v3Owned}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(
      within(txPanel).getByRole("button", { name: "Deposit" }),
    ).toHaveFocus();

    // Scenario flip while Edit transaction dialog is open closes it cleanly.
    fireEvent.click(
      within(txPanel).getByRole("button", {
        name: "Edit Deposit · 20 Sep 2026",
      }),
    );
    const depositDialog = screen.getByRole("dialog", { name: "Deposit" });
    expect(depositDialog).toBeInTheDocument();
    rerender(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario
        owned={v3Owned}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(depositDialog).not.toBeInTheDocument();

    // Return to live household and delete the orphan tx-2 from the table bin -> focus falls back to h1.
    rerender(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario={false}
        owned={v3Owned}
        today="2026-09-25"
      />,
    );
    fireEvent.click(
      within(txPanel).getByRole("button", {
        name: "Delete Deposit · 20 Sep 2026",
      }),
    );
    const confirmOrphan = screen.getByRole("alertdialog", {
      name: "Delete deposit?",
    });
    expect(confirmOrphan).toHaveTextContent(
      "Removes Deposit · 20 Sep 2026 from the portfolio file. It cannot be brought back.",
    );
    fireEvent.click(
      within(confirmOrphan).getByRole("button", { name: "Delete" }),
    );
    await flush();
    expect(confirmOrphan).not.toBeInTheDocument();
    expect(deletePortfolioTransaction).toHaveBeenCalledWith(3, { id: "tx-2" });
    rerender(
      <PortfolioScreen
        initialTab="transactions"
        isInScenario={false}
        owned={{
          ...v3Owned,
          snapshot: { ...v3Owned.snapshot, transactions: [] },
          version: 4,
        }}
        today="2026-09-25"
      />,
    );
    await flush();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});
