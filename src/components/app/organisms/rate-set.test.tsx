import type { ComponentProps } from "react";

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Cma, CmaMode, Deductions } from "@/data/cma";
import type { RateSet as Chosen } from "@/data/rates";
import type { Answer } from "@/lib/answer";

import { saveCmaMode, saveDeductions, saveRateSet } from "@/actions/plan";
import { Toaster } from "@/components/kit/toast";
import { bnyCma, bnyMappings, cma, mappings } from "@/data/cma.fixture";
import { curve } from "@/data/inflation.fixture";
import { allocation, rates } from "@/data/rates.fixture";
import { targets, targetsUnder } from "@/data/targets.fixture";
import { refused, saved } from "@/lib/answer";
import { commit, field, worksheet } from "@/test/dom";

import { RateSet } from "./rate-set";

vi.mock("@/actions/cma", () => ({ pullCma: vi.fn() }));
vi.mock("@/actions/plan", () => ({
  saveAllocation: vi.fn(),
  saveCmaMode: vi.fn(),
  saveDeductions: vi.fn(),
  saveRates: vi.fn(),
  saveRateSet: vi.fn(),
}));

// A vintage of the month given, each class returning what August's does
// and the fraction given on top.
function shifted(by: number, month: number): Cma {
  return {
    ...cma,
    assets: cma.assets.map((asset) => ({ ...asset, rate: asset.rate + by })),
    vintage: { month, year: 2026 },
  };
}

// The CMA worksheet's name.
const derived = "CMA-derived rates, worked out";

// May's vintage, each class returning a tenth of a point more than
// August's.
const may = shifted(0.001, 4);

// The card, as a region named by the title it has under the set given.
function cardOf(title: string): HTMLElement {
  return screen.getByRole("region", { name: title });
}

// The set given over the rates and the split the design shows typed by
// hand, and the reference household's sources for the CMA's: August's
// vintage with May's before it, the first of September's curve, its
// target allocation and mappings, and 0.20% of fees and a 2% yield. A
// save reports through the toast manager, which needs its Toaster
// mounted.
function renderSet(
  rateSet: Chosen = "custom",
  sources: Partial<ComponentProps<typeof RateSet>> = {},
): void {
  render(
    <RateSet
      allocation={allocation}
      before={null}
      cma={{ latest: cma, previous: may }}
      curve={curve}
      deductions={{ dividends: 0.02, fees: 0.002 }}
      hasGlide={false}
      mappings={mappings}
      rates={rates}
      rateSet={rateSet}
      targets={targets}
      {...sources}
    />,
    { wrapper: Toaster },
  );
}

describe("RateSet", () => {
  it("cautions that the rates typed by hand are live, and why that costs", () => {
    renderSet();

    expect(screen.getByRole("note")).toHaveTextContent(
      "Custom rates are liveThey do not follow a new CMA or BoE curve, and accounts linked to Portfolio fall back to the plan rate.",
    );
  });

  it("heads the card as the screen's first, with the choice of set in its header, the custom rates chosen and historical returns refused", () => {
    renderSet();

    const card = cardOf("Custom rates");
    const choice = within(card).getByRole("radiogroup", { name: "Rate set" });
    const custom = within(choice).getByRole("radio", { name: "Custom" });
    const derived = within(choice).getByRole("radio", { name: "From CMA" });
    const historical = within(choice).getByRole("radio", {
      name: "Historical",
    });

    expect(within(card).getByText("Sect. VI.i")).toHaveClass("label");
    expect(card).toHaveTextContent("Typed by hand, flat for life");
    expect(custom).toBeChecked();
    expect(custom).toHaveAccessibleDescription("Typed by hand, flat for life");
    expect(derived).not.toBeChecked();
    expect(derived).toHaveAccessibleDescription(
      "Capital market assumptions, by your target allocation",
    );
    expect(historical).toHaveAttribute("aria-disabled", "true");
    expect(historical).toHaveAccessibleDescription("Not built yet");
    expect(
      within(card).getByRole("button", { name: "Pull CMA" }),
    ).toBeInTheDocument();
  });

  it("lays out the rates and the split typed by hand under the custom rates, with the derivation set aside", () => {
    renderSet();

    expect(field("Stocks growth", cardOf("Custom rates"))).toHaveValue("5.95%");
    expect(field("Stocks share")).toHaveValue("80.00%");
    expect(
      screen.getByRole("table", { name: "Custom rates, worked out" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "CMA-derived rates, worked out" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "For the CMA's rates" }),
    ).toBeInTheDocument();
  });

  // The deductions are typed under the custom rates too, so they are
  // ready before the CMA's are chosen.
  it("types the deductions under the custom rates as well, set aside, and saves them", async () => {
    vi.mocked(saveDeductions).mockResolvedValue(
      saved({ dividends: 0.02, fees: 0.0025 }),
    );
    renderSet();
    const aside = screen.getByRole("region", { name: "For the CMA's rates" });

    expect(field("Dividend yield", aside)).toHaveValue("2.00%");

    commit(field("Fee drag", aside), "0.25");

    expect(saveDeductions).toHaveBeenCalledExactlyOnceWith({ fees: 0.0025 });
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Deductions saved" }),
      ).toBeInTheDocument();
    });
  });

  // May priced every class a tenth of a point higher, so August moved
  // stocks down by 0.10 of a point.
  it("lays out the worksheet under the CMA's rates, saying which vintage it reads and how far it moved stocks", () => {
    renderSet("cma");

    const card = cardOf("CMA-derived rates");

    expect(card).toHaveTextContent(
      "August 2026 CMA, data as of 30 Jun 2026 · stocks down 0.10pp on May 2026",
    );
    expect(
      within(card).getByRole("table", {
        name: "CMA-derived rates, worked out",
      }),
    ).toBeInTheDocument();
    expect(field("Fee drag", card)).toHaveValue("0.20%");
    expect(
      screen.queryByRole("textbox", { name: "Stocks share" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "Pull CMA" }),
    ).toBeInTheDocument();
  });

  // The glide path holds nine tenths in stocks now, handed down as the
  // split, in place of the four fifths typed.
  it("works the CMA's rates out at the glide path's split now while it sets one", () => {
    renderSet("cma", { allocation: { stocks: 0.9 }, hasGlide: true });

    expect(worksheet(derived)[0]).toStrictEqual([
      "Glide path weight",
      "90.00%",
      "10.00%",
      "100.00%",
    ]);
  });

  it("says a vintage moved stocks up when it prices them higher than the one before", () => {
    renderSet("cma", { cma: { latest: cma, previous: shifted(-0.001, 4) } });

    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "· stocks up 0.10pp on May 2026",
    );
  });

  it("gives no move before a vintage before the latest is pulled", () => {
    renderSet("cma", { cma: { latest: cma, previous: null } });

    expect(
      screen.getByText("August 2026 CMA, data as of 30 Jun 2026"),
    ).toBeInTheDocument();
  });

  it("gives no move while nothing blends into stocks", () => {
    renderSet("cma", { targets: targetsUnder("Bonds") });

    expect(
      screen.getByText("August 2026 CMA, data as of 30 Jun 2026"),
    ).toBeInTheDocument();
  });

  it("says no CMA is pulled before one is", () => {
    renderSet("cma", { cma: null });

    expect(cardOf("CMA-derived rates")).toHaveTextContent("No CMA pulled yet");
  });

  // The store's set comes back with the page rather than the answer, so
  // once the store has answered the card shows the set it was given.
  it("chooses the CMA's rates as the radio is pressed, showing them at once, and says so under a toast", async () => {
    const answer = Promise.withResolvers<Answer<Chosen>>();
    vi.mocked(saveRateSet).mockReturnValue(answer.promise);
    renderSet();

    fireEvent.click(screen.getByRole("radio", { name: "From CMA" }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "From CMA" })).toBeChecked();
    });
    expect(cardOf("CMA-derived rates")).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(saveRateSet).toHaveBeenCalledExactlyOnceWith("cma");

    answer.resolve(saved("cma"));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Rate set chosen" }),
      ).toHaveAccessibleDescription("The plan runs on the CMA-derived rates");
    });
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked();
    });
  });

  it("chooses the rates typed by hand back", async () => {
    vi.mocked(saveRateSet).mockResolvedValue(saved("custom"));
    renderSet("cma");

    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));

    expect(saveRateSet).toHaveBeenCalledExactlyOnceWith("custom");
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Rate set chosen" }),
      ).toHaveAccessibleDescription("The plan runs on the custom rates");
    });
  });

  it("puts the set back and says why when the store refuses it", async () => {
    vi.mocked(saveRateSet).mockResolvedValue(
      refused(
        "UK equity has no CMA class, so the plan cannot run on the CMA's rates",
      ),
    );
    renderSet();

    fireEvent.click(screen.getByRole("radio", { name: "From CMA" }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Rate set not changed" }),
      ).toHaveAccessibleDescription(
        "UK equity has no CMA class, so the plan cannot run on the CMA's rates",
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked();
    });
  });

  it("types the deductions at the head of the worksheet under the CMA's rates, each with what it is", () => {
    renderSet("cma");

    expect(field("Fee drag")).toHaveValue("0.20%");
    expect(field("Fee drag")).toHaveAccessibleDescription(
      "Fund OCFs plus platform charge",
    );
    expect(field("Dividend yield")).toHaveValue("2.00%");
    expect(field("Dividend yield")).not.toHaveAccessibleDescription();
  });

  // Fees of 0.25% take stocks to 7.79% and bonds to 4.20% at once, and
  // the stored deductions come back with the page rather than the
  // answer.
  it("saves a deduction alone as the focus leaves it, the worksheet following at once", async () => {
    const answer = Promise.withResolvers<Answer<Deductions>>();
    vi.mocked(saveDeductions).mockReturnValue(answer.promise);
    renderSet("cma");

    commit(field("Fee drag"), "0.25");

    await waitFor(() => {
      expect(worksheet(derived)[5]).toStrictEqual([
        "Return",
        "7.79%",
        "4.20%",
        "7.47%",
      ]);
    });
    expect(saveDeductions).toHaveBeenCalledExactlyOnceWith({ fees: 0.0025 });

    answer.resolve(saved({ dividends: 0.02, fees: 0.0025 }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Deductions saved" }),
      ).toHaveAccessibleDescription("Fees 0.25% · dividend yield 2.00%");
    });
    await waitFor(() => {
      expect(worksheet(derived)[5]?.[1]).toBe("7.84%");
    });
  });

  // A yield of 2.5% moves half a point of stocks' return from growth to
  // yield, and their return stays at 7.84%.
  it("sends the dividend yield under its own name, moving return from growth to yield, and nothing for one typed back to what it was", async () => {
    const answer = Promise.withResolvers<Answer<Deductions>>();
    vi.mocked(saveDeductions).mockReturnValue(answer.promise);
    renderSet("cma");

    commit(field("Fee drag"), "0.2");

    expect(saveDeductions).not.toHaveBeenCalled();

    commit(field("Dividend yield"), "2.5");

    expect(saveDeductions).toHaveBeenCalledExactlyOnceWith({
      dividends: 0.025,
    });
    await waitFor(() => {
      expect(worksheet(derived).slice(5, 8)).toStrictEqual([
        ["Return", "7.84%", "4.25%", "7.52%"],
        ["Growth", "5.34%", "4.25%", "5.52%"],
        ["Dividend yield", "2.50%", "—", "2.00%"],
      ]);
    });

    answer.resolve(saved({ dividends: 0.025, fees: 0.002 }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Deductions saved" }),
      ).toBeInTheDocument();
    });
  });

  it("puts a deduction back and says why when the store refuses it", async () => {
    vi.mocked(saveDeductions).mockResolvedValue(
      refused("A rate loses no more than everything"),
    );
    renderSet("cma");

    commit(field("Fee drag"), "150");

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Deductions not saved" }),
      ).toHaveAccessibleDescription("A rate loses no more than everything");
    });
    await waitFor(() => {
      expect(field("Fee drag")).toHaveValue("0.20%");
    });
  });

  it("says when the deductions were last set", () => {
    renderSet("cma", {
      deductions: { dividends: 0.02, fees: 0.002, setOn: "2026-09-07" },
    });

    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "Fees and yield confirmed 7 Sep 2026",
    );
  });

  it("says the deductions are not dated while no day is kept, under either set", () => {
    renderSet();

    expect(
      screen.getByRole("region", { name: "For the CMA's rates" }),
    ).toHaveTextContent("Fees and yield not dated");
  });

  // Confirming sends nothing to change, so the store keeps both and
  // dates them today; the press holds while it is asked.
  it("confirms the deductions still right, holding while the store is asked, and says so under a toast", async () => {
    const answer = Promise.withResolvers<Answer<Deductions>>();
    vi.mocked(saveDeductions).mockReturnValue(answer.promise);
    renderSet("cma");
    const confirm = screen.getByRole("button", { name: "Still right" });

    fireEvent.click(confirm);

    expect(saveDeductions).toHaveBeenCalledExactlyOnceWith({});
    await waitFor(() => {
      expect(confirm).toBeDisabled();
    });

    answer.resolve(
      saved({ dividends: 0.02, fees: 0.002, setOn: "2026-10-03" }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Deductions confirmed" }),
      ).toHaveAccessibleDescription("Fees 0.20% · dividend yield 2.00%");
    });
    await waitFor(() => {
      expect(confirm).toBeEnabled();
    });
  });

  it("exposes the four-mode CMA source selector under CMA and Custom rates with prerequisite states and saves changes", async () => {
    const answer = Promise.withResolvers<Answer<CmaMode>>();
    vi.mocked(saveCmaMode).mockReturnValueOnce(answer.promise);
    renderSet("cma", { bny: { latest: bnyCma, previous: null }, bnyMappings });

    const sourceGroup = screen.getByRole("radiogroup", { name: "CMA source" });
    expect(
      within(sourceGroup).getByRole("radio", { name: "BlackRock" }),
    ).toBeChecked();

    fireEvent.click(within(sourceGroup).getByRole("radio", { name: "BNY" }));
    expect(saveCmaMode).toHaveBeenCalledExactlyOnceWith("bny");
    await waitFor(() => {
      expect(
        within(sourceGroup).getByRole("radio", { name: "BNY" }),
      ).toBeChecked();
    });
    answer.resolve(saved("bny"));
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "CMA source chosen" }),
      ).toHaveAccessibleDescription("The CMA rates run on BNY");
    });

    vi.mocked(saveCmaMode).mockResolvedValueOnce(saved("average"));
    fireEvent.click(
      within(sourceGroup).getByRole("radio", { name: "Average" }),
    );
    await waitFor(() => {
      expect(saveCmaMode).toHaveBeenCalledWith("average");
    });

    vi.mocked(saveCmaMode).mockResolvedValueOnce(saved("lower"));
    fireEvent.click(
      within(sourceGroup).getByRole("radio", { name: "Lower of the two" }),
    );
    await waitFor(() => {
      expect(saveCmaMode).toHaveBeenCalledWith("lower");
    });

    vi.mocked(saveCmaMode).mockResolvedValueOnce(
      refused("No BNY CMA is pulled"),
    );
    fireEvent.click(within(sourceGroup).getByRole("radio", { name: "BNY" }));
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "CMA source not changed" }),
      ).toHaveAccessibleDescription("No BNY CMA is pulled");
    });
  });

  it("shows compact readiness summaries, exempts all four modes from curve under Custom, disables unready modes under From CMA, and saves back to BlackRock", async () => {
    const { unmount } = render(
      <RateSet
        allocation={allocation}
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
      { wrapper: Toaster },
    );

    const cmaGroup = screen.getByRole("radiogroup", { name: "CMA source" });
    expect(
      within(cmaGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(cmaGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAccessibleDescription(
      "BNY's 10y GBP assumptions, adjusted to 20y inflation · No BNY CMA is pulled",
    );
    unmount();

    vi.mocked(saveCmaMode).mockResolvedValue(saved("blackrock"));
    const { rerender } = render(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={[]}
        cma={null}
        cmaMode="bny"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="custom"
        targets={targets}
      />,
      { wrapper: Toaster },
    );

    const aside = screen.getByRole("region", { name: "For the CMA's rates" });
    expect(aside).toHaveTextContent(
      "Also sets the volatility source for Chance of success",
    );
    const customGroup = within(aside).getByRole("radiogroup", {
      name: "CMA source",
    });
    expect(
      within(customGroup).getByRole("radio", { name: "BlackRock" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(
      within(customGroup).getByRole("radio", { name: "BlackRock" }),
    ).toHaveAccessibleDescription(
      "BlackRock's 20y GBP assumptions · No BlackRock CMA is pulled",
    );
    expect(
      within(customGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAccessibleDescription(
      "BNY's 10y GBP assumptions, adjusted to 20y inflation · 7 categories need BNY classes",
    );

    fireEvent.click(
      within(customGroup).getByRole("radio", { name: "BlackRock" }),
    );
    await waitFor(() => {
      expect(saveCmaMode).toHaveBeenCalledWith("blackrock");
    });

    // Under Custom with no curve, ALL four modes (single and dual) report
    // ready without requiring a BoE curve once mapped and conflict-free.
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="custom"
        targets={targets}
      />,
    );
    expect(
      within(customGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAccessibleDescription(
      "BNY's 10y GBP assumptions, adjusted to 20y inflation",
    );
    expect(
      within(customGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription("Equal mean of BlackRock and BNY");
    expect(
      within(customGroup).getByRole("radio", { name: "Lower of the two" }),
    ).toHaveAccessibleDescription(
      "Whichever house gives the lower real return",
    );

    // Compact singular missing-category and sleeve-conflict summaries.
    const ukId =
      targets.categories.find(({ name }) => name === "UK equity")?.id ?? "";
    const missingOneBr = mappings.filter(({ category }) => category !== ukId);
    const missingOneBny = bnyMappings.filter(
      ({ category }) => category !== ukId,
    );
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={missingOneBny}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={missingOneBr}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    const liveGroup = screen.getByRole("radiogroup", { name: "CMA source" });
    expect(
      within(liveGroup).getByRole("radio", { name: "BlackRock" }),
    ).toHaveAccessibleDescription(
      "BlackRock's 20y GBP assumptions · 1 category needs a BlackRock class",
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAccessibleDescription(
      "BNY's 10y GBP assumptions, adjusted to 20y inflation · 1 category needs a BNY class",
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription(
      "Equal mean of BlackRock and BNY · 1 category needs a BlackRock class",
    );

    // Dual-house BNY gap when BlackRock is fully mapped, then sleeve conflict.
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={missingOneBny}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription(
      "Equal mean of BlackRock and BNY · 1 category needs a BNY class",
    );

    const conflictingBny = bnyMappings.map((mapping) =>
      mapping.category === ukId
        ? { ...mapping, asset: "UK Gilt 3-5 Year" }
        : mapping,
    );
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={conflictingBny}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription(
      "Equal mean of BlackRock and BNY · Fix 1 sleeve conflict on Target allocation",
    );

    // Missing targets and zero-share targets shortfalls.
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={null}
      />,
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "BlackRock" }),
    ).toHaveAccessibleDescription(
      "BlackRock's 20y GBP assumptions · No target allocation is synced to weight the CMA by",
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription(
      "Equal mean of BlackRock and BNY · No target allocation is synced to weight the CMA by",
    );

    const zeroTargets = {
      ...targets,
      categories: targets.categories.map((category) => ({
        ...category,
        share: 0,
      })),
    };
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={zeroTargets}
      />,
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "BlackRock" }),
    ).toHaveAccessibleDescription(
      "BlackRock's 20y GBP assumptions · Nothing in the target allocation asks for a share",
    );

    // Under From CMA with no BoE curve, curve-dependent modes report
    // the curve shortfall and are disabled.
    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="blackrock"
        curve={null}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(
      within(liveGroup).getByRole("radio", { name: "BNY" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(liveGroup).getByRole("radio", { name: "Average" }),
    ).toHaveAccessibleDescription(
      "Equal mean of BlackRock and BNY · No inflation curve is pulled",
    );
  });

  it("summarizes active house captions and stocksMoved deltas across BNY and dual-house modes", () => {
    const bny2025Up = {
      ...bnyCma,
      asOf: "2025-01-20",
      assets: bnyCma.assets.map((asset) => ({
        ...asset,
        rate: asset.rate - 0.002,
      })),
      vintage: { month: 0, year: 2025 },
    };
    const bny2025Down = {
      ...bnyCma,
      asOf: "2025-01-20",
      assets: bnyCma.assets.map((asset) => ({
        ...asset,
        rate: asset.rate + 0.002,
      })),
      vintage: { month: 0, year: 2025 },
    };

    const { rerender } = render(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: bny2025Up }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: may }}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
      { wrapper: Toaster },
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "BNY 2026 edition, updated 27 Jan 2026 · stocks up 0.20pp on 2025",
    );

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="bny"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "No BNY CMA pulled yet",
    );

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: bny2025Down }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: shifted(-0.001, 4) }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "BlackRock Aug 2026 (data 30 Jun 2026) and BNY 2026 (updated 27 Jan 2026) · BlackRock stocks up 0.10pp on May 2026 · BNY stocks down 0.20pp on 2025",
    );

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: bny2025Up }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: may }}
        cmaMode="lower"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "BlackRock stocks down 0.10pp on May 2026 · BNY stocks up 0.20pp on 2025",
    );

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(
      screen.getByText(
        "BlackRock Aug 2026 (data 30 Jun 2026) and BNY 2026 (updated 27 Jan 2026)",
      ),
    ).toBeInTheDocument();

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={null}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent("No CMAs pulled yet");

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={{ latest: bnyCma, previous: null }}
        bnyMappings={bnyMappings}
        cma={null}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "No BlackRock CMA pulled yet",
    );

    rerender(
      <RateSet
        allocation={allocation}
        before={null}
        bny={null}
        bnyMappings={[]}
        cma={{ latest: cma, previous: null }}
        cmaMode="average"
        curve={curve}
        deductions={{ dividends: 0.02, fees: 0.002 }}
        hasGlide={false}
        mappings={mappings}
        rates={rates}
        rateSet="cma"
        targets={targets}
      />,
    );
    expect(cardOf("CMA-derived rates")).toHaveTextContent(
      "No BNY CMA pulled yet",
    );
  });
});
