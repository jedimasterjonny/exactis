import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Account } from "@/data/accounts";
import type { Schedule } from "@/engine/cash-flow";

import { FuturesWall } from "@/components/app/organisms/futures-wall";
import { expenseLines } from "@/data/expenses.fixture";
import { working } from "@/data/owners.fixture";
import { forget } from "@/hooks/use-futures";
import { field } from "@/test/dom";
import { FuturesWorker, stubWorkers } from "@/test/futures-worker";

import { ChanceScreen } from "./chance-screen";

vi.mock("@/actions/milestones", () => ({
  removeMilestone: vi.fn(),
  saveMilestone: vi.fn(),
}));

// The wall has its own test, over futures of its own. Drawn here it adds
// a thousand cells to every look at the screen once a run lands, which
// took this file's slowest test from about 1.1s to 2s locally, past the
// 5s limit on a slow runner; so the screen is read without it, and only
// what the board hands it is.
/* eslint-disable @typescript-eslint/naming-convention -- mock factory keys must mirror the exported names, which are a component's */
vi.mock("@/components/app/organisms/futures-wall", () => ({
  FuturesWall: vi.fn((): null => null),
}));
/* eslint-enable @typescript-eslint/naming-convention -- the exported names end with the factory */

// Born in 1992, from January 2026 over three years, so the plan runs to
// 37 and every future is drawn in a moment; no inflation, so every
// figure is the pounds it states.
const plan = {
  born: 1992,
  from: 2026,
  inflation: 0,
  month: 0,
  owners: [working],
  rate: 0,
  retires: 92,
  years: 3,
};

const isa: Account = {
  balance: 30000,
  growth: { kind: "plan" },
  id: 1,
  kind: "tax-free",
  name: "ISA",
  owner: 1,
};

const home: Account = {
  balance: 400000,
  growth: { kind: "fixed", rate: 0 },
  id: 2,
  kind: "house",
  name: "Home",
};

const nothingStrays = { inflation: 0, rate: 0 };

// The card fanning the run over the plan's years, which the share out of
// money is looked for in before the run is drawn or once it has landed,
// and never polled for.
function fan(): HTMLElement {
  return screen.getByRole("region", { name: "Year by year" });
}

// The card saying what the futures come to. What the run comes to is
// looked for in it, or in the header, rather than over the screen: the
// worker double draws the run on the test's own thread, a look over the
// screen reads the fan's every node and costs about as much as a slice
// of the run, and the run is looked for at every slice, so looking over
// the screen doubled the time the run took.
function outcomes(): HTMLElement {
  return screen.getByRole("region", { name: "What the futures come to" });
}

// What goes out a month, fixed in pounds, with nothing coming in.
function spending(amount: number): Schedule {
  return {
    expenses: [{ ...expenseLines[0], amount, growth: "nominal" }],
    income: [],
  };
}

describe("ChanceScreen", () => {
  // jsdom has no Worker, and the chance of success draws its futures on
  // a worker for each core, two here.
  beforeEach(() => {
    stubWorkers();
    // Each test opens a page of its own, with no run kept from the last.
    forget();
  });

  it("says there is nothing to draw the futures at while the plan has no spread", () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={{ short: "No CMA is pulled" }}
      />,
    );

    const card = screen.getByRole("region", { name: "How many futures last" });

    expect(screen.getByText("Sect. II · Chance of success")).toHaveClass(
      "label",
    );
    expect(
      screen.getAllByText("No spread to draw the futures from"),
    ).toHaveLength(2);
    expect(
      within(card).getByText("No CMA is pulled. Set it on Assumptions."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Draw again" }),
    ).not.toBeInTheDocument();
  });

  it("says there are no savings for the futures to grow while the plan holds none", () => {
    render(
      <ChanceScreen
        accounts={[home]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    expect(
      screen.getAllByText("No savings for the futures to grow"),
    ).toHaveLength(2);
    expect(
      screen.getByText(/^Add a pension, an ISA or a savings account/),
    ).toBeInTheDocument();
  });

  // Nothing strays, so every future is the plan at its own rates: £30,000
  // drawn £6,000 a year holds £12,000 entering 2029, its last year. The
  // owner retires past the plan's end, so every future is graded against
  // the £12,000 of that last year, and lasting on it is comfortable.
  it("draws the futures as the screen opens, saying how far the run has come, then what they come to", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    expect(screen.getByText(/^Drawing \d+ of 1,000 futures…$/)).toHaveClass(
      "text-muted-foreground",
    );
    // Nothing is said as the run is drawn, from a status there from the
    // first paint, and the chance once as it lands.
    expect(
      within(screen.getByRole("banner")).getByRole("status"),
    ).toBeEmptyDOMElement();
    expect(
      within(outcomes()).getByRole("heading", { level: 2 }),
    ).toHaveTextContent(
      "Drawing the futures to count how many of 1,000 last to 37…",
    );
    expect(within(fan()).getAllByRole("paragraph").at(-1)).toHaveTextContent(
      "The share out of money is drawn once all the futures are in.",
    );
    const sensitivity = screen.getByRole("region", {
      name: "What moves the chance",
    });
    expect(within(sensitivity).getAllByRole("paragraph")[0]).toHaveTextContent(
      "Each change is tried once the spending shares are counted.",
    );
    expect(within(sensitivity).getByText("The plan")).toBeInTheDocument();
    expect(
      within(sensitivity).queryByRole("progressbar"),
    ).not.toBeInTheDocument();
    expect(
      await within(screen.getByRole("banner")).findByText(
        "1,000 futures, age 34 to 37",
        {},
        { timeout: 5000 },
      ),
    ).toHaveClass("text-muted-foreground");
    expect(
      within(screen.getByRole("banner")).getByRole("status"),
    ).toHaveTextContent(
      /^Chance of success 100%, of 1,000 futures lasting to 37$/v,
    );
    expect(
      within(outcomes()).getByRole("heading", { level: 2 }),
    ).toHaveTextContent(
      "1,000 of 1,000 futures last to 37, most of them comfortably.",
    );
    expect(
      screen.getByRole("application", {
        name: "What the futures are worth as each year opens",
      }),
    ).toHaveAccessibleDescription(
      "1,000 of 1,000 futures last to 37, most of them comfortably.",
    );
    // The whole run is in, and none of it ran out.
    expect(within(fan()).getAllByRole("paragraph").at(-1)).toHaveTextContent(
      "None of the futures run out of money.",
    );
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    // The board hands the wall the whole run once it is drawn.
    expect(vi.mocked(FuturesWall).mock.lastCall?.[0]).toMatchObject({
      count: 1000,
      futures: expect.objectContaining({ length: 1000 }) as unknown,
      isDone: true,
    });
  });

  // Two workers draw the run, one for each of the two cores the tests'
  // browser says it has, and two more the search once it is in, and not
  // before. The search is not waited out: a thousand futures tried on
  // the test's own thread take seconds, so the card is read as it starts,
  // and the figures it reads are its own tests'.
  it("searches the futures for where the plan breaks once they are drawn", async () => {
    const started: FuturesWorker[] = [];
    vi.stubGlobal(
      "Worker",
      vi.fn(function start() {
        const worker = new FuturesWorker();
        started.push(worker);
        return worker;
      }),
    );
    const breaks = (): HTMLElement =>
      screen.getByRole("region", { name: "Where the plan breaks" });
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    expect(within(breaks()).getAllByRole("paragraph")[0]).toHaveTextContent(
      "The search starts once the futures are drawn.",
    );
    const sensitivity = screen.getByRole("region", {
      name: "What moves the chance",
    });
    expect(within(sensitivity).getByText("Sect. II.iv")).toHaveClass("label");
    expect(within(sensitivity).getAllByRole("paragraph")[0]).toHaveTextContent(
      "Each change is tried once the spending shares are counted.",
    );
    expect(field("Retirement age to try", breaks())).toBeDisabled();
    expect(started).toHaveLength(2);
    await within(screen.getByRole("banner")).findByText(
      "1,000 futures, age 34 to 37",
      {},
      { timeout: 5000 },
    );
    expect(within(breaks()).getAllByRole("paragraph")[0]).toHaveTextContent(
      "Searching the futures for where 9 in 10 of them last…",
    );
    expect(field("Retirement age to try", breaks())).toBeDisabled();
    expect(started).toHaveLength(4);
  });

  it("draws the futures again from the header once they are drawn", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );
    const header = within(screen.getByRole("banner"));
    await header.findByText(
      "1,000 futures, age 34 to 37",
      {},
      { timeout: 5000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "Draw again" }));

    expect(header.getByText("Drawing 0 of 1,000 futures…")).toBeInTheDocument();
    expect(header.getByRole("status")).toBeEmptyDOMElement();
    expect(within(outcomes()).getAllByRole("paragraph")[0]).toHaveTextContent(
      /^…$/,
    );
    expect(
      within(outcomes()).getByRole("heading", { level: 2 }),
    ).toHaveTextContent(
      "Drawing the futures to count how many of 1,000 last to 37…",
    );
    expect(within(fan()).getAllByRole("paragraph").at(-1)).toHaveTextContent(
      "The share out of money is drawn once all the futures are in.",
    );
    const sensitivity = screen.getByRole("region", {
      name: "What moves the chance",
    });
    expect(within(sensitivity).getAllByRole("paragraph")[0]).toHaveTextContent(
      "Each change is tried once the spending shares are counted.",
    );
    expect(within(sensitivity).getByText("The plan")).toBeInTheDocument();
    expect(
      within(sensitivity).queryByRole("progressbar"),
    ).not.toBeInTheDocument();

    await header.findByText(
      "1,000 futures, age 34 to 37",
      {},
      { timeout: 5000 },
    );

    expect(header.getByRole("status")).toHaveTextContent(
      /^Chance of success 100%, of 1,000 futures lasting to 37$/v,
    );
  });

  // £30,000 at 5% drawn £10,000 a year lasts at its rates with some
  // £3,000 to spare, so straying 15% a year more than a tenth fall short.
  it("grades every future drawn, those that last and those that fall short", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={{ ...plan, rate: 0.05, retires: 35 }}
        schedule={spending(10000 / 12)}
        spread={{ inflation: 0.02, rate: 0.15 }}
      />,
    );

    const verdict = await within(outcomes()).findByRole(
      "heading",
      { level: 2, name: /^\d+ of 1,000 futures last to 37, / },
      { timeout: 5000 },
    );
    const lasted = Number.parseInt(verdict.textContent, 10);

    expect(1000 - lasted).toBeGreaterThan(100);
    expect(
      screen.getByRole("table", { name: `Lasted · ${String(lasted)}` }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", {
        name: `Fell short · ${String(1000 - lasted)}`,
      }),
    ).toBeInTheDocument();
  });

  // Worth £30,000 as it opens, every future reaches that much at once,
  // at 34, and the milestones are read over the futures drawn.
  it("lists the milestones beneath the fan, read over the futures drawn", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[
          {
            conditions: [{ measure: "worth", of: "pounds", times: 30000 }],
            id: 1,
            name: "Thirty grand",
          },
        ]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    const card = screen.getByRole("region", {
      name: "When the milestones are reached",
    });

    expect(within(card).getByText("Sect. II.iii")).toHaveClass("label");
    // Drawn folded and in its columns, so each figure is found twice.
    expect(
      await within(card).findAllByText("100%", {}, { timeout: 5000 }),
    ).toHaveLength(2);
    expect(within(card).getByText("Median · age 34")).toHaveClass("label");
    expect(within(card).getByText("Median 2026 · age 34")).toBeInTheDocument();
  });

  // A pension alone, drawn from at 34, long before it can be: the plan
  // lasts at its own rates only by the early draw, every year from 2026.
  it("says before the count that the plan lasts at its own rates only by drawing a pension early", () => {
    render(
      <ChanceScreen
        accounts={[{ ...isa, balance: 1000000, kind: "tax-deferred" }]}
        milestones={[]}
        plan={plan}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    const caution = screen.getByRole("note");

    expect(caution).toHaveTextContent(
      /^The plan lasts at its own rates only by drawing a pension early, at 34$/,
    );
  });

  // £30,000 drawn £12,000 a year runs out in 2028, at 36, at the plan's
  // own rates, and so does every future where nothing strays.
  it("says before the count that the plan runs out even at its own rates", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={plan}
        schedule={spending(1000)}
        spread={nothingStrays}
      />,
    );

    const caution = screen.getByRole("note");

    expect(caution).toHaveTextContent(
      /^The plan runs out at 36 even at its own rates$/,
    );
    expect(
      await within(outcomes()).findByRole(
        "heading",
        { level: 2, name: "0 of 1,000 futures last to 37." },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
  });

  // £30,000 drawn £6,000 a year lasts, but never makes ten million, so
  // an owner retiring on it never retires, at the plan's own rates or in
  // any future where nothing strays, and none of them lasts.
  it("says before the count that the plan never reaches its retirement's conditions at its own rates, and counts the futures that never retire", async () => {
    render(
      <ChanceScreen
        accounts={[isa]}
        milestones={[]}
        plan={{
          ...plan,
          owners: [
            {
              ...working,
              retirement: [{ measure: "worth", of: "pounds", times: 10000000 }],
            },
          ],
          retires: 38,
        }}
        schedule={spending(500)}
        spread={nothingStrays}
      />,
    );

    expect(screen.getByRole("note")).toHaveTextContent(
      /^The plan never reaches its retirement's conditions at its own rates$/,
    );
    expect(
      await within(outcomes()).findByRole(
        "heading",
        { level: 2, name: "0 of 1,000 futures last to 37." },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("region", { name: "How many futures last" }),
      ).getByText("Never retired"),
    ).toBeInTheDocument();
  });
});
