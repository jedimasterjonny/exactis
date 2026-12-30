// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type {
  PortfolioIrr,
  PortfolioRealIrr,
  PortfolioRealIrrUnavailableReason,
} from "@/data/portfolio";

import { realRate } from "@/data/rates";

import type { OnsCpihSeries } from "./portfolio-inflation";

import {
  averageInflationOf,
  fetchOnsCpih,
  inflationAdjustedIrr,
} from "./portfolio-inflation";

function onsResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json" },
    status,
  });
}

function readyInflationOf(
  result: ReturnType<typeof averageInflationOf>,
): Extract<ReturnType<typeof averageInflationOf>, { readonly kind: "ready" }> {
  if (result.kind !== "ready") {
    throw new Error(`expected ready inflation result, got ${result.reason}`);
  }
  return result;
}

function readyRealIrrOf(
  result: PortfolioRealIrr,
): Extract<PortfolioRealIrr, { readonly kind: "ready" }> {
  if (result.kind !== "ready") {
    throw new Error(`expected ready real IRR result, got ${result.reason}`);
  }
  return result;
}

function serial(year: number, month: number): number {
  return year * 12 + month;
}

const sampleSeries: OnsCpihSeries = [
  [serial(2020, 0), 100],
  [serial(2020, 11), 105],
  [serial(2021, 0), 110],
  [serial(2022, 0), 121],
  [serial(2022, 5), 125],
  [serial(2022, 6), 124],
];

describe("fetchOnsCpih", () => {
  it("downloads and parses ONS L522 months, sorting ascending, deduplicating last-wins, and skipping invalid rows", async () => {
    const seenRequests: Request[] = [];
    const seenInits: (RequestInit | undefined)[] = [];
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async (input, init) => {
        seenRequests.push(
          input instanceof Request ? input : new Request(input),
        );
        seenInits.push(init);
        return Promise.resolve(
          onsResponse({
            description: { cdid: "L522", title: "CPIH INDEX 00: ALL ITEMS" },
            months: [
              { month: "February", value: "102.5", year: "2024" },
              { month: "January", value: "100.0", year: "2024" },
              { month: " January ", value: "101.0", year: " 2024 " },
              { month: "March", value: "..", year: "2024" },
              { month: "April", value: "", year: "2024" },
              { month: "May", value: "0", year: "2024" },
              { month: "June", value: "-5", year: "2024" },
              { month: "Smarch", value: "103.0", year: "2024" },
              { month: "July", value: "104.0", year: "24" },
              { month: "December", value: "106.2", year: "2023" },
            ],
          }),
        );
      });
    vi.stubGlobal("fetch", fetchMock);

    const series = await fetchOnsCpih({ patienceMs: 2000 });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(seenRequests[0]?.url).toBe(
      "https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/l522/mm23/data",
    );
    expect(seenRequests[0]?.headers.get("Accept")).toBe("application/json");
    expect(seenRequests[0]?.headers.get("User-Agent")).toBe(
      "Mozilla/5.0 (compatible; Exactis/1.0)",
    );
    expect(seenInits[0]).toMatchObject({
      cache: "no-store",
      redirect: "manual",
    });
    expect(series).toStrictEqual([
      [serial(2023, 11), 106.2],
      [serial(2024, 0), 101],
      [serial(2024, 1), 102.5],
    ]);
  });

  it("parses every calendar month with default patience", async () => {
    const monthNames = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(
          onsResponse({
            description: { cdid: "L522" },
            months: monthNames.map((name, index) => ({
              month: name,
              value: String(100 + index),
              year: "2025",
            })),
          }),
        ),
    );

    const series = await fetchOnsCpih();

    expect(series).toStrictEqual(
      monthNames.map((_, index) => [serial(2025, index), 100 + index]),
    );
  });

  it("returns null cleanly on HTTP errors, network failures, non-JSON, wrong CDID, malformed shapes, and empty months", async () => {
    const responses: readonly Response[] = [
      new Response("Service Unavailable", { status: 503 }),
      new Response("not json", { status: 200 }),
      onsResponse({ description: { cdid: "D7BT" }, months: [] }),
      onsResponse({ description: { cdid: "L522" }, months: "bad" }),
      onsResponse({
        description: { cdid: "L522" },
        months: [{ month: "January", value: "..", year: "2024" }],
      }),
    ];

    for (const response of responses) {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
      );
      expect(await fetchOnsCpih()).toBeNull();
    }

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValue(new Error("network down")),
    );
    expect(await fetchOnsCpih()).toBeNull();
  });
});

describe("averageInflationOf", () => {
  it("computes exact compound annualised inflation over whole years, partial years, and deflationary spans", () => {
    const twoYears = readyInflationOf(
      averageInflationOf(sampleSeries, "2020-01-15", "2022-01-20"),
    );
    expect(twoYears.from).toStrictEqual({ month: 0, year: 2020 });
    expect(twoYears.to).toStrictEqual({ month: 0, year: 2022 });
    expect(twoYears.rate).toBeCloseTo(0.1, 12);

    // Caps end month to latest published ONS month <= asOf (Jul 2022 when asOf is Sep 2022).
    const lagged = readyInflationOf(
      averageInflationOf(sampleSeries, "2020-01-05", "2022-09-30"),
    );
    expect(lagged.from).toStrictEqual({ month: 0, year: 2020 });
    expect(lagged.to).toStrictEqual({ month: 6, year: 2022 });
    expect(lagged.rate).toBeCloseTo(1.24 ** (12 / 30) - 1, 12);

    // Single-month deflation produces a finite negative annualised rate.
    const deflation = readyInflationOf(
      averageInflationOf(sampleSeries, "2022-06-01", "2022-07-31"),
    );
    expect(deflation.from).toStrictEqual({ month: 5, year: 2022 });
    expect(deflation.to).toStrictEqual({ month: 6, year: 2022 });
    expect(deflation.rate).toBeCloseTo((124 / 125) ** 12 - 1, 12);
  });

  it("classifies ONS lag months as needs-more-history and pre-series or gapped starts as outside-cpih-range", () => {
    // Opened in the latest published month (Jul 2022) -> 0 full months.
    expect(
      averageInflationOf(sampleSeries, "2022-07-01", "2022-07-25"),
    ).toStrictEqual({ kind: "unavailable", reason: "needs-more-history" });

    // Opened during the unpublished ONS lag (Aug 2022 when ONS stops at Jul 2022).
    expect(
      averageInflationOf(sampleSeries, "2022-08-10", "2022-09-01"),
    ).toStrictEqual({ kind: "unavailable", reason: "needs-more-history" });

    // asOf predates the earliest published ONS month.
    expect(
      averageInflationOf(sampleSeries, "2019-01-01", "2019-12-31"),
    ).toStrictEqual({ kind: "unavailable", reason: "outside-cpih-range" });

    // Start month predates the earliest published ONS month.
    expect(
      averageInflationOf(sampleSeries, "2019-06-15", "2022-01-20"),
    ).toStrictEqual({ kind: "unavailable", reason: "outside-cpih-range" });

    // Missing start month inside the series range (gap).
    expect(
      averageInflationOf(sampleSeries, "2020-05-10", "2022-01-20"),
    ).toStrictEqual({ kind: "unavailable", reason: "outside-cpih-range" });
  });

  it("returns no-rate-fits when annualisation overflows to Infinity or underflows to -1", () => {
    const overflowSeries: OnsCpihSeries = [
      [serial(2024, 0), 1],
      [serial(2024, 1), 1e30],
    ];
    expect(
      averageInflationOf(overflowSeries, "2024-01-01", "2024-02-28"),
    ).toStrictEqual({ kind: "unavailable", reason: "no-rate-fits" });

    const underflowSeries: OnsCpihSeries = [
      [serial(2024, 0), 100],
      [serial(2024, 1), 1],
    ];
    expect(
      averageInflationOf(underflowSeries, "2024-01-01", "2024-02-28"),
    ).toStrictEqual({ kind: "unavailable", reason: "no-rate-fits" });
  });
});

describe("inflationAdjustedIrr", () => {
  it("computes Fisher-adjusted real IRR for ready GBP portfolios including -100% total loss", () => {
    const irr: PortfolioIrr = {
      currency: "GBP",
      kind: "ready",
      rate: 0.155,
      since: "2020-01-15",
    };

    const ready = readyRealIrrOf(
      inflationAdjustedIrr(irr, sampleSeries, "2022-01-20"),
    );
    expect(ready.from).toStrictEqual({ month: 0, year: 2020 });
    expect(ready.to).toStrictEqual({ month: 0, year: 2022 });
    expect(ready.averageInflation).toBeCloseTo(0.1, 12);
    expect(ready.rate).toBeCloseTo(realRate(0.155, 0.1), 12);

    const totalLoss = readyRealIrrOf(
      inflationAdjustedIrr(
        { currency: "GBP", kind: "ready", rate: -1, since: "2020-01-15" },
        sampleSeries,
        "2022-01-20",
      ),
    );
    expect(totalLoss.from).toStrictEqual({ month: 0, year: 2020 });
    expect(totalLoss.to).toStrictEqual({ month: 0, year: 2022 });
    expect(totalLoss.averageInflation).toBeCloseTo(0.1, 12);
    expect(totalLoss.rate).toBe(-1);
  });

  it("enforces unavailability precedence (irr-unavailable, non-gbp, ons-unavailable, invalid rate, CPIH range/history, overflow)", () => {
    const unavailable = (
      reason: PortfolioRealIrrUnavailableReason,
    ): PortfolioRealIrr => ({ kind: "unavailable", reason });

    // Nominal IRR unavailable takes precedence even when cpih is null.
    expect(
      inflationAdjustedIrr(
        { kind: "unavailable", reason: "no-transactions" },
        null,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("irr-unavailable"));

    // Non-GBP takes precedence even when cpih is null.
    expect(
      inflationAdjustedIrr(
        { currency: "USD", kind: "ready", rate: 0.08, since: "2020-01-15" },
        null,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("non-gbp"));

    // ONS outage for ready GBP IRR.
    expect(
      inflationAdjustedIrr(
        { currency: "GBP", kind: "ready", rate: 0.08, since: "2020-01-15" },
        null,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("ons-unavailable"));

    // Non-finite or sub-(-100%) nominal IRR.
    expect(
      inflationAdjustedIrr(
        {
          currency: "GBP",
          kind: "ready",
          rate: Number.NaN,
          since: "2020-01-15",
        },
        sampleSeries,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("no-rate-fits"));
    expect(
      inflationAdjustedIrr(
        { currency: "GBP", kind: "ready", rate: -1.1, since: "2020-01-15" },
        sampleSeries,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("no-rate-fits"));

    // Propagates CPIH history/range errors.
    expect(
      inflationAdjustedIrr(
        { currency: "GBP", kind: "ready", rate: 0.08, since: "2022-08-01" },
        sampleSeries,
        "2022-09-01",
      ),
    ).toStrictEqual(unavailable("needs-more-history"));
    expect(
      inflationAdjustedIrr(
        { currency: "GBP", kind: "ready", rate: 0.08, since: "2019-01-01" },
        sampleSeries,
        "2022-01-20",
      ),
    ).toStrictEqual(unavailable("outside-cpih-range"));

    // Post-Fisher overflow (MAX_VALUE divided by deflation < 1).
    expect(
      inflationAdjustedIrr(
        {
          currency: "GBP",
          kind: "ready",
          rate: Number.MAX_VALUE,
          since: "2022-06-01",
        },
        sampleSeries,
        "2022-07-31",
      ),
    ).toStrictEqual(unavailable("no-rate-fits"));
  });
});
