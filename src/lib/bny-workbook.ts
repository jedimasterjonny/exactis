import type { Asset, Cma, Risk, Sleeve } from "@/data/cma";
import type { Cell, Row } from "@/lib/workbook";

import { earliestYear } from "@/data/plan";
import { isIsoCalendarDate } from "@/data/portfolio";
import { Refusal } from "@/lib/answer";
import { thisMonth, today } from "@/lib/months";
import { readWorkbook } from "@/lib/workbook";

interface IndexedAsset {
  readonly asset: Asset;
  readonly col: number;
  readonly row: Row;
}

interface ReturnColumns {
  readonly asset: number;
  readonly rate: number;
  readonly section: number;
  readonly volatility: number;
}

const returnsSheet = "Expected Risk and Return";
const correlationSheet = "Correlation";

// Tolerance for published rounding on diagonal self-correlations and
// symmetry between the upper and lower triangles of BNY's matrix.
const tolerance = 1e-4;

// BNY section labels mapped to Exactis sleeves; any other non-empty
// section header (such as Alternatives) clears the active sleeve.
const sectionSleeves: ReadonlyMap<string, Sleeve> = new Map([
  ["Cash", "bonds"],
  ["Equity", "stocks"],
  ["Fixed Income", "bonds"],
  ["Liquidity", "bonds"],
]);

// Non-investable reference rows that appear beneath Fixed Income
// without a section label of their own.
const ignoredAssets: ReadonlySet<string> = new Set([
  "United Kingdom Inflation",
]);

// Verified label differences between BNY's Expected Risk and Return
// sheet and its Correlation sheet; exact matches always take precedence
// before falling back to these aliases.
const correlationAliases: ReadonlyMap<string, string> = new Map([
  ["EM Corporate USD", "Emerging Mkts Corporate USD"],
  ["EM Sovereign Local 10% Cap", "Emerging Mkts Sovereign Local"],
  ["EM Sovereign USD", "Emerging Mkts Sovereign USD"],
]);

// W3CDTF date or UTC/offset timestamp as written in docProps/core.xml.
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const w3cdtfTimestamp =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Parses a BNY Investments GBP Capital Market Assumptions workbook for
// the edition year given into a Cma carrying 10-year geometric nominal
// GBP returns, class volatilities, and the exact symmetric N x N
// pairwise correlation matrix sliced strictly to kept Equity and Fixed
// Income asset classes.
export function readBnyCma(file: Uint8Array, year: number): Cma {
  const maxYear = thisMonth().year + 1;
  if (!Number.isInteger(year) || year < earliestYear || year > maxYear) {
    throw new Refusal(
      `BNY's edition year ${String(year)} is outside the supported range`,
    );
  }
  const book = readWorkbook(file);
  const asOf = asOfFrom(book.modified);
  const assets = readAssets(book.sheet(returnsSheet));
  const correlations = readCorrelations(book.sheet(correlationSheet), assets);
  return { asOf, assets, correlations, vintage: { month: 0, year } };
}

// Validates docProps/core.xml's dcterms:modified W3CDTF string on raw
// capture groups before invoking Date, normalizes to UTC YYYY-MM-DD,
// and refuses dates after today.
function asOfFrom(modified: null | string): string {
  if (modified === null) {
    throw new Refusal("BNY's workbook does not carry a modification date");
  }
  const trimmed = modified.trim();
  let asOf: string;
  if (isoDate.test(trimmed)) {
    if (!isIsoCalendarDate(trimmed)) {
      throw new Refusal(
        `BNY's workbook carries an invalid modification date (${trimmed})`,
      );
    }
    asOf = trimmed;
  } else {
    const match = w3cdtfTimestamp.exec(trimmed);
    if (match === null) {
      throw new Refusal(
        `BNY's workbook carries an unreadable modification date (${trimmed})`,
      );
    }
    const [, date = "", hour = "", minute = "", second = "", tz = ""] = match;
    if (!isIsoCalendarDate(date)) {
      throw new Refusal(
        `BNY's workbook carries an invalid modification date (${trimmed})`,
      );
    }
    const isValidTz =
      tz === "Z" ||
      (Number(tz.slice(1, 3)) <= 23 && Number(tz.slice(4, 6)) <= 59);
    if (
      Number(hour) > 23 ||
      Number(minute) > 59 ||
      Number(second) > 59 ||
      !isValidTz
    ) {
      throw new Refusal(
        `BNY's workbook carries an invalid modification timestamp (${trimmed})`,
      );
    }
    asOf = new Date(trimmed).toISOString().slice(0, 10);
    if (!isIsoCalendarDate(asOf)) {
      throw new Refusal(
        `BNY's workbook carries an invalid modification date (${trimmed})`,
      );
    }
  }
  if (asOf > today()) {
    throw new Refusal(`BNY's workbook is dated ${asOf}, after today`);
  }
  return asOf;
}

function boundedCorrelation(
  cell: Cell | undefined,
  rowName: string,
  colName: string,
): number | undefined {
  const value = correlationCellOf(cell, rowName, colName);
  if (value !== undefined && (value < -1 || value > 1)) {
    throw new Refusal(
      `The ${correlationSheet} sheet gives an out-of-range correlation for ${rowName} and ${colName} (${String(value)})`,
    );
  }
  return value;
}

// Resolves a correlation label by exact match against kept asset names
// first, then via the known EM aliases.
function canonicalName(label: string, kept: ReadonlySet<string>): string {
  return kept.has(label) ? label : (correlationAliases.get(label) ?? label);
}

// Reads a correlation cell: genuinely blank cells return undefined,
// while any non-blank non-numeric cell (#VALUE!, N/A, -, NaN) is
// refused immediately.
function correlationCellOf(
  cell: Cell | undefined,
  rowName: string,
  colName: string,
): number | undefined {
  if (cell === undefined) {
    return undefined;
  }
  if (typeof cell === "string") {
    if (cell.trim() === "") {
      return undefined;
    }
    throw new Refusal(
      `The ${correlationSheet} sheet gives a non-numeric correlation for ${rowName} and ${colName} (${cell.trim()})`,
    );
  }
  if (!Number.isFinite(cell)) {
    throw new Refusal(
      `The ${correlationSheet} sheet gives a non-numeric correlation for ${rowName} and ${colName} (${String(cell)})`,
    );
  }
  return cell;
}

// Validates a diagonal self-correlation cell, returning exact 1.
function diagonalEntry(entry: IndexedAsset): number {
  const { name } = entry.asset;
  const diag = correlationCellOf(entry.row.get(entry.col), name, name);
  if (diag === undefined) {
    if (entry.asset.risk?.volatility === 0) {
      return 1;
    }
    throw new Refusal(
      `The ${correlationSheet} sheet is missing self-correlation for ${name}`,
    );
  }
  if (Math.abs(diag - 1) > tolerance) {
    throw new Refusal(
      `The ${correlationSheet} sheet gives ${name} a self-correlation of ${String(diag)}`,
    );
  }
  return 1;
}

function foundIn(row: Row, text: string): number | undefined {
  return row
    .entries()
    .find(([, cell]) => typeof cell === "string" && cell.trim() === text)?.[0];
}

// Validates and combines an off-diagonal pair (i, j), symmetrizing
// full matrices, supporting triangular matrices, and normalizing -0.
function offDiagonalEntry(first: IndexedAsset, second: IndexedAsset): number {
  const firstName = first.asset.name;
  const secondName = second.asset.name;
  const ab = boundedCorrelation(
    first.row.get(second.col),
    firstName,
    secondName,
  );
  const ba = boundedCorrelation(
    second.row.get(first.col),
    secondName,
    firstName,
  );
  let raw: number;
  if (ab !== undefined && ba !== undefined) {
    if (Math.abs(ab - ba) > tolerance) {
      throw new Refusal(
        `The ${correlationSheet} sheet gives asymmetric correlations for ${firstName} and ${secondName}`,
      );
    }
    raw = (ab + ba) / 2;
  } else if (ab !== undefined) {
    raw = ab;
  } else if (ba !== undefined) {
    raw = ba;
  } else if (
    first.asset.risk?.volatility === 0 ||
    second.asset.risk?.volatility === 0
  ) {
    return 0;
  } else {
    throw new Refusal(
      `The ${correlationSheet} sheet is missing correlation for ${firstName} and ${secondName}`,
    );
  }
  const rounded = Math.round(raw * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

// Parses a single kept Equity or Fixed Income asset row.
function parseAssetRow(
  row: Row,
  columns: ReturnColumns,
  sleeve: Sleeve,
): Asset {
  const name = textAt(row, columns.asset);
  const rate = row.get(columns.rate);
  if (typeof rate !== "number" || !Number.isFinite(rate)) {
    throw new Refusal(
      `The ${returnsSheet} sheet gives ${name} no 10-year geometric return`,
    );
  }
  if (rate < -1 || rate > 0.5) {
    throw new Refusal(
      `The ${returnsSheet} sheet gives ${name} a 10-year geometric return of ${String(rate)}, past what any market has returned`,
    );
  }
  const vol = row.get(columns.volatility);
  let risk: Risk | undefined;
  if (vol !== undefined) {
    if (
      typeof vol !== "number" ||
      !Number.isFinite(vol) ||
      vol < 0 ||
      vol > 2
    ) {
      throw new Refusal(
        `The ${returnsSheet} sheet gives ${name} an invalid volatility`,
      );
    }
    risk = { volatility: vol };
  }
  return { name, rate, ...(risk !== undefined && { risk }), sleeve };
}

// Parses the Expected Risk and Return sheet into Equity and Fixed
// Income assets, tracking section headers dynamically and excluding
// Alternatives and UK inflation rows.
function readAssets(rows: readonly Row[]): readonly Asset[] {
  let headerIndex = -1;
  let foundHeader: undefined | { readonly assetCol: number; readonly row: Row };
  for (const [index, row] of rows.entries()) {
    const found = foundIn(row, "Asset Class");
    if (found !== undefined) {
      headerIndex = index;
      foundHeader = { assetCol: found, row };
      break;
    }
  }
  if (foundHeader === undefined) {
    throw new Refusal(
      `The ${returnsSheet} sheet has no header headed Asset Class`,
    );
  }
  const columns = returnColumnsOf(foundHeader.row, foundHeader.assetCol);
  const assets: Asset[] = [];
  const seen = new Set<string>();
  let currentSleeve: null | Sleeve = null;
  for (const row of rows.slice(headerIndex + 1)) {
    const section = textAt(row, columns.section);
    if (section !== "") {
      currentSleeve = sectionSleeves.get(section) ?? null;
    }
    const name = textAt(row, columns.asset);
    if (name === "" || currentSleeve === null || ignoredAssets.has(name)) {
      continue;
    }
    if (seen.has(name)) {
      throw new Refusal(`The ${returnsSheet} sheet lists ${name} twice`);
    }
    seen.add(name);
    assets.push(parseAssetRow(row, columns, currentSleeve));
  }
  if (assets.length === 0) {
    throw new Refusal(
      `The ${returnsSheet} sheet lists no Equity or Fixed Income asset classes`,
    );
  }
  return assets;
}

// Indexes kept asset columns from the Correlation header row and finds
// the row-label column immediately to their left.
function readCorrelationColumns(
  headerRow: Row,
  kept: ReadonlySet<string>,
): {
  readonly colByAsset: ReadonlyMap<string, number>;
  readonly labelCol: number;
} {
  const colByAsset = new Map<string, number>();
  let minHeaderCol = Infinity;
  for (const [col, cell] of headerRow.entries()) {
    if (typeof cell !== "string") {
      continue;
    }
    const trimmed = cell.trim();
    if (trimmed === "") {
      continue;
    }
    minHeaderCol = Math.min(minHeaderCol, col);
    const canonical = canonicalName(trimmed, kept);
    if (!kept.has(canonical)) {
      continue;
    }
    if (colByAsset.has(canonical)) {
      throw new Refusal(
        `The ${correlationSheet} sheet lists ${canonical} twice in its columns`,
      );
    }
    colByAsset.set(canonical, col);
  }
  const labelCol = minHeaderCol - 1;
  if (labelCol < 0) {
    throw new Refusal(
      `The ${correlationSheet} sheet has no column left of its headers for asset names`,
    );
  }
  return { colByAsset, labelCol };
}

// Indexes kept asset rows from the Correlation data rows, refusing
// post-alias duplicates.
function readCorrelationRows(
  dataRows: readonly Row[],
  labelCol: number,
  kept: ReadonlySet<string>,
): ReadonlyMap<string, Row> {
  const rowByAsset = new Map<string, Row>();
  for (const row of dataRows) {
    const label = textAt(row, labelCol);
    if (label === "") {
      continue;
    }
    const canonical = canonicalName(label, kept);
    if (!kept.has(canonical)) {
      continue;
    }
    if (rowByAsset.has(canonical)) {
      throw new Refusal(
        `The ${correlationSheet} sheet lists ${canonical} twice in its rows`,
      );
    }
    rowByAsset.set(canonical, row);
  }
  return rowByAsset;
}

// Parses the Correlation sheet, slicing both rows and columns strictly
// to the kept Equity/Fixed Income assets in their exact order.
function readCorrelations(
  rows: readonly Row[],
  assets: readonly Asset[],
): readonly (readonly number[])[] {
  const kept = new Set(assets.map(({ name }) => name));
  const headerIndex = rows.findIndex((row) =>
    [...row.values()].some(
      (cell) =>
        typeof cell === "string" && kept.has(canonicalName(cell.trim(), kept)),
    ),
  );
  const headerRow = rows[headerIndex];
  if (headerRow === undefined) {
    throw new Refusal(
      `The ${correlationSheet} sheet has no column header row of asset classes`,
    );
  }
  const { colByAsset, labelCol } = readCorrelationColumns(headerRow, kept);
  const rowByAsset = readCorrelationRows(
    rows.slice(headerIndex + 1),
    labelCol,
    kept,
  );
  const indexed: IndexedAsset[] = assets.map((asset) => {
    const col = colByAsset.get(asset.name);
    if (col === undefined) {
      throw new Refusal(
        `The ${correlationSheet} sheet is missing column ${asset.name}`,
      );
    }
    const row = rowByAsset.get(asset.name);
    if (row === undefined) {
      throw new Refusal(
        `The ${correlationSheet} sheet is missing row ${asset.name}`,
      );
    }
    return { asset, col, row };
  });
  return indexed.map((first, rowIndex) =>
    indexed.map((second, colIndex) =>
      rowIndex === colIndex
        ? diagonalEntry(first)
        : offDiagonalEntry(first, second),
    ),
  );
}

function returnColumnsOf(header: Row, asset: number): ReturnColumns {
  if (asset < 1) {
    throw new Refusal(
      `The ${returnsSheet} sheet has no section column beside Asset Class`,
    );
  }
  const rate = foundIn(header, "Geometric Return");
  const volatility = foundIn(header, "Volatility");
  if (rate === undefined) {
    throw new Refusal(
      `The ${returnsSheet} sheet has no column headed Geometric Return`,
    );
  }
  if (volatility === undefined) {
    throw new Refusal(
      `The ${returnsSheet} sheet has no column headed Volatility`,
    );
  }
  return { asset, rate, section: asset - 1, volatility };
}

function textAt(row: Row, column: number): string {
  const cell = row.get(column);
  return typeof cell === "string" ? cell.trim() : "";
}
