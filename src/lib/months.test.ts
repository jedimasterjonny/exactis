// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  atOf,
  closingOn,
  cutOf,
  daysBetween,
  formatDated,
  formatDay,
  formatMonth,
  formatMonthShort,
  formatMonthSpan,
  isOnOrBefore,
  isToCome,
  labelOf,
  monthAfter,
  monthBefore,
  monthIn,
  monthName,
  monthsBack,
  monthsBetween,
  thisMonth,
  today,
} from "./months";

describe("atOf", () => {
  it("places a month at its year and the share of the year before it", () => {
    expect(atOf({ month: 0, year: 2027 })).toBe(2027);
    expect(atOf({ month: 6, year: 2027 })).toBe(2027.5);
    expect(atOf({ month: 11, year: 2026 })).toBeCloseTo(2026 + 11 / 12, 12);
  });
});

describe("labelOf", () => {
  // Every month of a year and a half placed and labelled back, so the
  // share of the year a month sits at reads back as that month.
  it("writes a January as its year and any other month by name, as it is placed", () => {
    expect(labelOf(atOf({ month: 0, year: 2027 }))).toBe("2027");
    expect(labelOf(atOf({ month: 1, year: 2027 }))).toBe("Feb 2027");
    expect(labelOf(atOf({ month: 11, year: 2026 }))).toBe("Dec 2026");
    expect(
      Array.from({ length: 18 }, (_, offset) =>
        labelOf(
          atOf({ month: offset % 12, year: 2026 + Math.floor(offset / 12) }),
        ),
      ).filter((label) => !label.includes(" ")),
    ).toStrictEqual(["2026", "2027"]);
  });
});

describe("closingOn", () => {
  // October 2026 is cut on Friday the 23rd, its 25th being a Sunday.
  it("reads the month a day falls in from its cut on, and the month before until then", () => {
    expect(closingOn("2026-10-22")).toStrictEqual({ month: 8, year: 2026 });
    expect(closingOn("2026-10-23")).toStrictEqual({ month: 9, year: 2026 });
    expect(closingOn("2026-10-31")).toStrictEqual({ month: 9, year: 2026 });
    expect(closingOn("2027-01-05")).toStrictEqual({ month: 11, year: 2026 });
  });
});

describe("cutOf", () => {
  it("cuts on the 25th where it is a working day", () => {
    expect(cutOf({ month: 8, year: 2026 })).toBe("2026-09-25");
    expect(cutOf({ month: 10, year: 2026 })).toBe("2026-11-25");
  });

  it("cuts on the Friday before a 25th on a Saturday or a Sunday", () => {
    expect(cutOf({ month: 6, year: 2026 })).toBe("2026-07-24");
    expect(cutOf({ month: 9, year: 2026 })).toBe("2026-10-23");
  });

  // Christmas Day on a Friday in 2026 and on a Monday in 2023, and the
  // late May and August bank holidays on a Monday the 25th in 2026 and
  // 2025.
  it("cuts on the working day before a holiday on the 25th", () => {
    expect(cutOf({ month: 11, year: 2026 })).toBe("2026-12-24");
    expect(cutOf({ month: 11, year: 2023 })).toBe("2023-12-22");
    expect(cutOf({ month: 4, year: 2026 })).toBe("2026-05-22");
    expect(cutOf({ month: 7, year: 2025 })).toBe("2025-08-22");
  });
});

describe("daysBetween", () => {
  it("counts the whole days from one date to a later one, over a month's end", () => {
    expect(daysBetween("2026-09-24", "2026-10-03")).toBe(9);
  });

  it("counts nothing for the same day, and fewer than nothing for one before", () => {
    expect(daysBetween("2026-10-03", "2026-10-03")).toBe(0);
    expect(daysBetween("2026-10-03", "2026-10-01")).toBe(-2);
  });

  // The clocks go back on the 25th of October, but the dates are read in
  // UTC, so the day is not an hour short.
  it("counts across a change of the clocks as whole days", () => {
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
  });
});

describe("formatDay", () => {
  // Read in UTC, so the first of the year stays in its own year
  // wherever the clock is.
  it("writes an ISO date's day, its month cut short and its year", () => {
    expect(formatDay("2026-11-04")).toBe("4 Nov 2026");
    expect(formatDay("2027-01-01")).toBe("1 Jan 2027");
    expect(formatDay("2026-09-24")).toBe("24 Sep 2026");
  });
});

describe("formatDated", () => {
  it("writes a day and how old it is on another, in days, and today as today", () => {
    expect(formatDated("2026-09-01", "2026-09-04")).toBe(
      "1 Sep 2026 · 3 days old",
    );
    expect(formatDated("2026-09-03", "2026-09-04")).toBe(
      "3 Sep 2026 · 1 day old",
    );
    expect(formatDated("2026-09-04", "2026-09-04")).toBe("4 Sep 2026 · today");
  });

  it("writes a future day plainly without a negative age", () => {
    expect(formatDated("2026-09-05", "2026-09-04")).toBe("5 Sep 2026");
    expect(formatDated("2026-10-01", "2026-09-04")).toBe("1 Oct 2026");
  });
});

describe("formatMonth", () => {
  it("names a month in full, with its year", () => {
    expect(formatMonth({ month: 8, year: 2026 })).toBe("September 2026");
    expect(formatMonth({ month: 0, year: 2027 })).toBe("January 2027");
  });
});

describe("formatMonthShort", () => {
  it("names a month cut short, with its year", () => {
    expect(formatMonthShort({ month: 8, year: 2026 })).toBe("Sep 2026");
    expect(formatMonthShort({ month: 0, year: 2017 })).toBe("Jan 2017");
  });
});

describe("formatMonthSpan", () => {
  it("names a single month, a year, or another count of months", () => {
    expect(formatMonthSpan(1)).toBe("the month");
    expect(formatMonthSpan(5)).toBe("the 5 months");
    expect(formatMonthSpan(12)).toBe("the year");
  });
});

describe("monthName", () => {
  // Three letters whatever the runtime's locale data abbreviates to, so
  // a server's September and a browser's are spelt alike.
  it("names a month in full or in three letters, January being nought", () => {
    expect(monthName(0, "long")).toBe("January");
    expect(monthName(8, "long")).toBe("September");
    expect(monthName(8, "short")).toBe("Sep");
    expect(monthName(10, "short")).toBe("Nov");
    expect(monthName(11, "short")).toBe("Dec");
  });
});

describe("monthsBack", () => {
  it("counts months back from a month, across the turn of a year", () => {
    expect(monthsBack({ month: 5, year: 2027 }, 0)).toStrictEqual({
      month: 5,
      year: 2027,
    });
    expect(monthsBack({ month: 2, year: 2027 }, 1)).toStrictEqual({
      month: 1,
      year: 2027,
    });
    expect(monthsBack({ month: 1, year: 2027 }, 3)).toStrictEqual({
      month: 10,
      year: 2026,
    });
    expect(monthsBack({ month: 1, year: 2027 }, 14)).toStrictEqual({
      month: 11,
      year: 2025,
    });
  });
});

describe("monthsBetween", () => {
  it("counts the months from one to another, across a year and back", () => {
    expect(
      monthsBetween({ month: 8, year: 2026 }, { month: 8, year: 2026 }),
    ).toBe(0);
    expect(
      monthsBetween({ month: 8, year: 2026 }, { month: 1, year: 2027 }),
    ).toBe(5);
    expect(
      monthsBetween({ month: 1, year: 2027 }, { month: 8, year: 2026 }),
    ).toBe(-5);
  });
});

describe("isOnOrBefore", () => {
  it("takes the same month, and an earlier year or month, and nothing later", () => {
    const march = { month: 2, year: 2028 };

    expect(isOnOrBefore(march, march)).toBe(true);
    expect(isOnOrBefore({ month: 11, year: 2027 }, march)).toBe(true);
    expect(isOnOrBefore({ month: 1, year: 2028 }, march)).toBe(true);
    expect(isOnOrBefore({ month: 3, year: 2028 }, march)).toBe(false);
    expect(isOnOrBefore({ month: 0, year: 2029 }, march)).toBe(false);
  });
});

describe("isToCome", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes a month after the month it is, and not the month it is or one before", () => {
    vi.useFakeTimers({ now: new Date(2026, 8, 26), toFake: ["Date"] });

    expect(isToCome({ month: 9, year: 2026 })).toBe(true);
    expect(isToCome({ month: 0, year: 2027 })).toBe(true);
    expect(isToCome({ month: 8, year: 2026 })).toBe(false);
    expect(isToCome({ month: 11, year: 2025 })).toBe(false);
  });

  it("takes a month that is no month as to come", () => {
    expect(isToCome(monthIn(new Date(Number.NaN)))).toBe(true);
  });
});

describe("monthAfter", () => {
  it("steps a month on, December into the January of the next year", () => {
    expect(monthAfter({ month: 8, year: 2026 })).toStrictEqual({
      month: 9,
      year: 2026,
    });
    expect(monthAfter({ month: 11, year: 2026 })).toStrictEqual({
      month: 0,
      year: 2027,
    });
  });
});

describe("monthBefore", () => {
  it("steps a month back, January into the December of the year before", () => {
    expect(monthBefore({ month: 8, year: 2026 })).toStrictEqual({
      month: 7,
      year: 2026,
    });
    expect(monthBefore({ month: 0, year: 2027 })).toStrictEqual({
      month: 11,
      year: 2026,
    });
  });
});

describe("monthIn", () => {
  it("reads the month a moment falls in, in UTC, January being nought", () => {
    expect(monthIn(new Date("2026-08-31"))).toStrictEqual({
      month: 7,
      year: 2026,
    });
    expect(monthIn(new Date("2026-12-31T23:30:00-01:00"))).toStrictEqual({
      month: 0,
      year: 2027,
    });
  });
});

describe("thisMonth", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the month it is off the clock, January being nought", () => {
    vi.useFakeTimers({ now: new Date(2026, 8, 26), toFake: ["Date"] });

    expect(thisMonth()).toStrictEqual({ month: 8, year: 2026 });
  });

  // Half past eleven in UTC on the last of September is half past
  // midnight on the first of October in British Summer Time, the day the
  // household is dated on; and half past eleven on New Year's Eve in
  // Greenwich Mean Time is still the old year.
  it("reads the month in the UK's time, as the day is, whatever zone the clock keeps", () => {
    vi.useFakeTimers({
      now: new Date("2026-09-30T23:30:00Z"),
      toFake: ["Date"],
    });

    expect(thisMonth()).toStrictEqual({ month: 9, year: 2026 });

    vi.setSystemTime(new Date("2026-12-31T23:30:00Z"));

    expect(thisMonth()).toStrictEqual({ month: 11, year: 2026 });
  });
});

describe("today", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the day it is off the clock as an ISO date", () => {
    vi.useFakeTimers({
      now: new Date("2026-09-03T12:00:00Z"),
      toFake: ["Date"],
    });

    expect(today()).toBe("2026-09-03");
  });

  // Half past eleven in UTC is half past midnight in British Summer
  // Time, and still half past eleven in Greenwich Mean Time.
  it("reads the day in the UK's time, whatever zone the clock keeps", () => {
    vi.useFakeTimers({
      now: new Date("2026-10-01T23:30:00Z"),
      toFake: ["Date"],
    });

    expect(today()).toBe("2026-10-02");

    vi.setSystemTime(new Date("2026-12-31T23:30:00Z"));

    expect(today()).toBe("2026-12-31");
  });
});
