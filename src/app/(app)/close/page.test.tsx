import type { RenderResult } from "@testing-library/react";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRouter } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Household, Kept } from "@/data/household";
import type { PortfolioFeed } from "@/data/portfolio";
import type { KeptPoint } from "@/data/progress";
import type { Portfolio, Target, Targets } from "@/data/targets";
import type { KeptClose, Landed, Landing } from "@/lib/landed";
import type { Moved } from "@/lib/moved";

import { closeBalances } from "@/actions/accounts";
import { TrackRecord } from "@/components/app/organisms/track-record";
import { soundKept } from "@/data/household";
import { kept } from "@/data/household.fixture";
import { house, houseLoan } from "@/data/houses.fixture";
import { risenBy } from "@/data/plan";
import { points } from "@/data/progress.fixture";
import { portfolios, targets } from "@/data/targets.fixture";
import { Refusal, refused, saved } from "@/lib/answer";
import { landedSince } from "@/lib/landed";
import { formatGbp } from "@/lib/money";
import { movedOver, movedSince, standingOf } from "@/lib/moved";
import {
  getClosesBack,
  getHousehold,
  getOpened,
  getSinceClose,
} from "@/store/household";
import { getPortfolioFeed } from "@/store/portfolio";
import { bySlot } from "@/test/dom";

import { CloseScreen } from "./close-screen";
import Close, { metadata } from "./page";

const replace = vi.fn<ReturnType<typeof useRouter>["replace"]>();

// The stored owned portfolio feed shape returned by getPortfolioFeed.
type OwnedFeed = NonNullable<Awaited<ReturnType<typeof getPortfolioFeed>>>;

// The reference target allocation with portfolios initialized, matching
// a synced owned portfolio file.
const syncedTargets: Targets = { ...targets, portfolios: [] };
const syncedKept: Kept = { ...kept, targets: syncedTargets };
const householdCache = new WeakMap<Kept, Household>();

function householdOf(held: Kept): Household {
  const cached = householdCache.get(held);
  if (cached !== undefined) {
    return cached;
  }
  const computed = soundKept(held).household;
  householdCache.set(held, computed);
  return computed;
}

function resolvedOf(overrides: Partial<Household>): Household {
  return { ...householdOf(syncedKept), ...overrides };
}

// The reference household as the close of July 2026 left it.
const july: Kept = {
  ...kept,
  asOf: { month: 6, year: 2026 },
  points: kept.points.slice(0, -1),
};

// What moved the reference household since July's close, invented: the
// owner, born in 1992, expected to retire in 2053, at 61, with £600,000
// liquid then; the balances £2,140 ahead of the £900,000 expected, one
// left unchecked; then the rates and the household's own changes, the
// stocks rate and the glide path, an expense line and the accounts.
const moved: Moved = {
  age: 61,
  balances: {
    actual: [],
    expected: 900_000,
    moved: 3000,
    now: 902_140,
    paid: 1500,
    planned: 1500,
    stood: 897_640,
    unchecked: 1,
  },
  changes: ["accounts", "schedule"],
  expected: { liquid: 600_000, retired: 2053 },
  fixed: 61,
  invested: 1250,
  months: 1,
  now: { liquid: 590_500, retired: 2053 },
  rates: ["glide", "rates", "cma"],
  steps: [
    { groups: ["balances"], standing: { liquid: 605_000, retired: 2053 } },
    { groups: ["rates"], standing: { liquid: 580_000, retired: 2053 } },
    { groups: ["changes"], standing: { liquid: 590_500, retired: 2053 } },
  ],
};

const minimalMoved: Moved = {
  ...moved,
  balances: { ...moved.balances, now: 900_000, unchecked: 0 },
  invested: 0,
  now: moved.expected,
  steps: [],
};

// Where the invested balances landed since July's close, invented: a
// month on, in the middle half of its futures, above 46% of them, the
// ISA paid £300 more than the plan paid it, as Portfolio Performance
// says, and one of three invested balances left out.
const landed: Landed = {
  actual: 190_412,
  asOf: { month: 6, year: 2026 },
  bands: {
    bottomQuarter: 185_600,
    bottomTenth: 180_400,
    middle: 191_250,
    topQuarter: 196_800,
    topTenth: 202_100,
  },
  beyond: 300,
  isDrawing: false,
  left: 1,
  months: 1,
  paidBy: ["Stocks & shares ISA"],
  read: 2,
  share: 0.46,
};

// Where the plan stands now, invented: its owner retiring at 61 with
// £600,000 liquid then.
const atSixtyOne = { age: 61, liquid: 600_000, retires: 61 };

// The closes kept in the year before August's as reads already
// answered: none, and July's. Each is marked the way React marks a
// promise it has seen settle, so the card draws from it at once, as the
// request's boundary does once the read is in, rather than suspending
// inside a render the test cannot await.
const noCloses: readonly KeptClose[] = [];
const unclosed = Object.assign(Promise.resolve(noCloses), {
  status: "fulfilled",
  value: noCloses,
});
const julyCloses: readonly KeptClose[] = [
  { before: saved(soundKept(july)), month: july.asOf },
];
const julyClosed = Object.assign(Promise.resolve(julyCloses), {
  status: "fulfilled",
  value: julyCloses,
});

// The bars beneath the rows of what moved, top to bottom, each the place
// and width of a step's bar, where it has one, and its pin's place.
function bars(box?: HTMLElement): string[][] {
  const table =
    box === undefined
      ? screen.getByRole("table", { name: "What moved the plan, worked out" })
      : within(box).getByRole("table", {
          name: "What moved the plan, worked out",
        });
  return within(table)
    .queryAllByText(bySlot("step-bar"), { suggest: false })
    .map((bar) => [
      ...within(bar)
        .queryAllByText(bySlot("step-bar-fill"), { suggest: false })
        .map(({ style }) => `${style.left} ${style.width}`),
      within(bar).getByText(bySlot("step-bar-pin")).style.left,
    ]);
}

// The caption of what moved.
function caption(
  region: HTMLElement = screen.getByRole("region", { name: "What moved" }),
): null | string {
  return within(region).getByText(/^Since the close of/u).textContent;
}

// The line beneath a row of what moved, which describes its name.
function detail(name: string, box?: HTMLElement): HTMLElement {
  return (box === undefined ? screen : within(box)).getByRole("rowheader", {
    name,
  });
}

// A stored owned portfolio feed consistent with syncedTargets, fresh
// for August 2026's close by default.
function feedOf({
  accounts = { cash: [], securities: [] },
  categories = syncedTargets.categories,
  latestQuoteDate = "2026-08-25",
  latestTransactionDate = "2026-08-24",
  portfolios: held = [],
  savedOn = "2026-08-25",
  targets: answer,
}: {
  readonly accounts?: PortfolioFeed["accounts"];
  readonly categories?: readonly Target[];
  readonly latestQuoteDate?: null | string;
  readonly latestTransactionDate?: null | string;
  readonly portfolios?: readonly Portfolio[];
  readonly savedOn?: string;
  readonly targets?: PortfolioFeed["targets"];
} = {}): OwnedFeed {
  return {
    feed: {
      accounts,
      handoff: { securitiesAccounts: [], securitiesByCategory: {} },
      latestQuoteDate,
      latestTransactionDate,
      targets: answer ?? saved({ categories, portfolios: held }),
    },
    fileName: "plan.portfolio",
    savedOn,
    version: 1,
  };
}

// The card where the invested balances landed, once it is drawn: its
// caption, where it has one, and its lines.
function landing(): {
  readonly caption: null | string;
  readonly lines: readonly (null | string)[];
} {
  const card = screen.getByRole("region", {
    name: "Where the invested balances landed",
  });
  return {
    caption:
      within(card).queryByText(/^Since the close of/u)?.textContent ?? null,
    lines: within(card)
      .getAllByRole("paragraph")
      .map((line) => line.textContent),
  };
}

// The links of the trades' card, each its name and where it goes.
function links(
  card: HTMLElement = screen.getByRole("region", { name: "Trades" }),
): (null | string)[][] {
  return within(card)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
}

// The reference household with the note given on its latest point,
// August's.
function notedOn(note: string): Kept {
  return {
    ...syncedKept,
    points: syncedKept.points.map((point, index) =>
      index === syncedKept.points.length - 1 ? { ...point, note } : point,
    ),
  };
}

// The notes beneath what moved.
function notes(
  region: HTMLElement = screen.getByRole("region", { name: "What moved" }),
): (null | string)[] {
  return within(region)
    .getAllByRole("paragraph")
    .map((note) => note.textContent);
}

// The month end at the address given on the day given, over the
// household given, as the store reads it, with a scenario open where one
// is named, the owned portfolio feed as given, the close before the
// latest as given, and the closes kept in the year before the latest as
// given, read once the page is drawn.
async function renderClose({
  address = {},
  closes = unclosed,
  day = "2026-09-15",
  household = syncedKept,
  portfolio,
  resolved,
  scenario = null,
  since = { balances: null, before: saved(july), now: kept },
}: {
  readonly address?: Record<string, string>;
  readonly closes?: Promise<readonly KeptClose[]>;
  readonly day?: string;
  readonly household?: Kept;
  readonly portfolio?: null | OwnedFeed;
  readonly resolved?: Household;
  readonly scenario?: null | string;
  readonly since?: Awaited<ReturnType<typeof getSinceClose>>;
} = {}): Promise<RenderResult> {
  vi.useFakeTimers({ now: new Date(`${day}T12:00:00Z`), toFake: ["Date"] });
  vi.mocked(getHousehold).mockResolvedValue(resolved ?? householdOf(household));
  vi.mocked(getOpened).mockResolvedValue(
    scenario === null ? null : { isKept: true, name: scenario },
  );
  vi.mocked(getSinceClose).mockResolvedValue(since);
  vi.mocked(getClosesBack).mockReturnValue(closes);
  if (portfolio !== undefined) {
    vi.mocked(getPortfolioFeed).mockResolvedValue(portfolio);
  }
  const page = await Close({ searchParams: Promise.resolve(address) });
  return render(page);
}

// The rows of what moved, each its name and its figures.
function rows(box?: HTMLElement): (null | string)[][] {
  const table =
    box === undefined
      ? screen.getByRole("table", { name: "What moved the plan, worked out" })
      : within(box).getByRole("table", {
          name: "What moved the plan, worked out",
        });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => [
      within(row).getByRole("rowheader").textContent,
      ...within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ]);
}

// The lines of the trades' card.
function trades(
  card: HTMLElement = screen.getByRole("region", { name: "Trades" }),
): (null | string)[] {
  return within(card)
    .getAllByRole("paragraph")
    .map((line) => line.textContent);
}

// Where the header's link to update the balances goes.
function updating(): null | string {
  return within(screen.getByRole("banner"))
    .getByRole("link", { name: "Update balances" })
    .getAttribute("href");
}

// Reference categories with a new unmapped category carved out of the
// first category's share, triggering holdWhileLive under CMA rates.
function withUnmappedCategory(
  categories: readonly Target[],
): readonly Target[] {
  const [first, ...rest] = categories;
  if (first === undefined) {
    return categories;
  }
  return [
    { ...first, share: first.share - 0.05 },
    ...rest,
    {
      classes: ["Equity"],
      id: "unmapped-small-cap",
      isImplemented: true,
      name: "Global small cap",
      share: 0.05,
      value: 1000,
    },
  ];
}

describe("Close", () => {
  beforeEach(() => {
    vi.mocked(getPortfolioFeed).mockResolvedValue(feedOf());
    vi.mocked(movedSince).mockReturnValue(moved);
    vi.mocked(landedSince).mockReturnValue({ landed: null, passed: [] });
    vi.mocked(standingOf).mockReturnValue(atSixtyOne);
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

  afterEach(() => {
    vi.useRealTimers();
  });

  it("titles the page by its label in the navigation", () => {
    expect(metadata).toStrictEqual({ title: "Month end" });
  });

  // August's point is the latest, and on the fifteenth of September
  // August is the month cut last.
  it("says what moved the plan since the close before, under a title that gives the answer", async () => {
    await renderClose();

    expect(screen.getByText("Sect. VII · Month end")).toHaveClass("label");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August closed £2,140 ahead of plan; retirement still at 61",
    );
    expect(
      screen.getByText(
        "Mostly rates and their sources · September closes from 25 September",
      ),
    ).toBeInTheDocument();
    expect(movedSince).toHaveBeenCalledExactlyOnceWith(july, kept);
    expect(updating()).toBe("/close?update");

    const balances = screen.getByRole("region", {
      name: "Balances on 25 Aug 2026",
    });
    expect(within(balances).getByText("Sect. VII.i")).toHaveClass("label");
    expect(
      screen.queryByRole("region", { name: "Sources" }),
    ).not.toBeInTheDocument();
    expect(
      within(balances).getByText("1 balance left as it stood"),
    ).toBeInTheDocument();
    expect(
      within(balances)
        .getAllByRole("listitem")
        .map((step) => step.textContent),
    ).toStrictEqual([
      "As the balances stood24 Jul 2026£897,640",
      "Paid in£1,500",
      "MovedMarkets, interest and the unexpected£3,000",
    ]);
    expect(within(balances).getByText("£902,140")).toBeInTheDocument();

    const what = screen.getByRole("region", { name: "What moved" });
    expect(caption(what)).toBe(
      "Since the close of July 2026, taking the balances first, then the rates, then your changes",
    );
    expect(
      within(what).getByRole("columnheader", { name: "Liquid at 61" }),
    ).toBeInTheDocument();
    expect(rows(what)).toStrictEqual([
      ["As the month end expected", "61", "£600,000"],
      ["Balances against the plan", "Unchanged", "+£5,000"],
      ["Rates and their sources", "Unchanged", "−£25,000"],
      ["Your changes", "Unchanged", "+£10,500"],
      ["Now", "61", "£590,500"],
    ]);
    expect(
      detail("As the month end expected", what),
    ).toHaveAccessibleDescription(
      "July 2026's balances carried 1 month on as the plan expected",
    );
    expect(
      detail("Balances against the plan", what),
    ).toHaveAccessibleDescription(
      "£2,140 above what was expected · £1,500 paid in · £3,000 moved · 1 balance left unchecked",
    );
    expect(detail("Rates and their sources", what)).toHaveAccessibleDescription(
      "Rates typed, BlackRock CMA · Glide path",
    );
    expect(detail("Your changes", what)).toHaveAccessibleDescription(
      "Accounts, Income & expenses",
    );
    expect(notes(what)).toStrictEqual([
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
      "Each bar runs from where the row above left the liquid worth at 61 to the dot where its own row leaves it, on a scale from the lowest it reaches, £580,000, to the highest, £605,000.",
    ]);
    // £580,000 to £605,000: the expected £600,000 at 80%, then each step
    // from where the row above left it to its own pin, and now at 42%.
    expect(bars(what)).toStrictEqual([
      ["80%"],
      ["80% 20%", "100%"],
      ["0% 100%", "0%"],
      ["0% 42%", "42%"],
      ["42%"],
    ]);

    const tradesCard = screen.getByRole("region", { name: "Trades" });
    expect(trades(tradesCard)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
    ]);
    expect(links(tradesCard)).toStrictEqual([
      ["Work out trades for £1,250", "/cogitator?amount=1250&from=2026-08"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  // Of the £1,500 paid in, what Portfolio says was paid into the ISA
  // and the pension stands in for the plan's £1,800.
  it("says what was paid in against what the plan paid, and which accounts Portfolio said it of", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      balances: {
        ...moved.balances,
        actual: ["Stocks & shares ISA", "Workplace pension"],
        planned: 1800,
      },
    });
    await renderClose();

    expect(
      within(screen.getByRole("region", { name: "Balances on 25 Aug 2026" }))
        .getAllByRole("listitem")
        .map((step) => step.textContent),
    ).toContain(
      "Paid in£1,800 planned · Stocks & shares ISA, Workplace pension from Portfolio£1,500",
    );
    expect(detail("Balances against the plan")).toHaveAccessibleDescription(
      "£2,140 above what was expected · £1,500 paid in against £1,800 planned · £3,000 moved · 1 balance left unchecked",
    );
  });

  // The fixture's ISA and brokerage account hold cash uninvested, and
  // its pension none; its allocation lists only the brokerage account.
  it("offers trades for the cash each account the allocation lists holds uninvested, in that account", async () => {
    await renderClose({
      portfolio: feedOf({ portfolios }),
      resolved: resolvedOf({ targets: { ...targets, portfolios } }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "The portfolio holds £1,830 in Stocks & shares ISA, £64 in Brokerage uninvested.",
    ]);
    expect(links(card)).toStrictEqual([
      [
        "Work out trades for £64 in Brokerage",
        "/cogitator?account=Brokerage&amount=64&from=2026-08",
      ],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  it("offers what the plan paid in where the file gave no account's cash", async () => {
    await renderClose({
      portfolio: feedOf({ portfolios: [] }),
      resolved: resolvedOf({ targets: { ...targets, portfolios: [] } }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
    ]);
    expect(links(card)).toStrictEqual([
      ["Work out trades for £1,250", "/cogitator?amount=1250&from=2026-08"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  it("offers what the plan paid in when CloseScreen receives synced targets without portfolio cash records", () => {
    render(
      <CloseScreen
        closes={null}
        household={householdOf(kept)}
        isInScenario={false}
        isUpdating={false}
        month={{ month: 7, year: 2026 }}
        portfolio={{
          kind: "synced",
          latestQuoteDate: "2026-08-25",
          latestTransactionDate: "2026-08-24",
          savedOn: "2026-08-25",
          targets,
        }}
        since={{ balances: null, before: saved(july), now: kept }}
        today="2026-09-15"
      />,
    );

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
    ]);
    expect(links(card)).toStrictEqual([
      ["Work out trades for £1,250", "/cogitator?amount=1250&from=2026-08"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  // An allocation read before the accounts holding each category were.
  it("offers no account's cash in trades where the allocation lists no account", async () => {
    const withoutAccounts = targets.categories.map(
      ({ classes, id, isImplemented, name, share, value }) => ({
        classes,
        id,
        isImplemented,
        name,
        share,
        value,
      }),
    );
    await renderClose({
      portfolio: feedOf({ categories: withoutAccounts, portfolios }),
      resolved: resolvedOf({
        targets: { ...targets, categories: withoutAccounts, portfolios },
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toContain(
      "The portfolio holds £1,830 in Stocks & shares ISA, £64 in Brokerage uninvested.",
    );
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  it("offers no account's cash where none holds any uninvested", async () => {
    const zeroCash = portfolios.map((each) => ({ ...each, cash: 0 }));
    await renderClose({
      portfolio: feedOf({ portfolios: zeroCash }),
      resolved: resolvedOf({ targets: { ...targets, portfolios: zeroCash } }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toContain("The portfolio holds no cash uninvested.");
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  // File saved before August's cut whose quotes reach the cut advances
  // importedOn on sync, so pre-cut household targets are unsynced.
  it("asks to sync when cut-day quotes outdate pre-cut saved targets even if the file was saved before the cut", async () => {
    await renderClose({
      portfolio: feedOf({
        latestQuoteDate: "2026-08-25",
        latestTransactionDate: "2026-08-24",
        portfolios,
        savedOn: "2026-08-24",
      }),
      resolved: resolvedOf({
        targets: { ...targets, importedOn: "2026-08-24", portfolios },
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "Sync the latest portfolio file before working out trades.",
    ]);
    expect(
      within(card).getByRole("button", { name: "Sync from Portfolio" }),
    ).toBeEnabled();
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  // File saved on August's cut whose quotes and transactions both
  // predate the cut is stale and keeps matching pre-cut targets without
  // reporting a false sync mismatch.
  it("treats a cut-day save with pre-cut quotes and transactions as stale rather than unsynced", async () => {
    await renderClose({
      portfolio: feedOf({
        latestQuoteDate: "2026-08-24",
        latestTransactionDate: "2026-08-20",
        portfolios,
        savedOn: "2026-08-25",
      }),
      resolved: resolvedOf({
        targets: { ...targets, importedOn: "2026-08-20", portfolios },
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "Quotes to 24 Aug 2026 · Last transaction 20 Aug 2026. Update on Portfolio for 25 Aug 2026 first.",
    ]);
    expect(
      within(card).queryByRole("button", { name: "Sync from Portfolio" }),
    ).not.toBeInTheDocument();
    expect(links(card)).toStrictEqual([
      ["Update on Portfolio", "/portfolio"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  it("guides to upload a portfolio file on Portfolio when none is stored", async () => {
    await renderClose({ portfolio: null });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "Upload a portfolio file on Portfolio first.",
    ]);
    expect(links(card)).toStrictEqual([
      ["Upload on Portfolio", "/portfolio"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  it("shows a caution and links to Portfolio when the portfolio file's targets cannot be read", async () => {
    await renderClose({
      portfolio: feedOf({
        targets: refused(
          "The file has no Asset Allocation taxonomy, only none",
        ),
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });
    const caution = within(card).getByRole("note");

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
    ]);
    expect(caution).toHaveTextContent("Portfolio targets could not be read");
    expect(caution).toHaveTextContent(
      "The file has no Asset Allocation taxonomy, only none",
    );
    expect(links(card)).toStrictEqual([
      ["Open Portfolio", "/portfolio"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  // September closed, on the fifteenth of October, over a portfolio
  // file whose quotes stop at 25 August, before September's cut.
  it("asks to update on Portfolio where the file's quotes are before the month closed was cut", async () => {
    await renderClose({
      day: "2026-10-15",
      resolved: resolvedOf({
        points: [
          ...kept.points,
          ...kept.points
            .slice(-1)
            .map((point) => ({ ...point, month: { month: 8, year: 2026 } })),
        ],
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in September 2026.",
      "Quotes to 25 Aug 2026 · Last transaction 24 Aug 2026. Update on Portfolio for 25 Sep 2026 first.",
    ]);
    expect(links(card)).toStrictEqual([
      ["Update on Portfolio", "/portfolio"],
      ["Choose an amount", "/cogitator"],
    ]);
  });

  it("asks to sync the portfolio file where no targets are saved yet, over the months since the close before", async () => {
    vi.mocked(movedSince).mockReturnValue({ ...moved, months: 3 });
    await renderClose({ resolved: resolvedOf({ targets: null }) });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in the 3 months to August 2026.",
      "Sync the latest portfolio file before working out trades.",
    ]);
    expect(
      within(card).getByRole("button", { name: "Sync from Portfolio" }),
    ).toBeEnabled();
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  it("asks to sync when the fresh portfolio file's categories differ from the household's saved targets", async () => {
    await renderClose({
      portfolio: feedOf({
        categories: syncedTargets.categories.map((category, index) =>
          index === 0 ? { ...category, value: category.value + 500 } : category,
        ),
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "Sync the latest portfolio file before working out trades.",
    ]);
    expect(
      within(card).getByRole("button", { name: "Sync from Portfolio" }),
    ).toBeEnabled();
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  it("asks to sync when the file was saved on or after the month's cut while saved targets predate it", async () => {
    await renderClose({
      portfolio: feedOf({ savedOn: "2026-08-25" }),
      resolved: resolvedOf({
        targets: { ...syncedTargets, importedOn: "2026-08-20" },
      }),
    });

    const card = screen.getByRole("region", { name: "Trades" });

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
      "Sync the latest portfolio file before working out trades.",
    ]);
    expect(
      within(card).getByRole("button", { name: "Sync from Portfolio" }),
    ).toBeEnabled();
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  it("disables Sync from Portfolio with a caution when live CMA rates block syncing an unmapped category", async () => {
    await renderClose({
      portfolio: feedOf({
        categories: withUnmappedCategory(syncedTargets.categories),
      }),
      resolved: resolvedOf({ rateSet: "cma" }),
    });

    const card = screen.getByRole("region", { name: "Trades" });
    const syncButton = within(card).getByRole("button", {
      name: "Sync from Portfolio",
    });
    const caution = within(card).getByRole("note");

    expect(trades(card)).toStrictEqual([
      "The plan paid £1,250 into the ISAs and GIA in August 2026.",
    ]);
    expect(caution).toHaveTextContent("Target allocation could not be synced");
    expect(caution).toHaveTextContent(
      /this allocation cannot be synced while the plan runs on the CMA's rates/u,
    );
    expect(syncButton).toBeDisabled();
    expect(syncButton).toHaveAccessibleDescription(
      /this allocation cannot be synced while the plan runs on the CMA's rates/u,
    );
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  // Nothing moved: the title says the month went to plan, the meta line
  // only when the next close is due, the worksheet the expected standing
  // and the same now, and nothing was paid in to trade.
  it("says the month went to plan where nothing moved it", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      balances: { ...moved.balances, now: 900_000, unchecked: 0 },
      invested: 0,
      now: moved.expected,
      steps: [],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });
    const card = screen.getByRole("region", { name: "Trades" });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August went to plan; retirement still at 61",
    );
    expect(
      screen.getByText("September closes from 25 September"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/left as it stood$/)).not.toBeInTheDocument();
    expect(rows(what).map(([name]) => name)).toStrictEqual([
      "As the month end expected",
      "Now",
    ]);
    expect(caption(what)).toBe("Since the close of July 2026");
    expect(bars(what)).toStrictEqual([]);
    expect(trades(card)).toStrictEqual([
      "The plan paid nothing into the ISAs and GIA in August 2026.",
    ]);
    expect(links(card)).toStrictEqual([["Choose an amount", "/cogitator"]]);
  });

  // The balances behind plan and folded into the changes, with nothing
  // left unchecked.
  it("says how far the balances closed behind plan, and names the groups a step took together", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      balances: { ...moved.balances, now: 898_000, unchecked: 0 },
      steps: [
        {
          groups: ["balances", "changes"],
          standing: { liquid: 590_500, retired: 2053 },
        },
      ],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August closed £2,000 behind plan; retirement still at 61",
    );
    expect(rows(what)[1]).toStrictEqual([
      "Balances against the plan and your changes",
      "Unchanged",
      "−£9,500",
    ]);
    expect(
      detail("Balances against the plan and your changes", what),
    ).toHaveAccessibleDescription(
      "£2,000 below what was expected · £1,500 paid in · £3,000 moved · Accounts, Income & expenses",
    );
    expect(caption(what)).toBe("Since the close of July 2026");
    expect(bars(what)).toStrictEqual([]);
  });

  // The balances and the rates each moved the plan, but by nothing, as
  // a rename does: the walk spans nothing, so no bar has a scale.
  it("draws no bar where every step moved the liquid worth by nothing", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      now: moved.expected,
      steps: [
        { groups: ["balances"], standing: moved.expected },
        { groups: ["rates"], standing: moved.expected },
      ],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });

    expect(rows(what).slice(1, -1)).toStrictEqual([
      ["Balances against the plan", "Unchanged", "£0"],
      ["Rates and their sources", "Unchanged", "£0"],
    ]);
    expect(caption(what)).toBe("Since the close of July 2026");
    expect(bars(what)).toStrictEqual([]);
    expect(notes(what)).toStrictEqual([
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
    ]);
  });

  it.each([
    [
      2052,
      "A year sooner",
      "August's close brought retirement a year sooner, to 60",
    ],
    [
      2056,
      "3 years later",
      "August's close brought retirement 3 years later, to 64",
    ],
    [null, "Now never", "August's close put retirement out of reach"],
  ] as const)(
    "says how far the close moved the retirement, to %s",
    async (retired, step, title) => {
      vi.mocked(movedSince).mockReturnValue({
        ...moved,
        now: { liquid: 590_500, retired },
        steps: [
          { groups: ["balances"], standing: { liquid: 590_500, retired } },
        ],
      });
      await renderClose();

      const what = screen.getByRole("region", { name: "What moved" });

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        title,
      );
      expect(rows(what)[1]?.[1]).toBe(step);
      expect(bars(what)).toStrictEqual([]);
      expect(notes(what)).toStrictEqual([
        "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
        "Where a row moves retirement, the liquid worth is still read at 61, so that row's figure also takes in the drawing on the savings starting sooner, later or not at all.",
      ]);
    },
  );

  // Never retiring, the month end expected the plan to run to 91, and it
  // has since been cut to end at 85, where every row is read.
  it("says every row is read where the plan now ends, before the end the month end expected", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      age: 85,
      expected: { liquid: 600_000, retired: null },
      fixed: 91,
      now: { liquid: 640_000, retired: null },
      steps: [
        { groups: ["balances"], standing: { liquid: 640_000, retired: null } },
        { groups: ["changes"], standing: { liquid: 640_000, retired: null } },
      ],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });

    expect(
      within(what).getByRole("columnheader", { name: "Liquid at 85" }),
    ).toBeInTheDocument();
    expect(notes(what)).toStrictEqual([
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
      "The month end expected the plan to run to 91, but it now ends at 85, so every row reads the liquid worth at 85.",
      "Each bar runs from where the row above left the liquid worth at 85 to the dot where its own row leaves it, on a scale from the lowest it reaches, £600,000, to the highest, £640,000.",
    ]);
  });

  // The month end expected retirement at 61, in 2053, and the plan has
  // since been cut to end at 58, with retirement moved to 55.
  it("says every row is read where the plan now ends, before the retirement the month end expected", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      age: 58,
      fixed: 61,
      now: { liquid: 450_000, retired: 2047 },
      steps: [
        { groups: ["balances"], standing: { liquid: 610_000, retired: 2053 } },
        { groups: ["changes"], standing: { liquid: 450_000, retired: 2047 } },
      ],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });

    expect(
      within(what).getByRole("columnheader", { name: "Liquid at 58" }),
    ).toBeInTheDocument();
    expect(notes(what)).toStrictEqual([
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
      "The month end expected retirement at 61, but the plan now ends at 58, so every row reads the liquid worth at 58.",
      "Each bar runs from where the row above left the liquid worth at 58 to the dot where its own row leaves it, on a scale from the lowest it reaches, £450,000, to the highest, £610,000.",
      "Where a row moves retirement, the liquid worth is still read at 58, so that row's figure also takes in the drawing on the savings starting sooner, later or not at all.",
    ]);
  });

  // The month end expected retirement at an invented 30, in 2022, before
  // the plan starts at 34, where every row is read; the balances moved
  // the worth alone.
  it("says every row is read where the plan starts, after the retirement the month end expected", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      age: 34,
      expected: { liquid: 112_000, retired: 2022 },
      fixed: 30,
      now: { liquid: 122_000, retired: 2022 },
      steps: [
        { groups: ["balances"], standing: { liquid: 122_000, retired: 2022 } },
      ],
    });
    await renderClose();

    const what = screen.getByRole("region", { name: "What moved" });

    expect(
      within(what).getByRole("columnheader", { name: "Liquid at 34" }),
    ).toBeInTheDocument();
    expect(rows(what)[0]).toStrictEqual([
      "As the month end expected",
      "30",
      "£112,000",
    ]);
    expect(notes(what)).toStrictEqual([
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
      "The month end expected retirement at 30, but the plan starts at 34, so every row reads the liquid worth at 34.",
    ]);
  });

  it("says where a retirement out of reach came within it, and where it stays out", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      expected: { liquid: 600_000, retired: null },
      now: { liquid: 590_500, retired: 2055 },
      steps: [
        { groups: ["changes"], standing: { liquid: 590_500, retired: 2055 } },
      ],
    });
    await renderClose();

    const tableRows = rows();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August's close brought retirement within reach, at 63",
    );
    expect(tableRows[0]).toStrictEqual([
      "As the month end expected",
      "Never",
      "£600,000",
    ]);
    expect(tableRows[1]?.[1]).toBe("Now at 63");
  });

  it("says a retirement still out of reach", async () => {
    vi.mocked(movedSince).mockReturnValue({
      ...moved,
      expected: { liquid: 600_000, retired: null },
      now: { liquid: 590_500, retired: null },
    });
    await renderClose();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August closed £2,140 ahead of plan; retirement still out of reach",
    );
  });

  // August's point keeps an invented note: it is read back beneath the
  // balances August's close set, after what they come to.
  it("reads the note the month closed keeps back beneath its balances", async () => {
    await renderClose({
      resolved: resolvedOf({
        points: notedOn("Boiler replaced from savings").points,
      }),
    });

    expect(
      within(screen.getByRole("region", { name: "Balances on 25 Aug 2026" }))
        .getAllByRole("paragraph")
        .map(({ textContent }) => textContent),
    ).toStrictEqual([
      "As the balances stand on 25 Aug 2026£902,140",
      "Your note: Boiler replaced from savings",
    ]);
  });

  it("draws nothing beneath the balances where the month closed keeps no note", async () => {
    await renderClose();

    expect(
      within(
        screen.getByRole("region", { name: "Balances on 25 Aug 2026" }),
      ).queryByText("Your note"),
    ).not.toBeInTheDocument();
  });

  // August is the household's first close, so nothing is compared: the
  // note is read back beneath why.
  it("reads the note back beneath why there is nothing to compare with", async () => {
    await renderClose({
      resolved: resolvedOf({
        points: notedOn("Boiler replaced from savings").points,
      }),
      since: null,
    });

    expect(
      within(screen.getByRole("region", { name: "What moved" }))
        .getAllByRole("paragraph")
        .map(({ textContent }) => textContent)
        .at(-1),
    ).toBe("Your note: Boiler replaced from savings");
  });

  // Opened again on August, the worksheet's note opens on the one kept.
  it("opens the worksheet's note on the note the month closed keeps while the balances are updated", async () => {
    await renderClose({
      address: { update: "" },
      resolved: resolvedOf({
        accounts: [],
        points: notedOn("Boiler replaced from savings").points,
      }),
    });

    expect(screen.getByRole("textbox", { name: "Note" })).toHaveValue(
      "Boiler replaced from savings",
    );
  });

  it("says there is nothing to compare with before a close before the latest is kept", async () => {
    await renderClose({ since: null });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August is closed",
    );
    expect(
      screen.getByText("September closes from 25 September"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "What moved" })).getByText(
        "What moved shows from the next close, once there is a close before it to compare with.",
      ),
    ).toBeInTheDocument();
    expect(movedSince).not.toHaveBeenCalled();
    expect(updating()).toBe("/close?update");
    expect(getClosesBack).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", {
        name: "Where the invested balances landed",
      }),
    ).not.toBeInTheDocument();
  });

  // An earlier month closed again since August's close took the
  // balances back to July's, the month of the close compared with.
  it("says there is nothing to compare with where the balances have been closed back onto the close before", async () => {
    await renderClose({
      since: {
        balances: null,
        before: saved(july),
        now: { ...kept, asOf: { month: 6, year: 2026 } },
      },
    });

    expect(
      screen.getByText(
        "The balances are as of July 2026, no later than the close before August's, so no month between them is left to compare.",
      ),
    ).toBeInTheDocument();
    expect(movedSince).not.toHaveBeenCalled();
  });

  // August is closed, and its balances are opened again, on August,
  // with the way back to what moved; nothing is compared meanwhile.
  it("opens the worksheet again on the month closed while the balances are updated", async () => {
    await renderClose({
      address: { update: "" },
      resolved: resolvedOf({ accounts: [] }),
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August is closed",
    );
    expect(
      screen.getByText("September closes from 25 September"),
    ).toBeInTheDocument();
    expect(
      within(
        within(
          screen.getByRole("region", { name: "Balances on 25 Aug 2026" }),
        ).getByRole("region", { name: "Sources" }),
      ).getByRole("group", { name: "Portfolio" }),
    ).toHaveTextContent(
      "PortfolioQuotes to 25 Aug 2026 · Last transaction 24 Aug 2026Open Portfolio",
    );
    expect(
      within(screen.getByRole("banner")).getByRole("link", {
        name: "What moved",
      }),
    ).toHaveAttribute("href", "/close");
    expect(getSinceClose).not.toHaveBeenCalled();
    expect(getClosesBack).not.toHaveBeenCalled();
  });

  // August's balances, updated and saved, go back to what moved rather
  // than leave the worksheet open on a month already closed.
  it("goes back to what moved once the balances updated are saved", async () => {
    vi.mocked(closeBalances).mockResolvedValue(
      saved({ asOf: { month: 7, year: 2026 }, isRecorded: false }),
    );
    await renderClose({
      address: { update: "" },
      resolved: resolvedOf({ accounts: [] }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith("/close");
  });

  // July's close kept past the rules, with no balances to read either;
  // then read, but refused moved on.
  it("says why the close before the latest cannot be read, or moved on, now", async () => {
    const view = await renderClose({
      since: {
        balances: null,
        before: refused("A rule since tightened"),
        now: kept,
      },
    });

    expect(
      screen.getByText(
        "The close before August's was kept in a form this app cannot read, so what moved shows from the next close.",
      ),
    ).toBeInTheDocument();

    view.unmount();
    vi.mocked(movedSince).mockImplementation(() => {
      throw new Refusal("A rule the month end breaks");
    });
    await renderClose();

    expect(
      screen.getByText(
        "The close before August's cannot be read now: A rule the month end breaks.",
      ),
    ).toBeInTheDocument();
  });

  // July's close kept past the rules, its balances read alone and laid
  // over the household now: what moved, invented, is the balances' step
  // alone, the rates and the changes since inside what the month end
  // expected.
  it("lays the balances of a close it cannot read whole over today's plan, saying why the rates and changes are not told apart", async () => {
    const balances = { accounts: july.accounts, asOf: july.asOf };
    vi.mocked(movedOver).mockReturnValue({
      ...moved,
      changes: [],
      now: { liquid: 605_000, retired: 2053 },
      rates: [],
      steps: moved.steps.slice(0, 1),
    });
    await renderClose({
      since: { balances, before: refused("A rule since tightened"), now: kept },
    });

    const what = screen.getByRole("region", { name: "What moved" });

    expect(movedOver).toHaveBeenCalledExactlyOnceWith(balances, kept);
    expect(movedSince).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August closed £2,140 ahead of plan; retirement still at 61",
    );
    expect(rows(what)).toStrictEqual([
      ["As the month end expected", "61", "£600,000"],
      ["Balances against the plan", "Unchanged", "+£5,000"],
      ["Now", "61", "£605,000"],
    ]);
    expect(
      detail("As the month end expected", what),
    ).toHaveAccessibleDescription(
      "July 2026's balances carried 1 month on as today's plan expects",
    );
    expect(bars(what)).toStrictEqual([]);
    expect(notes(what)).toStrictEqual([
      "The close before August's was kept in a form this app cannot read, so its balances are carried on by today's plan, rates and your changes since included: without that close's plan, what they moved cannot be told apart.",
      "Each row is worked out after the ones above it. Liquid net worth leaves out the property, the vehicles and a pension its owner cannot yet draw, in today's money.",
    ]);
  });

  // On Friday 25 September September is cut, and the latest point is
  // August's.
  it("opens the worksheet on the month that is due from its cut until it is closed", async () => {
    await renderClose({
      day: "2026-09-25",
      resolved: resolvedOf({ accounts: [] }),
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "September isn't closed yet",
    );
    expect(screen.getByText("Due since 25 September")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Balances on 25 Sep 2026" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("banner")).queryByRole("link"),
    ).not.toBeInTheDocument();
    expect(getSinceClose).not.toHaveBeenCalled();
    expect(getClosesBack).not.toHaveBeenCalled();
  });

  // September's close: August's vintage is a month before it, the
  // reference household runs on the custom rates (no curve) and lists
  // its home as a real asset (no house prices), so the CMA and
  // Portfolio are offered ahead of the Month field; the default August
  // portfolio feed is stale against September's cut.
  it("heads the worksheet with the sources its balances rest on, to pull first", async () => {
    await renderClose({
      day: "2026-09-25",
      resolved: resolvedOf({ accounts: [] }),
    });

    const sources = within(
      screen.getByRole("region", { name: "Balances on 25 Sep 2026" }),
    ).getByRole("region", { name: "Sources" });

    expect(
      within(sources)
        .getAllByRole("group")
        .map((group) => group.textContent),
    ).toStrictEqual([
      "BlackRock CMAAug 2026, data 30 Jun 2026 · 87 days oldPull BlackRock CMA",
      "PortfolioStaleQuotes to 25 Aug 2026 · Last transaction 24 Aug 2026Open Portfolio",
    ]);
    expect(
      sources.compareDocumentPosition(
        screen.getByRole("combobox", { name: "Month" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows Portfolio as not uploaded yet in Sources before a portfolio file is stored", async () => {
    await renderClose({
      day: "2026-09-25",
      portfolio: null,
      resolved: resolvedOf({ accounts: [] }),
    });

    const portfolioGroup = within(
      screen.getByRole("region", { name: "Sources" }),
    ).getByRole("group", { name: "Portfolio" });

    expect(portfolioGroup).toHaveTextContent(
      "PortfolioNot uploaded yetUpload on Portfolio",
    );
    expect(
      within(portfolioGroup).getByRole("link", { name: "Upload on Portfolio" }),
    ).toHaveAttribute("href", "/portfolio");
  });

  it("shows Portfolio as Not synced with Sync from Portfolio in Sources when fresh and unsynced", async () => {
    await renderClose({
      day: "2026-09-25",
      portfolio: feedOf({
        latestQuoteDate: "2026-09-25",
        latestTransactionDate: "2026-09-24",
        savedOn: "2026-09-25",
      }),
      resolved: resolvedOf({ accounts: [] }),
    });

    const portfolioGroup = within(
      screen.getByRole("region", { name: "Sources" }),
    ).getByRole("group", { name: /^Portfolio\s?Not synced$/u });

    expect(
      within(portfolioGroup).getByRole("button", {
        name: "Sync from Portfolio",
      }),
    ).toBeEnabled();
    expect(
      within(portfolioGroup).getByRole("link", { name: "Open Portfolio" }),
    ).toHaveAttribute("href", "/portfolio");
  });

  it("offers house prices to pull where the household lists its house, not pulled yet", async () => {
    await renderClose({
      day: "2026-09-25",
      resolved: resolvedOf({ accounts: [house, houseLoan], housePrices: null }),
    });

    expect(
      within(screen.getByRole("group", { name: "House prices" }))
        .getAllByRole("paragraph")
        .map(({ textContent }) => textContent),
    ).toStrictEqual(["House prices", "Not pulled yet"]);
    expect(
      screen.getByRole("button", { name: "Pull house prices" }),
    ).toBeEnabled();
  });

  // In the middle of November, with September and October both cut
  // after August's point and November not until the 25th: October is the
  // month the worksheet opens on, and a month has been due since
  // September was cut.
  it("says a month has been due since the month after the latest point's was cut", async () => {
    await renderClose({
      day: "2026-11-15",
      resolved: resolvedOf({ accounts: [] }),
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "October isn't closed yet",
    );
    expect(screen.getByText("Due since 25 September")).toBeInTheDocument();
  });

  it("opens the worksheet on a household with no point yet, saying no month is closed yet", async () => {
    await renderClose({ resolved: resolvedOf({ accounts: [], points: [] }) });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "August isn't closed yet",
    );
    expect(screen.getByText("No month closed yet")).toBeInTheDocument();
  });

  it("says to leave a scenario open, and draws nothing of it", async () => {
    await renderClose({ scenario: "Retire early" });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Month end",
    );
    expect(
      screen.getByText("A month is closed in the household"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(getSinceClose).not.toHaveBeenCalled();
    expect(getClosesBack).not.toHaveBeenCalled();
    expect(getPortfolioFeed).not.toHaveBeenCalled();
  });

  it("shows compact tax-year allowances with Portfolio inflows at Sect. VII.v and shifts Trades to Sect. VII.vi", async () => {
    const base = householdOf(syncedKept);
    const linkedResolved: Household = {
      ...base,
      accounts: base.accounts.map((account) =>
        account.kind === "tax-free"
          ? { ...account, portfolio: "Northstar ISA" }
          : account,
      ),
    };

    await renderClose({
      portfolio: feedOf({
        accounts: {
          cash: [
            {
              balance: 0,
              balanceGbp: 0,
              currency: "GBP",
              id: "cash-isa",
              inflows: [{ amountGbp: 9000, currency: "GBP", on: "2026-05-10" }],
              isRetired: false,
              lastTransactionDate: "2026-08-20",
              name: "Northstar ISA Cash",
              referencedBy: ["Northstar ISA"],
            },
          ],
          securities: [
            {
              foreignCurrencies: [],
              hasUncurrenciedHoldings: false,
              holdingsCount: 1,
              id: "port-isa",
              isRetired: false,
              lastTransactionDate: "2026-08-20",
              marketValueGbp: 100_000,
              name: "Northstar ISA",
              noFxCurrencies: [],
              oldestQuoteDate: "2026-08-25",
              referenceCash: {
                balance: 0,
                balanceGbp: 0,
                currency: "GBP",
                id: "cash-isa",
                isRetired: false,
                isShared: false,
                lastTransactionDate: "2026-08-20",
                name: "Northstar ISA Cash",
              },
              unpricedCount: 0,
            },
          ],
        },
      }),
      resolved: linkedResolved,
    });

    const card = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(within(card).getByText("Sect. VII.v")).toHaveClass("label");
    expect(
      within(card).getByRole("link", { name: "Full breakdown" }),
    ).toHaveAttribute("href", "/accounts#allowances");
    expect(
      within(card)
        .getAllByRole("paragraph")
        .some((line) => line.textContent.includes("£9,000 paid in")),
    ).toBe(true);
    expect(
      within(screen.getByRole("region", { name: "Trades" })).getByText(
        "Sect. VII.vi",
      ),
    ).toHaveClass("label");
  });

  it("shows compact tax-year allowances at Sect. VII.ii on a first close with nothing to compare with", async () => {
    await renderClose({ portfolio: null, since: null });

    const card = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(within(card).getByText("Sect. VII.ii")).toHaveClass("label");
    expect(
      within(card).getByRole("link", { name: "Full breakdown" }),
    ).toHaveAttribute("href", "/accounts#allowances");
  });

  it("omits tax-year allowances and keeps Trades at Sect. VII.v when the household holds no ISA or pension wrappers", async () => {
    const base = householdOf(syncedKept);
    const cashOnly = resolvedOf({
      accounts: base.accounts.filter(
        ({ kind }) => kind !== "tax-free" && kind !== "tax-deferred",
      ),
    });

    await renderClose({ portfolio: null, resolved: cashOnly });

    expect(
      screen.queryByRole("region", { name: "Tax-year allowances" }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Trades" })).getByText(
        "Sect. VII.v",
      ),
    ).toHaveClass("label");
  });

  it("omits tax-year allowances on the open worksheet and when updating a closed month", async () => {
    const { unmount } = await renderClose({
      day: "2026-10-04",
      portfolio: null,
    });
    expect(
      screen.queryByRole("region", { name: "Tax-year allowances" }),
    ).not.toBeInTheDocument();

    unmount();
    await renderClose({ address: { update: "" }, portfolio: null });
    expect(
      screen.queryByRole("region", { name: "Tax-year allowances" }),
    ).not.toBeInTheDocument();
  });

  it("lays out conditional retirement before projecting remaining tax-year allowances on Month end", async () => {
    const retiredConditionally = householdOf({
      ...syncedKept,
      accounts: syncedKept.accounts.map((account) => {
        if (account.id === 6) {
          return {
            balance: account.balance,
            growth: account.growth,
            id: account.id,
            kind: "tax-deferred",
            name: account.name,
            owner: 1,
          };
        }
        if (account.id === 2) {
          return { ...account, contribution: { cap: null, kind: "spare" } };
        }
        if (account.id === 3) {
          return { ...account, balance: 0 };
        }
        return account;
      }),
      owners: syncedKept.owners.map((owner) => ({
        ...owner,
        retirement: [{ measure: "worth", of: "pounds", times: 1 }],
      })),
    });

    await renderClose({ portfolio: null, resolved: retiredConditionally });

    const card = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(
      within(card)
        .getAllByRole("paragraph")
        .map((line) => line.textContent),
    ).toStrictEqual([
      "Nothing estimated so far · £20,000 left of £20,000",
      "Nothing estimated so far · £60,000 left of £60,000",
    ]);
  });
});

describe("Where the invested balances landed", () => {
  // The reading given of the closes, over the household now given, or
  // the reference with no holdings imported.
  function renderLanded(
    reading: Landing,
    now: Kept = { ...kept, targets: null },
  ): void {
    vi.mocked(landedSince).mockReturnValue(reading);
    render(
      <CloseScreen
        closes={julyClosed}
        household={householdOf(kept)}
        isInScenario={false}
        isUpdating={false}
        month={{ month: 7, year: 2026 }}
        portfolio={null}
        since={{ balances: null, before: saved(july), now }}
        today="2026-09-15"
      />,
    );
  }

  beforeEach(() => {
    vi.mocked(movedSince).mockReturnValue(minimalMoved);
    vi.mocked(standingOf).mockReturnValue(atSixtyOne);
  });

  // The bands to three significant figures, the actual to the pound.
  it("says where the invested balances landed over the month since the close before, between what moved and trades", () => {
    renderLanded({ landed, passed: [] }, kept);

    const card = screen.getByRole("region", {
      name: "Where the invested balances landed",
    });
    expect(within(card).getByText("Sect. VII.iii")).toHaveClass("label");
    expect(
      within(screen.getByRole("region", { name: "Trades" })).getByText(
        "Sect. VII.v",
      ),
    ).toHaveClass("label");
    expect(landing()).toStrictEqual({
      caption: "Since the close of July 2026",
      lines: [
        "Over the month since July 2026's close, the invested balances landed in the middle half of the futures its plan drew.",
        "£190,412 invested on 25 Aug 2026. The middle future of the 1,000 came to £191,000; the middle half ran from £186,000 to £197,000, and the middle 80% from £180,000 to £202,000.",
        "Invested balances are the accounts on the plan or Portfolio rate that were checked at both closes, as their statements give them. 1 of them was not checked at both and is left out.",
        "The futures count paid in as Portfolio gives it for Stocks & shares ISA, £300 more than the plan paid, and as the plan paid for the rest.",
      ],
    });
    expect(landedSince).toHaveBeenCalledExactlyOnceWith(julyCloses, kept);
  });

  // March's close read five months on, February's passed over, and both
  // invested balances named by Portfolio, less than planned.
  it("says where they landed over the months since an older close, naming each close passed over", () => {
    renderLanded(
      {
        landed: {
          ...landed,
          actual: 183_250,
          asOf: { month: 2, year: 2026 },
          beyond: -300,
          left: 2,
          months: 5,
          paidBy: ["Stocks & shares ISA", "Workplace pension"],
        },
        passed: [{ kind: "unreadable", month: { month: 1, year: 2026 } }],
      },
      kept,
    );

    expect(landing()).toStrictEqual({
      caption: "Since the close of March 2026",
      lines: [
        "Over the 5 months since March 2026's close, the invested balances landed in the bottom quarter of the futures its plan drew.",
        "£183,250 invested on 25 Aug 2026. The middle future of the 1,000 came to £191,000; the middle half ran from £186,000 to £197,000, and the middle 80% from £180,000 to £202,000.",
        "Invested balances are the accounts on the plan or Portfolio rate that were checked at both closes, as their statements give them. 2 of them were not checked at both and are left out.",
        "The futures count paid in as Portfolio gives it for Stocks & shares ISA and Workplace pension, £300 less than the plan paid.",
        "February 2026's close is passed over, since it is in a form this app cannot read.",
      ],
    });
  });

  // August 2025's close read a year on, from a household whose
  // portfolio file was updated on the 20th, before August's cut, and
  // whose plan draws on its savings.
  it("says where they landed over the year, that paid in is as planned where the portfolio file is older than the close, and that the plan draws on the savings", () => {
    renderLanded(
      {
        landed: {
          ...landed,
          actual: 250_000,
          asOf: { month: 7, year: 2025 },
          beyond: 0,
          isDrawing: true,
          left: 0,
          months: 12,
          paidBy: [],
        },
        passed: [],
      },
      { ...kept, targets: { ...targets, importedOn: "2026-08-20" } },
    );

    expect(landing().lines).toStrictEqual([
      "Over the year since August 2025's close, the invested balances landed in the top tenth of the futures its plan drew.",
      "£250,000 invested on 25 Aug 2026. The middle future of the 1,000 came to £191,000; the middle half ran from £186,000 to £197,000, and the middle 80% from £180,000 to £202,000.",
      "Invested balances are the accounts on the plan or Portfolio rate that were checked at both closes, as their statements give them.",
      "The futures count paid in as the plan paid it, since the portfolio file was last updated before this close.",
      "The plan draws on the savings in at least one of these months, but the futures here draw nothing, so the invested balances can land lower among them than the markets alone would put them.",
    ]);
  });

  // Portfolio says 40p more went into the ISA than the plan paid it,
  // which is nothing to the pound.
  it("says paid in was the same as the plan paid where it is to the pound", () => {
    renderLanded({ landed: { ...landed, beyond: 0.4 }, passed: [] }, kept);

    expect(landing().lines[3]).toBe(
      "The futures count paid in as Portfolio gives it for Stocks & shares ISA, the same as the plan paid, and as the plan paid for the rest.",
    );
  });

  // Below the bottom tenth, and between the top quarter and the top
  // tenth, with no holdings imported.
  it.each([
    [170_000, "bottom tenth"],
    [200_000, "top quarter"],
  ] as const)(
    "names the band £%i landed in, the %s, and counts paid in as planned with no holdings",
    (actual, band) => {
      renderLanded({ landed: { ...landed, actual, paidBy: [] }, passed: [] });

      const [verdict, , , paid] = landing().lines;
      expect(verdict).toBe(
        `Over the month since July 2026's close, the invested balances landed in the ${band} of the futures its plan drew.`,
      );
      expect(paid).toBe("The futures count paid in as the plan paid it.");
    },
  );

  it("says no month in the year before was closed, so it shows from the next close", () => {
    renderLanded({ landed: null, passed: [] });

    expect(landing()).toStrictEqual({
      caption: null,
      lines: [
        "No month in the year before August 2026 was closed here, so this shows from the next close.",
      ],
    });
  });

  it("says no invested balance was checked at both this close and one before it", () => {
    renderLanded({
      landed: null,
      passed: [{ kind: "unchecked", month: { month: 6, year: 2026 } }],
    });

    expect(landing().lines).toStrictEqual([
      "No invested balance was checked at both this close and one in the year before it.",
    ]);
  });

  it("says no close in the year before can be read, and why each was passed over", () => {
    renderLanded({
      landed: null,
      passed: [
        { kind: "unreadable", month: { month: 4, year: 2026 } },
        { kind: "short", month: { month: 5, year: 2026 } },
        { kind: "unchecked", month: { month: 6, year: 2026 } },
      ],
    });

    expect(landing().lines).toStrictEqual([
      "No close in the year before August 2026 can be read, so this shows from the next close.",
      "May 2026's close is passed over, since it is in a form this app cannot read.",
      "June 2026's close is passed over, since its plan has no spread to draw futures from.",
      "July 2026's close is passed over, since no invested balance was checked at both it and this one.",
    ]);
  });
});

describe("Track record", () => {
  const [inMarch, inApril, inMay, inJune, inJuly, inAugust] = points;

  // Where the plan stood at March's close, where the record starts:
  // retiring at 61 with £590,000 liquid, invented.
  const first = { standing: { age: 61, liquid: 590_000, retires: 61 } };

  // April's reading, invented: a month back to March's close, above 20%
  // of the futures in the bottom quarter, and the plan then retiring at
  // 61 with £595,000 liquid.
  const april = {
    landed: { band: "bottom quarter", isDrawing: false, months: 1, share: 0.2 },
    standing: { age: 61, liquid: 595_000, retires: 61 },
  } as const;

  // July's, invented: four months back to March's close, above 62% of
  // the futures in the middle half, retiring at 61 with £598,000.
  const julyRead = {
    landed: { band: "middle half", isDrawing: false, months: 4, share: 0.62 },
    standing: { age: 61, liquid: 598_000, retires: 61 },
  } as const;

  // March's close, April's reading, May not closed, June closed with no
  // reading kept, July's reading, and August, the latest.
  const record = [
    { ...inMarch, ...first },
    { ...inApril, ...april },
    inJune,
    { ...inJuly, ...julyRead },
    inAugust,
  ];

  // The reference household keeping the points given, at the inflation
  // given or none, so a liquid worth kept reads in today's money as it
  // was kept.
  function keeping(held: readonly KeptPoint[], inflation = 0): Kept {
    return { ...kept, points: held, rates: { ...kept.rates, inflation } };
  }

  // The month end over the household given, closed from July's close,
  // with VII.iii reading as given and the plan standing now as given.
  function renderRecord(
    now: Kept,
    reading: Landed | null = landed,
    standing: NonNullable<KeptPoint["standing"]> = atSixtyOne,
  ): void {
    const base = householdOf(kept);
    vi.mocked(landedSince).mockReturnValue({ landed: reading, passed: [] });
    vi.mocked(standingOf).mockReturnValue(standing);
    render(
      <CloseScreen
        closes={julyClosed}
        household={{
          ...base,
          plan: { ...base.plan, inflation: now.rates.inflation },
          points: now.points,
          rates: now.rates,
        }}
        isInScenario={false}
        isUpdating={false}
        month={{ month: 7, year: 2026 }}
        portfolio={null}
        since={{ balances: null, before: saved(july), now }}
        today="2026-09-15"
      />,
    );
  }

  // The card of the track record.
  function card(): HTMLElement {
    return screen.getByRole("region", { name: "Track record" });
  }

  // The card's lines, its headline and its notes among them, in order.
  function lines(region: HTMLElement = card()): (null | string)[] {
    return within(region)
      .getAllByRole("paragraph")
      .map((line) => line.textContent);
  }

  // The rows of the table of every reading, each its month and figures.
  function table(region: HTMLElement = card()): (null | string)[][] {
    return within(
      within(region).getByRole("table", {
        name: "Every reading kept, newest first",
      }),
    )
      .getAllByRole("row")
      .slice(1)
      .map((row) => [
        within(row).getByRole("rowheader").textContent,
        ...within(row)
          .getAllByRole("cell")
          .map((cell) => cell.textContent),
      ]);
  }

  beforeEach(() => {
    vi.mocked(getPortfolioFeed).mockResolvedValue(null);
    vi.mocked(movedSince).mockReturnValue(minimalMoved);
    vi.mocked(TrackRecord).mockImplementation(({ title }) => (
      <div aria-label={title} role="application" />
    ));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("charts every reading from where the record starts, with how retirement has moved since the oldest close in the year, the notes, and every reading as a table, newest first", () => {
    renderRecord(keeping(record));

    const region = card();

    expect(within(region).getByText("Sect. VII.iv")).toHaveClass("label");
    expect(
      within(region).getByText(
        "Middle half and middle 80% of the futures, with a reading each month end",
      ),
    ).toBeInTheDocument();
    expect(
      within(region).getByRole("application", {
        name: "Where the invested balances landed among the futures at each month end since March 2026",
      }),
    ).toBeInTheDocument();
    expect(lines(region)).toStrictEqual([
      "Since March 2026's close, retirement is still at 61, and the liquid worth at 61 is £10,000 higher.",
      "This counts your own changes to the plan as well as the markets. The chart sets the markets apart: where the invested balances landed at each month end.",
      "Over the years, a plan whose rates hold up lands in each band about as often as the band is tall: half the time in the middle half, and one time in ten in the top tenth, as in the bottom. Each reading looks back up to a year, so neighbouring readings share most of their months, and a run of low ones is one lean stretch of the markets, not a lean month after another.",
      "Hollow readings look back less than a year, as every one in the first year must, or where the close a year before was not kept or could not be read.",
      "Each reading is kept as it stood when the month after it closed, and is not read again. August's is the one above, and moves with its balances or updates to the portfolio file until September closes. Earlier liquid worth is carried into today's money at the plan's inflation.",
    ]);
    expect(
      within(region).getByRole("columnheader", { name: "Liquid at 61" }),
    ).toBeInTheDocument();
    expect(table(region)).toStrictEqual([
      ["Aug 2026", "Middle half", "61", "£600,000"],
      ["Jul 2026", "Middle half", "61", "£598,000"],
      ["Jun 2026", "No reading", "—", "—"],
      ["Apr 2026", "Bottom quarter", "61", "£595,000"],
      ["Mar 2026", "—", "61", "£590,000"],
    ]);
    for (const [month, detail] of [
      [
        "Aug 2026",
        "Above 46% of the futures, over the month since July 2026's close",
      ],
      [
        "Jul 2026",
        "Above 62% of the futures, over the 4 months since March 2026's close",
      ],
      ["Jun 2026", "Closed, but no reading was kept"],
      ["Mar 2026", "Where the record starts"],
    ] as const) {
      expect(
        within(region).getByRole("rowheader", { name: month }),
      ).toHaveAccessibleDescription(detail);
    }
    expect(screen.getByRole("region", { name: "Trades" })).toBeInTheDocument();
  });

  // jsdom has no pointer to match, so the class that keys on one is read.
  it("draws the fold of every reading 44px tall on a touch screen", () => {
    renderRecord(keeping(record));

    expect(within(card()).getByText("Every reading, as a table")).toHaveClass(
      "pointer-coarse:py-3",
    );
  });

  // TrackRecord renders each month under its crosshair (covered by
  // track-record.test.tsx); here we verify the exact TrackRow data
  // CloseScreen hands TrackRecord for every month in the record.
  it("reads each month under the crosshair, where the record starts, a month not closed, one closed with no reading and this month's among them", () => {
    renderRecord(keeping(record));

    expect(vi.mocked(TrackRecord).mock.lastCall?.[0].rows).toStrictEqual([
      {
        figures: [
          ["Retires at", "61"],
          ["Liquid at 61", "£590,000"],
        ],
        isShort: false,
        lines: [],
        month: { month: 2, year: 2026 },
        note: "Where the record starts",
        share: null,
      },
      {
        figures: [
          ["Retires at", "61"],
          ["Liquid at 61", "£595,000"],
        ],
        isShort: true,
        lines: [
          "Above 20% of the futures, in the bottom quarter",
          "Over the month since Mar 2026's close",
        ],
        month: { month: 3, year: 2026 },
        note: null,
        share: 0.2,
      },
      {
        figures: [],
        isShort: false,
        lines: [],
        month: { month: 4, year: 2026 },
        note: "Not closed, so no reading",
        share: null,
      },
      {
        figures: [],
        isShort: false,
        lines: [],
        month: { month: 5, year: 2026 },
        note: "Closed, but no reading was kept",
        share: null,
      },
      {
        figures: [
          ["Retires at", "61"],
          ["Liquid at 61", "£598,000"],
        ],
        isShort: true,
        lines: [
          "Above 62% of the futures, in the middle half",
          "Over the 4 months since Mar 2026's close",
        ],
        month: { month: 6, year: 2026 },
        note: null,
        share: 0.62,
      },
      {
        figures: [
          ["Retires at", "61"],
          ["Liquid at 61", "£600,000"],
        ],
        isShort: true,
        lines: [
          "Above 46% of the futures, in the middle half",
          "Over the month since Jul 2026's close",
        ],
        month: { month: 7, year: 2026 },
        note: "This month's, as read above",
        share: 0.46,
      },
    ]);
  });

  // July's close keeps where the plan stood alone, and August's is the
  // one reading.
  it("says the record starts with the one reading, with no chart or headline", () => {
    renderRecord(
      keeping([
        inMarch,
        inApril,
        inMay,
        inJune,
        { ...inJuly, ...first },
        inAugust,
      ]),
    );

    const region = card();

    expect(lines(region)).toStrictEqual([
      "The track record starts with this reading. Each month end keeps where the invested balances landed, and from September's close they are charted here, with how retirement has moved since July 2026's close.",
    ]);
    expect(within(region).queryByRole("application")).not.toBeInTheDocument();
  });

  it("draws no track record where no month end gives a reading", () => {
    renderRecord(keeping([...points]), null);

    expect(
      screen.queryByRole("region", { name: "Track record" }),
    ).not.toBeInTheDocument();
  });

  // July's reading is the oldest standing in the year before August, and
  // what moved compares from July's close already.
  it("says nothing of how retirement has moved while the oldest standing in the year is no older than the close what moved compares from", () => {
    renderRecord(
      keeping([
        inMarch,
        inApril,
        inMay,
        inJune,
        { ...inJuly, ...julyRead },
        inAugust,
      ]),
    );

    const region = card();

    expect(lines(region)[0]).toMatch(
      /^Over the years, a plan whose rates hold up/u,
    );
    expect(
      within(region).getByRole("application", {
        name: "Where the invested balances landed among the futures at each month end since July 2026",
      }),
    ).toBeInTheDocument();
  });

  // March's standing against the one now, invented, each case with the
  // column of liquid worth named by the age, or by none where they differ.
  it.each([
    [
      { age: 61, liquid: 590_000, retires: 61 },
      { age: 62, liquid: 600_000, retires: 62 },
      [
        "Since March 2026's close, retirement has moved a year later, to 62.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 61, liquid: 590_000, retires: 61 },
      { age: 59, liquid: 600_000, retires: 59 },
      [
        "Since March 2026's close, retirement has moved 2 years sooner, to 59.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 61, liquid: 590_000, retires: 61 },
      { age: 91, liquid: 20_000, retires: null },
      [
        "Since March 2026's close, retirement has moved out of reach.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 91, liquid: 20_000, retires: null },
      { age: 63, liquid: 600_000, retires: 63 },
      [
        "Since March 2026's close, retirement has come within reach, at 63.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 91, liquid: 20_000, retires: null },
      { age: 91, liquid: 17_700, retires: null },
      [
        "Since March 2026's close, retirement is still out of reach, and the liquid worth at 91 is £2,300 lower.",
        "Liquid at 91",
      ],
    ],
    [
      { age: 90, liquid: 20_000, retires: null },
      { age: 91, liquid: 17_700, retires: null },
      [
        "Since March 2026's close, retirement is still out of reach.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 30, liquid: 110_000, retires: 30 },
      { age: 34, liquid: 112_000, retires: 30 },
      [
        "Since March 2026's close, retirement is still at 30.",
        "Liquid at that age",
      ],
    ],
    [
      { age: 61, liquid: 600_000, retires: 61 },
      atSixtyOne,
      [
        "Since March 2026's close, retirement is still at 61, and the liquid worth at 61 is where it was.",
        "Liquid at 61",
      ],
    ],
  ] as const)(
    "says how retirement has moved since the oldest close in the year: from %o to %o",
    (then, now, [headline, column]) => {
      renderRecord(
        keeping([
          { ...inMarch, standing: then },
          { ...inJuly, landed: julyRead.landed, standing: then },
          inAugust,
        ]),
        landed,
        now,
      );

      const region = card();

      expect(lines(region)[0]).toBe(headline);
      expect(
        within(region).getByRole("columnheader", { name: column }),
      ).toBeInTheDocument();
    },
  );

  // March's reading below every one of the futures over a year that drew
  // on the savings, and April's above every one, neither hollow; and no
  // reading from VII.iii this month.
  it("says where readings drew on the savings, draws no note on hollow readings where none is, and leaves this month unread where VII.iii has no reading", () => {
    const atYear = (
      share: number,
      isDrawing: boolean,
    ): NonNullable<KeptPoint["landed"]> => ({
      band: share === 0 ? "bottom tenth" : "top tenth",
      isDrawing,
      months: 12,
      share,
    });
    renderRecord(
      keeping([
        { ...inMarch, landed: atYear(0, true), standing: atSixtyOne },
        { ...inApril, landed: atYear(1, false), standing: atSixtyOne },
        inMay,
        inJune,
        inJuly,
        inAugust,
      ]),
      null,
    );

    const region = card();

    expect(lines(region)).toStrictEqual([
      "Since March 2026's close, retirement is still at 61, and the liquid worth at 61 is where it was.",
      "This counts your own changes to the plan as well as the markets. The chart sets the markets apart: where the invested balances landed at each month end.",
      "Over the years, a plan whose rates hold up lands in each band about as often as the band is tall: half the time in the middle half, and one time in ten in the top tenth, as in the bottom. Each reading looks back up to a year, so neighbouring readings share most of their months, and a run of low ones is one lean stretch of the markets, not a lean month after another.",
      "Each reading is kept as it stood when the month after it closed, and is not read again. Earlier liquid worth is carried into today's money at the plan's inflation.",
      "The plan draws on the savings in some of these months, but the futures draw nothing, so readings over those months land lower among them than the markets alone would put them.",
    ]);
    for (const [month, detail] of [
      ["Aug 2026", "No reading this month, for the reason given above"],
      [
        "Apr 2026",
        "Above every one of the futures, over the year since April 2025's close",
      ],
      [
        "Mar 2026",
        "Below every one of the futures, over the year since March 2025's close",
      ],
    ] as const) {
      expect(
        within(region).getByRole("rowheader", { name: month }),
      ).toHaveAccessibleDescription(detail);
    }
    expect(table(region)[0]).toStrictEqual([
      "Aug 2026",
      "No reading",
      "61",
      "£600,000",
    ]);
  });

  // At an invented 2% a year, March's £590,000 is carried five months on
  // into the money of the month after August.
  it("carries each liquid worth kept into today's money at the plan's inflation", () => {
    renderRecord(keeping(record, 0.02));

    const region = card();
    const carried =
      first.standing.liquid *
      risenBy(0.02, { from: 2026, month: 2 }, { month: 7, year: 2026 });

    expect(lines(region)[0]).toBe(
      `Since March 2026's close, retirement is still at 61, and the liquid worth at 61 is ${formatGbp(atSixtyOne.liquid - carried)} higher.`,
    );
    expect(table(region).at(-1)).toStrictEqual([
      "Mar 2026",
      "—",
      "61",
      formatGbp(carried),
    ]);
  });

  it("prefills linked balances on open close and ?update even when targets are refused, while scenarios skip the portfolio feed", async () => {
    const linkedAccounts = syncedKept.accounts
      .filter((account) => account.id === 2)
      .map((account) => ({ ...account, portfolio: "Northstar ISA" }));
    const linkedResolved = resolvedOf({ accounts: linkedAccounts });
    const refusedPortfolio = feedOf({
      accounts: {
        cash: [],
        securities: [
          {
            foreignCurrencies: [],
            hasUncurrenciedHoldings: false,
            holdingsCount: 1,
            id: "port-isa",
            isRetired: false,
            lastTransactionDate: "2026-09-20",
            marketValueGbp: 276_541,
            name: "Northstar ISA",
            noFxCurrencies: [],
            oldestQuoteDate: "2026-09-25",
            referenceCash: null,
            unpricedCount: 0,
          },
        ],
      },
      latestQuoteDate: "2026-09-25",
      latestTransactionDate: "2026-09-20",
      savedOn: "2026-09-25",
      targets: refused("The file has no Asset Allocation taxonomy, only none"),
    });

    // Open close on 4 Oct 2026 (closing Sep 2026) offers Portfolio prefill even with refused targets.
    const { unmount: unmountOpen } = await renderClose({
      day: "2026-10-04",
      portfolio: refusedPortfolio,
      resolved: linkedResolved,
    });
    expect(
      screen.getByRole("button", { name: "Prefill from Portfolio" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Use £276,541 for Stocks & shares ISA",
      }),
    ).toBeInTheDocument();

    // ?update on an already-closed month also wires Portfolio prefill.
    unmountOpen();
    vi.clearAllMocks();
    const { unmount: unmountUpdate } = await renderClose({
      address: { update: "" },
      day: "2026-09-15",
      portfolio: feedOf({
        accounts: {
          cash: [],
          securities: [
            {
              foreignCurrencies: [],
              hasUncurrenciedHoldings: false,
              holdingsCount: 1,
              id: "port-isa",
              isRetired: false,
              lastTransactionDate: "2026-08-20",
              marketValueGbp: 273_400,
              name: "Northstar ISA",
              noFxCurrencies: [],
              oldestQuoteDate: "2026-08-25",
              referenceCash: null,
              unpricedCount: 0,
            },
          ],
        },
      }),
      resolved: linkedResolved,
    });
    expect(
      screen.getByRole("button", {
        name: "Use £273,400 for Stocks & shares ISA",
      }),
    ).toBeInTheDocument();

    // Scenario open still blocks /close and skips getPortfolioFeed().
    unmountUpdate();
    vi.clearAllMocks();
    await renderClose({
      day: "2026-10-04",
      resolved: linkedResolved,
      scenario: "Retire early",
    });
    expect(getPortfolioFeed).not.toHaveBeenCalled();
    expect(
      screen.getByText("A month is closed in the household"),
    ).toBeInTheDocument();
  });
});
