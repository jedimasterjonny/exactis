import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Holding } from "@/data/portfolio";

import {
  addPortfolioSecurity,
  editPortfolioSecurity,
} from "@/actions/portfolio";
import { Toaster } from "@/components/kit/toast";
import { refused, saved } from "@/lib/answer";
import { commit, field, openDialog } from "@/test/dom";

import { PortfolioSecurityDialog } from "./portfolio-security-dialog";

vi.mock("@/actions/portfolio", () => ({
  addPortfolioSecurity: vi.fn(),
  editPortfolioSecurity: vi.fn(),
}));

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("PortfolioSecurityDialog", () => {
  it("saves trimmed security metadata and GBX pence quote dated to today", async () => {
    vi.mocked(addPortfolioSecurity).mockResolvedValue(
      saved({ id: "sec-new", savedOn: "2026-09-25", version: 2 }),
    );
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();
    render(
      <PortfolioSecurityDialog
        categories={[
          { id: "aa-equity", name: "Global equity", securityIds: [] },
          { id: "aa-bonds", name: "UK gilts", securityIds: [] },
        ]}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const dialog = openDialog();
    const save = within(dialog).getByRole("button", { name: "Save" });

    expect(
      within(dialog).getByRole("heading", { name: "Untitled security" }),
    ).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(
      within(dialog)
        .getAllByRole("paragraph")
        .map((paragraph) => paragraph.textContent),
    ).toContain(
      "Creates the security in the catalogue. Record a purchase or inbound delivery to add shares.",
    );

    fireEvent.change(field("Security name", dialog), {
      target: { value: "  UK Gilts Fund  " },
    });
    expect(
      within(dialog).getByRole("heading", { name: "UK Gilts Fund" }),
    ).toBeInTheDocument();

    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Currency" }),
      { target: { value: "GBX" } },
    );

    const priceInput = field("Latest price (pence)", dialog);
    expect(priceInput).toHaveAccessibleDescription(
      "Optional quote in pence, dated 25 Sep 2026",
    );
    // Live typing updates state without requiring a separate blur before Save.
    fireEvent.change(priceInput, { target: { value: "214.015" } });

    fireEvent.change(field("ISIN", dialog), {
      target: { value: "  GB00TEST0002  " },
    });
    fireEvent.change(field("Ticker", dialog), {
      target: { value: "  UKGF  " },
    });
    fireEvent.change(
      within(dialog).getByRole("combobox", { name: "Asset class" }),
      { target: { value: "aa-bonds" } },
    );
    fireEvent.change(field("Note", dialog), {
      target: { value: "  Short duration  " },
    });
    fireEvent.click(save);

    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security saved" }),
    ).toHaveAccessibleDescription("UK Gilts Fund (GBX) added to the catalogue");
    expect(addPortfolioSecurity).toHaveBeenCalledExactlyOnceWith(1, {
      categoryId: "aa-bonds",
      currency: "GBX",
      isin: "GB00TEST0002",
      latestPrice: 214.015,
      name: "UK Gilts Fund",
      note: "Short duration",
      ticker: "UKGF",
    });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("allows clearing the optional price, handles stale category removal, and cancels cleanly", async () => {
    vi.mocked(addPortfolioSecurity)
      .mockResolvedValueOnce(
        refused("The portfolio file changed while this was being saved"),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-new", savedOn: "2026-09-25", version: 3 }),
      );
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();
    const onDismiss = vi.fn<() => void>();
    const { rerender } = render(
      <PortfolioSecurityDialog
        categories={[{ id: "aa-bonds", name: "UK gilts", securityIds: [] }]}
        onDismiss={onDismiss}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const dialog = openDialog();
    const save = within(dialog).getByRole("button", { name: "Save" });

    fireEvent.change(field("Security name", dialog), {
      target: { value: "Global Bond Index" },
    });
    const priceInput = field("Latest price", dialog);
    expect(priceInput).toHaveAccessibleDescription(
      "Optional quote dated 25 Sep 2026",
    );

    commit(priceInput, "98.5");
    commit(priceInput, "");
    const categorySelect = within(dialog).getByRole("combobox", {
      name: "Asset class",
    });
    fireEvent.change(categorySelect, { target: { value: "aa-bonds" } });
    fireEvent.click(save);

    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security not saved" }),
    ).toHaveAccessibleDescription(
      "The portfolio file changed while this was being saved",
    );
    expect(onSaved).not.toHaveBeenCalled();

    // Refresh drops aa-bonds and advances version to 2; category clears to Unassigned ("").
    rerender(
      <PortfolioSecurityDialog
        categories={[]}
        onDismiss={onDismiss}
        onSaved={onSaved}
        today="2026-09-25"
        version={2}
      />,
    );
    expect(categorySelect).toHaveValue("");
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await flush();
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({
      id: "sec-new",
      isRetired: false,
      shouldRecordOpening: false,
      version: 3,
    });
    expect(addPortfolioSecurity).toHaveBeenLastCalledWith(2, {
      currency: "GBP",
      latestPrice: null,
      name: "Global Bond Index",
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("normalizes a zero quote to null and defaults currency from defaultCurrency when supported", async () => {
    vi.mocked(addPortfolioSecurity).mockResolvedValue(
      saved({ id: "sec-zero", savedOn: "2026-09-25", version: 2 }),
    );
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();
    const { rerender } = render(
      <PortfolioSecurityDialog
        categories={[]}
        defaultCurrency="USD"
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const dialog = openDialog();

    expect(
      within(dialog).getByRole("combobox", { name: "Currency" }),
    ).toHaveValue("USD");
    fireEvent.change(field("Security name", dialog), {
      target: { value: "Zero Quote ETF" },
    });
    commit(field("Latest price", dialog), "0");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await flush();
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({
      id: "sec-zero",
      isRetired: false,
      shouldRecordOpening: false,
      version: 2,
    });

    rerender(
      <PortfolioSecurityDialog
        categories={[]}
        defaultCurrency="CHF"
        key="fallback"
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
    );
    expect(
      within(
        screen.getByRole("dialog", { name: "Untitled security" }),
      ).getByRole("combobox", { name: "Currency" }),
    ).toHaveValue("GBP");
  });

  it("appends syncWarning to the success toast and still completes onSaved", async () => {
    vi.mocked(addPortfolioSecurity).mockResolvedValue(
      saved({
        id: "sec-warn",
        savedOn: "2026-09-25",
        syncWarning: "The household target allocation could not be synced yet",
        version: 2,
      }),
    );
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();
    render(
      <PortfolioSecurityDialog
        categories={[]}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const dialog = openDialog();

    fireEvent.change(field("Security name", dialog), {
      target: { value: "Sterling Index" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security saved" }),
    ).toHaveAccessibleDescription(
      "Sterling Index (GBP) added to the catalogue. Targets not synced: The household target allocation could not be synced yet",
    );
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({
      id: "sec-warn",
      isRetired: false,
      shouldRecordOpening: false,
      version: 2,
    });
  });

  it("offers Record opening trade when canRecordOpening is true and clears it if the capability drops or in edit mode", async () => {
    vi.mocked(addPortfolioSecurity)
      .mockResolvedValueOnce(
        saved({ id: "sec-open-1", savedOn: "2026-09-25", version: 2 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-open-2", savedOn: "2026-09-25", version: 3 }),
      );
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();

    const { rerender } = render(
      <PortfolioSecurityDialog
        canRecordOpening
        categories={[]}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const dialog = openDialog();

    expect(
      within(dialog).queryByText(/Creates the security in the catalogue/u),
    ).not.toBeInTheDocument();
    const openingSwitch = within(dialog).getByRole("switch", {
      name: "Record opening trade",
    });
    expect(openingSwitch).not.toBeChecked();
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).toBeInTheDocument();

    fireEvent.change(field("Security name", dialog), {
      target: { value: "Opening Equity Index" },
    });
    fireEvent.click(openingSwitch);
    expect(openingSwitch).toBeChecked();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save & add trade" }),
    );

    await flush();
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({
      id: "sec-open-1",
      isRetired: false,
      shouldRecordOpening: true,
      version: 2,
    });

    // If canRecordOpening drops true -> false while the dialog stays open, revert label and suppress handoff.
    rerender(
      <PortfolioSecurityDialog
        canRecordOpening={false}
        categories={[]}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        today="2026-09-25"
        version={2}
      />,
    );
    expect(
      within(dialog).queryByRole("switch", { name: "Record opening trade" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole("paragraph")
        .map((paragraph) => paragraph.textContent),
    ).toContain(
      "Creates the security in the catalogue. Record a purchase or inbound delivery to add shares.",
    );
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await flush();
    expect(onSaved).toHaveBeenLastCalledWith({
      id: "sec-open-2",
      isRetired: false,
      shouldRecordOpening: false,
      version: 3,
    });

    // Edit mode never offers Record opening trade even when canRecordOpening is true.
    rerender(
      <PortfolioSecurityDialog
        canRecordOpening
        categories={[]}
        key="edit-mode"
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        security={{
          currency: "GBP",
          gbpRate: 1,
          id: "sec-existing",
          isRetired: false,
          isSplitCategory: false,
          latestPrice: 100,
          latestPriceDate: "2026-09-25",
          name: "Existing Fund",
          shares: 0,
          sharesByAccount: [],
          transactionCount: 0,
        }}
        today="2026-09-25"
        version={3}
      />,
    );
    expect(
      within(screen.getByRole("dialog", { name: "Existing Fund" })).queryByRole(
        "switch",
        { name: "Record opening trade" },
      ),
    ).not.toBeInTheDocument();
  });

  it("edits securities with locked currency and split category, offers Delete when unused, shows transaction lock note, and tailors retire/restore toasts", async () => {
    vi.mocked(editPortfolioSecurity)
      .mockResolvedValueOnce(
        saved({ id: "sec-1", savedOn: "2026-09-25", version: 2 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-1", savedOn: "2026-09-25", version: 3 }),
      )
      .mockResolvedValueOnce(
        saved({ id: "sec-split", savedOn: "2026-09-25", version: 4 }),
      );

    const editableSec: Holding = {
      category: "Global equity",
      categoryId: "aa-equity",
      currency: "JPY",
      gbpRate: null,
      id: "sec-1",
      isin: "JP00TEST0001",
      isRetired: false,
      isSplitCategory: false,
      latestPrice: 1000,
      latestPriceDate: "2026-09-25",
      name: "Tokyo Tracker",
      note: "Core Asia",
      shares: 0,
      sharesByAccount: [],
      ticker: "TOKY",
      transactionCount: 0,
    };
    const splitSec: Holding = {
      currency: "",
      gbpRate: null,
      id: "sec-split",
      isRetired: false,
      isSplitCategory: true,
      latestPrice: null,
      latestPriceDate: null,
      name: "Multi Asset Trust",
      shares: 2,
      sharesByAccount: [{ portfolioId: "port-isa", shares: 2 }],
      transactionCount: 2,
    };

    const onDelete = vi.fn<() => void>();
    const onSaved =
      vi.fn<
        (outcome: {
          readonly id: string;
          readonly isRetired: boolean;
          readonly shouldRecordOpening: boolean;
          readonly version: number;
        }) => void
      >();

    const { rerender } = render(
      <PortfolioSecurityDialog
        categories={[
          { id: "aa-equity", name: "Global equity", securityIds: [] },
          { id: "aa-bonds", name: "UK gilts", securityIds: [] },
        ]}
        onDelete={onDelete}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        security={editableSec}
        today="2026-09-25"
        version={1}
      />,
      { wrapper: Toaster },
    );
    const editDialog = openDialog();
    const currency = within(editDialog).getByRole("combobox", {
      name: "Currency",
    });

    expect(currency).toBeDisabled();
    expect(currency).toHaveValue("JPY");
    expect(
      within(editDialog).queryByRole("textbox", { name: /Latest price/u }),
    ).not.toBeInTheDocument();

    fireEvent.click(within(editDialog).getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledOnce();

    fireEvent.change(
      within(editDialog).getByRole("combobox", { name: "Asset class" }),
      { target: { value: "aa-bonds" } },
    );
    fireEvent.click(
      within(editDialog).getByRole("switch", { name: "Retired" }),
    );
    fireEvent.click(within(editDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security retired" }),
    ).toHaveAccessibleDescription("Tokyo Tracker marked as retired");
    expect(editPortfolioSecurity).toHaveBeenCalledWith(1, {
      categoryId: "aa-bonds",
      id: "sec-1",
      isin: "JP00TEST0001",
      isRetired: true,
      name: "Tokyo Tracker",
      note: "Core Asia",
      ticker: "TOKY",
    });

    // Restoring retired security triggers "Security restored" toast.
    rerender(
      <PortfolioSecurityDialog
        categories={[{ id: "aa-bonds", name: "UK gilts", securityIds: [] }]}
        key="restore"
        onDelete={onDelete}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        security={{ ...editableSec, isRetired: true }}
        today="2026-09-25"
        version={2}
      />,
    );
    const restoreDialog = screen.getByRole("dialog", { name: "Tokyo Tracker" });
    fireEvent.click(
      within(restoreDialog).getByRole("switch", { name: "Retired" }),
    );
    fireEvent.click(
      within(restoreDialog).getByRole("button", { name: "Save" }),
    );
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security restored" }),
    ).toHaveAccessibleDescription(
      "Tokyo Tracker restored to active securities",
    );

    // Split security locks Asset class, omits categoryId, shows blank currency as None, and shows transaction lock note.
    rerender(
      <PortfolioSecurityDialog
        categories={[{ id: "aa-bonds", name: "UK gilts", securityIds: [] }]}
        key="split"
        onDelete={onDelete}
        onDismiss={vi.fn<() => void>()}
        onSaved={onSaved}
        security={splitSec}
        today="2026-09-25"
        version={3}
      />,
    );
    const splitDialog = screen.getByRole("dialog", {
      name: "Multi Asset Trust",
    });
    expect(
      within(splitDialog).getByRole("combobox", { name: "Asset class" }),
    ).toBeDisabled();
    expect(
      within(splitDialog).getByRole("option", { name: "Split allocation" }),
    ).toBeInTheDocument();
    expect(
      within(splitDialog).getByRole("option", { name: "None" }),
    ).toBeInTheDocument();
    expect(
      within(splitDialog).queryByRole("button", { name: "Delete" }),
    ).not.toBeInTheDocument();
    expect(
      within(splitDialog)
        .getAllByRole("paragraph")
        .map((paragraph) => paragraph.textContent),
    ).toContain("Used by 2 transactions — retire it instead");

    fireEvent.click(within(splitDialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Security saved" }),
    ).toHaveAccessibleDescription("Multi Asset Trust updated");
    expect(editPortfolioSecurity).toHaveBeenLastCalledWith(3, {
      id: "sec-split",
      isRetired: false,
      name: "Multi Asset Trust",
    });
  });
});
