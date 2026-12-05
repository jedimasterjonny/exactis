import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Household } from "@/data/household";

import { accounts } from "@/data/accounts.fixture";
import { bnyCma, bnyMappings } from "@/data/cma.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { soundKept } from "@/data/household";
import { blank, kept } from "@/data/household.fixture";
import { incomeLines, plan, retiring } from "@/data/income.fixture";
import { retiringAt } from "@/data/milestones";
import { milestones } from "@/data/milestones.fixture";
import { forget } from "@/hooks/use-futures";
import {
  getBaseline,
  getHousehold,
  getScenario,
  getScenarios,
} from "@/store/household";
import { stubWorkers } from "@/test/futures-worker";

import Dashboard, { metadata } from "./page";

vi.mock("@/actions/plan", () => ({ saveAges: vi.fn() }));
vi.mock("@/actions/scenarios", () => ({
  createScenario: vi.fn(),
  deleteScenario: vi.fn(),
  enterScenario: vi.fn(),
  leaveScenario: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/store/household", () => ({
  getBaseline: vi.fn(),
  getHousehold: vi.fn(),
  getScenario: vi.fn(),
  getScenarios: vi.fn(),
}));

// No scenario kept, open or decided.
const none = { adopted: [], open: [], rejected: [] };

// The fixtures' records, laid over the household before anything is
// saved as the store reads it. The fixture's plan runs to 2083 for
// someone born in 1992, so to 91, and they retire at 61, in 2053,
// within it.
const household: Household = {
  ...soundKept(blank).household,
  accounts: [...accounts],
  milestones: [...milestones],
  plan: retiring,
  schedule: { expenses: [...expenseLines], income: [...incomeLines] },
};

describe("Dashboard", () => {
  beforeEach(() => {
    vi.mocked(getBaseline).mockResolvedValue(household);
    vi.mocked(getHousehold).mockResolvedValue(household);
    vi.mocked(getScenario).mockResolvedValue(null);
    vi.mocked(getScenarios).mockResolvedValue(none);
    // jsdom has no Worker, and the chance of success draws its futures on two.
    stubWorkers();
    // Each test opens a page of its own, with no run kept from the last.
    forget();
  });

  it("titles the page by its label in the navigation", () => {
    expect(metadata).toStrictEqual({ title: "Dashboard" });
  });

  // The board's sentence is the next heading down, after the title.
  it("opens with the dashboard header, titled with the age the plan runs to, and the sentence after it", async () => {
    render(await Dashboard());

    const title = screen.getByRole("heading", { level: 1 });

    expect(title).toHaveTextContent("Projected to age 91");
    expect(screen.getByText("Sect. I · Dashboard")).toHaveClass("label");
    expect(
      title.compareDocumentPosition(screen.getByRole("heading", { level: 2 })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  // Born in 1992, a plan that runs 30 years from 2026 runs to 64, and
  // the header and the net worth tile both read it.
  it("reads the age from the plan rather than holding one", async () => {
    vi.mocked(getHousehold).mockResolvedValue({
      ...household,
      plan: { ...plan, years: 30 },
    });

    render(await Dashboard());

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Projected to age 64",
    );
    expect(screen.getByText("Net worth at 64")).toBeInTheDocument();
  });

  // The household before anything is saved runs on the rates it opens
  // with, typed by hand, and the badge says so.
  it("opens the meta line with the set of rates the plan runs on", async () => {
    render(await Dashboard());

    expect(screen.getByText("Custom rates")).toHaveAttribute(
      "data-variant",
      "secondary",
    );
  });

  // The fixture's CMA is the August 2026 vintage, and a plan running on
  // CMA-derived rates badges the active mode, house(s), and vintage(s).
  it("names the active CMA mode and house vintage(s) when CMA-derived rates are live", async () => {
    vi.mocked(getHousehold).mockResolvedValue({
      ...household,
      cma: kept.cma,
      cmaMode: "blackrock",
      rateSet: "cma",
    });

    const { rerender } = render(await Dashboard());

    expect(
      screen.getByText("CMA-derived rates · BlackRock Aug 2026"),
    ).toHaveAttribute("data-variant", "secondary");

    // BNY-only mode without BlackRock pulled.
    vi.mocked(getHousehold).mockResolvedValue({
      ...household,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cma: null,
      cmaMode: "bny",
      rateSet: "cma",
    });
    rerender(await Dashboard());

    expect(screen.getByText("CMA-derived rates · BNY 2026")).toHaveAttribute(
      "data-variant",
      "secondary",
    );

    // Average mode naming both houses' vintages.
    vi.mocked(getHousehold).mockResolvedValue({
      ...household,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cma: kept.cma,
      cmaMode: "average",
      rateSet: "cma",
    });
    rerender(await Dashboard());

    expect(
      screen.getByText("CMA-derived rates · Average (Aug 2026, 2026)"),
    ).toHaveAttribute("data-variant", "secondary");

    // Lower of the two where BNY is lower (without a glide path).
    const dualBase = soundKept({
      ...kept,
      bny: { latest: bnyCma, previous: null },
      bnyMappings,
      cmaMode: "lower",
      rateSet: "cma",
    }).household;
    vi.mocked(getHousehold).mockResolvedValue(dualBase);
    rerender(await Dashboard());

    expect(
      screen.getByText("CMA-derived rates · Lower (BNY 2026)"),
    ).toHaveAttribute("data-variant", "secondary");

    // Lower of the two with a glide path where BlackRock is lower at
    // the opening split.
    const higherBny = {
      ...bnyCma,
      assets: bnyCma.assets.map((asset) => ({
        ...asset,
        rate: asset.rate + 0.05,
      })),
    };
    const lowerBrHousehold = soundKept({
      ...kept,
      bny: { latest: higherBny, previous: null },
      bnyMappings,
      cmaMode: "lower",
      glide: [
        { age: 30, bonds: 0.2 },
        { age: 65, bonds: 0.6 },
      ],
      rateSet: "cma",
    }).household;
    vi.mocked(getHousehold).mockResolvedValue(lowerBrHousehold);
    rerender(await Dashboard());

    expect(
      screen.getByText("CMA-derived rates · Lower (BlackRock Aug 2026)"),
    ).toHaveAttribute("data-variant", "secondary");
  });

  it("offers the assumptions action in the header", async () => {
    render(await Dashboard());

    expect(
      screen.getByRole("button", { name: "Assumptions" }),
    ).toBeInTheDocument();
  });

  it("offers the scenarios kept in the header, the one open chosen and the decided ones apart", async () => {
    vi.mocked(getScenario).mockResolvedValue("Retire early");
    vi.mocked(getScenarios).mockResolvedValue({
      adopted: ["Sabbatical year"],
      open: ["Move house", "Retire early"],
      rejected: [],
    });

    render(await Dashboard());

    const menu = screen.getByRole("combobox", { name: "Scenario" });

    expect(menu).toHaveValue("branch:Retire early");
    expect(
      within(menu)
        .getAllByRole("option")
        .map(({ textContent }) => textContent)
        .slice(0, 3),
    ).toStrictEqual(["Household", "Move house", "Retire early"]);
    expect(
      within(menu).getByRole("group", { name: "Made the household" }),
    ).toHaveTextContent("Sabbatical year");
  });

  // The household open, so nothing to set it against.
  it("reads the household alone, and draws no line beside it, while no scenario is open", async () => {
    render(await Dashboard());

    expect(getBaseline).not.toHaveBeenCalled();
    expect(
      screen.queryAllByText(
        (_content, element) =>
          element?.classList.contains("recharts-line") === true,
        { suggest: false },
      ),
    ).toHaveLength(0);
  });

  // A scenario open, set against the household retiring three years
  // later: the net worth tile carries a delta, and the chart draws the
  // household's line.
  it("reads the household while a scenario is open, and sets the scenario against it", async () => {
    vi.mocked(getScenario).mockResolvedValue("Retire early");
    vi.mocked(getScenarios).mockResolvedValue({
      ...none,
      open: ["Retire early"],
    });
    vi.mocked(getBaseline).mockResolvedValue({
      ...household,
      plan: retiringAt(retiring, 64),
    });

    render(await Dashboard());

    expect(getBaseline).toHaveBeenCalledOnce();
    expect(
      screen.getAllByText(
        (_content, element) =>
          element?.classList.contains("recharts-line") === true,
        { suggest: false },
      ),
    ).toHaveLength(1);
    expect(screen.getAllByText(/^[+−]£[\d,]+$/)).not.toHaveLength(0);
  });

  // The first tile reads the plan at retirement to begin with, and the
  // chance of success follows it, before the caller's.
  it("follows the header with the three dashboard tiles, the chance of success second", async () => {
    render(await Dashboard());

    for (const label of [
      "At Retirement",
      "Net worth at 91",
      "Chance of success",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(
      screen
        .getAllByText(
          (_content, element) => element?.hasAttribute("data-tone") === true,
          { suggest: false },
        )
        .map(({ textContent }) => textContent.startsWith("Chance")),
    ).toStrictEqual([false, true, false, false, false]);
  });

  // The first million and financial independence are reached when
  // conditions hold, and are tiled; the two reached at an age are
  // chips on the chart and no tile, so the caption every tile carries
  // while there is nothing to draw is written three times, once for
  // the chance and once for each of the two.
  it("hands the store's milestones to the chance of success, which tiles each reached when conditions hold", async () => {
    render(await Dashboard());

    for (const { name } of milestones.slice(2)) {
      expect(screen.getByText(name)).toHaveClass("label");
    }
    expect(
      screen.getAllByText("No spread to draw the futures from"),
    ).toHaveLength(3);
  });

  // The household before anything is saved has no CMA, so the tile has
  // no spread to draw the futures at, and says so.
  it("hands the store's spread to the chance of success, which says when there is none", async () => {
    render(await Dashboard());

    expect(
      screen.getAllByText("No spread to draw the futures from"),
    ).not.toHaveLength(0);
  });

  // A phone keeps the two the plan is steered by, in one row, and
  // leaves the net worth to a wider screen.
  it("keeps the milestone tile and the chance of success on a phone, and no other tile", async () => {
    render(await Dashboard());

    // A tile is the card that carries a tone, which the chart's does not,
    // though its chips name the retirement too.
    const tileOf = (label: string): HTMLElement =>
      screen.getByText(
        (_content, element) =>
          element?.hasAttribute("data-tone") === true &&
          element.textContent.startsWith(label),
      );

    expect(tileOf("At Retirement")).not.toHaveClass("max-sm:hidden");
    expect(tileOf("Chance of success")).not.toHaveClass("max-sm:hidden");
    expect(tileOf("Net worth at 91")).toHaveClass("max-sm:hidden");
    for (const { name } of milestones.slice(2)) {
      expect(tileOf(name)).toHaveClass("max-sm:hidden");
    }
  });

  // The chart counts the plan's liquidity to begin with, so it draws
  // each account the store holds but the home: the pension, the ISA and
  // the current account, and the mortgage owed, and the pension again in
  // outline for the years before it can be drawn. Retirement is named
  // twice, by the tile and by its chip, among the household's
  // milestones, and the age reads the plan's.
  it("follows the tiles with the store's projection and its milestones to choose from, retirement chosen", async () => {
    render(await Dashboard());

    expect(screen.getByRole("application")).toHaveClass("recharts-surface");
    expect(
      screen.getAllByText(
        (_content, element) =>
          element?.classList.contains("recharts-bar") === true,
        { suggest: false },
      ),
    ).toHaveLength(5);
    expect(screen.getByText("At Retirement")).toBeInTheDocument();
    expect(screen.getByText("Net worth · 2053 · age 61")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button", { pressed: false })
        .map(({ textContent }) => textContent),
    ).toStrictEqual(["Kids leave home 2040", "Downsize 2059"]);
    expect(
      screen.getByRole("button", { name: "Retirement 2053", pressed: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Retirement age" }),
    ).toHaveAccessibleDescription("Last working year 2052");
  });
});
