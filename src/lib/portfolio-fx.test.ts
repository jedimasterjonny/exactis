// @vitest-environment node
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

import {
  createInterpolatingLookup,
  createStepLookup,
  fetchEcbFxRates,
} from "./portfolio-fx";

function ecbZipResponse(files: Record<string, string>): Response {
  const zipped = zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, strToU8(text)]),
    ),
  );
  return new Response(new Uint8Array(zipped), { status: 200 });
}

describe("createStepLookup", () => {
  it("carries earliest rate backward, steps forward on ascending dates, and carries latest rate forward", () => {
    const lookup = createStepLookup([
      [20_000, 0.78],
      [20_005, 0.8],
      [20_010, 0.82],
    ]);

    expect([
      lookup(19_990),
      lookup(20_000),
      lookup(20_004),
      lookup(20_005),
      lookup(20_009),
      lookup(20_010),
      lookup(20_050),
    ]).toStrictEqual([0.78, 0.78, 0.78, 0.8, 0.8, 0.82, 0.82]);
  });

  it("handles a single-point series across all dates", () => {
    const lookup = createStepLookup([[20_000, 0.75]]);

    expect([lookup(19_900), lookup(20_000), lookup(20_100)]).toStrictEqual([
      0.75, 0.75, 0.75,
    ]);
  });
});

describe("createInterpolatingLookup", () => {
  it("carries nearest rate flat outside observed bounds and linearly interpolates between observations", () => {
    const lookup = createInterpolatingLookup([
      [20_000, 0.7],
      [20_010, 0.8],
      [20_030, 0.76],
    ]);

    expect([
      lookup(19_995),
      lookup(20_000),
      lookup(20_005),
      lookup(20_010),
      lookup(20_020),
      lookup(20_030),
      lookup(20_045),
    ]).toStrictEqual([0.7, 0.7, 0.75, 0.8, 0.78, 0.76, 0.76]);
  });

  it("carries a single-point series flat on both sides", () => {
    const lookup = createInterpolatingLookup([[20_000, 0.85]]);

    expect([lookup(19_990), lookup(20_000), lookup(20_012)]).toStrictEqual([
      0.85, 0.85, 0.85,
    ]);
  });
});

describe("fetchEcbFxRates", () => {
  it("returns null without fetching when no non-sterling currencies are requested", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetchMock);

    expect(await fetchEcbFxRates([])).toBeNull();
    expect(await fetchEcbFxRates(["GBP", "gbx", "   "])).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads and parses eurofxref-hist.zip with BOM, CRLF, trailing commas, N/A gaps, EUR identity, non-finite cross-rates, and partial coverage", async () => {
    const csv = [
      "\uFEFFDate, USD, GBP, CHF, ",
      "2026-09-25,1.25,0.85,0.95,",
      "2026-09-24,1.20,0.84,N/A,",
      "2026-09-24,1.25,0.85,0.90,",
      "2026-09-23,0,0.84,0.92,",
      "2026-09-22,1.10,N/A,0.92,",
      // Overflow (Infinity) and underflow (0) cross-rates are skipped cleanly.
      "2026-09-20,1e-310,0.80,N/A,",
      "2026-09-19,N/A,1e-20,1e308,",
      "not-a-date,1.10,0.84,0.92,",
      "",
      "2026-09-21,1.00,0.80,0.80,",
    ].join("\r\n");

    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        ecbZipResponse({
          "__MACOSX/._eurofxref-hist.csv": "Date,GBP,USD\n2026-09-25,1,1",
          "aaa-metadata.csv": "Date,GBP,USD\n2026-09-25,9,1",
          "eurofxref-hist.csv": csv,
          "README.txt": "ignored",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const table = await fetchEcbFxRates(["usd", "EUR", "CHF", "TWD", "USD"], {
      patienceMs: 2000,
    });

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip",
      expect.objectContaining({ cache: "no-store", redirect: "manual" }),
    );
    expect(table).toStrictEqual({
      byCurrency: Object.fromEntries([
        [
          "CHF",
          [
            [20_717, 1],
            [20_719, 0.84 / 0.92],
            [20_720, 0.85 / 0.9],
            [20_721, 0.85 / 0.95],
          ],
        ],
        [
          "EUR",
          [
            [20_715, 1e-20],
            [20_716, 0.8],
            [20_717, 0.8],
            [20_719, 0.84],
            [20_720, 0.85],
            [20_721, 0.85],
          ],
        ],
        [
          "USD",
          [
            [20_717, 0.8],
            [20_720, 0.85 / 1.25],
            [20_721, 0.85 / 1.25],
          ],
        ],
      ]),
    });
  });

  it("prefers nested eurofxref-hist.csv and falls back to the first non-metadata csv when absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(
          ecbZipResponse({
            "other.csv": "Date,GBP,USD\n2026-09-25,0.50,1.00",
            "subdir/eurofxref-hist.csv": "Date,GBP,USD\n2026-09-25,0.80,1.00",
          }),
        ),
    );
    expect(await fetchEcbFxRates(["USD"])).toStrictEqual({
      byCurrency: Object.fromEntries([["USD", [[20_721, 0.8]]]]),
    });

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(
          ecbZipResponse({
            "__MACOSX/._rates.csv": "Date,GBP,USD\n2026-09-25,0.10,1.00",
            "rates.csv": "Date,GBP,USD\n2026-09-25,0.82,1.00",
          }),
        ),
    );
    expect(await fetchEcbFxRates(["USD"])).toStrictEqual({
      byCurrency: Object.fromEntries([["USD", [[20_721, 0.82]]]]),
    });
  });

  it("omits currencies whose ECB column holds no positive rates while keeping valid dates", async () => {
    const csv = ["GBP,Date,JPY", "0.85", "0.85,2026-09-25,N/A"].join("\n");
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(ecbZipResponse({ "eurofxref-hist.csv": csv })),
    );

    const table = await fetchEcbFxRates(["JPY"]);

    expect(table).toStrictEqual({ byCurrency: {} });
  });

  it("returns null cleanly on HTTP errors, network failures, corrupt zips, and malformed CSV archives", async () => {
    const cases: readonly Response[] = [
      new Response("Service Unavailable", { status: 503 }),
      new Response("not-a-zip", { status: 200 }),
      ecbZipResponse({ "notes.txt": "no csv here" }),
      ecbZipResponse({
        "__MACOSX/._eurofxref-hist.csv": "Date,GBP,USD\n2026-09-25,0.85,1.25",
      }),
      ecbZipResponse({ "eurofxref-hist.csv": "   \n  " }),
      ecbZipResponse({ "eurofxref-hist.csv": "Date,USD\n2026-09-25,1.25" }),
      ecbZipResponse({
        "eurofxref-hist.csv": "Date,GBP,USD\n2026-09-25,N/A,1.25",
      }),
    ];

    for (const response of cases) {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
      );
      expect(await fetchEcbFxRates(["USD"])).toBeNull();
    }

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValue(new Error("network down")),
    );
    expect(await fetchEcbFxRates(["USD"])).toBeNull();
  });
});
