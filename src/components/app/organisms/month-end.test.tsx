import type { RenderResult } from "@testing-library/react";
import type { ComponentProps } from "react";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonthEndPortfolio } from "@/lib/portfolio-balances";

import { closeBalances } from "@/actions/accounts";
import { Toaster } from "@/components/kit/toast";
import { accounts } from "@/data/accounts.fixture";
import { incomeLines, plan } from "@/data/income.fixture";
import { refused, saved } from "@/lib/answer";
import { commit, field, select } from "@/test/dom";

import { MonthEnd } from "./month-end";

const replace = vi.fn<ReturnType<typeof useRouter>["replace"]>();

const [pension, isa, , home] = accounts;
const [salary] = incomeLines;

// The steps of the balances the month leaves, and what they come to.
function ledger(sheet: HTMLElement): (null | string)[] {
  return within(sheet)
    .getAllByRole("listitem")
    .map((step) => step.textContent);
}

// The month end over the fixture's accounts, their plan running from
// September 2026 on balances as of the end of August, on the fourth of
// October, when September is the last month that has ended, the salary
// feeding the pension.
const opening = {
  accounts,
  isUpdating: false,
  month: { month: 8, year: 2026 },
  plan,
  schedule: { expenses: [], income: [salary] },
  today: "2026-10-04",
} satisfies ComponentProps<typeof MonthEnd>;

// The note over a draft this tab kept, and over one holding a note.
const restored =
  "The balances are as they were left in this tab, kept until saved or the tab is closed.";
const restoredNote =
  "The balances and the note are as they were left in this tab, kept until saved or the tab is closed.";

// An invented note on August's progress point, the latest, and the month
// end opened again on August while its balances are updated.
const boiler = "Boiler replaced from savings";
const august = { month: 7, year: 2026 };
const updating = {
  isUpdating: true,
  latest: { month: august, note: boiler },
  month: august,
} satisfies Partial<ComponentProps<typeof MonthEnd>>;

// The hints the note's field gives: for a month whose point keeps it,
// and for one before the latest point's.
const keptWith = (month: string): string =>
  `Optional, up to 200 characters. Kept with ${month}'s progress point, to read back on Progress.`;
const keptNone =
  "A month before August 2026 records no progress point, so it keeps no note.";

// The month end as above, with whatever a test gives in its place. Save
// reports through the toast manager, which needs its Toaster mounted.
function drawWorksheet(
  props: Partial<ComponentProps<typeof MonthEnd>> = {},
): RenderResult {
  return render(<MonthEnd {...opening} {...props} />, { wrapper: Toaster });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

// The sentences of the screen's paragraphs, its notes among them.
function notes(): (null | string)[] {
  return screen
    .queryAllByRole("paragraph")
    .map(({ textContent }) => textContent);
}

// The worksheet's card, drawn as drawWorksheet draws it.
function openWorksheet(
  props: Partial<ComponentProps<typeof MonthEnd>> = {},
): HTMLElement {
  drawWorksheet(props);
  return screen.getByRole("region", { name: /^Balances on/ });
}

// The month end taken down and drawn again from nothing, as a reload
// draws it, with whatever a test gives in place of the opening's.
function reload(
  { unmount }: RenderResult,
  props: Partial<ComponentProps<typeof MonthEnd>> = {},
): HTMLElement {
  unmount();
  return openWorksheet(props);
}

describe("MonthEnd", () => {
  // jsdom keeps one storage for the file's window, and the order is
  // shuffled, so a draft one test left would land in the next.
  beforeEach(() => {
    sessionStorage.clear();
    vi.mocked(useRouter).mockReturnValue({
      back: vi.fn<() => void>(),
      bfcacheId: "",
      forward: vi.fn<() => void>(),
      prefetch: vi.fn<() => void>(),
      push: vi.fn<() => void>(),
      refresh: vi.fn<() => void>(),
      replace,
    });
  });

  // September carried, the one month from the plan's first through the
  // month closed, the pension is expected at £397,603 with £4,350 paid
  // in, the salary's sacrifice with the NI saved, its own sum and the
  // relief on it; the ISA at £274,711; the current account where it
  // was; the home grown a month at 2.1%; and the mortgage £175,053 owed
  // once £2,180 is paid off it, which the number field writes with the
  // hyphen Intl gives it rather than the minus the ledger writes.
  it("opens on the last month that has ended, each balance at what the plan expected of it, in its group", () => {
    const sheet = openWorksheet();

    expect(within(sheet).getByText("Sect. VII.i")).toHaveClass("label");
    expect(
      within(sheet).getByRole("heading", { name: "Balances on 25 Sep 2026" }),
    ).toBeInTheDocument();
    expect(select("Month")).toHaveValue("8");
    expect(field("Year")).toHaveValue("2026");
    for (const name of ["Savings", "Property & vehicles", "Loans & debts"]) {
      expect(within(sheet).getByRole("group", { name })).toBeInTheDocument();
    }
    for (const [name, figure] of [
      ["Workplace pension", "£397,603"],
      ["Stocks & shares ISA", "£274,711"],
      ["Current account", "£16,900"],
      ["Home", "£398,201"],
      ["Mortgage", "-£175,053"],
    ] as const) {
      expect(field(name)).toHaveValue(figure);
    }
    expect(field("Workplace pension")).toHaveAccessibleDescription(
      "Was £391,640 · £4,350 paid in · not dated",
    );
    expect(field("Current account")).toHaveAccessibleDescription(
      "Was £16,900 · nothing paid in · not dated",
    );
    expect(field("Mortgage")).toHaveAccessibleDescription(
      "Was −£176,520 · £2,180 paid off · not dated",
    );
    expect(within(sheet).getByText("0 of 5 checked")).toBeInTheDocument();
    expect(ledger(sheet)).toStrictEqual([
      "As the balances stood25 Aug 2026£901,462",
      "Paid in£0",
      "MovedMarkets, interest and the unexpected£0",
    ]);
  });

  // The mortgage checked by its own press first, so the loans' group has
  // none left; the home is the rest of the property's, checked as it
  // reads; and the savings are offered no such press.
  it("checks the rest of the property or the loans as they read in one press, and never the savings", async () => {
    const sheet = openWorksheet();
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );
    const group = (name: string): HTMLElement =>
      within(sheet).getByRole("group", { name });

    expect(
      within(group("Savings")).queryByRole("button", {
        name: "Check the rest",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Mortgage" }),
    );

    expect(
      within(group("Loans & debts")).queryByRole("button", {
        name: "Check the rest",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(group("Property & vehicles")).getByRole("button", {
        name: "Check the rest",
      }),
    );

    expect(
      within(sheet).getByRole("button", { name: "Check Home" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(within(sheet).getByText("2 of 5 checked")).toBeInTheDocument();
    expect(
      within(group("Property & vehicles")).queryByRole("button", {
        name: "Check the rest",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await flush();

    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [
        { balance: 398201, id: home.id },
        { balance: -175053, id: 5 },
      ],
    });
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toBeInTheDocument();
    expect(sessionStorage).toHaveLength(0);
  });

  it("says the day a balance was last set until it is checked", () => {
    openWorksheet({ accounts: [{ ...home, setOn: "2026-03-14" }] });

    expect(field("Home")).toHaveAccessibleDescription(
      "Was £397,512 · nothing paid in · set 14 Mar 2026 · 204 days old",
    );
  });

  // Checking the pension and the mortgage as they read: the pension
  // moved £1,613 besides what was paid in, and the mortgage was charged
  // £713 of interest, so the month leaves £908,892.
  it("checks a balance as it reads, and says what moved it", async () => {
    const view = drawWorksheet();
    const sheet = screen.getByRole("region", { name: /^Balances on/ });
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );

    const box = within(sheet).getByRole("button", {
      name: "Check Workplace pension",
    });

    // Unchecked, the press is an empty box.
    // eslint-disable-next-line testing-library/no-node-access -- the box is an icon hidden from the tree, with no role or text of its own
    expect(box.querySelector("svg")).toHaveClass("lucide-square");

    fireEvent.click(box);
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Mortgage" }),
    );

    expect(
      within(sheet).getByRole("button", { name: "Check Workplace pension" }),
    ).toHaveAttribute("aria-pressed", "true");
    // Checked, it is ticked, so it reads without its colour.
    // eslint-disable-next-line testing-library/no-node-access -- the box is an icon hidden from the tree, with no role or text of its own
    expect(box.querySelector("svg")).toHaveClass("lucide-square-check");
    expect(field("Workplace pension")).toHaveAccessibleDescription(
      "Was £391,640 · £4,350 paid in · £1,613 moved",
    );
    expect(field("Mortgage")).toHaveAccessibleDescription(
      "Was −£176,520 · £2,180 paid off · −£713 moved",
    );
    expect(within(sheet).getByText("2 of 5 checked")).toBeInTheDocument();
    expect(ledger(sheet).slice(1)).toStrictEqual([
      "Paid in£6,530",
      "MovedMarkets, interest and the unexpected£900",
    ]);
    expect(
      within(sheet).getByText("As the balances stand on 25 Sep 2026"),
    ).toHaveClass("label");
    expect(within(sheet).getByText("£908,892")).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await flush();

    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [
        { balance: 397603, id: pension.id },
        { balance: -175053, id: 5 },
      ],
    });
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toHaveAccessibleDescription(
      "2 balances set as of 25 Sep 2026, its progress point recorded",
    );
    expect(within(sheet).getByText("0 of 5 checked")).toBeInTheDocument();
    expect(field("Workplace pension", sheet)).toHaveAccessibleDescription(
      "Was £391,640 · £4,350 paid in · not dated",
    );
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage).toHaveLength(0);

    reload(view);

    expect(screen.getByText("0 of 5 checked")).toBeInTheDocument();
    expect(notes()).not.toContain(restored);
  });

  // The ISA's statement says £275,000, which checks it; the mortgage's
  // says £175,000 owed, typed without its sign; and a press unchecks
  // the pension again, so it is not sent.
  it("checks a balance typed, takes a debt typed as what is owed, and sends only what is checked", () => {
    const sheet = openWorksheet();
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );

    commit(field("Stocks & shares ISA"), "275,000");
    commit(field("Mortgage"), "175,000");
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Workplace pension" }),
    );
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Workplace pension" }),
    );

    expect(field("Stocks & shares ISA")).toHaveAccessibleDescription(
      "Was £271,930 · £1,667 paid in · £1,403 moved",
    );
    expect(field("Mortgage")).toHaveValue("-£175,000");
    expect(within(sheet).getByText("2 of 5 checked")).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [
        { balance: 275000, id: isa.id },
        { balance: -175000, id: 5 },
      ],
    });
  });

  // Closing onto March, before the latest point kept, moves the balances
  // and records no point, so the toast says nothing of one.
  it("says nothing of a point where the month closed records none", async () => {
    const sheet = openWorksheet({ accounts: [isa] });
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 2, year: 2026 }, isRecorded: false }),
    );

    fireEvent.change(within(sheet).getByRole("combobox", { name: "Month" }), {
      target: { value: "2" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toHaveAccessibleDescription("0 balances set as of 25 Mar 2026");
  });

  // Closing onto August, the month the balances are already as of, runs
  // no months: each balance opens at what it holds, nothing paid.
  it("runs no months onto the month the balances are as of, or one before it", () => {
    const sheet = openWorksheet({ accounts: [pension] });

    fireEvent.change(within(sheet).getByRole("combobox", { name: "Month" }), {
      target: { value: "7" },
    });

    const pensionField = field("Workplace pension", sheet);
    expect(
      within(sheet).getByRole("heading", { name: "Balances on 25 Aug 2026" }),
    ).toBeInTheDocument();
    expect(pensionField).toHaveValue("£391,640");
    expect(pensionField).toHaveAccessibleDescription(
      "Was £391,640 · nothing paid in · not dated",
    );

    commit(field("Year", sheet), "2025");

    expect(pensionField).toHaveValue("£391,640");
  });

  // A year typed past the one it is is held at it, so the worksheet runs
  // the plan no further than the month the store would take; and a
  // loan typed as owing nothing reads as nothing, not as minus nothing.
  it("holds the year to the months the store takes, and a debt cleared at nothing", () => {
    const sheet = openWorksheet({ accounts: [accounts[4]] });
    const yearField = field("Year", sheet);
    const mortgageField = field("Mortgage", sheet);

    commit(yearField, "20266");

    expect(yearField).toHaveValue("2026");

    commit(yearField, "1850");

    expect(yearField).toHaveValue("1992");

    commit(mortgageField, "0");

    expect(mortgageField).toHaveValue("£0");
  });

  it("keeps the worksheet as it was and says why when the store refuses", async () => {
    const view = drawWorksheet();
    const sheet = screen.getByRole("region", { name: /^Balances on/ });
    const { promise, resolve: answer } =
      Promise.withResolvers<Awaited<ReturnType<typeof closeBalances>>>();
    vi.mocked(closeBalances).mockReturnValue(promise);

    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Mortgage" }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(within(sheet).getByRole("button", { name: "Save" })).toHaveAttribute(
      "aria-busy",
      "true",
    );

    answer(refused("The balances are as of a month that has ended"));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Balances not saved" }),
    ).toHaveAccessibleDescription(
      "The balances are as of a month that has ended",
    );
    expect(within(sheet).getByText("1 of 5 checked")).toBeInTheDocument();

    reload(view);

    expect(screen.getByText("1 of 5 checked")).toBeInTheDocument();
    expect(notes()).toContain(restored);
  });

  // The ISA typed from its statement, the mortgage checked as it reads
  // and August picked, then the page reloaded: all three come back,
  // under the note and the press that starts again, which stay through
  // the next press.
  it("keeps the figures typed, the presses and the month picked through a reload, under a note that stays", () => {
    const view = drawWorksheet();

    commit(field("Stocks & shares ISA"), "275,000");
    fireEvent.click(screen.getByRole("button", { name: "Check Mortgage" }));
    fireEvent.change(select("Month"), { target: { value: "7" } });

    expect(notes()).not.toContain(restored);

    const sheet = reload(view);

    expect(
      within(sheet).getByRole("heading", { name: "Balances on 25 Aug 2026" }),
    ).toBeInTheDocument();
    expect(select("Month")).toHaveValue("7");
    expect(field("Stocks & shares ISA")).toHaveValue("£275,000");
    expect(
      within(sheet).getByRole("button", { name: "Check Mortgage" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(within(sheet).getByText("2 of 5 checked")).toBeInTheDocument();
    expect(notes()).toContain(restored);
    expect(
      within(sheet).getByRole("button", { name: "Start again" }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(sheet).getByRole("button", { name: "Check Current account" }),
    );

    expect(within(sheet).getByText("3 of 5 checked")).toBeInTheDocument();
    expect(notes()).toContain(restored);
  });

  // The server cannot read the tab, so it draws the ISA at the £274,711
  // the plan expected, and hydrating that draws the same; the £275,000
  // kept lands in the render after, with no mismatch for React to log.
  it("draws the worksheet as it opens on the server and through hydration, then the draft kept", () => {
    const isaOnly = { ...opening, accounts: [isa] };
    const { unmount } = drawWorksheet({ accounts: [isa] });
    commit(field("Stocks & shares ISA"), "275,000");
    unmount();

    // eslint-disable-next-line testing-library/render-result-naming-convention -- renderToString returns a string, not a Testing Library render result
    const markup = renderToString(<MonthEnd {...isaOnly} />);

    expect(markup).toContain("£274,711");
    expect(markup).not.toContain("£275,000");
    expect(markup).not.toContain(restored);

    const container = document.createElement("div");
    container.innerHTML = markup;
    document.body.append(container);
    render(<MonthEnd {...isaOnly} />, { container, hydrate: true });

    expect(field("Stocks & shares ISA")).toHaveValue("£275,000");
    expect(notes()).toContain(restored);
  });

  // A press and its undoing leave nothing a fresh worksheet does not
  // have, so nothing is kept to come back as restored.
  it("keeps nothing where nothing is checked or typed", () => {
    const view = drawWorksheet({ accounts: [accounts[4]] });

    const checkMortgage = screen.getByRole("button", {
      name: "Check Mortgage",
    });
    fireEvent.click(checkMortgage);
    fireEvent.click(checkMortgage);

    expect(sessionStorage).toHaveLength(0);

    reload(view, { accounts: [accounts[4]] });

    expect(notes()).not.toContain(restored);
  });

  // The mortgage's press restored, then undone: nothing is kept, so the
  // note no longer says it is, and a reload opens afresh.
  it("drops the note once a restored draft is edited down to nothing", () => {
    const { unmount } = drawWorksheet();
    fireEvent.click(screen.getByRole("button", { name: "Check Mortgage" }));
    unmount();
    const view = drawWorksheet();

    expect(notes()).toContain(restored);

    fireEvent.click(screen.getByRole("button", { name: "Check Mortgage" }));

    expect(notes()).not.toContain(restored);
    expect(
      screen.queryByRole("button", { name: "Start again" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("0 of 5 checked")).toBeInTheDocument();

    reload(view);

    expect(notes()).not.toContain(restored);
    expect(screen.getByText("0 of 5 checked")).toBeInTheDocument();
  });

  // October is cut while September's close is open: the worksheet on
  // the screen keeps September and its figures, and a reload after the
  // cut opens October afresh.
  it("keeps the draft while the month cut last moves on, and opens the next afresh on a reload", () => {
    const view = drawWorksheet();
    commit(field("Stocks & shares ISA"), "275,000");

    view.rerender(<MonthEnd {...opening} month={{ month: 9, year: 2026 }} />);

    expect(
      screen.getByRole("heading", { name: "Balances on 25 Sep 2026" }),
    ).toBeInTheDocument();
    expect(field("Stocks & shares ISA")).toHaveValue("£275,000");

    reload(view, { month: { month: 9, year: 2026 } });

    expect(
      screen.getByRole("heading", { name: "Balances on 23 Oct 2026" }),
    ).toBeInTheDocument();
    expect(screen.getByText("0 of 5 checked")).toBeInTheDocument();
    expect(notes()).not.toContain(restored);
  });

  // As an import from the sidebar, or an edit on Accounts, would leave
  // them: the current account renamed, deleted, or its id now a GIA's.
  it.each([
    [
      "renamed",
      accounts.map((account) =>
        account.id === 3 ? { ...account, name: "Joint account" } : account,
      ),
    ],
    ["deleted", accounts.filter(({ id }) => id !== 3)],
    [
      "of another kind",
      accounts.map((account) =>
        account.id === 3 ? { ...account, kind: "taxable" as const } : account,
      ),
    ],
  ])(
    "opens afresh where an account the draft touched is %s",
    (_how, changed) => {
      const view = drawWorksheet();
      commit(field("Current account"), "17,250");

      view.rerender(<MonthEnd {...opening} accounts={changed} />);

      expect(
        screen.getByText(`0 of ${String(changed.length)} checked`),
      ).toBeInTheDocument();
      expect(screen.queryByDisplayValue("£17,250")).not.toBeInTheDocument();

      reload(view, { accounts: changed });

      expect(screen.queryByDisplayValue("£17,250")).not.toBeInTheDocument();
      expect(notes()).not.toContain(restored);
    },
  );

  // A saver added mid-close, then the ISA's balance moved and dated, as
  // a pull leaves the house's: the £275,000 typed stands, and what it
  // was follows the balance.
  it("keeps the draft where an account is added, or a balance it touched moves", () => {
    const added = [
      ...accounts,
      { ...accounts[2], balance: 5000, id: 21, name: "Easy saver" },
    ];
    const { rerender } = drawWorksheet();
    commit(field("Stocks & shares ISA"), "275,000");

    rerender(<MonthEnd {...opening} accounts={added} />);

    expect(field("Stocks & shares ISA")).toHaveValue("£275,000");
    expect(screen.getByText("1 of 6 checked")).toBeInTheDocument();

    rerender(
      <MonthEnd
        {...opening}
        accounts={added.map((account) =>
          account.id === isa.id
            ? { ...account, balance: 272_500, setOn: "2026-10-03" }
            : account,
        )}
      />,
    );

    expect(field("Stocks & shares ISA")).toHaveValue("£275,000");
    expect(field("Stocks & shares ISA")).toHaveAccessibleDescription(
      "Was £272,500 · £1,667 paid in · £833 moved",
    );
  });

  // Started again, the worksheet opens as it does fresh and hands the
  // focus to the screen's title, so it reads from the top.
  it("starts again from what the plan expected, and erases the draft kept", () => {
    const { unmount } = drawWorksheet();
    commit(field("Stocks & shares ISA"), "275,000");
    unmount();
    render(<h1 tabIndex={-1}>September isn&apos;t closed yet</h1>);
    const view = drawWorksheet();

    fireEvent.click(screen.getByRole("button", { name: "Start again" }));

    expect(field("Stocks & shares ISA")).toHaveValue("£274,711");
    expect(screen.getByText("0 of 5 checked")).toBeInTheDocument();
    expect(notes()).not.toContain(restored);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(sessionStorage).toHaveLength(0);

    reload(view);

    expect(notes()).not.toContain(restored);
  });

  // The storage refuses the second figure: the worksheet keeps it, and
  // the first, kept before, is erased rather than left for a reload.
  it("keeps working where the storage refuses a draft, leaving nothing older to restore", async () => {
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );
    const view = drawWorksheet({ accounts: [isa] });
    const isaField = field("Stocks & shares ISA");
    commit(isaField, "275,000");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException(
        "The quota has been exceeded.",
        "QuotaExceededError",
      );
    });

    commit(isaField, "276,000");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(isaField).toHaveValue("£276,000");
    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [{ balance: 276_000, id: isa.id }],
    });
    expect(sessionStorage).toHaveLength(0);
    await flush();
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toBeInTheDocument();

    const reloaded = reload(view, { accounts: [isa] });

    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£274,711");
    expect(notes()).not.toContain(restored);
  });

  // Started again where the storage will not erase: the draft is held
  // empty, so the copy left is not read back in its place.
  it("starts again where the storage refuses to erase the draft", () => {
    const view = drawWorksheet({ accounts: [isa] });
    commit(field("Stocks & shares ISA"), "275,000");
    const reloaded = reload(view, { accounts: [isa] });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("The storage is turned off.", "SecurityError");
    });

    fireEvent.click(
      within(reloaded).getByRole("button", { name: "Start again" }),
    );

    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£274,711");
    expect(notes()).not.toContain(restored);
    expect(document.body).toHaveFocus();
  });

  it("opens afresh where the storage refuses to be read", () => {
    const view = drawWorksheet({ accounts: [isa] });
    commit(field("Stocks & shares ISA"), "275,000");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("The storage is turned off.", "SecurityError");
    });

    const reloaded = reload(view, { accounts: [isa] });

    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£274,711");
    expect(notes()).not.toContain(restored);
  });

  it("opens and types where the tab has no storage at all", () => {
    vi.stubGlobal("sessionStorage", undefined);
    const sheet = openWorksheet({ accounts: [isa] });
    const isaField = field("Stocks & shares ISA", sheet);

    commit(isaField, "275,000");

    expect(isaField).toHaveValue("£275,000");
  });

  it.each([
    ["not JSON", "{"],
    ["not a draft", JSON.stringify({ draft: { checked: [2] } })],
  ])("opens afresh where what the tab kept is %s", (_what, text) => {
    sessionStorage.setItem("month-end-draft", text);

    const sheet = openWorksheet({ accounts: [isa] });

    expect(field("Stocks & shares ISA", sheet)).toHaveValue("£274,711");
    expect(notes()).not.toContain(restored);
  });

  it("prefills linked savings from Portfolio without auto-checking, manages focus and announcements, preserves typed/checked rows, and respects warnings and historical months", async () => {
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );
    const portfolio: MonthEndPortfolio = {
      byAccountId: {
        // Current account (id 3): expected £16,900 -> matches Portfolio coincidentally (£16,900) with neutral cash info.
        3: {
          balance: 16_900,
          hasHoldings: false,
          kind: "ready",
          lastTransactionDate: "2026-08-15",
          oldestQuoteDate: null,
          portfolioName: "Current Cash",
          warnings: [],
        },
        // Stocks & shares ISA (id 2): expected £274,711 -> stale quote warning (£276,541).
        [isa.id]: {
          balance: 276_541,
          breakdown: "£274,711 + £1,830 cash",
          hasHoldings: true,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: "2026-09-23",
          portfolioName: "Northstar ISA",
          warnings: [],
        },
        // Workplace pension (id 6): expected £397,603 -> fresh warning-free £401,250 with breakdown + FX info.
        [pension.id]: {
          balance: 401_250,
          breakdown: "£400,000 + £1,250 cash",
          fxNote: "Latest transaction FX rate",
          hasHoldings: true,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: "2026-09-25",
          portfolioName: "Workplace SIPP",
          warnings: [],
        },
      },
    };

    const view = drawWorksheet({ portfolio });
    const sheet = screen.getByRole("region", { name: /^Balances on/ });
    const savings = within(sheet).getByRole("group", { name: "Savings" });
    const status = within(sheet).getByRole("status");
    const monthSelect = within(sheet).getByRole("combobox", { name: "Month" });
    const pensionField = field("Workplace pension", savings);
    const isaField = field("Stocks & shares ISA", savings);
    const currentField = field("Current account", savings);
    const checkPension = within(savings).getByRole("button", {
      name: "Check Workplace pension",
    });
    const checkIsa = within(savings).getByRole("button", {
      name: "Check Stocks & shares ISA",
    });
    const checkCurrent = within(savings).getByRole("button", {
      name: "Check Current account",
    });

    // Opening note mentions prefill without an Oxford comma when portfolio is present.
    expect(notes()).toContain(
      "Each balance opens at what the plan expected. Check it, prefill from Portfolio or type the statement's figure; only checked balances are saved.",
    );

    // Coincidental match hides Use £… and joins match label + neutral cash info with ·.
    expect(
      within(savings).getByText(
        "Matches Portfolio · check to confirm · Last transaction 15 Aug 2026",
      ),
    ).toBeInTheDocument();

    // Warned Use £… button exposes its Caution note via aria-describedby.
    const warnedUseButton = within(savings).getByRole("button", {
      name: "Use £276,541 for Stocks & shares ISA",
    });
    expect(warnedUseButton).toHaveAccessibleDescription(
      "Caution: Oldest quote 23 Sep 2026",
    );

    // Switching to a historical month before typing anything suppresses prefill cleanly, and returning restores both buttons.
    expect(
      within(savings).getByRole("button", { name: "Prefill from Portfolio" }),
    ).toBeInTheDocument();
    fireEvent.change(monthSelect, { target: { value: "7" } });
    expect(notes()).toContain(
      "Portfolio holds current balances, not 25 Aug 2026's, so prefill is off for this month.",
    );
    expect(
      within(savings).queryByRole("button", { name: /^Use £/u }),
    ).not.toBeInTheDocument();
    expect(
      within(savings).queryByRole("button", { name: "Prefill from Portfolio" }),
    ).not.toBeInTheDocument();
    fireEvent.change(monthSelect, { target: { value: "8" } });
    expect(
      within(savings).getByRole("button", { name: "Prefill from Portfolio" }),
    ).toBeInTheDocument();

    // Group prefill applies ONLY warning-free untouched non-matching rows (pension), leaves ISA (stale warning) alone, never auto-checks, announces politely, and focuses first prefilled Check button.
    fireEvent.click(
      within(savings).getByRole("button", { name: "Prefill from Portfolio" }),
    );
    expect(pensionField).toHaveValue("£401,250");
    expect(checkPension).toHaveAttribute("aria-pressed", "false");
    expect(checkPension).toHaveFocus();
    expect(isaField).toHaveValue("£274,711");
    expect(status).toHaveTextContent(
      "Prefilled 1 balance from Portfolio. Check each balance to confirm.",
    );
    expect(
      within(savings).queryByRole("button", { name: "Prefill from Portfolio" }),
    ).not.toBeInTheDocument();

    // Clicking Save after prefilling without checking sends balances: [] and clears announcement.
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await flush();
    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [],
    });
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();

    // Checking the matching row flips copy to "Matches Portfolio" and clears any status announcement.
    fireEvent.click(
      within(savings).getByRole("button", { name: "Prefill from Portfolio" }),
    );
    expect(status).toHaveTextContent(
      "Prefilled 1 balance from Portfolio. Check each balance to confirm.",
    );
    fireEvent.click(checkCurrent);
    expect(
      within(savings).getByText(
        "Matches Portfolio · Last transaction 15 Aug 2026",
      ),
    ).toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();

    // Checking ISA first at £274,711 then clicking per-row Use £276,541 updates value, unchecks ISA, announces, and moves focus to Check Stocks & shares ISA.
    fireEvent.click(checkIsa);
    expect(checkIsa).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(
      within(savings).getByRole("button", {
        name: "Use £276,541 for Stocks & shares ISA",
      }),
    );
    expect(isaField).toHaveValue("£276,541");
    expect(checkIsa).toHaveAttribute("aria-pressed", "false");
    expect(checkIsa).toHaveFocus();
    expect(status).toHaveTextContent(
      "Stocks & shares ISA set to £276,541. Check to confirm.",
    );

    // Typing a custom figure clears announcement.
    commit(currentField, "17,500");
    expect(status).toBeEmptyDOMElement();
    // Uncheck custom Current account and type+uncheck unlinked Home so all typedForMonth branches are exercised on historical switch.
    fireEvent.click(checkCurrent);
    commit(field("Home", sheet), "425,000");
    fireEvent.click(within(sheet).getByRole("button", { name: "Check Home" }));
    // Check ISA so its prefilled £276,541 is confirmed, while pension (£401,250) stays prefilled-but-unchecked.
    fireEvent.click(checkIsa);

    // Reloading preserves prefilled-but-unchecked figures via sessionStorage.
    const reloaded = reload(view, { portfolio });
    expect(field("Workplace pension", reloaded)).toHaveValue("£401,250");
    expect(
      within(reloaded).getByRole("button", { name: "Check Workplace pension" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£276,541");

    // Switching to a historical month reverts unchecked prefilled pension back to August's expected balance, while keeping checked ISA and manually typed custom figures intact.
    fireEvent.change(
      within(reloaded).getByRole("combobox", { name: "Month" }),
      { target: { value: "7" } },
    );
    expect(notes()).toContain(
      "Portfolio holds current balances, not 25 Aug 2026's, so prefill is off for this month.",
    );
    expect(field("Workplace pension", reloaded)).toHaveValue("£391,640");
    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£276,541");
    expect(field("Current account", reloaded)).toHaveValue("£17,500");
    expect(field("Home", reloaded)).toHaveValue("£425,000");
    expect(within(reloaded).getByRole("status")).toBeEmptyDOMElement();

    fireEvent.click(
      within(reloaded).getByRole("button", { name: "Start again" }),
    );
    expect(field("Workplace pension", reloaded)).toHaveValue("£397,603");
    expect(field("Stocks & shares ISA", reloaded)).toHaveValue("£274,711");
  });

  it("renders incomplete Portfolio status without a prefill button, elides matching account names, and keeps already-typed rows untouched on group prefill", () => {
    const portfolio: MonthEndPortfolio = {
      byAccountId: {
        3: {
          balance: 18_000,
          hasHoldings: false,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: null,
          portfolioName: "Current Cash",
          warnings: [],
        },
        [isa.id]: {
          kind: "incomplete",
          portfolioName: "Northstar ISA",
          reason: "1 holding unpriced",
        },
        [pension.id]: {
          kind: "incomplete",
          portfolioName: "Workplace pension",
          reason: "Retired",
        },
      },
    };

    const sheet = openWorksheet({
      accounts: [pension, isa, accounts[2]],
      portfolio,
    });
    const savings = within(sheet).getByRole("group", { name: "Savings" });

    expect(
      within(savings).getByText(
        "Northstar ISA in Portfolio: 1 holding unpriced",
      ),
    ).toBeInTheDocument();
    expect(within(savings).getByText("Portfolio: Retired")).toBeInTheDocument();

    // Typing a custom figure on Current account keeps it untouched when Prefill from Portfolio is absent.
    commit(field("Current account", savings), "17,200");
    expect(
      within(savings).queryByRole("button", { name: "Prefill from Portfolio" }),
    ).not.toBeInTheDocument();
  });

  it("keeps already-typed rows untouched when Prefill from Portfolio runs on other savings", () => {
    const portfolio: MonthEndPortfolio = {
      byAccountId: {
        3: {
          balance: 18_000,
          hasHoldings: false,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: null,
          portfolioName: "Current Cash",
          warnings: [],
        },
        [pension.id]: {
          balance: 401_250,
          hasHoldings: true,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: "2026-09-25",
          portfolioName: "Workplace SIPP",
          warnings: [],
        },
      },
    };

    const sheet = openWorksheet({
      accounts: [pension, accounts[2]],
      portfolio,
    });
    const savings = within(sheet).getByRole("group", { name: "Savings" });

    commit(field("Workplace pension", savings), "399,000");
    fireEvent.click(
      within(savings).getByRole("button", { name: "Prefill from Portfolio" }),
    );
    expect(field("Workplace pension", savings)).toHaveValue("£399,000");
    expect(field("Current account", savings)).toHaveValue("£18,000");
    expect(
      within(savings).getByRole("button", { name: "Check Current account" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  // Opened again on August, whose point keeps no note, it opens empty
  // too.
  it("opens the note empty after the balances the month leaves, saying the month whose point keeps it", () => {
    const { rerender } = drawWorksheet({ accounts: [isa] });
    const sum = screen.getAllByRole("listitem").at(-1);
    const noteField = field("Note");

    expect(noteField).toHaveValue("");
    expect(noteField).toHaveAccessibleDescription(keptWith("September"));
    expect(noteField).not.toHaveAttribute("aria-invalid");
    expect(
      (sum?.compareDocumentPosition(noteField) ?? 0) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    rerender(
      <MonthEnd
        {...opening}
        {...updating}
        accounts={[isa]}
        latest={{ month: august }}
      />,
    );

    expect(noteField).toHaveValue("");
    expect(noteField).toHaveAccessibleDescription(keptWith("August"));
  });

  // The note goes as typed, for the action to trim; a blank one is none,
  // and the call is the one a worksheet with no note makes.
  it("sends the note typed with the balances and says it was recorded, and sends none where it is blank", async () => {
    const sheet = openWorksheet({ accounts: [isa] });
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 8, year: 2026 }, isRecorded: true }),
    );

    const noteField = field("Note", sheet);
    const saveButton = within(sheet).getByRole("button", { name: "Save" });
    fireEvent.change(noteField, {
      target: { value: " Car serviced from savings " },
    });
    fireEvent.click(saveButton);
    await flush();

    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: { month: 8, year: 2026 },
      balances: [],
      note: " Car serviced from savings ",
    });
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toHaveAccessibleDescription(
      "0 balances set as of 25 Sep 2026, its progress point and note recorded",
    );
    expect(noteField).toHaveValue("");

    fireEvent.change(noteField, { target: { value: "   " } });
    fireEvent.click(saveButton);
    await flush();

    expect(closeBalances).toHaveBeenLastCalledWith({
      asOf: { month: 8, year: 2026 },
      balances: [],
    });
  });

  // Two hundred and one characters, one past the rule: the field says
  // so as it is typed, and Save still asks the action, which refuses it.
  it("says a note past the rule is one as it is typed, and leaves the refusal to the action", async () => {
    const sheet = openWorksheet({ accounts: [isa] });
    vi.mocked(closeBalances).mockResolvedValue(
      refused("A note is one line of up to 200 characters"),
    );

    const noteField = field("Note", sheet);
    fireEvent.change(noteField, { target: { value: "x".repeat(200) } });

    expect(noteField).not.toHaveAttribute("aria-invalid");

    fireEvent.change(noteField, { target: { value: "x".repeat(201) } });

    expect(noteField).toHaveAttribute("aria-invalid", "true");
    expect(noteField).toHaveAccessibleDescription(
      `${keptWith("September")} A note is one line of up to 200 characters`,
    );

    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Balances not saved" }),
    ).toHaveAccessibleDescription("A note is one line of up to 200 characters");
  });

  // August's point is the latest: July records none, so the field says
  // none is kept there, and a note typed before July was picked stays,
  // as an error naming what to do, until September is picked again.
  it("says a month before the latest point's keeps no note, and a note typed there is to be cleared", async () => {
    const view = drawWorksheet({ accounts: [isa], latest: { month: august } });
    vi.mocked(closeBalances).mockResolvedValue(
      refused(
        "A month before August 2026 records no progress point, so it keeps no note",
      ),
    );

    const noteField = field("Note");
    fireEvent.change(noteField, { target: { value: "Car serviced" } });
    fireEvent.change(select("Month"), { target: { value: "6" } });

    expect(noteField).toHaveValue("Car serviced");
    expect(noteField).toHaveAttribute("aria-invalid", "true");
    expect(noteField).toHaveAccessibleDescription(
      `${keptNone} Clear the note to close July 2026`,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Clear the note to close July 2026",
    );

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();

    expect(
      screen.getByRole("dialog", { name: "Balances not saved" }),
    ).toHaveAccessibleDescription(
      "A month before August 2026 records no progress point, so it keeps no note",
    );

    const reloaded = reload(view, {
      accounts: [isa],
      latest: { month: august },
    });
    const reloadedMonth = within(reloaded).getByRole("combobox", {
      name: "Month",
    });
    const reloadedNote = field("Note", reloaded);

    expect(reloadedMonth).toHaveValue("6");
    expect(reloadedNote).toHaveValue("Car serviced");
    expect(notes()).toContain(restoredNote);

    fireEvent.change(reloadedMonth, { target: { value: "8" } });

    expect(reloadedNote).not.toHaveAttribute("aria-invalid");
    expect(reloadedNote).toHaveAccessibleDescription(keptWith("September"));

    fireEvent.change(reloadedNote, { target: { value: "" } });
    fireEvent.change(reloadedMonth, { target: { value: "6" } });

    expect(reloadedNote).not.toHaveAttribute("aria-invalid");
    expect(reloadedNote).toHaveAccessibleDescription(keptNone);
  });

  // On ?update the field opens on the note August's point keeps, which
  // a close made again writes as it shows, and leaves it for July, which
  // records no point, and finds it again on August.
  it("opens the note kept on the month picked where it is the latest point's, and sends what it shows", async () => {
    const sheet = openWorksheet({ ...updating, accounts: [isa] });
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: august, isRecorded: true }),
    );

    const noteField = field("Note", sheet);
    const monthSelect = within(sheet).getByRole("combobox", { name: "Month" });
    const saveButton = within(sheet).getByRole("button", { name: "Save" });

    expect(noteField).toHaveValue(boiler);
    expect(noteField).toHaveAccessibleDescription(keptWith("August"));

    fireEvent.change(monthSelect, { target: { value: "6" } });

    expect(noteField).toHaveValue("");
    expect(noteField).toHaveAccessibleDescription(keptNone);

    fireEvent.change(monthSelect, { target: { value: "7" } });

    expect(noteField).toHaveValue(boiler);
    expect(sessionStorage).toHaveLength(0);

    fireEvent.click(saveButton);
    await flush();

    expect(closeBalances).toHaveBeenCalledExactlyOnceWith({
      asOf: august,
      balances: [],
      note: boiler,
    });
    expect(
      screen.getByRole("dialog", { name: "Balances updated" }),
    ).toBeInTheDocument();

    fireEvent.change(noteField, { target: { value: "" } });
    fireEvent.click(saveButton);
    await flush();

    expect(closeBalances).toHaveBeenLastCalledWith({
      asOf: august,
      balances: [],
    });
    expect(sessionStorage).toHaveLength(0);
    expect(noteField).toHaveValue("");
  });

  // A note alone is a draft: it comes back after a reload under the
  // note naming it, with nothing checked, and starting again goes back
  // to the field as it opened.
  it("keeps a note alone through a reload, under the note naming it, and starts again from the field as it opened", () => {
    const view = drawWorksheet();
    fireEvent.change(field("Note"), { target: { value: "Car serviced" } });

    const reloaded = reload(view);
    const noteField = field("Note", reloaded);

    expect(noteField).toHaveValue("Car serviced");
    expect(notes()).toContain(restoredNote);
    expect(notes()).not.toContain(restored);
    expect(within(reloaded).getByText("0 of 5 checked")).toBeInTheDocument();

    fireEvent.click(
      within(reloaded).getByRole("button", { name: "Start again" }),
    );

    expect(noteField).toHaveValue("");
    expect(notes()).not.toContain(restoredNote);
    expect(sessionStorage).toHaveLength(0);
  });

  // On ?update, a note typed over the kept one stands over it after a
  // reload, as a balance typed stands over the plan's; starting again
  // brings the kept note back; and the kept note typed back keeps
  // nothing, since it is the field as it opened.
  it("restores a note typed over the kept one, starts again onto the kept note, and keeps nothing once it is typed back", () => {
    const view = drawWorksheet({ ...updating, accounts: [isa] });
    fireEvent.change(field("Note"), { target: { value: "Boiler" } });

    const reloaded = reload(view, { ...updating, accounts: [isa] });
    const noteField = field("Note", reloaded);

    expect(noteField).toHaveValue("Boiler");
    expect(notes()).toContain(restoredNote);

    fireEvent.click(
      within(reloaded).getByRole("button", { name: "Start again" }),
    );

    expect(noteField).toHaveValue(boiler);

    fireEvent.change(noteField, { target: { value: "Boiler" } });
    fireEvent.change(noteField, { target: { value: boiler } });

    expect(sessionStorage).toHaveLength(0);
  });

  // A draft kept before the worksheet took a note holds none, and comes
  // back as it was, under the note it had then; one holding a note past
  // the rule comes back, saying so, rather than not at all.
  it.each([
    {
      error: "",
      note: undefined,
      over: restored,
      shown: "",
      what: "kept before the note, with none",
    },
    {
      error: " A note is one line of up to 200 characters",
      note: "x".repeat(300),
      over: restoredNote,
      shown: "x".repeat(300),
      what: "holding a note past the rule",
    },
  ])("restores a draft $what", ({ error, note, over, shown }) => {
    sessionStorage.setItem(
      "month-end-draft",
      JSON.stringify({
        draft: {
          asOf: { month: 8, year: 2026 },
          checked: [isa.id],
          note,
          typed: [[isa.id, 275_000]],
        },
        month: { month: 8, year: 2026 },
        touched: [[isa.id, isa.kind, isa.name]],
      }),
    );

    const sheet = openWorksheet({ accounts: [isa] });
    const noteField = field("Note", sheet);

    expect(field("Stocks & shares ISA", sheet)).toHaveValue("£275,000");
    expect(noteField).toHaveValue(shown);
    expect(noteField).toHaveAccessibleDescription(
      `${keptWith("September")}${error}`,
    );
    expect(notes()).toContain(over);
  });

  // The server cannot read the tab, so it and the hydration draw the
  // note kept, and the note typed over it lands in the render after.
  it("draws the note kept on the server and through hydration, then the draft's", () => {
    const isaUpdating = { ...opening, ...updating, accounts: [isa] };
    const { unmount } = drawWorksheet({ ...updating, accounts: [isa] });
    fireEvent.change(field("Note"), { target: { value: "Boiler" } });
    unmount();

    // eslint-disable-next-line testing-library/render-result-naming-convention -- renderToString returns a string, not a Testing Library render result
    const markup = renderToString(<MonthEnd {...isaUpdating} />);

    expect(markup).toContain(`value="${boiler}"`);
    expect(markup).not.toContain('value="Boiler"');

    const container = document.createElement("div");
    container.innerHTML = markup;
    document.body.append(container);
    render(<MonthEnd {...isaUpdating} />, { container, hydrate: true });

    expect(field("Note")).toHaveValue("Boiler");
  });

  // Clearing a kept note on ?update keeps the cleared state across a
  // reload, and switching to a month with no kept note drops the empty
  // draft rather than leaving a phantom draft behind.
  it("restores a cleared kept note on reload and leaves no phantom draft when switching months", () => {
    const view = drawWorksheet({ ...updating, accounts: [isa] });
    fireEvent.change(field("Note"), { target: { value: "" } });

    const reloaded = reload(view, { ...updating, accounts: [isa] });
    const noteField = field("Note", reloaded);

    expect(noteField).toHaveValue("");
    expect(notes()).toContain(restoredNote);

    fireEvent.change(
      within(reloaded).getByRole("combobox", { name: "Month" }),
      { target: { value: "6" } },
    );

    expect(noteField).toHaveValue("");
    expect(sessionStorage).toHaveLength(0);
    expect(notes()).not.toContain(restoredNote);
  });

  // Switching to a historical month with both an unchecked Portfolio
  // prefill and a note drops the prefill while keeping the note and
  // announcing the note error; starting again resets both.
  it("keeps a note when switching to a historical month drops unchecked Portfolio prefill", () => {
    const portfolio: MonthEndPortfolio = {
      byAccountId: {
        [pension.id]: {
          balance: 401_250,
          hasHoldings: true,
          kind: "ready",
          lastTransactionDate: "2026-09-20",
          oldestQuoteDate: "2026-09-25",
          portfolioName: "Workplace SIPP",
          warnings: [],
        },
      },
    };
    const sheet = openWorksheet({
      accounts: [pension],
      latest: { month: august },
      portfolio,
    });
    const noteField = field("Note", sheet);

    fireEvent.click(
      within(sheet).getByRole("button", {
        name: "Use £401,250 for Workplace pension",
      }),
    );
    fireEvent.change(noteField, { target: { value: "Car serviced" } });
    expect(within(sheet).getByRole("status")).toBeEmptyDOMElement();

    fireEvent.change(within(sheet).getByRole("combobox", { name: "Month" }), {
      target: { value: "6" },
    });

    expect(field("Workplace pension", sheet)).not.toHaveValue("£401,250");
    expect(noteField).toHaveValue("Car serviced");
    expect(within(sheet).getByRole("status")).toHaveTextContent(
      "Clear the note to close July 2026",
    );
  });
});
