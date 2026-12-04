// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BnyFixtureRow } from "@/lib/bny-workbook.fixture";
import type { Written } from "@/lib/workbook.fixture";

import { Refusal } from "@/lib/answer";
import { bnyFile } from "@/lib/bny-workbook.fixture";
import { workbookOf } from "@/lib/workbook.fixture";

import { readBnyCma } from "./bny-workbook";

// Minimal two-asset BNY rows for focused validation tests.
const ukRow: BnyFixtureRow = {
  arithmetic: 0.08,
  geometric: 0.07,
  index: "FTSE All-Share",
  name: "UK Equity",
  section: "Equity",
  volatility: 0.14,
};
const giltRow: BnyFixtureRow = {
  arithmetic: 0.042,
  geometric: 0.04,
  index: "UK Gilt",
  name: "UK Gilt",
  section: "Fixed Income",
  volatility: 0.06,
};
const twoRows: readonly BnyFixtureRow[] = [ukRow, giltRow];

describe("readBnyCma", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads 10y geometric returns, volatilities, and exact sliced correlations while excluding Alternatives and UK Inflation", () => {
    const parsed = readBnyCma(bnyFile(), 2026);

    expect(parsed.asOf).toBe("2026-01-27");
    expect(parsed.vintage).toStrictEqual({ month: 0, year: 2026 });
    expect(parsed.correlation).toBeUndefined();
    expect(parsed.assets).toHaveLength(13);
    expect(parsed.assets.map(({ name }) => name)).not.toContain(
      "Private Equity",
    );
    expect(parsed.assets.map(({ name }) => name)).not.toContain(
      "United Kingdom Inflation",
    );
    expect(parsed.assets.map(({ name }) => name)).toContain(
      "Emerging Mkts Sovereign USD",
    );
    expect(parsed.assets.map(({ name }) => name)).toContain(
      "Emerging Mkts Corporate USD",
    );
    expect(parsed.assets.map(({ name }) => name)).toContain(
      "Emerging Mkts Sovereign Local",
    );

    const ukEquity = parsed.assets.find(({ name }) => name === "UK Equity");
    expect(ukEquity).toStrictEqual({
      name: "UK Equity",
      rate: 0.072,
      risk: { volatility: 0.14 },
      sleeve: "stocks",
    });

    // Correlation matrix is strictly sliced to the 13 kept Equity and
    // Fixed Income rows/columns (excluding Private Equity).
    expect(parsed.correlations).toHaveLength(13);
    for (const [rowIndex, row] of (parsed.correlations ?? []).entries()) {
      expect(row).toHaveLength(13);
      expect(row[rowIndex]).toBe(1);
    }
  });

  // Accepts Cash/Liquidity section labels, section reordering after
  // Alternatives, omitted optional volatility, exact-match EM names,
  // triangular matrices, zero-volatility blank cells, and -0 cleanup.
  it("handles section reordering, triangular matrices, zero-vol blanks, rounding symmetrization, and timezone-offset timestamps", () => {
    const reorderedRows: readonly BnyFixtureRow[] = [
      {
        arithmetic: 0.09,
        geometric: 0.08,
        index: "PE",
        name: "Private Equity",
        section: "Alternatives",
        volatility: 0.22,
      },
      {
        arithmetic: 0.04,
        geometric: 0.035,
        index: "Cash",
        name: "UK Cash",
        section: "Cash",
        volatility: 0,
      },
      {
        arithmetic: 0.08,
        geometric: 0.07,
        index: "All-Share",
        name: "UK Equity",
        section: "Equity",
        volatility: 0.14,
      },
      {
        arithmetic: 0.06,
        geometric: 0.055,
        index: "EM",
        name: "Emerging Mkts Sovereign USD",
        section: "Fixed Income",
        volatility: undefined,
      },
    ];
    const correlations: Written = [
      [
        undefined,
        undefined,
        "Private Equity",
        "UK Cash",
        "UK Equity",
        "Emerging Mkts Sovereign USD",
        123,
        "   ",
      ],
      [undefined, "Private Equity", 1, 0.2, 0.7, 0.4],
      [undefined, "UK Cash", 0.2, undefined, undefined, undefined],
      [undefined, "UK Equity", 0.7, undefined, 1.00004, -0.0000004],
      [undefined, "Emerging Mkts Sovereign USD", 0.4, undefined, -0.0000002, 1],
    ];
    const parsed = readBnyCma(
      bnyFile({
        correlations,
        modified: "2026-01-27T23:30:00-05:00",
        rows: reorderedRows,
      }),
      2026,
    );

    expect(parsed.asOf).toBe("2026-01-28");
    expect(parsed.assets).toStrictEqual([
      {
        name: "UK Cash",
        rate: 0.035,
        risk: { volatility: 0 },
        sleeve: "bonds",
      },
      {
        name: "UK Equity",
        rate: 0.07,
        risk: { volatility: 0.14 },
        sleeve: "stocks",
      },
      { name: "Emerging Mkts Sovereign USD", rate: 0.055, sleeve: "bonds" },
    ]);
    // Symmetrized average of -0.0000004 and -0.0000002 rounds to 0,
    // normalized away from -0.
    expect(Object.is(parsed.correlations?.[1]?.[2], 0)).toBe(true);
    expect(Object.is(parsed.correlations?.[2]?.[1], 0)).toBe(true);
    expect(parsed.correlations?.[0]?.[0]).toBe(1);
    expect(parsed.correlations?.[0]?.[1]).toBe(0);
    expect(parsed.correlations?.[1]?.[0]).toBe(0);

    // Supports plain YYYY-MM-DD modified date and triangular matrices
    // (both upper-only and lower-only off-diagonal entries).
    const triangular: Written = [
      [undefined, undefined, "UK Equity", "UK Gilt"],
      [undefined, "UK Equity", 1, 0.1234567],
      [undefined, "UK Gilt", undefined, 1],
    ];
    const upper = readBnyCma(
      bnyFile({
        correlations: triangular,
        modified: "2026-01-27",
        rows: twoRows,
      }),
      2026,
    );
    expect(upper.asOf).toBe("2026-01-27");
    expect(upper.correlations).toStrictEqual([
      [1, 0.123457],
      [0.123457, 1],
    ]);

    const lowerTriangular: Written = [
      [undefined, undefined, "UK Equity", "UK Gilt"],
      [undefined, "UK Equity", 1, "   "],
      [undefined, "UK Gilt", 0.25, 1],
    ];
    const lower = readBnyCma(
      bnyFile({ correlations: lowerTriangular, rows: twoRows }),
      2026,
    );
    expect(lower.correlations).toStrictEqual([
      [1, 0.25],
      [0.25, 1],
    ]);
  });

  it("refuses out-of-range edition years and missing, malformed, out-of-bounds, or future modification dates", () => {
    for (const badYear of [1899, 2028, 2026.5]) {
      expect(() => readBnyCma(bnyFile(), badYear)).toThrow(Refusal);
    }

    for (const badModified of [
      null,
      "27 Jan 2026",
      "2026-02-31",
      "2026-02-31T10:00:00Z",
      "2026-01-27T24:00:00Z",
      "2026-01-27T10:60:00Z",
      "2026-01-27T10:00:60Z",
      "2026-01-27T10:00:00+24:00",
      "2026-01-27T10:00:00-05:60",
      "9999-12-31T23:00:00-05:00",
      "2026-09-02T00:00:00Z",
    ]) {
      expect(() =>
        readBnyCma(bnyFile({ modified: badModified }), 2026),
      ).toThrow(Refusal);
    }
  });

  it("refuses malformed Expected Risk and Return headers, duplicate assets, bad returns, bad volatilities, or empty sleeves", () => {
    const emptyCorr: Written = [];
    const customSheet = (returnsRows: Written): Uint8Array =>
      workbookOf(
        Object.fromEntries([
          ["Correlation", emptyCorr],
          ["Expected Risk and Return", returnsRows],
        ]),
        "2026-01-27T12:00:00Z",
      );

    expect(() => readBnyCma(customSheet([["Nothing here"]]), 2026)).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet has no header headed Asset Class",
      ),
    );
    expect(() =>
      readBnyCma(
        customSheet([["Asset Class", "Geometric Return", "Volatility"]]),
        2026,
      ),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet has no section column beside Asset Class",
      ),
    );
    expect(() =>
      readBnyCma(
        customSheet([
          [undefined, "Asset Class", "Arithmetic Return", "Volatility"],
        ]),
        2026,
      ),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet has no column headed Geometric Return",
      ),
    );
    expect(() =>
      readBnyCma(
        customSheet([[undefined, "Asset Class", "Geometric Return"]]),
        2026,
      ),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet has no column headed Volatility",
      ),
    );

    expect(() =>
      readBnyCma(
        bnyFile({
          rows: [
            {
              arithmetic: 0.09,
              geometric: 0.08,
              index: "PE",
              name: "Private Equity",
              section: "Alternatives",
              volatility: 0.22,
            },
          ],
        }),
        2026,
      ),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet lists no Equity or Fixed Income asset classes",
      ),
    );

    expect(() => readBnyCma(bnyFile({ rows: [ukRow, ukRow] }), 2026)).toThrow(
      new Refusal("The Expected Risk and Return sheet lists UK Equity twice"),
    );

    expect(() =>
      readBnyCma(bnyFile({ rows: [{ ...ukRow, geometric: "#VALUE!" }] }), 2026),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet gives UK Equity no 10-year geometric return",
      ),
    );

    expect(() =>
      readBnyCma(bnyFile({ rows: [{ ...ukRow, geometric: 7.2 }] }), 2026),
    ).toThrow(
      new Refusal(
        "The Expected Risk and Return sheet gives UK Equity a 10-year geometric return of 7.2, past what any market has returned",
      ),
    );

    for (const badVol of ["#VALUE!", -0.05, 2.5]) {
      expect(() =>
        readBnyCma(bnyFile({ rows: [{ ...ukRow, volatility: badVol }] }), 2026),
      ).toThrow(
        new Refusal(
          "The Expected Risk and Return sheet gives UK Equity an invalid volatility",
        ),
      );
    }
  });

  it("refuses malformed, duplicate, missing, asymmetric, non-numeric, or out-of-range correlation sheets", () => {
    const cases: readonly (readonly [Written, string])[] = [
      [
        [[undefined, "CORRELATION"]],
        "The Correlation sheet has no column header row of asset classes",
      ],
      [
        [["UK Equity", "UK Gilt"]],
        "The Correlation sheet has no column left of its headers for asset names",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, 1, 0.2],
          [undefined, "UK Gilt", 0.2, 0.2, 1],
        ],
        "The Correlation sheet lists UK Equity twice in its columns",
      ],
      [
        [
          [undefined, undefined, "UK Equity"],
          [undefined, "UK Equity", 1],
          [undefined, "UK Gilt", 0.2],
        ],
        "The Correlation sheet is missing column UK Gilt",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, undefined],
          [undefined, "UK Equity", 1, 0.2],
          [undefined, "UK Equity", 1, 0.2],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet lists UK Equity twice in its rows",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, 0.2],
        ],
        "The Correlation sheet is missing row UK Gilt",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", undefined, 0.2],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet is missing self-correlation for UK Equity",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 0.99, 0.2],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives UK Equity a self-correlation of 0.99",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, 0.2],
          [undefined, "UK Gilt", 0.3, 1],
        ],
        "The Correlation sheet gives asymmetric correlations for UK Equity and UK Gilt",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, undefined],
          [undefined, "UK Gilt", undefined, 1],
        ],
        "The Correlation sheet is missing correlation for UK Equity and UK Gilt",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, "#VALUE!"],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives a non-numeric correlation for UK Equity and UK Gilt (#VALUE!)",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, "N/A"],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives a non-numeric correlation for UK Equity and UK Gilt (N/A)",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, "-"],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives a non-numeric correlation for UK Equity and UK Gilt (-)",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, Number.NaN],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives a non-numeric correlation for UK Equity and UK Gilt (NaN)",
      ],
      [
        [
          [undefined, undefined, "UK Equity", "UK Gilt"],
          [undefined, "UK Equity", 1, 1.05],
          [undefined, "UK Gilt", 0.2, 1],
        ],
        "The Correlation sheet gives an out-of-range correlation for UK Equity and UK Gilt (1.05)",
      ],
    ];

    for (const [correlations, expected] of cases) {
      expect(() =>
        readBnyCma(bnyFile({ correlations, rows: twoRows }), 2026),
      ).toThrow(new Refusal(expected));
    }
  });
});
