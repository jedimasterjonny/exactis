import type { Month } from "@/data/schedule";

// The CMA horizons the plan matches Bank of England implied inflation
// against: ten years for BNY Investments and twenty for BlackRock.
export type CmaHorizon = 10 | 20;

// The Bank of England's implied inflation curve as it stood on a day:
// the day, as an ISO date, and the rate the gilt market implies at each
// maturity the plan reads, held as a fraction as every rate here is.
// It is the market's breakeven, not yet the inflation derived from it,
// since it is priced on RPI and carries a premium for the protection it
// buys.
export interface Curve {
  readonly asOf: string;
  readonly implied: Readonly<Record<Maturity, number>>;
}

// The inflation a curve gives, and each step on the way: the implied
// rate at the horizon; the years of the horizon before RPI is aligned
// with CPIH, and the share of RPI's wedge over CPIH they carry; the
// premium for protection; and the rate derived, the implied rate less
// the other two. Each is a fraction, and the years
// are years.
export interface Inflation {
  readonly implied: number;
  readonly premium: number;
  readonly rate: number;
  readonly wedge: number;
  readonly years: number;
}

// The maturities, in years, the plan reads the Bank of England's
// implied inflation curve at.
export type Maturity = 5 | 10 | 20 | 30;

// The inflation a household's rates open with when no curve has been
// pulled: the Bank of England's target, 2% a year on CPI, which policy
// is set to bring prices back to and which stands in until the market
// is read.
export const target = 0.02;

// The maturities shortest first, as a screen lists the curve.
export const maturities: readonly Maturity[] = [5, 10, 20, 30];

// The maturity the rate is derived from: the twenty years a capital
// market assumption is quoted over, so inflation is read over the same
// years as the returns it is set against.
export const horizon = 20;

// RPI's excess over CPIH: what an index-linked gilt, priced on RPI, is
// paid over the prices the plan's lines rise with. The gap has run at
// half a point to eight tenths; the middle of that is held, and it
// barely moves the answer, since it applies to the years before
// February 2030 alone.
export const rpiWedge = 0.0065;

// What the gilt market pays for protection over the inflation it
// expects. Long UK breakevens run above expected inflation, the more
// so as pension schemes' liability hedging bids up long linkers; the
// premium is put at a fifth to a half of a point, and three tenths is
// held. It is the least certain input, and the one that moves the
// answer most. The same standing three tenths is held at the ten-year
// horizon as at twenty, though liability-hedging demand can steepen
// the twenty-year premium over the ten-year point by roughly 10 to 20
// basis points.
const premium = 0.003;

// How far prices stray in a year from the inflation the plan takes, as
// the futures of the chance of success draw them: the standard deviation
// of a year's rise. UK CPI's yearly rate has strayed by about 1.9 points
// since 1997 (ONS series D7G7), and by about 1.0 before 2021's surge;
// two points is held. None of the plan's sources says it, so it stands
// here as the premium does, and it moves how wide the futures spread.
export const inflationSpread = 0.02;

// The month RPI is aligned with CPIH, February 2030, January being
// nought as the date gives it, from which a linker's RPI carries no
// wedge.
export const rpiAligned: Month = { month: 1, year: 2030 };

const yearLength = 365.25 * 86_400_000;

// The inflation a curve gives at a CMA horizon, in three steps. The
// implied rate at the horizon is the market's breakeven on RPI; only
// the years of the horizon before RPI is aligned with CPIH carry RPI's
// wedge, so that share of it is taken off, and none once the day is
// past February 2030; and the premium for protection is taken off last.
export function inflationOf(curve: Curve, at: CmaHorizon = horizon): Inflation {
  const implied = curve.implied[at];
  const years = Math.min(
    at,
    Math.max(
      0,
      (Date.UTC(rpiAligned.year, rpiAligned.month) - Date.parse(curve.asOf)) /
        yearLength,
    ),
  );
  const wedge = (years / at) * rpiWedge;
  return { implied, premium, rate: implied - wedge - premium, wedge, years };
}
