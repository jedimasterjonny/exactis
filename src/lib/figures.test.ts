// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { LoanFigure, WorkedLoan } from "./figures";

import {
  isSettled,
  loanPatch,
  outOf,
  settled,
  workedOn,
  workPatch,
} from "./figures";

// A secured asset's values as a dialog builds them: the loan's three
// saved figures, and a field of the asset's own that is none of them.
const values = { balance: 14000, name: "Golf", payment: 290, rate: 0.079 };

// A worked loan draft holding the three figures beside its worked state.
const loan: WorkedLoan & {
  readonly balance: number;
  readonly payment: number;
  readonly rate: number;
  readonly term: number;
} = {
  balance: 14000,
  isHeld: false,
  payment: 290,
  rate: 0.079,
  term: 3,
  worked: "payment",
};

describe("settled", () => {
  it("owes, pays and charges nothing for an asset with no loan", () => {
    expect(
      settled(values, false, { figure: 300, worked: "payment" }),
    ).toStrictEqual({ balance: 0, name: "Golf", payment: 0, rate: 0 });
  });

  it("puts a worked-out payment or rate in place of the draft's own", () => {
    expect(
      settled(values, true, { figure: 300, worked: "payment" }),
    ).toStrictEqual({ ...values, payment: 300 });
    expect(
      settled(values, true, { figure: 0.05, worked: "rate" }),
    ).toStrictEqual({ ...values, rate: 0.05 });
  });

  it("leaves the draft's figures for a worked-out term, or one with no answer", () => {
    expect(settled(values, true, { figure: 4, worked: "term" })).toStrictEqual(
      values,
    );
    expect(
      settled(values, true, { figure: null, worked: "rate" }),
    ).toStrictEqual(values);
  });
});

describe("isSettled", () => {
  it("holds a loan whose rate could not be worked out, and nothing else", () => {
    expect(isSettled(true, { figure: null, worked: "rate" })).toBe(false);
    expect(isSettled(true, { figure: null, worked: "term" })).toBe(true);
    expect(isSettled(true, { figure: 0.05, worked: "rate" })).toBe(true);
    expect(isSettled(false, { figure: null, worked: "rate" })).toBe(true);
  });
});

describe("loanPatch", () => {
  it("keeps a held figure held when the patch moves no loan input", () => {
    const held: WorkedLoan = { isHeld: true, worked: "rate" };

    expect(loanPatch(held, { name: "Polo" })).toStrictEqual({
      isHeld: true,
      name: "Polo",
    });
    expect(loanPatch(held, { status: "outright" })).toStrictEqual({
      isHeld: true,
      status: "outright",
    });
  });

  it("releases a held figure when the patch moves any loan input", () => {
    const held: WorkedLoan = { isHeld: true, worked: "rate" };

    expect(loanPatch(held, { agreement: "loan" })).toStrictEqual({
      agreement: "loan",
      isHeld: false,
    });
    expect(loanPatch(held, { balance: 12000 })).toStrictEqual({
      balance: 12000,
      isHeld: false,
    });
    expect(loanPatch(held, { balloon: 5000 })).toStrictEqual({
      balloon: 5000,
      isHeld: false,
    });
    expect(loanPatch(held, { payment: 300 })).toStrictEqual({
      isHeld: false,
      payment: 300,
    });
    expect(loanPatch(held, { rate: 0.06 })).toStrictEqual({
      isHeld: false,
      rate: 0.06,
    });
    expect(loanPatch(held, { term: 4 })).toStrictEqual({
      isHeld: false,
      term: 4,
    });
  });

  it("leaves an unheld figure unheld regardless of the patch", () => {
    const unheld: WorkedLoan = { isHeld: false, worked: "payment" };

    expect(loanPatch(unheld, { name: "Polo" })).toStrictEqual({
      isHeld: false,
      name: "Polo",
    });
    expect(loanPatch(unheld, { payment: 300 })).toStrictEqual({
      isHeld: false,
      payment: 300,
    });
  });
});

describe("outOf", () => {
  it("returns the draft's own figure without calling derive while held", () => {
    const derive = vi.fn<(draft: typeof loan, figure: LoanFigure) => number>();

    expect(
      outOf({ ...loan, isHeld: true, worked: "payment" }, derive),
    ).toStrictEqual({ figure: 290, worked: "payment" });
    expect(
      outOf({ ...loan, isHeld: true, worked: "rate" }, derive),
    ).toStrictEqual({ figure: 0.079, worked: "rate" });
    expect(
      outOf({ ...loan, isHeld: true, worked: "term" }, derive),
    ).toStrictEqual({ figure: 3, worked: "term" });
    expect(derive).not.toHaveBeenCalled();
  });

  it("derives the worked figure afresh when not held", () => {
    const derive = vi
      .fn<(draft: typeof loan, figure: LoanFigure) => null | number>()
      .mockReturnValueOnce(315)
      .mockReturnValueOnce(null);

    expect(outOf(loan, derive)).toStrictEqual({
      figure: 315,
      worked: "payment",
    });
    expect(outOf({ ...loan, worked: "rate" }, derive)).toStrictEqual({
      figure: null,
      worked: "rate",
    });
    expect(derive).toHaveBeenNthCalledWith(1, loan, "payment");
    expect(derive).toHaveBeenNthCalledWith(
      2,
      { ...loan, worked: "rate" },
      "rate",
    );
  });
});

describe("workPatch", () => {
  it("keeps the worked-out figure as typed, holds the next figure, and switches worked", () => {
    expect(workPatch({ figure: 290, worked: "payment" }, "rate")).toStrictEqual(
      { isHeld: true, payment: 290, worked: "rate" },
    );
    expect(workPatch({ figure: 0.079, worked: "rate" }, "term")).toStrictEqual({
      isHeld: true,
      rate: 0.079,
      worked: "term",
    });
    expect(workPatch({ figure: 3, worked: "term" }, "payment")).toStrictEqual({
      isHeld: true,
      term: 3,
      worked: "payment",
    });
  });

  it("leaves the draft's own figure alone when the previous figure had no answer", () => {
    expect(
      workPatch({ figure: null, worked: "rate" }, "payment"),
    ).toStrictEqual({ isHeld: true, worked: "payment" });
  });
});

describe("workedOn", () => {
  it("works out the term of a loan the store keeps, else the payment", () => {
    expect(workedOn(true)).toBe("term");
    expect(workedOn(false)).toBe("payment");
  });
});
