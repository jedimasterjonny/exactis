import type { Month } from "@/data/schedule";

import { counted } from "@/lib/count";

// The forms a month's name is written in: in full, or cut to three
// letters.
type MonthForm = "long" | "short";

// A month's name in full, from Intl, in UTC so the day the year opens
// on cannot slip into the month before it. The year is any, since only
// the month is read.
const names = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
});

// A day as the UK writes it in figures, "02/10/2026", in the UK's time.
const ukDay = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "Europe/London",
  year: "numeric",
});

// Where a month falls along a chart's axis of months: its year and the
// share of the year before it, so a January falls on its year.
export function atOf({ month, year }: Month): number {
  return year + month / 12;
}

// The month whose balances were cut last on the day given, an ISO date:
// the month the day falls in from its cut on, and the month before it
// until then, which is the month a close is due for.
export function closingOn(day: string): Month {
  const month = monthOf(day);
  return cutOf(month) <= day ? month : monthBefore(month);
}

// The day a month's balances are cut on, as an ISO date: its 25th, or
// the last working day before it where the 25th is none. A Saturday and
// a Sunday are none, and nor is the 25th on Christmas Day, or on a
// Monday in May or August, when it is the late bank holiday.
// ponytail: Easter's holidays are not counted, so a Good Friday or an
// Easter Monday on the 25th is cut on; count them if one ever is.
export function cutOf({ month, year }: Month): string {
  let day = 25;
  while (!isWorkingDay({ month, year }, day)) {
    day -= 1;
  }
  return `${String(year)}-${String(month + 1).padStart(2, "0")}-${String(day)}`;
}

// The day a moment falls on, as an ISO date names it. Read in the UK's
// time rather than the clock's own, since the household is in the UK
// and a server keeps UTC, as Vercel's does, which would date what is
// done in the hour after midnight in summer to the day before. Intl
// writes the day, the month and the year in that order for en-GB, each
// in figures, and they are turned about into an ISO date.
export function dayOf(moment: Date): string {
  return ukDay.format(moment).split("/").reverse().join("-");
}

// How many whole days one ISO date falls after another: nothing for the
// same day, and fewer than nothing for a day before it. Both are read as
// the start of their day in UTC, so the count is of days rather than of
// the hours between two clocks.
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

// The day an ISO date names and how old it is on the day given, as a
// strip of dates writes each: "1 Sep 2026 · 3 days old", "· today" for
// the day itself, or just "1 Sep 2026" when the day falls ahead of
// today, so timezone skew or inspecting an earlier close never shows a
// negative age.
export function formatDated(date: string, today: string): string {
  if (date > today) {
    return formatDay(date);
  }
  const days = daysBetween(date, today);
  const age = days === 0 ? "today" : `${counted(days, "day")} old`;
  return `${formatDay(date)} · ${age}`;
}

// The day an ISO date names, its month cut short: "1 Sep 2026". Read in
// UTC, as a month's name is, since an ISO date is read as the start of
// its day there, and put together here rather than by Intl, whose
// en-GB short month is the one a page's server and browser can spell
// apart.
export function formatDay(date: string): string {
  const day = new Date(Date.parse(date));
  return `${String(day.getUTCDate())} ${monthName(day.getUTCMonth(), "short")} ${String(day.getUTCFullYear())}`;
}

// A month as a page names it, in full with its year: "September 2026".
export function formatMonth({ month, year }: Month): string {
  return `${monthName(month, "long")} ${String(year)}`;
}

// A month as a table names it, its name cut short: "Sep 2026".
export function formatMonthShort({ month, year }: Month): string {
  return `${monthName(month, "short")} ${String(year)}`;
}

// A span of months as prose names it: "the month" for one, "the year"
// for twelve, or "the N months" otherwise.
export function formatMonthSpan(months: number): string {
  if (months === 1) {
    return "the month";
  }
  return months === 12 ? "the year" : `the ${String(months)} months`;
}

// Whether a month falls in or before another: an earlier year, or the
// same year and no later month. A line runs to its last month, a loan's
// payments to the month they clear it in, each asked this way.
export function isOnOrBefore(month: Month, other: Month): boolean {
  return monthsBetween(month, other) >= 0;
}

// Whether a month is still to come, falling after the month it is. A
// month that is no month, as one read from a day past any a date can
// hold is, falls on or before none, and is taken as to come.
export function isToCome(month: Month): boolean {
  return !isOnOrBefore(month, thisMonth());
}

// What a chart's axis of months writes where a month falls, as atOf
// places it: a January's year, or any other month as a table names it.
export function labelOf(at: number): string {
  const year = Math.floor(at);
  const month = Math.round((at - year) * 12);
  return month === 0 ? String(year) : formatMonthShort({ month, year });
}

// The month after a month, December's being the January of the year
// after: the month a plan starts in, from the one its balances are as
// of.
export function monthAfter({ month, year }: Month): Month {
  return month === 11
    ? { month: 0, year: year + 1 }
    : { month: month + 1, year };
}

// The month before a month, January's being the December of the year
// before: the last month that has ended, from the one it is, and the
// month a plan's balances are as of, from the one it starts in.
export function monthBefore({ month, year }: Month): Month {
  return month === 0
    ? { month: 11, year: year - 1 }
    : { month: month - 1, year };
}

// The month a moment falls in, in UTC, as an ISO date is read, January
// being nought.
export function monthIn(moment: Date): Month {
  return { month: moment.getUTCMonth(), year: moment.getUTCFullYear() };
}

// The month's name, January being nought as the date gives it. The
// short form is the first three letters of the full one rather than
// Intl's own, since that is written from locale data the server and
// the browser each carry and need not agree on: Node spells an en-GB
// September "Sept" where a browser may write "Sep", and a page drawn by
// the one and hydrated by the other then fails on the difference. The
// full names are the same in both.
export function monthName(month: number, form: MonthForm): string {
  const name = names.format(Date.UTC(2000, month));
  return form === "long" ? name : name.slice(0, 3);
}

// A month as many months before another as given.
export function monthsBack({ month, year }: Month, count: number): Month {
  const from = month - count;
  return { month: ((from % 12) + 12) % 12, year: year + Math.floor(from / 12) };
}

// The months from one month to another, none for the same month and
// fewer than none for one before it.
export function monthsBetween(from: Month, to: Month): number {
  return (to.year - from.year) * 12 + to.month - from.month;
}

// The month it is, read from the clock in the UK's time as the day is,
// January being nought: read in the clock's own, a server keeping UTC
// would take the hour after midnight on the first of a month in summer
// for the month before, while the day the household is dated on had
// moved on.
export function thisMonth(): Month {
  return monthOf(today());
}

// The day it is, read from the clock, as dayOf names it.
export function today(): string {
  return dayOf(new Date());
}

// Whether a day of a month is a working day, as cutOf counts one: no
// Saturday or Sunday, and no holiday on the 25th.
function isWorkingDay({ month, year }: Month, day: number): boolean {
  const weekday = new Date(Date.UTC(year, month, day)).getUTCDay();
  const isHoliday =
    day === 25 && (month === 11 || (weekday === 1 && [4, 7].includes(month)));
  return weekday !== 0 && weekday !== 6 && !isHoliday;
}

// The month an ISO date falls in, January being nought.
function monthOf(day: string): Month {
  return { month: Number(day.slice(5, 7)) - 1, year: Number(day.slice(0, 4)) };
}
