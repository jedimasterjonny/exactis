import * as z from "zod";

import type {
  PortfolioIrr,
  PortfolioRealIrr,
  PortfolioRealIrrUnavailableReason,
} from "@/data/portfolio";
import type { Month } from "@/data/schedule";

import { realRate } from "@/data/rates";
import { downloadBounded } from "@/lib/download";

// Compact ascending monthly ONS CPIH (series L522, 2015 = 100) index
// observations stored as [monthSerial, index] tuples where
// monthSerial = year * 12 + month (January = 0).
export type OnsCpihSeries = readonly [OnsCpihPoint, ...OnsCpihPoint[]];

type AverageInflationResult =
  | {
      readonly from: Month;
      readonly kind: "ready";
      readonly rate: number;
      readonly to: Month;
    }
  | {
      readonly kind: "unavailable";
      readonly reason:
        "needs-more-history" | "no-rate-fits" | "outside-cpih-range";
    };

type OnsCpihPoint = readonly [monthSerial: number, index: number];

const onsCpihUrl =
  "https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/l522/mm23/data";
const maxOnsCpihBytes = 2_000_000;
const defaultPatienceMs = 3500;
const fourDigitYear = /^\d{4}$/u;

const monthNumbers: ReadonlyMap<string, number> = new Map([
  ["april", 3],
  ["august", 7],
  ["december", 11],
  ["february", 1],
  ["january", 0],
  ["july", 6],
  ["june", 5],
  ["march", 2],
  ["may", 4],
  ["november", 10],
  ["october", 9],
  ["september", 8],
]);

const onsCpihSchema = z.object({
  description: z.object({ cdid: z.literal("L522") }),
  months: z.array(
    z.object({ month: z.string(), value: z.string(), year: z.string() }),
  ),
});

// Compound annualised ONS CPIH inflation from the calendar month of
// since to the latest published ONS month on or before asOf:
// (endIndex / startIndex) ** (12 / months) - 1. Resolves the end month
// first so a newly opened portfolio during ONS's release lag reports
// needs-more-history rather than outside-cpih-range.
export function averageInflationOf(
  series: OnsCpihSeries,
  since: string,
  asOf: string,
): AverageInflationResult {
  const startSerial = monthSerialOfIso(since);
  const asOfSerial = monthSerialOfIso(asOf);
  const endEntry = series.findLast(([serial]) => serial <= asOfSerial);
  if (endEntry === undefined) {
    return { kind: "unavailable", reason: "outside-cpih-range" };
  }
  const [endSerial, endIndex] = endEntry;
  const months = endSerial - startSerial;
  if (months < 1) {
    return { kind: "unavailable", reason: "needs-more-history" };
  }
  const startEntry = series.find(([serial]) => serial === startSerial);
  if (startEntry === undefined) {
    return { kind: "unavailable", reason: "outside-cpih-range" };
  }
  const [, startIndex] = startEntry;
  const rate = (endIndex / startIndex) ** (12 / months) - 1;
  if (!Number.isFinite(rate) || rate <= -1) {
    return { kind: "unavailable", reason: "no-rate-fits" };
  }
  return {
    from: monthOfSerial(startSerial),
    kind: "ready",
    rate,
    to: monthOfSerial(endSerial),
  };
}

// Downloads and parses the ONS CPIH All Items Index (series L522,
// dataset MM23), returning a compact ascending monthly series or null
// cleanly on any network, HTTP, or payload failure so callers can
// surface an unavailable state without throwing or logging stderr.
export async function fetchOnsCpih(options?: {
  readonly patienceMs?: number;
}): Promise<null | OnsCpihSeries> {
  const request = new Request(onsCpihUrl, {
    headers: [
      ["Accept", "application/json"],
      ["User-Agent", "Mozilla/5.0 (compatible; Exactis/1.0)"],
    ],
  });
  const sent = await downloadBounded(request, {
    limit: maxOnsCpihBytes,
    patience: options?.patienceMs ?? defaultPatienceMs,
    what: "its CPIH index",
    who: "The Office for National Statistics",
  });
  if (typeof sent === "string") {
    return null;
  }
  return parseOnsCpih(sent);
}

// Annualised real (inflation-adjusted) GBP client IRR via the Fisher
// equation: realRate(irr.rate, averageInflation). Checks nominal IRR
// availability and GBP base currency before cpih so callers that skip
// the ONS fetch on empty or foreign-currency portfolios never misreport
// an ONS outage.
export function inflationAdjustedIrr(
  irr: PortfolioIrr,
  cpih: null | OnsCpihSeries,
  asOf: string,
): PortfolioRealIrr {
  if (irr.kind === "unavailable") {
    return realUnavailable("irr-unavailable");
  }
  if (irr.currency !== "GBP") {
    return realUnavailable("non-gbp");
  }
  if (cpih === null) {
    return realUnavailable("ons-unavailable");
  }
  if (!Number.isFinite(irr.rate) || irr.rate < -1) {
    return realUnavailable("no-rate-fits");
  }
  const inflation = averageInflationOf(cpih, irr.since, asOf);
  if (inflation.kind === "unavailable") {
    return realUnavailable(inflation.reason);
  }
  const rate = realRate(irr.rate, inflation.rate);
  if (!Number.isFinite(rate)) {
    return realUnavailable("no-rate-fits");
  }
  return {
    averageInflation: inflation.rate,
    from: inflation.from,
    kind: "ready",
    rate,
    to: inflation.to,
  };
}

function monthOfSerial(serial: number): Month {
  return { month: serial % 12, year: Math.floor(serial / 12) };
}

function monthSerialOfIso(date: string): number {
  return Number(date.slice(0, 4)) * 12 + (Number(date.slice(5, 7)) - 1);
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function parseOnsCpih(bytes: Uint8Array): null | OnsCpihSeries {
  const parsed = onsCpihSchema.safeParse(parseJson(bytes));
  if (!parsed.success) {
    return null;
  }
  const byMonth = new Map<number, number>();
  for (const entry of parsed.data.months) {
    const yearText = entry.year.trim();
    const month = monthNumbers.get(entry.month.trim().toLowerCase());
    const index = Number(entry.value.trim());
    if (
      !fourDigitYear.test(yearText) ||
      month === undefined ||
      !Number.isFinite(index) ||
      index <= 0
    ) {
      continue;
    }
    byMonth.set(Number(yearText) * 12 + month, index);
  }
  const sorted = [...byMonth].toSorted(([one], [other]) => one - other);
  const [first, ...rest] = sorted;
  return first === undefined ? null : [first, ...rest];
}

function realUnavailable(
  reason: PortfolioRealIrrUnavailableReason,
): PortfolioRealIrr {
  return { kind: "unavailable", reason };
}
