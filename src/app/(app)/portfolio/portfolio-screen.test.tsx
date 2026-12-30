import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OwnedPortfolio } from "@/store/portfolio";

import { PerformanceChart } from "@/components/app/organisms/performance-chart";
import { Toaster } from "@/components/kit/toast";
import { readPortfolioView } from "@/lib/portfolio-file";
import {
  portfolioFile,
  samplePortfolioFile,
} from "@/lib/portfolio-file.fixture";
import { evaluatePortfolioPerformance } from "@/lib/portfolio-performance";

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
const usdFile = samplePortfolioFile("USD");
const routerReplace = vi.fn<ReturnType<typeof useRouter>["replace"]>();

function ownedOf(
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
  {
    asOf = "2026-09-25",
    savedOn = "2026-09-24",
    version = 1,
  }: {
    readonly asOf?: string;
    readonly savedOn?: string;
    readonly version?: number;
  } = {},
): OwnedPortfolio {
  const view = readPortfolioView(bytes, name, asOf);
  return {
    irr: view.irr,
    performance: evaluatePortfolioPerformance(view.basis, null),
    savedOn,
    snapshot: view.snapshot,
    version,
  };
}

const ownedGbp = ownedOf(gbpFile, "northstar.portfolio");
const ownedUsdV2 = ownedOf(usdFile, "dollar.portfolio", {
  savedOn: "2026-09-25",
  version: 2,
});

describe("PortfolioScreen", () => {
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

  it("opens on the empty state, moves focus to h1 when the first file lands, and renders owned header actions and summary readings without View only badge", () => {
    const { rerender } = render(
      <PortfolioScreen isInScenario={false} owned={null} today="2026-09-25" />,
      { wrapper: Toaster },
    );

    expect(screen.getByText("Sect. IX · Portfolio")).toHaveClass("label");
    expect(screen.getByText("No file uploaded")).toBeInTheDocument();
    expect(screen.getByText("No portfolio file uploaded")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upload .portfolio file" }),
    ).toBeEnabled();

    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    const meta = screen.getByText(
      "northstar.portfolio · GBP · Saved 24 Sep 2026",
    );
    expect(meta).toHaveClass("min-w-0", "wrap-anywhere");
    expect(screen.queryByText("View only")).not.toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download .portfolio" });
    expect(download).toHaveAttribute("href", "/portfolio/download");
    expect(download).not.toHaveAttribute("download");
    expect(screen.getByRole("button", { name: "Replace file…" })).toBeEnabled();
    expect(
      screen.getByRole("heading", { level: 2, name: /^The portfolio holds/ }),
    ).toHaveTextContent(
      "The portfolio holds £2,500 across 1 securities account and 2 cash accounts, with £1,250 uninvested.",
    );
    expect(
      screen
        .getAllByRole("definition")
        .map((definition) => definition.textContent),
    ).toStrictEqual([
      "£1,250.00",
      "£1,250.00",
      "1 security",
      "22 Sep 2026 · 3 days old",
    ]);
    expect(screen.getByRole("tab", { name: "Holdings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      within(screen.getByRole("tabpanel")).getAllByText("Global Equity Index"),
    ).toHaveLength(2);
    expect(
      screen.queryByText("Portfolio belongs to the household"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^Base currency is/)).not.toBeInTheDocument();
  });

  it("does not steal focus to h1 on initial owned mount or on version replacement", () => {
    const { rerender } = render(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).not.toHaveFocus();

    const replace = screen.getByRole("button", { name: "Replace file…" });
    replace.focus();
    expect(replace).toHaveFocus();

    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedUsdV2}
        today="2026-09-25"
      />,
    );

    expect(heading).not.toHaveFocus();
    expect(replace).toHaveFocus();
    expect(screen.getByText("Base currency is USD")).toBeInTheDocument();
  });

  it("cross-filters Holdings when clicking a securities account in Accounts and Transactions when clicking a cash account", () => {
    render(
      <PortfolioScreen
        initialTab="Accounts"
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const accountsPanel = screen.getByRole("tabpanel");
    const northstarButton = within(accountsPanel).getByRole("button", {
      name: "Northstar ISA",
    });
    northstarButton.focus();
    fireEvent.click(northstarButton);

    const holdingsPanel = screen.getByRole("tabpanel");
    expect(screen.getByRole("tab", { name: "Holdings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(holdingsPanel).toHaveFocus();
    expect(
      within(holdingsPanel).getByRole("combobox", { name: "Account" }),
    ).toHaveValue("port-isa");

    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    const cashButton = within(screen.getByRole("tabpanel")).getByRole(
      "button",
      { name: "Reserve Cash" },
    );
    cashButton.focus();
    fireEvent.click(cashButton);

    const transactionsPanel = screen.getByRole("tabpanel");
    expect(screen.getByRole("tab", { name: "Transactions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(transactionsPanel).toHaveFocus();
    expect(
      within(transactionsPanel).getByRole("combobox", { name: "Account" }),
    ).toHaveValue("cash-reserve");
  });

  it("shows distinct scenario cautions, locks controls, and auto-closes open dialogs if isInScenario turns true", async () => {
    const { rerender } = render(
      <PortfolioScreen isInScenario owned={null} today="2026-09-25" />,
      { wrapper: Toaster },
    );

    const upload = screen.getByRole("button", {
      name: "Upload .portfolio file",
    });
    expect(upload).toBeDisabled();
    expect(upload).toHaveAccessibleDescription(
      "Portfolio belongs to the household Leave the scenario to upload a portfolio file.",
    );

    // Open Add security while unlocked, then flip isInScenario to true -> dialog closes automatically.
    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
    );
    const holdingsPanel = screen.getByRole("tabpanel");
    fireEvent.click(
      within(holdingsPanel).getByRole("button", { name: "Add security" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Untitled security" }),
    ).toBeInTheDocument();

    rerender(
      <PortfolioScreen isInScenario owned={ownedGbp} today="2026-09-25" />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("dialog", { name: "Untitled security" }),
    ).not.toBeInTheDocument();

    // Leaving scenario mode does not ghost-reopen the closed dialog.
    rerender(
      <PortfolioScreen
        isInScenario={false}
        owned={ownedGbp}
        today="2026-09-25"
      />,
    );
    expect(
      screen.queryByRole("dialog", { name: "Untitled security" }),
    ).not.toBeInTheDocument();

    // Re-enter scenario mode to verify every locked action description.
    rerender(
      <PortfolioScreen isInScenario owned={ownedGbp} today="2026-09-25" />,
    );

    const expectedOwnedDescription =
      "Portfolio belongs to the household Leave the scenario to replace the file or update the portfolio.";
    const replace = screen.getByRole("button", { name: "Replace file…" });
    expect(replace).toBeDisabled();
    expect(replace).toHaveAccessibleDescription(expectedOwnedDescription);

    const lockedHoldings = screen.getByRole("tabpanel");
    const addSecurity = within(lockedHoldings).getByRole("button", {
      name: "Add security",
    });
    expect(addSecurity).toBeDisabled();
    expect(addSecurity).toHaveAccessibleDescription(expectedOwnedDescription);

    const updateQuotes = within(lockedHoldings).getByRole("button", {
      name: "Update quotes",
    });
    expect(updateQuotes).toBeDisabled();
    expect(updateQuotes).toHaveAccessibleDescription(expectedOwnedDescription);

    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    const lockedAccounts = screen.getByRole("tabpanel");
    expect(
      within(lockedAccounts).getByRole("button", {
        name: "Add securities account",
      }),
    ).toBeDisabled();
    expect(
      within(lockedAccounts).getByRole("button", { name: "Add cash account" }),
    ).toBeDisabled();

    fireEvent.click(screen.getByRole("tab", { name: "Transactions" }));
    const addTransaction = within(screen.getByRole("tabpanel")).getByRole(
      "button",
      { name: "Add transaction" },
    );
    expect(addTransaction).toBeDisabled();
    expect(addTransaction).toHaveAccessibleDescription(
      expectedOwnedDescription,
    );
  });

  it("resets Show retired accounts when a different filename lands and counts retired held securities in PortfolioSummary", () => {
    const fileWithRetired = portfolioFile([
      [
        2,
        [
          [1, "sec-retired"],
          [3, "Legacy Income Trust"],
          [4, "GBP"],
          [16, [[2, 5_000_000_000]]],
          [20, 1],
        ],
      ],
      [
        3,
        [
          [1, "cash-old"],
          [2, "Closed Cash"],
          [3, "GBP"],
          [5, 1],
        ],
      ],
      [
        4,
        [
          [1, "port-isa"],
          [2, "Northstar ISA"],
        ],
      ],
      [
        5,
        [
          [2, 2],
          [4, "port-isa"],
          [12, 100_000_000],
          [14, "sec-retired"],
        ],
      ],
      [12, "GBP"],
    ]);
    const firstOwned = ownedOf(fileWithRetired, "first.portfolio", {
      version: 1,
    });
    const secondOwned: OwnedPortfolio = {
      ...firstOwned,
      snapshot: { ...firstOwned.snapshot, fileName: "second.portfolio" },
      version: 2,
    };

    const { rerender } = render(
      <PortfolioScreen
        initialTab="Accounts"
        isInScenario={false}
        owned={firstOwned}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(
      screen
        .getAllByRole("definition")
        .map((definition) => definition.textContent),
    ).toStrictEqual(["£50.00", "£0.00", "1 security", "No quotes yet"]);

    const accountsPanel = screen.getByRole("tabpanel");
    const toggle = within(accountsPanel).getByRole("switch", {
      name: "Show retired accounts",
    });
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();

    rerender(
      <PortfolioScreen
        initialTab="Accounts"
        isInScenario={false}
        owned={secondOwned}
        today="2026-09-25"
      />,
    );

    expect(
      within(screen.getByRole("tabpanel")).getByRole("switch", {
        name: "Show retired accounts",
      }),
    ).not.toBeChecked();
  });

  it("enables the Transactions inactive toggle when opening a retired cash account and clears hidden filters when toggled off", () => {
    const fileWithInactive = portfolioFile([
      [1, 66],
      [
        2,
        [
          [1, "sec-world"],
          [3, "Global Equity Index"],
          [4, "GBP"],
          [16, [[2, 12_500_000_000]]],
        ],
      ],
      [
        2,
        [
          [1, "sec-sold"],
          [3, "Cleared Equity Fund"],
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
        3,
        [
          [1, "cash-old"],
          [2, "Closed Cash"],
          [3, "GBP"],
          [5, 1],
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
          [2, 6],
          [3, "cash-old"],
          [9, [[1, 1_789_200_000]]],
          [10, "GBP"],
          [11, 50_000],
        ],
      ],
      [12, "GBP"],
    ]);

    render(
      <PortfolioScreen
        initialTab="Accounts"
        isInScenario={false}
        owned={ownedOf(fileWithInactive, "first.portfolio", { version: 1 })}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    const accountsPanel = screen.getByRole("tabpanel");
    fireEvent.click(
      within(accountsPanel).getByRole("switch", {
        name: "Show retired accounts",
      }),
    );
    fireEvent.click(
      within(accountsPanel).getByRole("button", { name: "Closed Cash" }),
    );

    const txPanel = screen.getByRole("tabpanel");
    const inactiveSwitch = within(txPanel).getByRole("switch", {
      name: "Show retired & zero-share in filters",
    });
    const txAccount = within(txPanel).getByRole("combobox", {
      name: "Account",
    });
    expect(inactiveSwitch).toBeChecked();
    expect(txAccount).toHaveValue("cash-old");

    fireEvent.click(inactiveSwitch);
    expect(txAccount).toHaveValue("");
  });

  it("places Performance second with sequential section labels, switches to it, respects initialTab, and lets trade handoffs take precedence", () => {
    const ownedWithPerf: OwnedPortfolio = {
      ...ownedGbp,
      irr: {
        currency: "GBP",
        kind: "ready",
        rate: 0.0725,
        since: "2024-04-06",
      },
      performance: {
        fxStatus: { kind: "none" },
        isTruncatedHistory: false,
        points: [
          {
            date: "2026-08-31",
            gain: 500,
            invested: 2000,
            isPartialMonth: false,
            month: { month: 7, year: 2026 },
            value: 2500,
          },
          {
            date: "2026-09-25",
            gain: 1000,
            invested: 2500,
            isPartialMonth: true,
            month: { month: 8, year: 2026 },
            value: 3500,
          },
        ],
        summary: {
          asOf: "2026-09-25",
          currentValue: 3500,
          returnRate: 0.4,
          totalGrowth: 1000,
          totalInvested: 2500,
        },
        unpricedSecurities: [],
      },
    };

    const { unmount } = render(
      <PortfolioScreen
        initialTab="holdings"
        isInScenario={false}
        owned={ownedWithPerf}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );

    expect(
      screen.getAllByRole("tab").map(({ textContent }) => textContent),
    ).toStrictEqual(["Holdings", "Performance", "Accounts", "Transactions"]);

    const perfTab = screen.getByRole("tab", { name: "Performance" });
    fireEvent.click(perfTab);
    expect(perfTab).toHaveAttribute("aria-selected", "true");
    const perfPanel = screen.getByRole("tabpanel");
    expect(
      within(
        within(perfPanel).getByRole("region", { name: "Invested vs value" }),
      ).getByText("Sect. IX.ii"),
    ).toBeInTheDocument();
    expect(within(perfPanel).getByText("+£1,000")).toBeInTheDocument();
    expect(
      within(perfPanel).getByText("+40.00% on net invested"),
    ).toBeInTheDocument();
    expect(within(perfPanel).getByText("Return (IRR)")).toBeInTheDocument();
    expect(within(perfPanel).getByText("7.25%")).toBeInTheDocument();
    expect(
      within(perfPanel).getByText("Annualised since 6 Apr 2024"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    expect(
      within(screen.getByRole("tabpanel")).getByText("Sect. IX.iii"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Transactions" }));
    expect(
      within(screen.getByRole("tabpanel")).getByText("Sect. IX.iv"),
    ).toBeInTheDocument();

    unmount();

    const { unmount: unmountInitial } = render(
      <PortfolioScreen
        initialTab="performance"
        isInScenario={false}
        owned={ownedWithPerf}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );
    expect(screen.getByRole("tab", { name: "Performance" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    unmountInitial();

    render(
      <PortfolioScreen
        initialTab="performance"
        initialTrade={{ amount: 500, type: "purchase" }}
        isInScenario={false}
        owned={ownedWithPerf}
        today="2026-09-25"
      />,
      { wrapper: Toaster },
    );
    expect(
      screen.getByRole("tab", { hidden: true, name: "Transactions" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("dialog", { name: "Purchase · Global Equity Index" }),
    ).toBeInTheDocument();
  });
});
