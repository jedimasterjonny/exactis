// @vitest-environment node
import { strToU8 } from "fflate";
import { cacheLife, cacheTag, refresh, updateTag } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { soundKept } from "@/data/household";
import { kept as reference, today } from "@/data/household.fixture";
import { maxPortfolioBytes, portfolioTooLarge } from "@/data/portfolio";
import { realRate } from "@/data/rates";
import { stamped, upcast } from "@/data/shapes";
import { getDb } from "@/db/client";
import { keepAfter, readLatest } from "@/db/household";
import { inMemory } from "@/db/memory.fixture";
import { readLatestPortfolio } from "@/db/portfolio";
import { standUp } from "@/db/store.fixture";
import { Refusal, refused, saved } from "@/lib/answer";
import { dayOf } from "@/lib/months";
import {
  appendAccount,
  appendTransaction,
  readPortfolioFeed,
  readPortfolioSnapshot,
  readPortfolioTargets,
  readPortfolioView,
  updateQuotes,
} from "@/lib/portfolio-file";
import {
  clientOf,
  portfolioFile,
  samplePortfolioFile,
} from "@/lib/portfolio-file.fixture";
import { fetchEcbFxRates } from "@/lib/portfolio-fx";
import { fetchOnsCpih } from "@/lib/portfolio-inflation";
import { evaluatePortfolioPerformance } from "@/lib/portfolio-performance";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";

import type { OwnedPortfolio } from "./portfolio";

import { takeConsoleOutput } from "../../vitest.setup";
import { cacheTags } from "./cache";
import {
  amendPortfolio,
  getPortfolio,
  getPortfolioFeed,
  readStoredPortfolio,
  storePortfolio,
} from "./portfolio";

const memory = inMemory();
const { db } = memory;

describe("the portfolio store", () => {
  standUp(memory, { today });

  beforeEach(() => {
    vi.mocked(fetchEcbFxRates).mockResolvedValue(null);
    vi.mocked(fetchOnsCpih).mockResolvedValue(null);
  });

  describe("getPortfolio", () => {
    it("reads nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(getPortfolio()).rejects.toThrow("redirected");
      expect(getDb).not.toHaveBeenCalled();
      expect(cacheLife).not.toHaveBeenCalled();
      expect(cacheTag).not.toHaveBeenCalled();
    });

    it("returns null before any portfolio file is stored", async () => {
      expect(await getPortfolio()).toBeNull();
      expect(fetchEcbFxRates).not.toHaveBeenCalled();
      expect(fetchOnsCpih).not.toHaveBeenCalled();
      expect(cacheLife).toHaveBeenCalledExactlyOnceWith("hours");
      expect(cacheTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("parses the latest stored file server-side with UK savedOn and no raw bytes", async () => {
      const bytes = samplePortfolioFile();
      // 23:30 UTC in British Summer Time falls on the next UK calendar day.
      const summerLate = new Date("2026-07-01T23:30:00Z");
      memory.seedPortfolio([
        {
          content: bytes,
          fileName: "northstar.portfolio",
          savedAt: summerLate,
          version: 1,
        },
      ]);

      const owned: null | OwnedPortfolio = await getPortfolio();
      const view = readPortfolioView(
        bytes,
        "northstar.portfolio",
        dayOf(today),
      );
      expect(owned).toMatchObject({
        irr: { currency: "GBP", kind: "ready", since: "2026-09-10" },
        performance: evaluatePortfolioPerformance(view.basis, null),
        realIrr: { kind: "unavailable", reason: "ons-unavailable" },
        savedOn: "2026-07-02",
        snapshot: view.snapshot,
        version: 1,
      });
      expect(
        owned?.irr.kind === "ready" ? owned.irr.rate : Number.NaN,
      ).toBeCloseTo(0, 6);
      expect(owned).not.toHaveProperty("content");
      expect(fetchEcbFxRates).not.toHaveBeenCalled();
      expect(fetchOnsCpih).toHaveBeenCalledOnce();
      expect(cacheLife).toHaveBeenCalledWith("hours");
      expect(cacheLife).toHaveBeenCalledWith({
        expire: 120,
        revalidate: 60,
        stale: 0,
      });
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.portfolio);
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.onsCpih);
    });

    it("stays readable while a scenario is open and returns the latest version when multiple exist", async () => {
      const firstBytes = samplePortfolioFile("GBP");
      const secondBytes = samplePortfolioFile("EUR");
      memory.seedPortfolio([
        {
          content: firstBytes,
          fileName: "northstar-v1.portfolio",
          savedAt: new Date("2026-09-20T12:00:00Z"),
          version: 1,
        },
        {
          content: secondBytes,
          fileName: "northstar-v2.portfolio",
          savedAt: new Date("2026-09-25T12:00:00Z"),
          version: 2,
        },
      ]);
      vi.mocked(openedScenario).mockResolvedValue("Retire early");

      const view = readPortfolioView(
        secondBytes,
        "northstar-v2.portfolio",
        dayOf(today),
      );
      expect(await getPortfolio()).toStrictEqual({
        irr: { kind: "unavailable", reason: "missing-fx" },
        performance: evaluatePortfolioPerformance(view.basis, null),
        realIrr: { kind: "unavailable", reason: "irr-unavailable" },
        savedOn: "2026-09-25",
        snapshot: view.snapshot,
        version: 2,
      });
      expect(fetchOnsCpih).not.toHaveBeenCalled();
    });

    it("evaluates IRR against the current UK calendar day across BST midnight and winter GMT", async () => {
      // Epoch day 20_635 is 2026-07-01; 1_767_225_600 is 2026-01-01T00:00:00Z.
      const bytes = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-grow"],
            [3, "Growth Index"],
            [4, "GBP"],
            [
              13,
              [
                [1, 20_635],
                [2, 11_000_000_000],
              ],
            ],
          ],
        ],
        [
          3,
          [
            [1, "cash-1"],
            [2, "Cash"],
            [3, "GBP"],
          ],
        ],
        [
          4,
          [
            [1, "port-1"],
            [2, "ISA"],
            [5, "cash-1"],
          ],
        ],
        [
          5,
          [
            [1, "tx-dep"],
            [2, 6],
            [3, "cash-1"],
            [9, [[1, 1_767_225_600]]],
            [10, "GBP"],
            [11, 100_000],
          ],
        ],
        [
          5,
          [
            [1, "tx-buy"],
            [2, 0],
            [3, "cash-1"],
            [4, "port-1"],
            [9, [[1, 1_767_225_600]]],
            [10, "GBP"],
            [11, 100_000],
            [12, 1_000_000_000],
            [14, "sec-grow"],
          ],
        ],
        [12, "GBP"],
      ]);
      memory.seedPortfolio([
        {
          content: bytes,
          fileName: "growth.portfolio",
          savedAt: new Date("2026-07-01T12:00:00Z"),
          version: 1,
        },
      ]);

      // 22:30 UTC in BST is 23:30 on 1 July in the UK (181 days from 2026-01-01).
      vi.setSystemTime(new Date("2026-07-01T22:30:00Z"));
      const beforeMidnight = await getPortfolio();
      expect(beforeMidnight?.irr).toMatchObject({
        currency: "GBP",
        kind: "ready",
        since: "2026-01-01",
      });
      expect(
        beforeMidnight?.irr.kind === "ready"
          ? beforeMidnight.irr.rate
          : Number.NaN,
      ).toBeCloseTo(1.1 ** (365 / 181) - 1, 6);

      // 23:30 UTC in BST is 00:30 on 2 July in the UK (182 days from 2026-01-01).
      vi.setSystemTime(new Date("2026-07-01T23:30:00Z"));
      const afterMidnight = await getPortfolio();
      expect(afterMidnight?.irr).toMatchObject({
        currency: "GBP",
        kind: "ready",
        since: "2026-01-01",
      });
      expect(
        afterMidnight?.irr.kind === "ready"
          ? afterMidnight.irr.rate
          : Number.NaN,
      ).toBeCloseTo(1.1 ** (365 / 182) - 1, 6);

      // 23:30 UTC in winter GMT stays on 15 Jan in the UK (14 days from 2026-01-01).
      vi.setSystemTime(new Date("2026-01-15T23:30:00Z"));
      const winterLate = await getPortfolio();
      expect(
        winterLate?.irr.kind === "ready" ? winterLate.irr.rate : Number.NaN,
      ).toBeCloseTo(1.1 ** (365 / 14) - 1, 5);
      expect(cacheLife).toHaveBeenCalledWith("hours");
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.portfolio);
    });

    it("fetches and caches ECB FX rates for foreign holdings and cools down for 60s without throwing when ECB is unavailable", async () => {
      const foreignBytes = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-us"],
            [3, "US Index"],
            [4, "USD"],
            [
              13,
              [
                [1, 20_721],
                [2, 10_000_000_000],
              ],
            ],
          ],
        ],
        [
          2,
          [
            [1, "sec-eu"],
            [3, "Euro Index"],
            [4, "EUR"],
            [
              13,
              [
                [1, 20_721],
                [2, 5_000_000_000],
              ],
            ],
          ],
        ],
        [
          3,
          [
            [1, "cash-gbp"],
            [2, "Cash"],
            [3, "GBP"],
          ],
        ],
        [
          4,
          [
            [1, "port-1"],
            [2, "Broker"],
            [5, "cash-gbp"],
          ],
        ],
        [
          5,
          [
            [1, "tx-1"],
            [2, 6],
            [3, "cash-gbp"],
            [9, [[1, 1_790_294_400]]],
            [10, "GBP"],
            [11, 100_000],
          ],
        ],
        [
          5,
          [
            [1, "tx-2"],
            [2, 0],
            [3, "cash-gbp"],
            [4, "port-1"],
            [9, [[1, 1_790_294_400]]],
            [10, "GBP"],
            [11, 80_000],
            [12, 1_000_000_000],
            [14, "sec-us"],
            [
              15,
              [
                [1, 0],
                [2, 80_000],
                [3, "GBP"],
                [4, 100_000],
                [5, "USD"],
              ],
            ],
          ],
        ],
        [
          5,
          [
            [1, "tx-3"],
            [2, 0],
            [3, "cash-gbp"],
            [4, "port-1"],
            [9, [[1, 1_790_294_400]]],
            [10, "GBP"],
            [11, 20_000],
            [12, 100_000_000],
            [14, "sec-eu"],
            [
              15,
              [
                [1, 0],
                [2, 20_000],
                [3, "GBP"],
                [4, 25_000],
                [5, "EUR"],
              ],
            ],
          ],
        ],
        [12, "GBP"],
      ]);
      memory.seedPortfolio([
        {
          content: foreignBytes,
          fileName: "foreign.portfolio",
          savedAt: new Date("2026-09-25T12:00:00Z"),
          version: 1,
        },
      ]);

      vi.mocked(fetchEcbFxRates).mockResolvedValueOnce({
        byCurrency: Object.fromEntries([
          ["EUR", [[20_721, 0.84]] as const],
          ["USD", [[20_721, 0.75]] as const],
        ]),
      });

      const withEcb = await getPortfolio();
      expect(fetchEcbFxRates).toHaveBeenCalledExactlyOnceWith(["EUR", "USD"]);
      expect(withEcb?.performance.fxStatus).toStrictEqual({
        ecbAsOf: "2026-09-25",
        kind: "ecb",
      });
      expect(withEcb?.performance.summary?.currentValue).toBe(792);
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.ecbFx);
      expect(cacheLife).toHaveBeenCalledWith("hours");

      vi.mocked(cacheLife).mockClear();
      vi.mocked(cacheTag).mockClear();
      vi.mocked(fetchEcbFxRates).mockResolvedValueOnce(null);

      const offline = await getPortfolio();
      expect(offline?.performance.fxStatus).toStrictEqual({
        ecbAsOf: null,
        fallbackCurrencies: ["EUR", "USD"],
        isEcbUnavailable: true,
        kind: "fallback",
        latestTxFxDate: "2026-09-25",
        missingCurrencies: [],
      });
      expect(offline?.performance.summary?.currentValue).toBe(840);
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.ecbFx);
      expect(cacheLife).toHaveBeenCalledWith({
        expire: 120,
        revalidate: 60,
        stale: 0,
      });
      expect(fetchOnsCpih).not.toHaveBeenCalled();
    });

    it("fetches and caches ONS CPIH for ready GBP IRR, resolves UK BST month rollovers, isolates parallel ECB/ONS outages, and skips ONS for non-GBP portfolios", async () => {
      // 1_735_689_600 is 2025-01-01T00:00:00Z; epoch day 20_454 is 2026-01-01.
      const gbpReady = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-gbp"],
            [3, "UK Index"],
            [4, "GBP"],
            [
              13,
              [
                [1, 20_454],
                [2, 11_000_000_000],
              ],
            ],
          ],
        ],
        [
          3,
          [
            [1, "cash-gbp"],
            [2, "Cash"],
            [3, "GBP"],
          ],
        ],
        [
          4,
          [
            [1, "port-1"],
            [2, "ISA"],
            [5, "cash-gbp"],
          ],
        ],
        [
          5,
          [
            [1, "tx-dep"],
            [2, 6],
            [3, "cash-gbp"],
            [9, [[1, 1_735_689_600]]],
            [10, "GBP"],
            [11, 100_000],
          ],
        ],
        [
          5,
          [
            [1, "tx-buy"],
            [2, 0],
            [3, "cash-gbp"],
            [4, "port-1"],
            [9, [[1, 1_735_689_600]]],
            [10, "GBP"],
            [11, 100_000],
            [12, 1_000_000_000],
            [14, "sec-gbp"],
          ],
        ],
        [12, "GBP"],
      ]);
      memory.seedPortfolio([
        {
          content: gbpReady,
          fileName: "real-gbp.portfolio",
          savedAt: new Date("2026-01-01T12:00:00Z"),
          version: 1,
        },
      ]);

      // 2026-01-01 is 365 days after 2025-01-01 -> exact 10% nominal IRR.
      vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce([
        [2025 * 12 + 0, 100],
        [2026 * 12 + 0, 104],
      ]);

      const ready = await getPortfolio();
      expect(fetchOnsCpih).toHaveBeenCalledOnce();
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.onsCpih);
      expect(cacheLife).toHaveBeenCalledWith("hours");
      expect(ready?.realIrr).toMatchObject({
        from: { month: 0, year: 2025 },
        kind: "ready",
        to: { month: 0, year: 2026 },
      });
      expect(
        ready?.realIrr.kind === "ready"
          ? ready.realIrr.averageInflation
          : Number.NaN,
      ).toBeCloseTo(0.04, 12);
      expect(
        ready?.realIrr.kind === "ready" ? ready.realIrr.rate : Number.NaN,
      ).toBeCloseTo(realRate(0.1, 0.04), 5);

      // 23:30 UTC on 31 July in BST is 00:30 on 1 August in the UK, so
      // getPortfolio resolves CPIH against August 2026 rather than UTC July.
      vi.setSystemTime(new Date("2026-07-31T23:30:00Z"));
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce([
        [2025 * 12 + 0, 100],
        [2026 * 12 + 6, 104],
        [2026 * 12 + 7, 105],
      ]);

      const bstRollover = await getPortfolio();
      expect(bstRollover?.realIrr).toMatchObject({
        from: { month: 0, year: 2025 },
        kind: "ready",
        to: { month: 7, year: 2026 },
      });
      expect(
        bstRollover?.realIrr.kind === "ready"
          ? bstRollover.realIrr.averageInflation
          : Number.NaN,
      ).toBeCloseTo(1.05 ** (12 / 19) - 1, 12);

      vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
      vi.mocked(cacheLife).mockClear();
      vi.mocked(cacheTag).mockClear();
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce(null);

      const outage = await getPortfolio();
      expect(outage?.realIrr).toStrictEqual({
        kind: "unavailable",
        reason: "ons-unavailable",
      });
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.onsCpih);
      expect(cacheLife).toHaveBeenCalledWith({
        expire: 120,
        revalidate: 60,
        stale: 0,
      });

      // GBP-base portfolio holding a USD security runs ECB FX and ONS CPIH
      // in parallel and isolates an outage in either source cleanly.
      const gbpWithUsd = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-us"],
            [3, "US Index"],
            [4, "USD"],
            [
              13,
              [
                [1, 20_454],
                [2, 11_000_000_000],
              ],
            ],
          ],
        ],
        [
          3,
          [
            [1, "cash-gbp"],
            [2, "Cash"],
            [3, "GBP"],
          ],
        ],
        [
          4,
          [
            [1, "port-1"],
            [2, "ISA"],
            [5, "cash-gbp"],
          ],
        ],
        [
          5,
          [
            [1, "tx-dep"],
            [2, 6],
            [3, "cash-gbp"],
            [9, [[1, 1_735_689_600]]],
            [10, "GBP"],
            [11, 80_000],
          ],
        ],
        [
          5,
          [
            [1, "tx-buy-us"],
            [2, 0],
            [3, "cash-gbp"],
            [4, "port-1"],
            [9, [[1, 1_735_689_600]]],
            [10, "GBP"],
            [11, 80_000],
            [12, 1_000_000_000],
            [14, "sec-us"],
            [
              15,
              [
                [1, 0],
                [2, 80_000],
                [3, "GBP"],
                [4, 100_000],
                [5, "USD"],
              ],
            ],
          ],
        ],
        [12, "GBP"],
      ]);
      memory.seedPortfolio([
        {
          content: gbpWithUsd,
          fileName: "gbp-with-usd.portfolio",
          savedAt: new Date("2026-01-01T12:00:00Z"),
          version: 2,
        },
      ]);

      vi.mocked(fetchEcbFxRates).mockClear();
      vi.mocked(fetchOnsCpih).mockClear();
      vi.mocked(fetchEcbFxRates).mockResolvedValueOnce({
        byCurrency: Object.fromEntries([["USD", [[20_454, 0.8]] as const]]),
      });
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce([
        [2025 * 12 + 0, 100],
        [2026 * 12 + 0, 104],
      ]);

      const bothReady = await getPortfolio();
      expect(fetchEcbFxRates).toHaveBeenCalledExactlyOnceWith(["USD"]);
      expect(fetchOnsCpih).toHaveBeenCalledOnce();
      expect(bothReady?.performance.fxStatus).toStrictEqual({
        ecbAsOf: "2026-01-01",
        kind: "ecb",
      });
      expect(bothReady?.realIrr).toMatchObject({
        from: { month: 0, year: 2025 },
        kind: "ready",
        to: { month: 0, year: 2026 },
      });

      // ECB outage does not block ONS CPIH real IRR.
      vi.mocked(fetchEcbFxRates).mockResolvedValueOnce(null);
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce([
        [2025 * 12 + 0, 100],
        [2026 * 12 + 0, 104],
      ]);
      const ecbDown = await getPortfolio();
      expect(ecbDown?.performance.fxStatus).toMatchObject({
        isEcbUnavailable: true,
        kind: "fallback",
      });
      expect(ecbDown?.realIrr).toMatchObject({ kind: "ready" });

      // ONS outage does not block ECB FX performance valuation.
      vi.mocked(fetchEcbFxRates).mockResolvedValueOnce({
        byCurrency: Object.fromEntries([["USD", [[20_454, 0.8]] as const]]),
      });
      vi.mocked(fetchOnsCpih).mockResolvedValueOnce(null);
      const onsDown = await getPortfolio();
      expect(onsDown?.performance.fxStatus).toStrictEqual({
        ecbAsOf: "2026-01-01",
        kind: "ecb",
      });
      expect(onsDown?.realIrr).toStrictEqual({
        kind: "unavailable",
        reason: "ons-unavailable",
      });

      // Non-GBP ready IRR skips ONS CPIH completely.
      const usdReady = portfolioFile([
        [1, 66],
        [
          3,
          [
            [1, "cash-usd"],
            [2, "USD Cash"],
            [3, "USD"],
          ],
        ],
        [
          5,
          [
            [1, "tx-usd-dep"],
            [2, 6],
            [3, "cash-usd"],
            [9, [[1, 1_735_689_600]]],
            [10, "USD"],
            [11, 100_000],
          ],
        ],
        [12, "USD"],
      ]);
      memory.seedPortfolio([
        {
          content: usdReady,
          fileName: "usd-only.portfolio",
          savedAt: new Date("2026-01-01T12:00:00Z"),
          version: 3,
        },
      ]);
      vi.mocked(fetchOnsCpih).mockClear();

      const nonGbp = await getPortfolio();
      expect(fetchOnsCpih).not.toHaveBeenCalled();
      expect(nonGbp?.irr).toMatchObject({ currency: "USD", kind: "ready" });
      expect(nonGbp?.realIrr).toStrictEqual({
        kind: "unavailable",
        reason: "non-gbp",
      });
    });
  });

  describe("getPortfolioFeed", () => {
    it("reads nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(getPortfolioFeed()).rejects.toThrow("redirected");
      expect(getDb).not.toHaveBeenCalled();
      expect(cacheLife).not.toHaveBeenCalled();
      expect(cacheTag).not.toHaveBeenCalled();
    });

    it("returns null before any portfolio file is stored", async () => {
      expect(await getPortfolioFeed()).toBeNull();
      expect(cacheLife).toHaveBeenCalledExactlyOnceWith("hours");
      expect(cacheTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("returns the lightweight feed with UK savedOn, no raw bytes, and scenario readability", async () => {
      const bytes = samplePortfolioFile();
      // 23:30 UTC in British Summer Time falls on the next UK calendar day.
      memory.seedPortfolio([
        {
          content: bytes,
          fileName: "northstar.portfolio",
          savedAt: new Date("2026-07-01T23:30:00Z"),
          version: 1,
        },
      ]);
      vi.mocked(openedScenario).mockResolvedValue("Retire early");

      const owned = await getPortfolioFeed();
      expect(owned).toStrictEqual({
        feed: readPortfolioFeed(bytes),
        fileName: "northstar.portfolio",
        savedOn: "2026-07-02",
        version: 1,
      });
      expect(owned).not.toHaveProperty("content");
      expect(cacheLife).toHaveBeenCalledExactlyOnceWith("hours");
      expect(cacheTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("surfaces target taxonomy refusals inside feed.targets without throwing", async () => {
      const withoutTaxonomy = portfolioFile(clientOf([]));
      memory.seedPortfolio([
        {
          content: withoutTaxonomy,
          fileName: "plain.portfolio",
          savedAt: new Date("2026-09-20T12:00:00Z"),
          version: 1,
        },
      ]);

      expect(await getPortfolioFeed()).toStrictEqual({
        feed: {
          accounts: {
            cash: [],
            securities: [
              {
                foreignCurrencies: [],
                hasUncurrenciedHoldings: false,
                holdingsCount: 1,
                id: "portfolio-1",
                isRetired: false,
                lastTransactionDate: null,
                marketValueGbp: 21_401.2,
                name: "Brokerage",
                noFxCurrencies: [],
                oldestQuoteDate: "2024-10-05",
                referenceCash: null,
                unpricedCount: 0,
              },
            ],
          },
          handoff: {
            securitiesAccounts: [{ id: "portfolio-1", name: "Brokerage" }],
            securitiesByCategory: {},
          },
          latestQuoteDate: "2024-10-05",
          latestTransactionDate: null,
          targets: refused(
            "The file has no Asset Allocation taxonomy, only none",
          ),
        },
        fileName: "plain.portfolio",
        savedOn: "2026-09-20",
        version: 1,
      });
    });
  });

  describe("readStoredPortfolio", () => {
    it("reads nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(readStoredPortfolio()).rejects.toThrow("redirected");
      expect(getDb).not.toHaveBeenCalled();
    });

    it("returns null before any portfolio file is stored", async () => {
      expect(await readStoredPortfolio()).toBeNull();
      expect(cacheLife).not.toHaveBeenCalled();
      expect(cacheTag).not.toHaveBeenCalled();
    });

    it("returns the exact latest stored bytes even while a scenario is open", async () => {
      const bytes = samplePortfolioFile();
      await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });
      vi.mocked(openedScenario).mockResolvedValue("Retire early");
      vi.mocked(cacheLife).mockClear();
      vi.mocked(cacheTag).mockClear();

      const stored = await readStoredPortfolio();
      expect(stored).toStrictEqual({
        content: bytes,
        fileName: "northstar.portfolio",
        savedAt: expect.any(Date) as unknown,
        version: 1,
      });
      expect(cacheLife).not.toHaveBeenCalled();
      expect(cacheTag).not.toHaveBeenCalled();
    });
  });

  describe("storePortfolio", () => {
    it("validates, stores, replaces, and refreshes on valid binary files", async () => {
      const firstBytes = samplePortfolioFile("GBP");
      const first = await storePortfolio(0, {
        content: firstBytes,
        fileName: "northstar.portfolio",
      });
      const storedFirst = await readLatestPortfolio(db);
      expect(storedFirst).not.toBeNull();
      expect(storedFirst?.content).toStrictEqual(firstBytes);
      expect(first).toStrictEqual(
        saved({
          fileName: "northstar.portfolio",
          savedOn: dayOf(storedFirst?.savedAt ?? today),
          version: 1,
        }),
      );
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
      vi.mocked(updateTag).mockClear();

      const secondBytes = samplePortfolioFile("EUR");
      const second = await storePortfolio(1, {
        content: secondBytes,
        fileName: "northstar-euro.portfolio",
      });
      const storedSecond = await readLatestPortfolio(db);
      expect(storedSecond?.content).toStrictEqual(secondBytes);
      expect(second).toStrictEqual(
        saved({
          fileName: "northstar-euro.portfolio",
          savedOn: dayOf(storedSecond?.savedAt ?? today),
          version: 2,
        }),
      );
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("refuses XML, encrypted, and corrupt files without writing or refreshing", async () => {
      const xmlBytes = new Uint8Array(strToU8("<client/>"));
      const encryptedBytes = new Uint8Array(strToU8("PORTFOLIO-locked"));
      const corruptBytes = new Uint8Array([0x01, 0x02, 0x03, 0x04]);

      expect(
        await storePortfolio(0, {
          content: xmlBytes,
          fileName: "xml.portfolio",
        }),
      ).toStrictEqual(
        refused(
          "The file is saved as XML, and only a Portfolio Performance file saved in binary can be read",
        ),
      );
      expect(
        await storePortfolio(0, {
          content: encryptedBytes,
          fileName: "locked.portfolio",
        }),
      ).toStrictEqual(
        refused(
          "The file is encrypted, and only a Portfolio Performance file saved in binary without a password can be read",
        ),
      );
      expect(
        await storePortfolio(0, {
          content: corruptBytes,
          fileName: "corrupt.portfolio",
        }),
      ).toStrictEqual(
        refused(
          "The file is not a zip, as a Portfolio Performance file saved in binary is",
        ),
      );
      // Malformed targetCurrency (field 5 as varint) must also be refused on upload so getPortfolio() never throws later.
      const malformedTargetCurrency = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-1"],
            [3, "Malformed FX"],
            [4, "GBP"],
            [5, 123],
          ],
        ],
        [12, "GBP"],
      ]);
      expect(
        await storePortfolio(0, {
          content: malformedTargetCurrency,
          fileName: "malformed-fx.portfolio",
        }),
      ).toMatchObject({ kind: "refused" });
      expect(await readLatestPortfolio(db)).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });

    it("refuses writes while a scenario is open", async () => {
      vi.mocked(openedScenario).mockResolvedValue("Retire early");

      expect(
        await storePortfolio(0, {
          content: samplePortfolioFile(),
          fileName: "northstar.portfolio",
        }),
      ).toStrictEqual(
        refused("Leave the scenario to upload or replace the portfolio file"),
      );
      expect(await readLatestPortfolio(db)).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });

    it("refuses files larger than 4 MB before parsing or writing", async () => {
      expect(
        await storePortfolio(0, {
          content: new Uint8Array(maxPortfolioBytes + 1),
          fileName: "huge.portfolio",
        }),
      ).toStrictEqual(refused(portfolioTooLarge));
      expect(await readLatestPortfolio(db)).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });

    it("refuses stale saves and calls refresh so the page advances to the latest version", async () => {
      const bytes = samplePortfolioFile();
      await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });
      vi.mocked(refresh).mockClear();
      vi.mocked(updateTag).mockClear();

      expect(
        await storePortfolio(0, {
          content: samplePortfolioFile("USD"),
          fileName: "stale.portfolio",
        }),
      ).toStrictEqual(
        refused(
          "The portfolio file changed while this was being saved, so nothing was",
        ),
      );
      expect(refresh).toHaveBeenCalledOnce();
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
      expect(await readLatestPortfolio(db)).toMatchObject({
        fileName: "northstar.portfolio",
        version: 1,
      });
    });

    it("rethrows unexpected database failures without calling refresh", async () => {
      vi.mocked(getDb).mockImplementation(() => {
        throw new Error("connection lost");
      });

      await expect(
        storePortfolio(0, {
          content: samplePortfolioFile(),
          fileName: "northstar.portfolio",
        }),
      ).rejects.toThrow("connection lost");
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });

    it("writes nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(
        storePortfolio(0, {
          content: samplePortfolioFile(),
          fileName: "northstar.portfolio",
        }),
      ).rejects.toThrow("redirected");
      expect(await readLatestPortfolio(db)).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });
  });

  describe("amendPortfolio", () => {
    it("reads the latest file, mutates it, verifies readability, persists the next version, and refreshes", async () => {
      await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });
      vi.mocked(refresh).mockClear();
      vi.mocked(updateTag).mockClear();

      const answer = await amendPortfolio(1, (stored) => {
        const { content, id } = appendAccount(
          stored.content,
          { currency: "GBP", kind: "cash", name: "Savings Pot" },
          { uuid: () => "cash-savings" },
        );
        return { content, result: { id } };
      });

      const latest = await readLatestPortfolio(db);
      expect(latest?.version).toBe(2);
      expect(latest?.fileName).toBe("northstar.portfolio");
      expect(answer).toStrictEqual(
        saved({
          id: "cash-savings",
          savedOn: dayOf(latest?.savedAt ?? today),
          version: 2,
        }),
      );
      expect(refresh).toHaveBeenCalledOnce();
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
      expect(
        readPortfolioSnapshot(
          latest?.content ?? new Uint8Array(),
          "northstar.portfolio",
        ).cashAccounts.map((a) => a.name),
      ).toContain("Savings Pot");
    });

    it("refuses mutations without an uploaded file or while a scenario is open", async () => {
      expect(
        await amendPortfolio(1, () => ({
          content: samplePortfolioFile(),
          result: { id: "x" },
        })),
      ).toStrictEqual(refused("Upload a portfolio file before making changes"));
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();

      vi.mocked(openedScenario).mockResolvedValue("Retire early");
      expect(
        await amendPortfolio(1, () => ({
          content: samplePortfolioFile(),
          result: { id: "x" },
        })),
      ).toStrictEqual(
        refused("Leave the scenario to update the portfolio file"),
      );
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });

    it("refuses stale versions before mutation and on concurrent race after mutation, refreshing on both", async () => {
      await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });
      await storePortfolio(1, {
        content: samplePortfolioFile("EUR"),
        fileName: "northstar-v2.portfolio",
      });
      vi.mocked(refresh).mockClear();
      vi.mocked(updateTag).mockClear();

      // Pre-mutation version mismatch skips mutate and refreshes immediately.
      const mutateSpy = vi.fn();
      expect(await amendPortfolio(1, mutateSpy)).toStrictEqual(
        refused(
          "The portfolio file changed while this was being saved, so nothing was",
        ),
      );
      expect(mutateSpy).not.toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(updateTag).toHaveBeenCalledTimes(1);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);

      // Post-mutation race: seed another version before keepPortfolioAfter commits.
      expect(
        await amendPortfolio(2, (stored) => {
          memory.seedPortfolio([
            {
              content: samplePortfolioFile("USD"),
              fileName: "raced.portfolio",
              savedAt: new Date("2026-09-25T12:00:00Z"),
              version: 3,
            },
          ]);
          return { content: stored.content, result: { id: "late" } };
        }),
      ).toStrictEqual(
        refused(
          "The portfolio file changed while this was being saved, so nothing was",
        ),
      );
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.portfolio);
    });

    it("refuses oversized mutated files, unreadable mutated bytes, and domain Refusals without refreshing", async () => {
      await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });
      vi.mocked(refresh).mockClear();
      vi.mocked(updateTag).mockClear();

      expect(
        await amendPortfolio(1, () => ({
          content: new Uint8Array(maxPortfolioBytes + 1),
          result: { id: "huge" },
        })),
      ).toStrictEqual(refused(portfolioTooLarge));

      expect(
        await amendPortfolio(1, () => ({
          content: new Uint8Array([0x01, 0x02, 0x03]),
          result: { id: "corrupt" },
        })),
      ).toStrictEqual(
        refused(
          "The file is not a zip, as a Portfolio Performance file saved in binary is",
        ),
      );

      expect(
        await amendPortfolio(1, () => {
          throw new Refusal("Domain refusal");
        }),
      ).toStrictEqual(refused("Domain refusal"));

      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
      expect((await readLatestPortfolio(db))?.version).toBe(1);
    });

    it("rethrows unexpected errors and writes nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValueOnce(new Error("redirected"));
      await expect(
        amendPortfolio(1, () => ({
          content: samplePortfolioFile(),
          result: { id: "x" },
        })),
      ).rejects.toThrow("redirected");

      vi.mocked(getDb).mockImplementationOnce(() => {
        throw new Error("db down");
      });
      await expect(
        amendPortfolio(1, () => ({
          content: samplePortfolioFile(),
          result: { id: "x" },
        })),
      ).rejects.toThrow("db down");
      expect(refresh).not.toHaveBeenCalled();
      expect(updateTag).not.toHaveBeenCalled();
    });
  });

  describe("auto-syncing household targets", () => {
    it("creates household version 1 on upload when no household row exists yet", async () => {
      const bytes = samplePortfolioFile();
      const answer = await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });

      const stored = await readLatestPortfolio(db);
      const savedOn = dayOf(stored?.savedAt ?? today);
      expect(answer).toStrictEqual(
        saved({ fileName: "northstar.portfolio", savedOn, version: 1 }),
      );

      const householdRow = await readLatest(db, "");
      expect(householdRow?.version).toBe(1);
      const { kept } = soundKept(upcast(householdRow?.household));
      expect(kept.asOf).toStrictEqual({ month: 7, year: 2026 });
      const { categories, portfolios } = readPortfolioTargets(bytes);
      expect(kept.targets).toStrictEqual({
        categories,
        importedOn: "2026-09-22",
        portfolios,
      });
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
    });

    it("updates household targets on upload when a household already exists", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const bytes = samplePortfolioFile();

      const answer = await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });

      const stored = await readLatestPortfolio(db);
      const savedOn = dayOf(stored?.savedAt ?? today);
      expect(answer).toStrictEqual(
        saved({ fileName: "northstar.portfolio", savedOn, version: 1 }),
      );

      const householdRow = await readLatest(db, "");
      expect(householdRow?.version).toBe(2);
      const { kept } = soundKept(upcast(householdRow?.household));
      expect(kept.accounts).toStrictEqual(reference.accounts);
      const { categories, portfolios } = readPortfolioTargets(bytes);
      expect(kept.targets).toStrictEqual({
        categories,
        importedOn: "2026-09-22",
        portfolios,
      });
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
    });

    it("supports async mutate in amendPortfolio and auto-syncs updated holdings, cash, and paid history", async () => {
      await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });

      const afterDeposit = await amendPortfolio(1, async (stored) => {
        await Promise.resolve();
        const { content, id } = appendTransaction(
          stored.content,
          {
            accountId: "cash-isa",
            amount: 500,
            currency: "GBP",
            date: "2026-09-15",
            fees: 0,
            shares: 0,
            taxes: 0,
            type: "deposit",
          },
          { now: today, uuid: () => "tx-deposit" },
        );
        return { content, result: { id } };
      });

      const afterQuotes = await amendPortfolio(2, (stored) => {
        const { content, updatedCount } = updateQuotes(
          stored.content,
          {
            date: "2026-09-25",
            quotes: [{ price: 150, securityId: "sec-world" }],
          },
          { now: today },
        );
        return { content, result: { updatedCount } };
      });

      const latestPortfolio = await readLatestPortfolio(db);
      const savedOn = dayOf(latestPortfolio?.savedAt ?? today);
      expect(afterDeposit).toStrictEqual(
        saved({ id: "tx-deposit", savedOn, version: 2 }),
      );
      expect(afterQuotes).toStrictEqual(
        saved({ savedOn, updatedCount: 1, version: 3 }),
      );

      const householdRow = await readLatest(db, "");
      expect(householdRow?.version).toBe(3);
      const { kept } = soundKept(upcast(householdRow?.household));
      const { categories, portfolios } = readPortfolioTargets(
        latestPortfolio?.content ?? new Uint8Array(),
      );
      expect(kept.targets).toStrictEqual({
        categories,
        importedOn: "2026-09-25",
        portfolios,
      });
      expect(kept.targets?.categories[0]?.value).toBe(1500);
      expect(kept.targets?.portfolios?.[0]?.cash).toBe(1250);
    });

    it("short-circuits same-day equivalent targets without a duplicate row, and advances importedOn on a new day", async () => {
      const bytes = samplePortfolioFile();
      const { categories, portfolios } = readPortfolioTargets(bytes);
      await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });
      expect((await readLatest(db, ""))?.version).toBe(1);
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
      vi.mocked(updateTag).mockClear();

      // Re-uploading structurally identical targets with the same data date skips writing.
      await storePortfolio(1, {
        content: samplePortfolioFile("EUR"),
        fileName: "northstar-same.portfolio",
      });
      expect((await readLatest(db, ""))?.version).toBe(1);
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
      vi.mocked(updateTag).mockClear();

      // A household with identical targets dated earlier advances importedOn to the file's data date.
      const { kept: firstKept } = soundKept(
        upcast((await readLatest(db, ""))?.household),
      );
      await keepAfter(
        db,
        { scenario: "", version: 1 },
        {
          ...firstKept,
          targets: { categories, importedOn: "2026-09-01", portfolios },
        },
      );
      const answer = await storePortfolio(2, {
        content: bytes,
        fileName: "northstar-new-day.portfolio",
      });
      const stored = await readLatestPortfolio(db);
      const savedOn = dayOf(stored?.savedAt ?? today);
      expect(answer).toStrictEqual(
        saved({ fileName: "northstar-new-day.portfolio", savedOn, version: 3 }),
      );

      const householdRow = await readLatest(db, "");
      expect(householdRow?.version).toBe(3);
      expect(
        soundKept(upcast(householdRow?.household)).kept.targets?.importedOn,
      ).toBe("2026-09-22");
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
    });

    it("stamps an old-dated file with its data date rather than upload date, falling back to savedOn when undated", async () => {
      // Epoch day 20_162 is 2025-03-15, well before the upload day.
      const oldDated = portfolioFile([
        [1, 66],
        [
          2,
          [
            [1, "sec-old"],
            [3, "Old Equity"],
            [4, "GBP"],
            [
              13,
              [
                [1, 20_162],
                [2, 10_000_000_000],
              ],
            ],
          ],
        ],
        [
          8,
          [
            [1, "tax-aa"],
            [2, "Asset Allocation"],
            [
              5,
              [
                [1, "aa-root"],
                [3, "Asset Allocation"],
                [6, 10_000],
              ],
            ],
            [
              5,
              [
                [1, "aa-eq"],
                [2, "aa-root"],
                [3, "Global equity"],
                [6, 10_000],
              ],
            ],
          ],
        ],
        [12, "GBP"],
      ]);

      await storePortfolio(0, {
        content: oldDated,
        fileName: "historic.portfolio",
      });
      const storedOld = await readLatestPortfolio(db);
      expect(dayOf(storedOld?.savedAt ?? today)).not.toBe("2025-03-15");
      expect(
        soundKept(upcast((await readLatest(db, ""))?.household)).kept.targets
          ?.importedOn,
      ).toBe("2025-03-15");

      // A quote-free, transaction-free file falls back to savedOn.
      const undated = portfolioFile([
        [1, 66],
        [
          8,
          [
            [1, "tax-aa"],
            [2, "Asset Allocation"],
            [
              5,
              [
                [1, "aa-root"],
                [3, "Asset Allocation"],
                [6, 10_000],
              ],
            ],
            [
              5,
              [
                [1, "aa-eq"],
                [2, "aa-root"],
                [3, "Global equity"],
                [6, 10_000],
              ],
            ],
          ],
        ],
        [12, "GBP"],
      ]);

      await storePortfolio(1, {
        content: undated,
        fileName: "undated.portfolio",
      });
      const storedUndated = await readLatestPortfolio(db);
      expect(
        soundKept(upcast((await readLatest(db, ""))?.household)).kept.targets
          ?.importedOn,
      ).toBe(dayOf(storedUndated?.savedAt ?? today));
    });

    it("persists to portfolio_files and returns syncWarning when readPortfolioTargets refuses on upload or amendment", async () => {
      const withoutTaxonomy = portfolioFile(clientOf([]));

      const uploaded = await storePortfolio(0, {
        content: withoutTaxonomy,
        fileName: "plain.portfolio",
      });
      const storedUpload = await readLatestPortfolio(db);
      const uploadSavedOn = dayOf(storedUpload?.savedAt ?? today);
      expect(uploaded).toStrictEqual(
        saved({
          fileName: "plain.portfolio",
          savedOn: uploadSavedOn,
          syncWarning: "The file has no Asset Allocation taxonomy, only none",
          version: 1,
        }),
      );
      expect(await readLatest(db, "")).toBeNull();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
      vi.mocked(updateTag).mockClear();

      const amended = await amendPortfolio(1, (stored) => {
        const { content, id } = appendAccount(
          stored.content,
          { currency: "GBP", kind: "cash", name: "Spare Cash" },
          { uuid: () => "cash-spare" },
        );
        return { content, result: { id } };
      });
      const storedAmend = await readLatestPortfolio(db);
      expect(amended).toStrictEqual(
        saved({
          id: "cash-spare",
          savedOn: dayOf(storedAmend?.savedAt ?? today),
          syncWarning: "The file has no Asset Allocation taxonomy, only none",
          version: 2,
        }),
      );
      expect(await readLatest(db, "")).toBeNull();
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("persists to portfolio_files and returns syncWarning when holdWhileLive refuses a live CMA household", async () => {
      await keepAfter(
        db,
        { scenario: "", version: 0 },
        { ...reference, rateSet: "cma" },
      );

      const answer = await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });

      const stored = await readLatestPortfolio(db);
      expect(stored?.version).toBe(1);
      expect(answer).toStrictEqual(
        saved({
          fileName: "northstar.portfolio",
          savedOn: dayOf(stored?.savedAt ?? today),
          syncWarning:
            "Global equity has no BlackRock CMA class, so this allocation cannot be synced while the plan runs on the CMA's rates. Choose custom rates, sync it and give its new categories a class, then choose From CMA again",
          version: 1,
        }),
      );
      expect((await readLatest(db, ""))?.version).toBe(1);
      expect(refresh).toHaveBeenCalledOnce();
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("returns syncWarning cleanly when existing household fails soundKept or targets do not add up to 100%", async () => {
      await keepAfter(
        db,
        { scenario: "", version: 0 },
        {
          ...reference,
          accounts: [...reference.accounts, ...reference.accounts],
        },
      );

      const onCorrupt = await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });
      const storedFirst = await readLatestPortfolio(db);
      expect(onCorrupt).toMatchObject({
        kind: "saved",
        value: {
          fileName: "northstar.portfolio",
          savedOn: dayOf(storedFirst?.savedAt ?? today),
          syncWarning: expect.stringContaining(
            "A record's id is held by no other record",
          ) as unknown,
          version: 1,
        },
      });
      expect((await readLatest(db, ""))?.version).toBe(1);

      // Reset to a live CMA household and upload a file whose category shares sum to 50%:
      // share validation must refuse cleanly BEFORE holdWhileLive checks unmapped CMA classes.
      await memory.empty();
      await keepAfter(
        db,
        { scenario: "", version: 0 },
        { ...reference, rateSet: "cma" },
      );
      const halfWeighted = portfolioFile([
        [1, 66],
        [
          8,
          [
            [1, "tax-aa"],
            [2, "Asset Allocation"],
            [
              5,
              [
                [1, "aa-root"],
                [3, "Asset Allocation"],
                [6, 10_000],
              ],
            ],
            [
              5,
              [
                [1, "aa-half"],
                [2, "aa-root"],
                [3, "Half only"],
                [6, 5000],
              ],
            ],
          ],
        ],
        [12, "GBP"],
      ]);

      const onHalf = await storePortfolio(0, {
        content: halfWeighted,
        fileName: "half.portfolio",
      });
      const storedHalf = await readLatestPortfolio(db);
      expect(onHalf).toStrictEqual(
        saved({
          fileName: "half.portfolio",
          savedOn: dayOf(storedHalf?.savedAt ?? today),
          syncWarning: "Target category shares must add up to 100%",
          version: 1,
        }),
      );
      expect((await readLatest(db, ""))?.version).toBe(1);
    });

    it("skips syncing when a newer portfolio version lands first or no portfolio row remains", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const firstBytes = samplePortfolioFile("GBP");
      const secondBytes = samplePortfolioFile("EUR");

      const runTx = db.household.runTransaction.bind(db.household);
      const fileSpy = vi.spyOn(db.portfolioBucket, "file");
      const txSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(async (fn) => {
          const result = await runTx(fn);
          memory.seedPortfolio([
            {
              content: secondBytes,
              fileName: "newer.portfolio",
              savedAt: new Date("2026-09-15T13:00:00Z"),
              version: 2,
            },
          ]);
          return result;
        });

      const answer = await storePortfolio(0, {
        content: firstBytes,
        fileName: "older.portfolio",
      });
      txSpy.mockRestore();

      // Sync checks portfolio version metadata without downloading the GCS blob.
      expect(fileSpy).toHaveBeenCalledOnce();
      fileSpy.mockRestore();

      const latestAfterRace = await readLatestPortfolio(db);
      expect(latestAfterRace?.version).toBe(2);
      expect(answer).toStrictEqual(
        saved({
          fileName: "older.portfolio",
          savedOn: dayOf(today),
          version: 1,
        }),
      );
      // Household stayed at version 1 because version 2 owns syncing.
      expect((await readLatest(db, ""))?.version).toBe(1);

      // Also cover latestPortfolioVersion === null after portfolio commit.
      await memory.empty();
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const nullSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(async (fn) => {
          const result = await runTx(fn);
          await memory.empty();
          return result;
        });

      const onMissing = await storePortfolio(0, {
        content: firstBytes,
        fileName: "vanished.portfolio",
      });
      nullSpy.mockRestore();

      expect(onMissing).toMatchObject({
        kind: "saved",
        value: { fileName: "vanished.portfolio", version: 1 },
      });
      expect(await readLatest(db, "")).toBeNull();
    });

    it("prevents a stale sync from overwriting household_versions when portfolio_versions advances after readLatestPortfolioVersion and before keepAfter", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const firstBytes = samplePortfolioFile("GBP");
      const secondBytes = samplePortfolioFile("EUR");

      const runTx = db.household.runTransaction.bind(db.household);
      const txSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(runTx)
        .mockImplementationOnce(async (fn) => {
          memory.seedPortfolio([
            {
              content: secondBytes,
              fileName: "newer.portfolio",
              savedAt: new Date("2026-09-15T13:00:00Z"),
              version: 2,
            },
          ]);
          return runTx(fn);
        });

      const answer = await storePortfolio(0, {
        content: firstBytes,
        fileName: "older.portfolio",
      });
      txSpy.mockRestore();

      expect((await readLatestPortfolio(db))?.version).toBe(2);
      expect(answer).toStrictEqual(
        saved({
          fileName: "older.portfolio",
          savedOn: dayOf(today),
          version: 1,
        }),
      );
      expect((await readLatest(db, ""))?.version).toBe(1);
    });

    it("retries once on a keepAfter optimistic conflict and succeeds against the newer household version", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const bytes = samplePortfolioFile();
      const runTx = db.household.runTransaction.bind(db.household);
      const txSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(runTx)
        .mockImplementationOnce(async (fn) => {
          memory.seedHousehold([
            {
              household: stamped({ ...reference, ages: { ends: 95 } }),
              scenario: "",
              version: 2,
            },
          ]);
          return runTx(fn);
        });

      const answer = await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });
      txSpy.mockRestore();

      const stored = await readLatestPortfolio(db);
      const savedOn = dayOf(stored?.savedAt ?? today);
      expect(answer).toStrictEqual(
        saved({ fileName: "northstar.portfolio", savedOn, version: 1 }),
      );

      const householdRow = await readLatest(db, "");
      expect(householdRow?.version).toBe(3);
      const { kept } = soundKept(upcast(householdRow?.household));
      expect(kept.ages).toStrictEqual({ ends: 95 });
      const { categories, portfolios } = readPortfolioTargets(bytes);
      expect(kept.targets).toStrictEqual({
        categories,
        importedOn: "2026-09-22",
        portfolios,
      });
      expect(updateTag).toHaveBeenCalledTimes(2);
      expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.portfolio);
      expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.household);
    });

    it("returns syncWarning when keepAfter conflicts on both the initial attempt and its single retry", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const bytes = samplePortfolioFile();
      const runTx = db.household.runTransaction.bind(db.household);
      const txSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(runTx)
        .mockImplementationOnce(async (fn) => {
          memory.seedHousehold([
            {
              household: stamped({ ...reference, ages: { ends: 95 } }),
              scenario: "",
              version: 2,
            },
          ]);
          return runTx(fn);
        })
        .mockImplementationOnce(async (fn) => {
          memory.seedHousehold([
            {
              household: stamped({ ...reference, ages: { ends: 96 } }),
              scenario: "",
              version: 3,
            },
          ]);
          return runTx(fn);
        });

      const answer = await storePortfolio(0, {
        content: bytes,
        fileName: "northstar.portfolio",
      });
      txSpy.mockRestore();

      const stored = await readLatestPortfolio(db);
      expect(answer).toStrictEqual(
        saved({
          fileName: "northstar.portfolio",
          savedOn: dayOf(stored?.savedAt ?? today),
          syncWarning:
            "The household changed while this was being saved, so nothing was",
          version: 1,
        }),
      );
      expect((await readLatest(db, ""))?.version).toBe(3);
      expect(refresh).toHaveBeenCalledOnce();
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
    });

    it("logs unexpected secondary database failures via console.error and still returns the saved portfolio with syncWarning", async () => {
      await keepAfter(db, { scenario: "", version: 0 }, reference);
      const runTx = db.household.runTransaction.bind(db.household);
      const txSpy = vi
        .spyOn(db.household, "runTransaction")
        .mockImplementationOnce(runTx)
        .mockImplementationOnce(() => {
          throw new Error("household store unavailable");
        });

      const answer = await storePortfolio(0, {
        content: samplePortfolioFile(),
        fileName: "northstar.portfolio",
      });
      txSpy.mockRestore();

      const stored = await readLatestPortfolio(db);
      expect(stored?.version).toBe(1);
      expect(answer).toStrictEqual(
        saved({
          fileName: "northstar.portfolio",
          savedOn: dayOf(stored?.savedAt ?? today),
          syncWarning:
            "The household target allocation could not be synced yet",
          version: 1,
        }),
      );
      expect(refresh).toHaveBeenCalledOnce();
      expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.portfolio);
      expect(takeConsoleOutput()).toStrictEqual([
        expect.stringMatching(
          /^console\.error: The portfolio file was saved, but the household target allocation could not be synced Error: household store unavailable/u,
        ),
      ]);
    });
  });
});
