import type { JSX } from "react";

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Account } from "@/data/accounts";
import type { Shortfall } from "@/data/cma";
import type { Milestone } from "@/data/milestones";
import type { Plan, Spread } from "@/data/plan";
import type { Schedule } from "@/engine/cash-flow";
import type { ProjectionPoint } from "@/engine/projection";
import type { Slice } from "@/hooks/futures.worker";

import { saveAges } from "@/actions/plan";
import { ProjectionChart } from "@/components/app/organisms/projection-chart";
import { toast } from "@/components/kit/toast";
import { accounts as fixture } from "@/data/accounts.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { kept } from "@/data/household.fixture";
import { retiring } from "@/data/income.fixture";
import { atAge, retiringAt } from "@/data/milestones";
import { owners, sam, working } from "@/data/owners.fixture";
import { futureOf } from "@/engine/futures";
import {
  holdsAnything,
  liquidOf,
  project,
  worthsIn,
} from "@/engine/projection";
import { forget } from "@/hooks/use-futures";
import { refused } from "@/lib/answer";
import { formatGbp } from "@/lib/money";
import { bySlot, commit, slider } from "@/test/dom";
import { FuturesWorker, stubWorkers } from "@/test/futures-worker";

import { ProjectionBoard, settle } from "./projection-board";

const { milestones, schedule } = kept;
const [, , , home, mortgage] = fixture;

// The fixture's accounts, the pension marked droppable, so a month short
// of its fixed sum pays it what the month has rather than drawing on the
// ISA and the cash for it, as the years below are worked.
const accounts: readonly Account[] = [
  { ...fixture[0], isDroppable: true },
  ...fixture.slice(1),
];

// No CMA, so no spread to draw the futures at, which is how most of
// the board is read: the futures are the chance of success's to test.
const short: Shortfall = { short: "No CMA is pulled" };

// A worker that draws the first slice it is handed and never answers
// another, so a run stands part way.
class Stalled extends FuturesWorker {
  #hasAnswered = false;

  public override postMessage(slice: Slice): void {
    if (!this.#hasAnswered) {
      this.#hasAnswered = true;
      super.postMessage(slice);
    }
  }
}

// The milestone chips in the order they stand, placed or not: a chip not
// placed has no role, so the group's children are read.
const chips = (): string[] =>
  [
    // eslint-disable-next-line testing-library/no-node-access -- the chips are the group's children, and an unplaced one has no role to query by
    ...screen.getByRole("group", { name: "Milestones" }).children,
  ].map(({ textContent }) => textContent);

// The vertical rule recharts draws for a ReferenceLine, which carries the
// year it stands at as an attribute. A rule has no role, label or text,
// so no query is more accessible than this one and none can be
// suggested.
const marks = (): (null | string)[] =>
  screen
    .queryAllByText(
      (_content, element) =>
        element?.classList.contains("recharts-reference-line-line") === true ||
        element?.hasAttribute("data-mark") === true,
      { suggest: false },
    )
    .map((mark) => mark.getAttribute("x"));

// The board over the fixture's schedule, or the one given, and no
// milestone but retirement, or those given, on the plan given or the
// fixture's retiring one: born in 1992 and retiring at 61, its owner
// retires in 2053, within the plan from 2026, when they are 34, to
// 2083, when they are 91; with no spread to draw the futures at,
// unless one is given, over the fixture's accounts, unless others are.
function board(
  held: Plan = retiring,
  lines: Schedule = schedule,
  {
    listed = [],
    owned = accounts,
    scenario = null,
    spread = short,
  }: {
    readonly listed?: readonly Milestone[];
    readonly owned?: readonly Account[];
    readonly scenario?: null | string;
    readonly spread?: Shortfall | Spread;
  } = {},
): JSX.Element {
  return (
    <ProjectionBoard
      accounts={owned}
      milestones={listed}
      plan={held}
      scenario={scenario}
      schedule={lines}
      spread={spread}
    />
  );
}

// The fixture's schedule with the retirement living starting in the
// year given.
function livingFrom(firstYear: number, isTied: boolean): Schedule {
  return {
    ...schedule,
    expenses: schedule.expenses.map((line) =>
      line.id === 14
        ? { ...line, firstYear, startsAt: isTied ? "retirement" : null }
        : line,
    ),
  };
}

// The fixture's plan with its owner retiring once their liquid net worth
// holds so many years of expenses, the age they would otherwise retire
// at past its end.
function onConditions(times: number): Plan {
  return {
    ...retiring,
    owners: [
      {
        ...working,
        retirement: [{ measure: "liquid", of: "expenses", times }],
      },
    ],
    retires: 92,
  };
}

const projectedCache = new Map<string, readonly ProjectionPoint[]>();

// A year of a plan as the engine projects it, over the fixture's
// schedule or the one given.
function pointIn(
  held: Plan,
  year: number,
  lines: Schedule,
): ProjectionPoint | undefined {
  const key = JSON.stringify([held, lines]);
  let projected = projectedCache.get(key);
  if (projected === undefined) {
    projected = project(accounts, lines, held);
    projectedCache.set(key, projected);
  }
  return projected.find((candidate) => candidate.year === year);
}

// Lightweight ProjectionChart stand-in for tests that assert on tiles,
// headline, slider/debounce/save, milestone chips, marks, or toasts rather
// than full Recharts SVG rendering.
function stubChart(): void {
  vi.mocked(ProjectionChart).mockImplementation(
    ({
      "aria-describedby": describedBy,
      choices,
      controls,
      foot,
      milestones: marked,
      points,
    }) =>
      points.some(holdsAnything) ? (
        <div>
          {controls}
          <div aria-describedby={describedBy} role="application">
            <svg>
              {marked
                .filter(({ year }) =>
                  points.some((point) => point.year === year),
                )
                .map(({ id, year }) => (
                  <line data-mark key={id} x={String(year)} />
                ))}
            </svg>
          </div>
          {choices}
          {foot === undefined ? null : <p>{foot}</p>}
        </div>
      ) : (
        <p>Nothing to project yet</p>
      ),
  );
}

// The liquidity the chart gives for a year of a plan, as its tooltip
// writes it to begin with: what every account it draws counts for in
// the liquid net worth, which is every one but the home, the mortgage
// owed among them, and the pension left out before its owner's pension
// age.
function totalIn(held: Plan, year: number, lines: Schedule = schedule): string {
  const point = pointIn(held, year, lines);
  return formatGbp(
    point === undefined
      ? 0
      : Object.values(
          liquidOf(worthsIn(point, accounts), year, { accounts, plan: held }),
        ).reduce((sum, worth) => sum + worth, 0),
  );
}

// Types an age into the box and leaves it, which commits it.
function typeAge(age: string): void {
  const input = screen.getByRole("textbox", { name: "Retirement age" });
  commit(input, age);
}

// The net worth the plan holds entering a year, as the net worth tile
// reads it: what every account the fixture holds is worth, the home and
// the mortgage owed on it among them, and the pension at what drawing
// it would leave.
function worthIn(held: Plan, year: number, lines: Schedule = schedule): string {
  const point = pointIn(held, year, lines);
  return formatGbp(
    point === undefined
      ? 0
      : Object.values(worthsIn(point, accounts)).reduce(
          (sum, worth) => sum + worth,
          0,
        ),
  );
}

describe("ProjectionBoard", () => {
  // Each test opens a page of its own, with no run kept from the last.
  beforeEach(() => {
    forget();
    vi.spyOn(toast, "add").mockImplementation(() => "");
  });

  // Retirement is chosen to begin with: the tile reads the net worth the
  // plan holds entering 2053, the home and the mortgage owed on it among
  // the accounts, and the age's hint the year before it. The plan runs
  // to 2083, and the net worth tile reads what it holds entering that
  // year.
  it("leads the tiles with the milestone tile at retirement, charts the engine's projection marked there, and gives the last working year under the age", () => {
    render(board());

    // The sentence above the tiles, a no-break space before each age.
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map(({ textContent }) => textContent),
    ).toStrictEqual([
      "Retiring at\u00a061, the plan lasts to\u00a091 if its own rates hold.",
    ]);
    // The chart is described by the sentence, held to the h2's own text,
    // since the description keeps its no-break spaces.
    expect(screen.getByRole("application")).toHaveAccessibleDescription(
      screen.getByRole("heading", { level: 2 }).textContent,
    );
    expect(screen.getByText("At Retirement")).toBeInTheDocument();
    expect(screen.getByText(worthIn(retiring, 2053))).toHaveClass("figure");
    expect(screen.getByText("Net worth · 2053 · age 61")).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Retirement age" }),
    ).toHaveAccessibleDescription("Last working year 2052");
    expect(
      within(screen.getByRole("group", { name: "Milestones" })).getByRole(
        "button",
        { name: "Retirement 2053", pressed: true },
      ),
    ).toBeInTheDocument();
    // The chance of success follows the milestone tile, with nothing to
    // draw the futures at, and the net worth follows it.
    expect(
      screen.getAllByText(
        (_content, element) => element?.hasAttribute("data-tone") === true,
        { suggest: false },
      ),
    ).toHaveLength(3);
    expect(screen.getByText("Chance of success")).toHaveClass("label");
    expect(
      screen.getByText("No spread to draw the futures from"),
    ).toBeInTheDocument();
    expect(screen.getByText("Net worth at 91")).toHaveClass("label");
    expect(screen.getByText(worthIn(retiring, 2083))).toHaveClass("figure");
    expect(screen.getByText("At the plan's own rates")).toBeInTheDocument();
    expect(
      screen.getAllByRole("paragraph").map((line) => line.textContent),
    ).toStrictEqual(["Last working year 2052"]);
    expect(screen.getByRole("application")).toHaveClass("recharts-surface");
    expect(marks()).toStrictEqual(["2053"]);
    expect(screen.getByRole("textbox", { name: "Retirement age" })).toHaveValue(
      "61",
    );
    expect(slider("Retirement age")).toHaveAttribute("min", "34");
    expect(slider("Retirement age")).toHaveAttribute("max", "91");
  });

  // Retiring at 34 stops the salary from 2026, so 2028 opens on less
  // than it does retiring at 61, and the chart's figure for it is the
  // engine's for the age moved to rather than the age handed down. With
  // no salary the mortgage is paid out of the savings, so the plan draws
  // a pension early in 2031 and runs out in 2034, and the chart marks
  // both beside the retirement in 2026.
  // On fake timers, so the save cannot fire however long the chart takes
  // to draw: on real ones a column for every account in every year took
  // the test past it under a loaded suite. The crosshair moves a frame
  // after its key, so the frame is stepped to by hand.
  it("projects every figure at the age moved to, before it is saved", () => {
    vi.useFakeTimers();
    const horizon = retiringAt({ ...retiring, years: 10 }, 40);
    render(board(horizon));

    typeAge("34");

    const chart = screen.getByRole("application");
    chart.focus();
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    const moved = totalIn(retiringAt(horizon, 34), 2028);

    expect(screen.getByText("2028 · Age 36")).toBeInTheDocument();
    expect(moved).not.toBe(totalIn(horizon, 2028));
    expect(screen.getByText(moved)).toHaveClass("figure");
    expect(marks()).toStrictEqual(["2026", "2031", "2034"]);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring this year, the plan runs out at 42 at its own rates.",
    );
    expect(saveAges).not.toHaveBeenCalled();
  });

  // Over the fixture's accounts as they are, the pension not droppable,
  // retiring at 50 the plan never runs out but draws on the pension at
  // 56, before its owner's pension age, which is falling short.
  it("says where the plan falls short by drawing a pension early at the age moved to", () => {
    stubChart();
    render(board(retiring, schedule, { owned: fixture }));

    typeAge("50");

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring at 50, the plan falls short at 56 at its own rates.",
    );
  });

  // Robin, the plan's owner, beside Sam, who retires at an age of their
  // own: the age shown is Robin's, so the sentence names them.
  it("names the plan's owner where another owner retires at an age of their own", () => {
    stubChart();
    render(
      board({ ...retiring, owners: [{ ...owners[0], name: "Robin" }, sam] }),
    );

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "With Robin retiring at 61, the plan lasts to 91 if its own rates hold.",
    );
  });

  // The retirement living is tied to start at retirement, so retiring
  // at 52 rather than 61 starts it in 2044 rather than 2053, and 2047
  // pays it beside the household spending that runs to 2051: the chart
  // gives the engine's figure for the line moved with the age, not the
  // one handed down. At 55 the pension is out of the liquidity until 57
  // and the ISA alone is counted, so its figure and the total read the
  // same, the total written last. On fake timers, as the test before it
  // is, so the save cannot fire and drop the draft before the figure is
  // read.
  it("moves a line tied to retirement with the age moved to, before it is saved", () => {
    vi.useFakeTimers();
    const horizon = { ...retiring, years: 28 };
    render(board(horizon, livingFrom(2053, true)));

    typeAge("52");

    const chart = screen.getByRole("application");
    chart.focus();
    for (let step = 0; step < 21; step += 1) {
      fireEvent.keyDown(chart, { key: "ArrowRight" });
    }
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    const early = retiringAt(horizon, 52);
    const moved = totalIn(early, 2047, livingFrom(2044, false));

    expect(screen.getByText("2047 · Age 55")).toBeInTheDocument();
    expect(moved).not.toBe(totalIn(early, 2047, livingFrom(2053, false)));
    expect(screen.getAllByText(moved).at(-1)).toHaveClass("figure");
    expect(saveAges).not.toHaveBeenCalled();
  });

  // The children leave home in 2040 and the downsize is in 2059, either
  // side of retirement in 2053, and each is marked beside it; the
  // retirement mark moves with the age as the others stay.
  it("marks every milestone the household lists beside retirement", () => {
    stubChart();
    render(board({ ...retiring, years: 34 }, schedule, { listed: milestones }));

    expect(marks()).toStrictEqual(["2040", "2053", "2059"]);

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });

    expect(marks()).toStrictEqual(["2040", "2054", "2059"]);
  });

  it("follows a dragged age at once and saves it once it has settled", () => {
    vi.useFakeTimers();
    stubChart();
    render(board());

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });

    expect(screen.getByText("Net worth · 2054 · age 62")).toBeInTheDocument();
    expect(marks()).toStrictEqual(["2054"]);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring at 62, the plan lasts to 91 if its own rates hold.",
    );
    expect(screen.getByRole("application")).toHaveAccessibleDescription(
      screen.getByRole("heading", { level: 2 }).textContent,
    );
    expect(saveAges).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(settle);
    });

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ retires: 62 }, null);
  });

  // Drawn in a scenario, so the age names it, and a save that lands
  // after the scenario is left is refused rather than kept elsewhere.
  it("saves the age to the branch the board was drawn on, by name", () => {
    vi.useFakeTimers();
    stubChart();
    render(
      board({ ...retiring, years: 30 }, schedule, { scenario: "Retire early" }),
    );

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    act(() => {
      vi.advanceTimersByTime(settle);
    });

    expect(saveAges).toHaveBeenCalledExactlyOnceWith(
      { retires: 62 },
      "Retire early",
    );
  });

  // The menu opens another scenario while an age stepped in the first
  // waits to be saved: the age names the scenario it was stepped in.
  it("saves a waiting age to the branch it was stepped in, not one opened since", () => {
    vi.useFakeTimers();
    stubChart();
    const horizon = { ...retiring, years: 30 };
    const { rerender } = render(
      board(horizon, schedule, { scenario: "Retire early" }),
    );

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    rerender(board(horizon, schedule, { scenario: "Move house" }));
    act(() => {
      vi.advanceTimersByTime(settle);
    });

    expect(saveAges).toHaveBeenCalledExactlyOnceWith(
      { retires: 62 },
      "Retire early",
    );
  });

  // The status is there and empty from the first paint, so nothing is
  // said as the board opens, and is emptied at every step, so a run of
  // steps is said once, as its save is sent.
  it("says the sentence to a screen reader once a dragged age has settled, and nothing before", () => {
    vi.useFakeTimers();
    stubChart();
    render(board());

    const status = screen.getByRole("status");

    expect(status).toBeEmptyDOMElement();

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });

    expect(status).toBeEmptyDOMElement();

    act(() => {
      vi.advanceTimersByTime(settle - 1);
    });

    expect(status).toBeEmptyDOMElement();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(status).toHaveTextContent(
      "Retiring at 62, the plan lasts to 91 if its own rates hold.",
    );

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowLeft" });

    expect(status).toBeEmptyDOMElement();

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowLeft" });
    act(() => {
      vi.advanceTimersByTime(settle);
    });

    expect(status).toHaveTextContent(
      "Retiring at 60, the plan lasts to 91 if its own rates hold.",
    );
  });

  it("saves a run of arrow steps once, at the age they stop on", () => {
    vi.useFakeTimers();
    stubChart();
    render(board({ ...retiring, years: 31 }));

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    act(() => {
      vi.advanceTimersByTime(settle);
    });

    expect(screen.getByText("Net worth · 2056 · age 64")).toBeInTheDocument();
    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ retires: 64 }, null);
  });

  // Retiring at 55 stops the salary six years sooner, so the plan
  // enters 2083 holding less, and the net worth tile reads the plan at
  // the age moved to, as the milestone tile does.
  it("moves the tile and the mark to a typed age, and saves it", () => {
    vi.useFakeTimers();
    stubChart();
    render(board());

    typeAge("55");
    act(() => {
      vi.advanceTimersByTime(settle);
    });

    const moved = worthIn(retiringAt(retiring, 55), 2083);

    expect(screen.getByText("Net worth · 2047 · age 55")).toBeInTheDocument();
    expect(marks()).toStrictEqual(["2047"]);
    expect(moved).not.toBe(worthIn(retiring, 2083));
    expect(screen.getByText(moved)).toHaveClass("figure");
    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ retires: 55 }, null);
  });

  // Moved to 62 over the store's 61, the board is handed 64, saved from
  // somewhere else: its draft was drawn over an age that has gone, and
  // the store's is shown.
  it("shows the store's age once it moves past a draft", () => {
    stubChart();
    const horizon = { ...retiring, years: 31 };
    const { rerender } = render(board(horizon));

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });

    expect(screen.getByText("Net worth · 2054 · age 62")).toBeInTheDocument();

    rerender(board(retiringAt(horizon, 64)));

    expect(screen.getByText("Net worth · 2056 · age 64")).toBeInTheDocument();
    expect(marks()).toStrictEqual(["2056"]);
  });

  it("puts the store's age back and says why when the store refuses it", async () => {
    vi.useFakeTimers();
    stubChart();
    vi.mocked(saveAges).mockResolvedValue(
      refused("A plan's owner retires no later than it ends"),
    );
    render(board({ ...retiring, years: 30 }));

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(settle);
    });

    expect(screen.getByText("Net worth · 2053 · age 61")).toBeInTheDocument();
    expect(marks()).toStrictEqual(["2053"]);
    expect(toast.add).toHaveBeenCalledExactlyOnceWith({
      description: "A plan's owner retires no later than it ends",
      title: "Retirement age not saved",
      type: "error",
    });
  });

  it("sends a save still waiting when the board is taken down", () => {
    vi.useFakeTimers();
    stubChart();
    const { unmount } = render(board({ ...retiring, years: 30 }));

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowLeft" });
    unmount();

    expect(saveAges).toHaveBeenCalledExactlyOnceWith({ retires: 60 }, null);

    vi.advanceTimersByTime(settle);

    expect(saveAges).toHaveBeenCalledOnce();
  });

  // The chart's place says there is nothing to project, so the age and
  // the chips above it go with the plot, and the tile keeps the last
  // working year.
  it("keeps the retirement tile, with no milestone to choose, over a projection of nothing", () => {
    render(
      <ProjectionBoard
        accounts={[]}
        milestones={milestones}
        plan={retiring}
        scenario={null}
        schedule={schedule}
        spread={short}
      />,
    );

    expect(screen.getByText("Nothing to project yet")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("Retirement")).toBeInTheDocument();
    expect(screen.getByText("Last working year 2052")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Milestones" }),
    ).not.toBeInTheDocument();
  });

  // The home and its mortgage alone hold something to project and
  // nothing for the futures to grow: the chart draws, and the chance
  // says why it does not, for itself and for each milestone reached
  // when conditions hold.
  it("says there are no savings for the futures to grow over a plan of a home and its mortgage alone", () => {
    render(
      board({ ...retiring, years: 34 }, schedule, {
        listed: milestones,
        owned: [home, mortgage],
        spread: { inflation: 0, rate: 0 },
      }),
    );

    expect(screen.getByRole("application")).toHaveClass("recharts-surface");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring at 61, the plan runs out at 61 at its own rates.",
    );
    expect(
      screen.getAllByText("No savings for the futures to grow"),
    ).toHaveLength(3);
    // The three milestones, and the mark where the plan runs out, at
    // retirement, since nothing is saved for the years after it.
    expect(marks()).toStrictEqual(["2040", "2053", "2059", "2053"]);
    expect(
      screen.queryByText(bySlot("milestone-chip-unplaced"), { suggest: false }),
    ).not.toBeInTheDocument();
  });

  // Born in 1992, a plan of three years from 2026 holds £30,000 in an
  // ISA and the fixture's home, spending £500 a month, which lasts, so
  // every future is the plan at its rates where nothing strays, and
  // each reaches thirty grand of net worth and thirty grand of liquid
  // net worth at once, in 2026; retiring at 92 falls past the plan's
  // years, so the milestone at 35, in 2027, is chosen to begin with.
  // The futures are drawn by the worker stood in for jsdom's missing
  // one, and until they are the milestones the run will place are said
  // to be coming; none reaches a million, whose chip gives the share
  // that do once they are. Each tile reads the measure its milestone is
  // on, so the home counts in the one and not in the other.
  it("draws the futures once, says a milestone reached when conditions hold is coming, and marks it at the median once the run is drawn", async () => {
    stubWorkers();
    stubChart();
    const planned = { ...retiringAt(retiring, 92), years: 3 };
    const isa: Account = {
      balance: 30000,
      growth: { kind: "plan" },
      id: 1,
      kind: "tax-free",
      name: "ISA",
      owner: 1,
    };
    const spending: Schedule = {
      expenses: [{ ...expenseLines[0], amount: 500, growth: "nominal" }],
      income: [],
    };
    const listed: readonly Milestone[] = [
      { conditions: atAge(35), id: 1, name: "Ada 18" },
      {
        conditions: [{ measure: "worth", of: "pounds", times: 30000 }],
        id: 2,
        name: "Thirty grand",
      },
      {
        conditions: [{ measure: "liquid", of: "pounds", times: 30000 }],
        id: 3,
        name: "Thirty liquid",
      },
      {
        conditions: [{ measure: "worth", of: "pounds", times: 1e6 }],
        id: 4,
        name: "A million",
      },
    ];
    render(
      board(planned, spending, {
        listed,
        owned: [isa, home],
        spread: { inflation: 0, rate: 0 },
      }),
    );

    // The chance tile's caption, held: what the run comes to is read off
    // it again rather than looked for over the screen, since a look over
    // the chart's every column costs about as much as a slice of the run,
    // which the worker double draws on the test's own thread, and the
    // run was looked for at every slice.
    const chance = screen.getByText("Drawing 0 of 1,000…");
    // The sentence reads the projection alone, so it is whole before any
    // future is drawn and the same once the run is.
    const headline = screen.getByRole("heading", { level: 2 });
    const said = "Working to 37, the plan lasts to 37 if its own rates hold.";

    expect(headline).toHaveTextContent(said);
    expect(screen.getByText("At Ada 18")).toBeInTheDocument();
    expect(chance).toBeInTheDocument();
    expect(screen.getAllByText("Drawing the futures…")).toHaveLength(3);
    expect(
      screen
        .getAllByText(bySlot("milestone-chip-unplaced"), { suggest: false })
        .map((chip) => chip.textContent),
    ).toStrictEqual(["Thirty grand …", "Thirty liquid …", "A million …"]);
    expect(chips()).toStrictEqual([
      "Ada 18 2027",
      "Thirty grand …",
      "Thirty liquid …",
      "A million …",
    ]);
    expect(marks()).toStrictEqual(["2027"]);

    await waitFor(
      () => {
        expect(chance).toHaveTextContent(/^Of 1,000 futures, lasting to 37$/);
      },
      { timeout: 5000 },
    );
    expect(headline).toHaveTextContent(said);
    expect(screen.getByText("100%")).toHaveClass("figure");
    expect(screen.getAllByText("Median of 1,000 futures · 2026")).toHaveLength(
      2,
    );
    expect(
      screen
        .getAllByText(bySlot("milestone-chip-unplaced"), { suggest: false })
        .map((chip) => chip.textContent),
    ).toStrictEqual(["A million reached in 0%"]);
    // The chips stand as they stood while the run was drawn, the plan's
    // own before those the run places, though those fall a year sooner.
    expect(chips()).toStrictEqual([
      "Ada 18 2027",
      "Thirty grand 2026",
      "Thirty liquid 2026",
      "A million reached in 0%",
    ]);
    // Recharts keeps a rule where it was mounted, so the ones the run
    // adds come after the plan's own, whatever their years.
    expect(new Set(marks())).toStrictEqual(new Set(["2026", "2027"]));

    fireEvent.click(screen.getByRole("button", { name: "Thirty grand 2026" }));

    expect(screen.getByText("At Thirty grand")).toBeInTheDocument();
    expect(screen.getByText(formatGbp(30000 + home.balance))).toHaveClass(
      "figure",
    );
    expect(screen.getByText("Net worth · 2026 · age 34")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Thirty liquid 2026" }));

    expect(screen.getByText("At Thirty liquid")).toBeInTheDocument();
    expect(screen.getByText("£30,000")).toHaveClass("figure");
    expect(
      screen.getByText("Liquid net worth · 2026 · age 34"),
    ).toBeInTheDocument();
  });

  // The plan above, its run standing at the first two slices, one on
  // each of the two workers a browser saying it has two cores draws on:
  // every future drawn so far reaches thirty grand in 2026, so it is
  // marked there while the rest are drawn, and none reaches a million,
  // which is said to be coming still.
  it("marks a milestone reached when conditions hold at the median of the futures drawn so far", async () => {
    stubWorkers(Stalled);
    stubChart();
    const isa: Account = {
      balance: 30000,
      growth: { kind: "plan" },
      id: 1,
      kind: "tax-free",
      name: "ISA",
      owner: 1,
    };
    render(
      board(
        { ...retiringAt(retiring, 92), years: 3 },
        {
          expenses: [{ ...expenseLines[0], amount: 500, growth: "nominal" }],
          income: [],
        },
        {
          listed: [
            {
              conditions: [{ measure: "worth", of: "pounds", times: 30000 }],
              id: 1,
              name: "Thirty grand",
            },
            {
              conditions: [{ measure: "worth", of: "pounds", times: 1e6 }],
              id: 2,
              name: "A million",
            },
          ],
          owned: [isa, home],
          spread: { inflation: 0, rate: 0 },
        },
      ),
    );

    expect(
      await screen.findByRole("button", { name: "Thirty grand 2026" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Drawing 20 of 1,000…")).toBeInTheDocument();
    expect(
      screen
        .getAllByText(bySlot("milestone-chip-unplaced"), { suggest: false })
        .map((chip) => chip.textContent),
    ).toStrictEqual(["A million …"]);
    expect(marks()).toStrictEqual(["2026"]);
  });

  // The children leave home in 2040, when the owner is 48: the tile
  // reads the plan then, and the chart draws that line solid. Moving
  // the age chooses retirement again, at the age moved to.
  it("reads the plan at the milestone a chip chooses, and at retirement again once the age moves", () => {
    stubChart();
    render(board({ ...retiring, years: 30 }, schedule, { listed: milestones }));

    fireEvent.click(
      screen.getByRole("button", { name: "Kids leave home 2040" }),
    );

    expect(screen.getByText("At Kids leave home")).toBeInTheDocument();
    expect(screen.getByText(worthIn(retiring, 2040))).toHaveClass("figure");
    expect(screen.getByText("Net worth · 2040 · age 48")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Kids leave home 2040" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Retirement 2053" }),
    ).toHaveAttribute("aria-pressed", "false");

    fireEvent.keyDown(slider("Retirement age"), { key: "ArrowRight" });

    expect(screen.getByText("At Retirement")).toBeInTheDocument();
    expect(screen.getByText("Net worth · 2054 · age 62")).toBeInTheDocument();
  });

  // Choosing a milestone reads a year off the run the board holds rather
  // than running the engine again, since a run the chart has not seen is
  // redrawn column by column, and that held the chip's press back.
  it("reads the milestone a chip chooses without running the engine again", () => {
    stubChart();
    render(board({ ...retiring, years: 30 }, schedule, { listed: milestones }));
    vi.mocked(project).mockClear();

    fireEvent.click(
      screen.getByRole("button", { name: "Kids leave home 2040" }),
    );

    expect(screen.getByText("At Kids leave home")).toBeInTheDocument();
    expect(project).not.toHaveBeenCalled();
  });

  // Retiring on twenty-five years of expenses in liquid net worth, the
  // plan at its own rates reaches it entering 2049, at 57, the pension
  // age, since the pension is no part of the liquid net worth before it:
  // retirement is chosen there and read on liquid net worth, and with no
  // age to drag, the row says what it is reached on. Ten thousand years
  // of expenses it never reaches, so there is no milestone to choose and
  // the tile says so.
  it("marks a retirement on conditions where the plan at its own rates reaches them, and says what it is reached on in the age's place", () => {
    stubChart();
    const reached = onConditions(25);
    const { measured } = futureOf(project(accounts, schedule, reached), {
      accounts,
      plan: reached,
      schedule,
    });
    const { rerender } = render(board(reached));

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring at 57 on its conditions, the plan lasts to 91 if its own rates hold.",
    );
    expect(screen.getByText("At Retirement")).toBeInTheDocument();
    expect(
      screen.getByText("Liquid net worth · 2049 · age 57"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(formatGbp(measured[2049 - 2026]?.liquid ?? 0)),
    ).toHaveClass("figure");
    expect(
      within(screen.getByRole("group", { name: "Milestones" })).getByRole(
        "button",
        { name: "Retirement 2049", pressed: true },
      ),
    ).toBeInTheDocument();
    expect(marks()).toStrictEqual(["2049"]);
    expect(
      screen.queryByRole("textbox", { name: "Retirement age" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("paragraph").map((line) => line.textContent),
    ).toStrictEqual(["Retirement · Liquid net worth ≥ 25 years of expenses"]);

    rerender(board(onConditions(10000)));

    const [tile] = screen.getAllByText(
      (_content, element) => element?.getAttribute("data-tone") === "inverse",
      { suggest: false },
    );

    expect(tile).toHaveTextContent(
      /^Retirement—yrsNot retired by the plan's end$/,
    );
    expect(marks()).toStrictEqual([]);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "The plan never reaches its retirement's conditions at its own rates.",
    );
  });

  // A year of expenses the plan holds from its first year, so it retires
  // then and runs out at 42, as retiring at 34 does; and spending twice
  // as much, it never reaches ten thousand years of them, and runs out
  // at 86 while still working.
  it("says a retirement on conditions reached in the plan's first year, and one never reached by a plan that also runs out", () => {
    stubChart();
    const spending: Schedule = {
      ...schedule,
      expenses: schedule.expenses.map((line) => ({
        ...line,
        amount: line.amount * 2,
      })),
    };
    const { rerender } = render(board(onConditions(1)));

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring this year on its conditions, the plan runs out at 42 at its own rates.",
    );

    rerender(board(onConditions(10000), spending));

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "The plan never reaches its retirement's conditions at its own rates, and runs out at 86.",
    );
  });

  // Born in 1992 and retiring at 28, the owner retired in 2020, before
  // the plan's years: the tile reads the first milestone they reach,
  // and with none, keeps the retirement tile.
  it("reads the first milestone the plan's years reach once retirement is before them, and the retirement tile with none", () => {
    stubChart();
    const retired = retiringAt(retiring, 28);
    const { rerender } = render(
      board(retired, schedule, { listed: milestones }),
    );

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retired at 28, the plan runs out at 42 at its own rates.",
    );
    expect(screen.getByText("At Kids leave home")).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Milestones" })).getAllByRole(
        "button",
      ),
    ).toHaveLength(2);

    rerender(board(retired, schedule));

    expect(screen.getByText("Retirement")).toBeInTheDocument();
    expect(screen.getByText("28")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Milestones" }),
    ).not.toBeInTheDocument();
  });

  // The scenario retires at 61, in 2053, and the household it is set
  // against at 64, in 2056: the milestone tile reads the scenario at its
  // retirement against the household at its own, and the net worth tile
  // the scenario at the plan's end against the household at its own,
  // each in pounds; the chart draws the household's line over the
  // scenario's columns. Neither has a spread to draw the futures at, so
  // the chance carries nothing.
  it("reads each tile against the household it is set against, and draws the household's line", () => {
    const household = retiringAt(retiring, 64);
    const worthOf = (held: Plan, year: number): number => {
      const point = pointIn(held, year, schedule);
      return point === undefined
        ? 0
        : Object.values(worthsIn(point, accounts)).reduce(
            (sum, worth) => sum + worth,
            0,
          );
    };
    const signed = (value: number): string =>
      `${value < 0 ? "−" : "+"}${formatGbp(Math.abs(value))}`;
    render(
      <ProjectionBoard
        accounts={accounts}
        against={{
          accounts,
          milestones: [],
          plan: household,
          schedule,
          spread: short,
        }}
        milestones={[]}
        plan={retiring}
        scenario={null}
        schedule={schedule}
        spread={short}
      />,
    );

    // The sentence is the scenario's own, retiring at 61, not the
    // household's.
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Retiring at 61, the plan lasts to 91 if its own rates hold.",
    );
    expect(
      screen.getByText(
        signed(worthOf(retiring, 2053) - worthOf(household, 2056)),
      ),
    ).toHaveClass("figure");
    expect(
      screen.getByText(
        signed(worthOf(retiring, 2083) - worthOf(household, 2083)),
      ),
    ).toHaveClass("figure");
    expect(screen.queryByText(/pp$/)).not.toBeInTheDocument();
    expect(
      screen.getAllByText(
        (_content, element) =>
          element?.classList.contains("recharts-line") === true,
        { suggest: false },
      ),
    ).toHaveLength(1);
  });

  // A household retired before its plan starts has no retirement in its
  // years for the scenario's to be read against, and a scenario retired
  // before its own keeps the retirement tile, which carries nothing; the
  // net worth is read against the household's either way.
  it("reads the milestone tile against nothing where either has no milestone in its years", () => {
    stubChart();
    // A delta in whole pounds, signed, which an axis label, shortened to
    // thousands or millions, never is.
    const deltas = (): readonly string[] =>
      screen
        .queryAllByText(/^[+−]£[\d,]+$/)
        .map(({ textContent }) => textContent);
    const set = (scenario: Plan, household: Plan): JSX.Element => (
      <ProjectionBoard
        accounts={accounts}
        against={{
          accounts,
          milestones: [],
          plan: household,
          schedule,
          spread: short,
        }}
        milestones={[]}
        plan={scenario}
        scenario={null}
        schedule={schedule}
        spread={short}
      />
    );
    const horizon = { ...retiring, years: 30 };
    const { rerender } = render(set(horizon, retiringAt(horizon, 28)));

    expect(screen.getByText("At Retirement")).toBeInTheDocument();
    expect(deltas()).toHaveLength(1);

    rerender(set(retiringAt(horizon, 28), horizon));

    expect(screen.getByText("Retirement")).toBeInTheDocument();
    expect(deltas()).toHaveLength(1);
  });
});
