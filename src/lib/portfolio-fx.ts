import { strFromU8 } from "fflate";

import type { PortfolioFxPoint, PortfolioFxSeries } from "@/data/portfolio";

import { isIsoCalendarDate } from "@/data/portfolio";
import { downloadBounded } from "@/lib/download";
import { unzipped } from "@/lib/workbook";

// Daily GBP-per-foreign-currency reference rates parsed from the
// European Central Bank's eurofxref-hist.zip archive, stored as compact
// ascending [epochDay, gbpPerCurrency] tuples per requested currency.
export interface EcbFxTable {
  readonly byCurrency: Readonly<Record<string, PortfolioFxSeries>>;
}

interface CurrencyTarget {
  readonly code: string;
  readonly col: null | number;
  readonly entries: Map<number, number>;
}

const ecbHistoryZipUrl =
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip";
const maxEcbZipBytes = 5_000_000;
const defaultPatienceMs = 3500;

// Stateful monotonic cursor over a sorted ascending FX series that
// linearly interpolates between observations and carries the nearest
// observation flat beyond either end.
export function createInterpolatingLookup(
  series: PortfolioFxSeries,
): (targetDay: number) => number {
  let cursor = 0;
  let current: PortfolioFxPoint = series[0];
  return (targetDay: number): number => {
    for (
      let next = series[cursor + 1];
      next !== undefined && next[0] <= targetDay;
      cursor += 1, next = series[cursor + 1]
    ) {
      current = next;
    }
    const [prevDay, prevRate] = current;
    if (targetDay <= prevDay) {
      return prevRate;
    }
    const next = series[cursor + 1];
    if (next === undefined) {
      return prevRate;
    }
    const [nextDay, nextRate] = next;
    const fraction = (targetDay - prevDay) / (nextDay - prevDay);
    return prevRate + (nextRate - prevRate) * fraction;
  };
}

// Stateful monotonic cursor over a sorted ascending daily ECB series
// that carries forward the latest business day on or before targetDay
// (and carries the earliest observation backward before 1999).
export function createStepLookup(
  series: PortfolioFxSeries,
): (targetDay: number) => number {
  let cursor = 0;
  let current: PortfolioFxPoint = series[0];
  return (targetDay: number): number => {
    for (
      let next = series[cursor + 1];
      next !== undefined && next[0] <= targetDay;
      cursor += 1, next = series[cursor + 1]
    ) {
      current = next;
    }
    return current[1];
  };
}

// Downloads and parses the ECB's official historical reference-rate zip
// for the requested foreign currency codes, returning null cleanly on
// any network, HTTP, zip, or CSV parse failure so callers can fall back
// to transaction-implied FX rates without throwing or logging stderr.
export async function fetchEcbFxRates(
  currencies: readonly string[],
  options?: { readonly patienceMs?: number },
): Promise<EcbFxTable | null> {
  const wanted = [
    ...new Set(
      currencies
        .map((code) => code.trim().toUpperCase())
        .filter((code) => code !== "" && code !== "GBP" && code !== "GBX"),
    ),
  ];
  if (wanted.length === 0) {
    return null;
  }
  const sent = await downloadBounded(ecbHistoryZipUrl, {
    limit: maxEcbZipBytes,
    patience: options?.patienceMs ?? defaultPatienceMs,
    what: "its exchange rates",
    who: "The European Central Bank",
  });
  if (typeof sent === "string") {
    return null;
  }
  try {
    return readEcbFxZip(sent, wanted);
  } catch {
    return null;
  }
}

function columnIndexOf(headerLine: string): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const [index, raw] of headerLine.split(",").entries()) {
    const key = raw.trim().toUpperCase();
    if (key !== "") {
      map.set(key, index);
    }
  }
  return map;
}

function isCanonicalEcbCsv(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower === "eurofxref-hist.csv" || lower.endsWith("/eurofxref-hist.csv")
  );
}

function isoDateToEpochDay(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

function parseCsvRow(
  line: string,
  { dateCol, gbpCol }: { readonly dateCol: number; readonly gbpCol: number },
): null | {
  readonly cols: readonly string[];
  readonly epochDay: number;
  readonly gbp: number;
} {
  const cols = line.split(",");
  const date = cols[dateCol]?.trim();
  if (date === undefined || !isIsoCalendarDate(date)) {
    return null;
  }
  const gbp = parsePositiveRate(cols[gbpCol]);
  if (gbp === null) {
    return null;
  }
  return { cols, epochDay: isoDateToEpochDay(date), gbp };
}

function parsePositiveRate(raw: string | undefined): null | number {
  const value = Number(raw?.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

// Unzips the ECB archive (inflating only non-macOS-metadata .csv
// entries, preferring eurofxref-hist.csv), parses GBP and requested
// currency columns against EUR, converts each currency into GBP per
// unit (GBP directly for EUR, GBP / rate for others), and returns
// ascending deduplicated series.
function readEcbFxZip(
  bytes: Uint8Array,
  currencies: readonly string[],
): EcbFxTable | null {
  const parts = unzipped(
    bytes,
    "The ECB file is not a zip",
    (path) =>
      !path.startsWith("__MACOSX/") && path.toLowerCase().endsWith(".csv"),
  );
  const csvEntries = Object.entries(parts);
  const csvEntry =
    csvEntries.find(([path]) => isCanonicalEcbCsv(path)) ?? csvEntries[0];
  if (csvEntry === undefined) {
    return null;
  }
  const [, csvBytes] = csvEntry;
  const lines = strFromU8(csvBytes)
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
  const [headerLine, ...dataLines] = lines;
  if (headerLine === undefined) {
    return null;
  }
  const headers = columnIndexOf(headerLine);
  const dateCol = headers.get("DATE");
  const gbpCol = headers.get("GBP");
  if (dateCol === undefined || gbpCol === undefined) {
    return null;
  }

  const targets = resolveTargets(currencies, headers);
  let hasValidRow = false;

  for (const line of dataLines) {
    const row = parseCsvRow(line, { dateCol, gbpCol });
    if (row === null) {
      continue;
    }
    hasValidRow = true;
    recordRowRates(row, targets);
  }

  if (!hasValidRow) {
    return null;
  }
  return { byCurrency: sortedSeriesMapOf(targets) };
}

function recordRowRates(
  row: {
    readonly cols: readonly string[];
    readonly epochDay: number;
    readonly gbp: number;
  },
  targets: readonly CurrencyTarget[],
): void {
  for (const { col, entries } of targets) {
    if (col === null) {
      entries.set(row.epochDay, row.gbp);
      continue;
    }
    const foreign = parsePositiveRate(row.cols[col]);
    if (foreign !== null) {
      const rate = row.gbp / foreign;
      if (Number.isFinite(rate) && rate > 0) {
        entries.set(row.epochDay, rate);
      }
    }
  }
}

function resolveTargets(
  currencies: readonly string[],
  headers: ReadonlyMap<string, number>,
): readonly CurrencyTarget[] {
  const targets: CurrencyTarget[] = [];
  for (const code of currencies) {
    if (code === "EUR") {
      targets.push({ code, col: null, entries: new Map() });
    } else {
      const col = headers.get(code);
      if (col !== undefined) {
        targets.push({ code, col, entries: new Map() });
      }
    }
  }
  return targets;
}

function sortedSeriesMapOf(
  targets: readonly CurrencyTarget[],
): Readonly<Record<string, PortfolioFxSeries>> {
  const result: Record<string, PortfolioFxSeries> = {};
  for (const { code, entries } of targets) {
    const sorted = [...entries].toSorted(([one], [other]) => one - other);
    const [first, ...rest] = sorted;
    if (first !== undefined) {
      result[code] = [first, ...rest];
    }
  }
  return result;
}
