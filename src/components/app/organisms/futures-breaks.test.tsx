import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Owner } from "@/data/owners";
import type { Plan } from "@/data/plan";
import type { Breaks } from "@/engine/futures";

import { atAge } from "@/data/milestones";
import { working } from "@/data/owners.fixture";
import { bySlot, commit, field, slider } from "@/test/dom";

import { FuturesBreaks } from "./futures-breaks";

// Born in 1988, from January 2026 to 2078, so the plan runs from 38 to
// 90, retiring at 58.
const plan: Plan = {
  born: 1988,
  from: 2026,
  inflation: 0,
  month: 0,
  owners: [{ ...working, born: 1988 }],
  rate: 0,
  retires: 58,
  years: 52,
};

// Robin, the plan's owner; Kit, retiring with them, two years older;
// and Ash, two years younger, retiring at an age of their own, 56.
const robin: Owner = { ...working, born: 1988, name: "Robin" };
const kit: Owner = { born: 1986, id: 2, name: "Kit", retirement: "retirement" };
const ash: Owner = { born: 1990, id: 3, name: "Ash", retirement: atAge(56) };

function card(): HTMLElement {
  return screen.getByRole("region", { name: "Where the plan breaks" });
}

// What each figure shows, its label then its figure and its notes.
function figures(region: HTMLElement = card()): (null | string)[][] {
  return within(region)
    .getAllByRole("term")
    .map((term) => [
      term.textContent,
      ...within(term.parentElement ?? term)
        .getAllByRole("definition")
        .map(({ textContent }) => textContent),
    ]);
}

// A search done, nine in ten lasting retiring at the age given and on
// the cut given, the age and the brackets its search left the futures
// in left out where it is not searched.
function searchedAt(
  age: null | number | undefined,
  cut: null | number,
): { readonly breaks: Breaks } {
  return {
    breaks: { ...(age !== undefined && { age, ages: [] }), cut, cuts: [] },
  };
}

// Invented counts on each share of the spending, the least share first:
// 998 of 1,000 lasting on half the spending, 900 on 93% and 410 on half
// as much again.
const lasting = [
  { cut: 50, lasted: 998 },
  { cut: 7, lasted: 900 },
  { cut: -50, lasted: 410 },
];

// The curve of how many futures last on each share of the spending.
function curve(region: HTMLElement = card()): HTMLElement {
  return within(region).getByRole("application", {
    name: "How many futures last on each share of the spending planned",
  });
}

// What the curve's caption says, beneath the box.
function curveCaption(region: HTMLElement = card()): null | string {
  return within(region).getAllByRole("paragraph")[1]?.textContent ?? null;
}

// The box the curve is drawn in, which stands at the height it is drawn
// at whatever it holds. It has no role or name, so no query is more
// accessible than its class.
function plot(region: HTMLElement = card()): HTMLElement {
  return within(region).getByText(
    (_content, element) => element?.classList.contains("h-48") === true,
    { suggest: false },
  );
}

// The svg text recharts draws reading the words given, as the curve's
// ring is named.
function ringedAs(
  words: string,
  region: HTMLElement = card(),
): HTMLElement | null {
  return within(region).queryByText(
    (_content, element) =>
      element?.tagName === "text" && element.textContent === words,
    { suggest: false },
  );
}

// An age tried at the age given, the count of futures lasting at it
// given where it is in, calling back with every age committed.
function triedAt(
  age: number,
  lasted?: number,
): {
  readonly age: number;
  readonly lasted: number | undefined;
  readonly onAge: (age: number) => void;
} {
  return { age, lasted, onAge: vi.fn<(age: number) => void>() };
}

// What a screen reader reads beneath the card's verdict and the curve's
// caption, in its order: the age tried's hint, its readout while it is
// counted, and what it is told of it.
function triedHeard(region: HTMLElement = card()): (null | string)[] {
  return within(region)
    .getAllByRole("paragraph")
    .slice(2)
    .map(({ textContent }) => textContent);
}

// What the card shows beneath its verdict and the curve's caption, in
// its order, whether or not a screen reader reads it: the age tried's
// hint, its readout, and what a screen reader is told of it.
function triedSays(region: HTMLElement = card()): (null | string)[] {
  return within(region)
    .getAllByRole("paragraph", { hidden: true, suggest: false })
    .slice(2)
    .map(({ textContent }) => textContent);
}

function verdict(region: HTMLElement = card()): null | string {
  return within(region).getAllByRole("paragraph")[0]?.textContent ?? null;
}

describe("FuturesBreaks", () => {
  // The line waiting in the verdict's place is set as the verdict is,
  // muted, so it takes the lines the verdict lands on.
  it("says the search waits on the futures before they are drawn, in the verdict's style, the figures held beside what each is read against", () => {
    render(<FuturesBreaks plan={plan} />);

    expect(within(card()).getByText("Sect. II.i")).toHaveClass("label");
    expect(verdict()).toBe("The search starts once the futures are drawn.");
    expect(within(card()).getAllByRole("paragraph")[0]).toHaveClass(
      "heading",
      "text-xl",
      "text-balance",
      "text-muted-foreground",
    );
    expect(figures()).toStrictEqual([
      [
        "Retirement age",
        "…",
        "Against the plan's own age, spending as planned",
      ],
      [
        "Spending",
        "…",
        "Of the spending planned, from this year on, retiring at 58",
      ],
    ]);
  });

  it("stands the curve's box and its caption before the search is done, saying when the shares are counted, with no curve and no bar, even handed counts", () => {
    const { rerender } = render(<FuturesBreaks plan={plan} />);

    expect(
      within(card()).getByText(
        "The futures are counted on each share of the spending once they are searched.",
      ),
    ).toBeInTheDocument();
    expect(within(card()).queryByRole("application")).not.toBeInTheDocument();
    expect(within(card()).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(curveCaption()).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, retiring at 58",
    );
    rerender(
      <FuturesBreaks
        plan={plan}
        searched={{ breaks: undefined, done: 67, lasting }}
      />,
    );
    expect(
      within(card()).getByText(
        "The futures are counted on each share of the spending once they are searched.",
      ),
    ).toBeInTheDocument();
    expect(within(card()).queryByRole("application")).not.toBeInTheDocument();
    expect(within(card()).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(curveCaption()).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, retiring at 58",
    );
  });

  // The ring is drawn a pass after the rest, as recharts lays its layers.
  it("draws how many futures last on each share once the search is done, after the figures and before the age tried, described by the verdict and ringing the spending's figure", async () => {
    render(
      <FuturesBreaks
        plan={plan}
        searched={{ ...searchedAt(61, 7), lasting }}
        tried={triedAt(58, 874)}
      />,
    );
    const region = card();
    const chart = curve(region);

    expect(chart).toHaveAccessibleDescription(
      "9 in 10 futures last retiring at 61, or on 93% of the spending planned.",
    );
    expect(curveCaption(region)).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, retiring at 58",
    );
    expect(
      within(region).queryByText(
        "Counting the futures on each share of the spending…",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(region)
        .getAllByRole("definition")
        .at(-1)
        ?.compareDocumentPosition(chart) ?? Node.DOCUMENT_POSITION_PRECEDING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      chart.compareDocumentPosition(field("Retirement age to try", region)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(
      () => {
        expect(ringedAs("93%", region)).toBeInTheDocument();
      },
      { interval: 1 },
    );
  });

  it("says it counts the futures on each share while they are counted, none counted until it is told, its caption beneath", () => {
    render(<FuturesBreaks plan={plan} searched={searchedAt(61, 7)} />);

    expect(within(card()).queryByRole("application")).not.toBeInTheDocument();
    expect(
      within(card()).getByText(
        "Counting the futures on each share of the spending…",
      ),
    ).toBeInTheDocument();
    expect(
      within(card()).getByRole("progressbar", {
        name: "Counting the futures on each share of the spending…",
        value: { now: 0 },
      }),
    ).toBeInTheDocument();
    expect(curveCaption()).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, retiring at 58",
    );
  });

  it("fills the bar beneath the counting with how much of it is done", () => {
    render(
      <FuturesBreaks
        plan={plan}
        searched={{ ...searchedAt(61, 7), done: 67 }}
      />,
    );

    expect(
      within(card()).getByRole("progressbar", {
        name: "Counting the futures on each share of the spending…",
        value: { now: 67 },
      }),
    ).toBeInTheDocument();
  });

  // Fewer than nine in ten last even on half the spending, so the
  // spending's figure has no share to ring.
  it("rings no share where fewer than nine in ten last even on half the spending", async () => {
    const { rerender } = render(
      <FuturesBreaks
        plan={plan}
        searched={{ ...searchedAt(64, 7), lasting }}
      />,
    );
    const region = card();
    await waitFor(
      () => {
        expect(ringedAs("93%", region)).toBeInTheDocument();
      },
      { interval: 1 },
    );

    rerender(
      <FuturesBreaks
        plan={plan}
        searched={{ ...searchedAt(64, null), lasting }}
      />,
    );

    expect(curve(region)).toBeInTheDocument();
    await waitFor(
      () => {
        expect(ringedAs("93%", region)).not.toBeInTheDocument();
      },
      { interval: 1 },
    );
    expect(ringedAs("Under 50%", region)).not.toBeInTheDocument();
  });

  // The curve is drawn on the plan as it retires, whatever age is
  // tried, so its caption reads as the spending's note does.
  it("captions the curve with the retirement the spending is read against, naming the plan's owner where another retires at an age of their own", () => {
    const onConditions = {
      ...plan,
      owners: [
        {
          ...working,
          born: 1988,
          retirement: [
            { measure: "worth", of: "pounds", times: 900000 } as const,
          ],
        },
      ],
    };
    const { rerender } = render(
      <FuturesBreaks plan={onConditions} searched={searchedAt(undefined, 7)} />,
    );
    const region = card();

    expect(curveCaption(region)).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, retiring on its conditions",
    );
    rerender(
      <FuturesBreaks
        plan={{ ...plan, retires: 35 }}
        searched={searchedAt(undefined, 7)}
      />,
    );
    expect(curveCaption(region)).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on",
    );
    rerender(
      <FuturesBreaks
        plan={{ ...plan, owners: [robin, ash] }}
        searched={searchedAt(61, 7)}
        tried={triedAt(58, 874)}
      />,
    );
    expect(curveCaption(region)).toBe(
      "Futures lasting, of 1,000, on each share of the spending planned, from this year on, with Robin retiring at 58",
    );
  });

  it("says the futures are being searched while the search runs, in the verdict's style, the figures held until it is done", () => {
    render(<FuturesBreaks plan={plan} searched={{ breaks: undefined }} />);

    expect(verdict()).toBe(
      "Searching the futures for where 9 in 10 of them last…",
    );
    expect(within(card()).getAllByRole("paragraph")[0]).toHaveClass(
      "heading",
      "text-xl",
      "text-balance",
      "text-muted-foreground",
    );
    expect(figures()).toStrictEqual([
      [
        "Retirement age",
        "…",
        "Against the plan's own age, spending as planned",
      ],
      [
        "Spending",
        "…",
        "Of the spending planned, from this year on, retiring at 58",
      ],
    ]);
  });

  it("reads the age and the spending nine in ten futures last at, against the plan's", () => {
    render(<FuturesBreaks plan={plan} searched={searchedAt(61, 7)} />);

    expect(verdict()).toBe(
      "9 in 10 futures last retiring at 61, or on 93% of the spending planned.",
    );
    expect(figures()).toStrictEqual([
      [
        "Retirement age",
        "61 yrs",
        "3 years after the plan retires, spending as planned",
      ],
      [
        "Spending",
        "93%",
        "Of the spending planned, from this year on, retiring at 58",
      ],
    ]);
  });

  it("reads an age before the plan's, a year after it and the plan's own against it", () => {
    const { rerender } = render(
      <FuturesBreaks plan={plan} searched={searchedAt(56, 0)} />,
    );
    const region = card();

    expect(figures(region)[0]).toStrictEqual([
      "Retirement age",
      "56 yrs",
      "2 years before the plan retires, spending as planned",
    ]);
    rerender(<FuturesBreaks plan={plan} searched={searchedAt(59, 0)} />);
    expect(figures(region)[0]?.[2]).toBe(
      "1 year after the plan retires, spending as planned",
    );
    rerender(<FuturesBreaks plan={plan} searched={searchedAt(58, 0)} />);
    expect(figures(region)[0]?.[2]).toBe(
      "As the plan retires, spending as planned",
    );
  });

  it("reads retiring as the plan opens as now, and half as much again as the most searched", () => {
    render(<FuturesBreaks plan={plan} searched={searchedAt(38, -50)} />);
    const region = card();

    expect(verdict(region)).toBe(
      "9 in 10 futures last retiring this year, or on 150% or more of the spending planned.",
    );
    expect(figures(region)).toStrictEqual([
      ["Retirement age", "Now", "9 in 10 last retiring this year"],
      ["Spending", "150%+", "9 in 10 last even on half as much again"],
    ]);
  });

  it("says where fewer than nine in ten last at either end searched", () => {
    const { rerender } = render(
      <FuturesBreaks plan={plan} searched={searchedAt(null, 20)} />,
    );
    const region = card();

    expect(verdict(region)).toBe(
      "9 in 10 futures last on 80% of the spending planned.",
    );
    expect(figures(region)[0]).toStrictEqual([
      "Retirement age",
      "—",
      "Fewer than 9 in 10 last even working to 90",
    ]);
    rerender(<FuturesBreaks plan={plan} searched={searchedAt(null, -50)} />);
    expect(verdict(region)).toBe(
      "9 in 10 futures last on 150% or more of the spending planned.",
    );
    rerender(<FuturesBreaks plan={plan} searched={searchedAt(64, null)} />);
    expect(verdict(region)).toBe("9 in 10 futures last retiring at 64.");
    expect(figures(region)[1]).toStrictEqual([
      "Spending",
      "Under 50%",
      "Fewer than 9 in 10 last even at half the spending",
    ]);
    rerender(<FuturesBreaks plan={plan} searched={searchedAt(null, null)} />);
    expect(verdict(region)).toBe(
      "Fewer than 9 in 10 futures last, even working to 90 or on half the spending planned.",
    );
  });

  it("searches the spending alone where retirement waits on conditions, and says so", () => {
    const onConditions = {
      ...plan,
      owners: [
        {
          ...working,
          born: 1988,
          retirement: [
            { measure: "worth", of: "pounds", times: 900000 } as const,
          ],
        },
      ],
    };
    const { rerender } = render(<FuturesBreaks plan={onConditions} />);
    const region = card();

    expect(figures(region)).toStrictEqual([
      [
        "Spending",
        "…",
        "Of the spending planned, from this year on, retiring on its conditions",
        "Retirement waits on its conditions, so only the spending is searched.",
      ],
    ]);
    rerender(
      <FuturesBreaks plan={onConditions} searched={searchedAt(undefined, 7)} />,
    );
    expect(verdict(region)).toBe(
      "9 in 10 futures last on 93% of the spending planned.",
    );
    expect(figures(region)).toStrictEqual([
      [
        "Spending",
        "93%",
        "Of the spending planned, from this year on, retiring on its conditions",
        "Retirement waits on its conditions, so only the spending is searched.",
      ],
    ]);
    rerender(
      <FuturesBreaks
        plan={onConditions}
        searched={searchedAt(undefined, null)}
      />,
    );
    expect(verdict(region)).toBe(
      "Fewer than 9 in 10 futures last, even on half the spending planned.",
    );
  });

  it("searches the spending alone where retirement has begun, and says so", () => {
    render(
      <FuturesBreaks
        plan={{ ...plan, retires: 35 }}
        searched={searchedAt(undefined, 7)}
      />,
    );

    expect(figures()).toStrictEqual([
      [
        "Spending",
        "93%",
        "Of the spending planned, from this year on",
        "Retirement has begun, so only the spending is searched.",
      ],
    ]);
  });

  it("tries a retirement age beneath the figures once the search is done, reading the plan's own as the plan stands", () => {
    render(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(58, 874)}
      />,
    );

    expect(field("Retirement age to try", card())).toHaveValue("58");
    expect(figures()).toHaveLength(2);
    expect(triedSays()).toStrictEqual([
      "Tried here only; the plan retires at 58",
      "874 of 1,000 futures last as the plan stands, retiring at 58.",
      "874 of 1,000 futures last as the plan stands, retiring at 58.",
    ]);
    expect(triedHeard()).toStrictEqual([
      "Tried here only; the plan retires at 58",
      "874 of 1,000 futures last as the plan stands, retiring at 58.",
    ]);
  });

  // While the count is in, the sentence shown is hidden from a screen
  // reader, which reads the one it is told instead, so it reads it once;
  // while it is counted, it reads the sentence shown and is told nothing.
  it("reads another age spending as planned, an ellipsis in place of its count while it is counted, telling a screen reader only once it lands, and once", () => {
    const { rerender } = render(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(64)}
      />,
    );
    const region = card();

    expect(triedSays(region).slice(1)).toStrictEqual([
      "… of 1,000 futures last retiring at 64, spending as planned.",
      "",
    ]);
    expect(triedHeard(region).slice(1)).toStrictEqual([
      "… of 1,000 futures last retiring at 64, spending as planned.",
      "",
    ]);
    rerender(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(64, 812)}
      />,
    );
    expect(triedSays(region).slice(1)).toStrictEqual([
      "812 of 1,000 futures last retiring at 64, spending as planned.",
      "812 of 1,000 futures last retiring at 64, spending as planned.",
    ]);
    expect(triedHeard(region).slice(1)).toStrictEqual([
      "812 of 1,000 futures last retiring at 64, spending as planned.",
    ]);
  });

  it("reads the age the plan opens at as this year and its last as working to it, as the plan stands where it retires there", () => {
    const { rerender } = render(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(38, 640)}
      />,
    );
    const region = card();

    expect(triedSays(region)[1]).toBe(
      "640 of 1,000 futures last retiring this year, spending as planned.",
    );
    rerender(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(90, 951)}
      />,
    );
    expect(triedSays(region)[1]).toBe(
      "951 of 1,000 futures last working to 90, spending as planned.",
    );
    rerender(
      <FuturesBreaks
        plan={{ ...plan, retires: 38 }}
        searched={searchedAt(38, 7)}
        tried={triedAt(38, 1000)}
      />,
    );
    expect(triedSays(region).slice(0, 2)).toStrictEqual([
      "Tried here only; the plan retires this year",
      "1,000 of 1,000 futures last as the plan stands, retiring this year.",
    ]);
    rerender(
      <FuturesBreaks
        plan={{ ...plan, retires: 90 }}
        searched={searchedAt(null, 7)}
        tried={triedAt(90, 0)}
      />,
    );
    expect(triedSays(region)[1]).toBe(
      "0 of 1,000 futures last as the plan stands, working to 90.",
    );
  });

  it("calls back with each age committed and nothing else, held within the plan's ages", () => {
    const tried = triedAt(58, 874);
    render(
      <FuturesBreaks plan={plan} searched={searchedAt(61, 7)} tried={tried} />,
    );
    const box = field("Retirement age to try", card());

    commit(box, "64");
    commit(box, "20");
    commit(box, "95");

    expect(vi.mocked(tried.onAge).mock.calls).toStrictEqual([[64], [38], [90]]);
  });

  // A drag gives every age the thumb passes and the one it is let go
  // at, which jsdom cannot drag; a key step and a change to the thumb's
  // input each give the age as it changes and again as it is committed.
  it("holds a slider beneath the box over the plan's ages, calling back with each age it moves to and nothing else", () => {
    const tried = triedAt(58, 874);
    render(
      <FuturesBreaks plan={plan} searched={searchedAt(61, 7)} tried={tried} />,
    );
    const thumb = slider("Retirement age to try");

    expect(thumb).toHaveValue("58");
    expect(thumb).toHaveAttribute("min", "38");
    expect(thumb).toHaveAttribute("max", "90");
    expect(
      within(card()).getByText(bySlot("age-slider"), { suggest: false }),
    ).not.toHaveClass("invisible");
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    fireEvent.change(thumb, { target: { value: "64" } });

    expect(vi.mocked(tried.onAge).mock.calls).toStrictEqual([
      [59],
      [59],
      [64],
      [64],
    ]);
  });

  // The readout is read after the box and its slider, and drawn before
  // them on a phone, where a thumb on the slider would cover it.
  it("draws the readout before the age tried on a phone, and reads it after", () => {
    render(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(61, 7)}
        tried={triedAt(64)}
      />,
    );
    const readout = within(card()).getByText(
      "of 1,000 futures last retiring at 64, spending as planned.",
      { exact: false, suggest: false },
    );

    expect(readout).toHaveClass("max-sm:order-first");
    expect(
      field("Retirement age to try", card()).compareDocumentPosition(readout) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("tries an age where fewer than nine in ten last even working to the end", () => {
    render(
      <FuturesBreaks
        plan={plan}
        searched={searchedAt(null, 20)}
        tried={triedAt(58, 512)}
      />,
    );

    expect(triedSays()[1]).toBe(
      "512 of 1,000 futures last as the plan stands, retiring at 58.",
    );
  });

  // An age tried handed in before the brackets is not shown: the panel
  // holds the plan's own age, and a key Base UI's disabled thumb still
  // answers in jsdom, which no browser lets reach it, gives no age. An
  // age found with no brackets beside it, which has nothing to count an
  // age tried off, is held for good.
  it("holds the age tried at the plan's own before the search is done, its box and slider disabled and its count an ellipsis, telling a screen reader nothing; and draws none where only the spending is searched", () => {
    const tried = triedAt(64, 812);
    const { rerender } = render(<FuturesBreaks plan={plan} tried={tried} />);
    const region = card();
    const box = field("Retirement age to try", region);
    const thumb = slider("Retirement age to try");
    const held = (): void => {
      expect(box).toBeDisabled();
      expect(box).toHaveValue("58");
      expect(thumb).toBeDisabled();
      expect(thumb).toHaveValue("58");
      expect(triedSays(region)).toStrictEqual([
        "Tried here only; the plan retires at 58",
        "… of 1,000 futures last as the plan stands, retiring at 58.",
        "",
      ]);
      expect(triedHeard(region)).toStrictEqual(triedSays(region));
      fireEvent.keyDown(thumb, { key: "ArrowRight" });
    };

    held();
    rerender(
      <FuturesBreaks
        plan={plan}
        searched={{ breaks: undefined }}
        tried={tried}
      />,
    );
    held();
    rerender(
      <FuturesBreaks
        plan={plan}
        searched={{ breaks: { age: 61, cut: 7, cuts: [] } }}
        tried={tried}
      />,
    );
    held();
    expect(tried.onAge).not.toHaveBeenCalled();
    rerender(
      <FuturesBreaks
        plan={{ ...plan, retires: 35 }}
        searched={searchedAt(undefined, 7)}
        tried={triedAt(35, 874)}
      />,
    );
    expect(within(region).queryByRole("textbox")).not.toBeInTheDocument();
    rerender(
      <FuturesBreaks
        plan={{
          ...plan,
          owners: [
            {
              ...working,
              born: 1988,
              retirement: [
                { measure: "worth", of: "pounds", times: 900000 } as const,
              ],
            },
          ],
        }}
        searched={searchedAt(undefined, 7)}
        tried={triedAt(58, 874)}
      />,
    );
    expect(within(region).queryByRole("textbox")).not.toBeInTheDocument();
  });

  // The screen mounts the card afresh once the run is drawn, so what is
  // kept is from the search running to its landing. jsdom lays nothing
  // out, so what is held is that the parts are the same nodes, the words
  // in them changing.
  it("keeps the curve's box, its caption and the age tried in place as the search lands, changing only their words", () => {
    const tried = triedAt(58, 874);
    const { rerender } = render(
      <FuturesBreaks plan={plan} searched={{ breaks: undefined }} />,
    );
    const box = plot();
    const age = field("Retirement age to try", card());
    const caption = within(card()).getAllByRole("paragraph")[1];
    expect(box).toHaveTextContent(
      "The futures are counted on each share of the spending once they are searched.",
    );

    rerender(
      <FuturesBreaks
        plan={plan}
        searched={{ ...searchedAt(61, 7), done: 33 }}
        tried={tried}
      />,
    );

    expect(plot()).toBe(box);
    expect(box).toHaveTextContent(
      "Counting the futures on each share of the spending…",
    );
    expect(field("Retirement age to try", card())).toBe(age);
    expect(within(card()).getAllByRole("paragraph")[1]).toBe(caption);
    expect(age).toBeEnabled();
    expect(slider("Retirement age to try")).toBeEnabled();
    expect(triedSays().slice(1)).toStrictEqual([
      "874 of 1,000 futures last as the plan stands, retiring at 58.",
      "874 of 1,000 futures last as the plan stands, retiring at 58.",
    ]);
    commit(age, "64");
    expect(vi.mocked(tried.onAge).mock.calls).toStrictEqual([[64]]);
  });

  it("names the plan's owner in what the figures and the age tried wait on, where another retires at an age of their own", () => {
    render(
      <FuturesBreaks
        plan={{ ...plan, owners: [robin, ash] }}
        searched={{ breaks: undefined }}
      />,
    );

    expect(figures()).toStrictEqual([
      [
        "Retirement age",
        "…",
        "For Robin, against the plan's own age, spending as planned",
      ],
      [
        "Spending",
        "…",
        "Of the spending planned, from this year on, with Robin retiring at 58",
      ],
    ]);
    expect(triedSays()[1]).toBe(
      "… of 1,000 futures last as the plan stands, with Robin retiring at 58.",
    );
  });

  // The age tried and the age found move Robin, and Kit with them at
  // Kit's own age, so a partner tied reads as one owner does; Ash stays
  // at 56, so where Ash is listed every age phrase names Robin.
  it.each([
    [
      [robin],
      "",
      [
        "3 years after the plan retires, spending as planned",
        "As the plan retires, spending as planned",
      ],
    ],
    [
      [robin, kit],
      "",
      [
        "3 years after the plan retires, spending as planned",
        "As the plan retires, spending as planned",
      ],
    ],
    [
      [robin, ash],
      "with Robin ",
      [
        "For Robin, 3 years after the plan retires, spending as planned",
        "For Robin, as the plan retires, spending as planned",
      ],
    ],
    [
      [robin, kit, ash],
      "with Robin ",
      [
        "For Robin, 3 years after the plan retires, spending as planned",
        "For Robin, as the plan retires, spending as planned",
      ],
    ],
  ] as const)(
    "names the plan's owner in its age phrases only where another retires at an age of their own: %o",
    (owners, named, [after, as]) => {
      const { rerender } = render(
        <FuturesBreaks
          plan={{ ...plan, owners }}
          searched={searchedAt(61, 7)}
          tried={triedAt(58, 874)}
        />,
      );
      const region = card();

      expect(verdict(region)).toBe(
        `9 in 10 futures last ${named}retiring at 61, or on 93% of the spending planned.`,
      );
      expect(figures(region)).toStrictEqual([
        ["Retirement age", "61 yrs", after],
        [
          "Spending",
          "93%",
          `Of the spending planned, from this year on, ${named}retiring at 58`,
        ],
      ]);
      expect(triedSays(region)[1]).toBe(
        `874 of 1,000 futures last as the plan stands, ${named}retiring at 58.`,
      );
      rerender(
        <FuturesBreaks
          plan={{ ...plan, owners }}
          searched={searchedAt(58, 7)}
          tried={triedAt(64, 812)}
        />,
      );
      expect(figures(region)[0]?.[2]).toBe(as);
      expect(triedSays(region)[1]).toBe(
        `812 of 1,000 futures last ${named}retiring at 64, spending as planned.`,
      );
    },
  );

  // With a cut found and no age, the verdict has no age phrase to name
  // Robin in, while the figure's note and the age tried still do.
  it("names the plan's owner at either end, and in no verdict without an age phrase", () => {
    const owners = [robin, ash];
    const { rerender } = render(
      <FuturesBreaks
        plan={{ ...plan, owners }}
        searched={searchedAt(38, 7)}
        tried={triedAt(38, 640)}
      />,
    );
    const region = card();

    expect(verdict(region)).toBe(
      "9 in 10 futures last with Robin retiring this year, or on 93% of the spending planned.",
    );
    expect(figures(region)[0]).toStrictEqual([
      "Retirement age",
      "Now",
      "9 in 10 last with Robin retiring this year",
    ]);
    expect(triedSays(region)[1]).toBe(
      "640 of 1,000 futures last with Robin retiring this year, spending as planned.",
    );
    rerender(
      <FuturesBreaks
        plan={{ ...plan, owners }}
        searched={searchedAt(null, 20)}
        tried={triedAt(90, 951)}
      />,
    );
    expect(verdict(region)).toBe(
      "9 in 10 futures last on 80% of the spending planned.",
    );
    expect(figures(region)[0]).toStrictEqual([
      "Retirement age",
      "—",
      "Fewer than 9 in 10 last even with Robin working to 90",
    ]);
    expect(triedSays(region)[1]).toBe(
      "951 of 1,000 futures last with Robin working to 90, spending as planned.",
    );
    rerender(
      <FuturesBreaks
        plan={{ ...plan, owners }}
        searched={searchedAt(null, null)}
      />,
    );
    expect(verdict(region)).toBe(
      "Fewer than 9 in 10 futures last, even with Robin working to 90 or on half the spending planned.",
    );
  });

  // Robin was added after the owner added first, who has since been
  // removed: listed first, Robin holds the higher id and is the plan's
  // owner, and Ash, listed after, keeps an age of their own.
  it("names the plan's owner by their place in the list, whatever their id", () => {
    render(
      <FuturesBreaks
        plan={{ ...plan, owners: [{ ...robin, id: 24 }, ash] }}
        searched={searchedAt(61, 7)}
      />,
    );

    expect(verdict()).toBe(
      "9 in 10 futures last with Robin retiring at 61, or on 93% of the spending planned.",
    );
  });
});
