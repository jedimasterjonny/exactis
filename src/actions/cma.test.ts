// @vitest-environment node
import { refresh } from "next/cache";
import { describe, expect, it, vi } from "vitest";

import { bnyMappings, cma } from "@/data/cma.fixture";
import { kept, today } from "@/data/household.fixture";
import { stamped } from "@/data/shapes";
import { decideScenario, keepAfter, readLatest } from "@/db/household";
import { inMemory } from "@/db/memory.fixture";
import { standUp } from "@/db/store.fixture";
import { refused, saved } from "@/lib/answer";
import { readBnyCma } from "@/lib/bny-workbook";
import { bnyFile } from "@/lib/bny-workbook.fixture";
import { cmaFile, priced, startingPointOf } from "@/lib/cma-workbook.fixture";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";
import { workbookOf } from "@/lib/workbook.fixture";

import { pullCma } from "./cma";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  refresh: vi.fn(),
  updateTag: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/scenario", () => ({ openedScenario: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));

const memory = inMemory();
const { db } = memory;

// BlackRock's workbook of the August 2026 vintage, on a buffer of its
// own as a response's body is.
const file = new Uint8Array(cmaFile());

// The vintages of May and November 2026, priced as August's is.
const may = { ...cma, asOf: "2026-03-31", vintage: { month: 4, year: 2026 } };
const november = {
  ...cma,
  asOf: "2026-09-30",
  vintage: { month: 10, year: 2026 },
};

// BlackRock answering the fetch with the response given.
function blackRockSends(response: Response): ReturnType<typeof vi.fn> {
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("pullCma", () => {
  standUp(memory, { today });

  it("checks the session before validating the house, sends for nothing, and writes nothing without a session", async () => {
    const fetch = blackRockSends(new Response(file));
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(Reflect.apply(pullCma, undefined, ["other"])).rejects.toThrow(
      "redirected",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(await readLatest(db, "")).toBeNull();
  });

  it("keeps BlackRock's latest vintage with none before it, draws the page again and hands the vintage back", async () => {
    const fetch = blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(saved(cma));
    expect(fetch).toHaveBeenCalledWith(
      "https://www.blackrock.com/blk-inst-c-assets/images/tools/blackrock-investment-institute/cma/blackrock-capital-market-assumptions.xlsx",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(await readLatest(db, "")).toMatchObject({
      household: { cma: { latest: cma, previous: null } },
      version: 1,
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("moves the vintage held to the previous when a later one is pulled, and keeps the rest of the household as it was", async () => {
    const held = { ...kept, cma: { latest: may, previous: null } };
    await keepAfter(db, { scenario: "", version: 0 }, held);
    blackRockSends(new Response(file));

    await pullCma();

    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({ ...held, cma: { latest: cma, previous: may } }),
      version: 2,
    });
  });

  // A reissue of the vintage held replaces it, and is compared with the
  // vintage before it rather than with itself.
  it("replaces the vintage held with the same one again, keeping the previous as it was", async () => {
    const reissued = { ...cma, asOf: "2026-06-29" };
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...kept, cma: { latest: reissued, previous: may } },
    );
    blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(saved(cma));
    expect(await readLatest(db, "")).toMatchObject({
      household: { cma: { latest: cma, previous: may } },
      version: 2,
    });
  });

  // With no US cash, August gives no sterling-hedged global bonds, which
  // the reference maps its hedged global bonds onto.
  it("refuses a vintage the CMA's rates cannot be derived from while they are live, saying how to keep it, and keeps nothing", async () => {
    const uncarried = new Uint8Array(
      cmaFile(
        startingPointOf(priced.filter(([, , name]) => name !== "US cash")),
      ),
    );
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...kept, cma: { latest: may, previous: null }, rateSet: "cma" },
    );
    blackRockSends(new Response(uncarried));

    expect(await pullCma()).toStrictEqual(
      refused(
        "Global bonds, hedged is mapped onto a class the August 2026 BlackRock CMA does not price, so this vintage cannot be kept while the plan runs on the CMA's rates. Choose custom rates, pull it and map onto its classes, then choose From CMA again",
      ),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });

    blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(saved(cma));
    expect(await readLatest(db, "")).toMatchObject({
      household: { rateSet: "cma" },
      version: 2,
    });
  });

  it("refuses a vintage earlier than the one held, and keeps nothing", async () => {
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...kept, cma: { latest: november, previous: cma } },
    );
    blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(
      refused(
        "BlackRock's workbook is its August 2026 vintage, before the November 2026 one already kept",
      ),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  it("refuses when BlackRock does not answer, and keeps nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );

    expect(await pullCma()).toStrictEqual(
      refused("BlackRock did not send its capital market assumptions"),
    );
    expect(await readLatest(db, "")).toBeNull();
  });

  it("refuses a workbook no vintage can be read from, in the reader's words, and keeps nothing", async () => {
    blackRockSends(
      new Response(
        new Uint8Array(workbookOf({ "Strategic asset allocation": [] })),
      ),
    );

    expect(await pullCma()).toStrictEqual(
      refused("The workbook has no sheet Starting point"),
    );
    expect(await readLatest(db, "")).toBeNull();
  });

  // Pre-fetch branch checks: decided scenarios and unreadable branches
  // refuse before making any outbound HTTP request; unexpected store
  // errors propagate; open scenarios save onto their own branch.
  it("checks branch editability before fetching and saves onto an open scenario branch", async () => {
    await keepAfter(db, { scenario: "Retire early", version: 0 }, kept);
    await decideScenario(
      db,
      { scenario: "Retire early", version: 1 },
      { decision: "rejected", reason: null },
    );
    vi.mocked(openedScenario).mockResolvedValue("Retire early");
    const fetch = blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(
      refused(
        "This scenario is decided, so it takes no edits; make a new scenario from it to change it",
      ),
    );
    expect(fetch).not.toHaveBeenCalled();

    // Open scenario allows pull and keeps on that scenario branch.
    await keepAfter(db, { scenario: "Plan B", version: 0 }, kept);
    vi.mocked(openedScenario).mockResolvedValue("Plan B");
    expect(await pullCma()).toStrictEqual(saved(cma));
    expect(await readLatest(db, "Plan B")).toMatchObject({ version: 2 });

    // Refusal thrown by readHeld (e.g. missing scenario) refuses before
    // fetching.
    const fetchDeleted = blackRockSends(new Response(file));
    vi.mocked(openedScenario).mockResolvedValue("Deleted scenario");
    expect(await pullCma()).toStrictEqual(
      refused("No scenario is kept under that name"),
    );
    expect(fetchDeleted).not.toHaveBeenCalled();

    // Unexpected non-Refusal errors propagate without fetching.
    vi.mocked(openedScenario).mockRejectedValueOnce(new Error("cookie broken"));
    await expect(pullCma()).rejects.toThrow("cookie broken");
  });

  // Same-vintage copy dated earlier than the kept copy is refused so an
  // older cached file cannot overwrite a newer reissue.
  it("refuses a same-vintage reissue dated earlier than the copy already kept", async () => {
    const newerCopy = { ...cma, asOf: "2026-07-15" };
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...kept, cma: { latest: newerCopy, previous: may } },
    );
    blackRockSends(new Response(file));

    expect(await pullCma()).toStrictEqual(
      refused(
        "BlackRock's August 2026 workbook is dated 30 Jun 2026, before the 15 Jul 2026 copy already kept",
      ),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  // BNY Investments 10-year GBP CMA probing across [year+1, year, year-1]:
  // 2027 404 falls back to 2026; newer edition moves previous; same
  // edition replaces latest; earlier edition and same-edition date
  // regressions are refused; live BNY plan guards against unpriced
  // mapped classes; non-404 errors stop immediately; all-404 refuses;
  // and overall budget abort stops hung probes cleanly.
  it("probes BNY Investments editions newest first, keeps vintages, and handles 404 fallback and errors", async () => {
    const bny2026Bytes = new Uint8Array(bnyFile());
    const bny2026 = readBnyCma(bny2026Bytes, 2026);
    const bny2025Bytes = new Uint8Array(
      bnyFile({ modified: "2025-01-20T12:00:00Z" }),
    );
    const bny2025 = readBnyCma(bny2025Bytes, 2025);

    const fetchFallback = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(bny2026Bytes));
    vi.stubGlobal("fetch", fetchFallback);

    expect(await pullCma("bny")).toStrictEqual(saved(bny2026));
    expect(fetchFallback).toHaveBeenNthCalledWith(
      1,
      "https://www.bny.com/content/dam/imemea/documents/global-docs/en/BNY-Investments-2027-Capital-Market-Assumptions-GBP.xlsx",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(fetchFallback).toHaveBeenNthCalledWith(
      2,
      "https://www.bny.com/content/dam/imemea/documents/global-docs/en/BNY-Investments-2026-Capital-Market-Assumptions-GBP.xlsx",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(await readLatest(db, "")).toMatchObject({
      household: { bny: { latest: bny2026, previous: null } },
      version: 1,
    });

    // Earlier edition (2025) refused against kept 2026.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(bny2025Bytes)),
    );
    expect(await pullCma("bny")).toStrictEqual(
      refused(
        "BNY Investments's workbook is its 2025 vintage, before the 2026 one already kept",
      ),
    );

    // Same-edition date regression refused; newer reissue replaces
    // latest preserving previous.
    await keepAfter(
      db,
      { scenario: "", version: 1 },
      {
        ...kept,
        bny: { latest: { ...bny2026, asOf: "2026-02-01" }, previous: bny2025 },
      },
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(bny2026Bytes)),
    );
    expect(await pullCma("bny")).toStrictEqual(
      refused(
        "BNY Investments's 2026 workbook is dated 27 Jan 2026, before the 1 Feb 2026 copy already kept",
      ),
    );

    // Live BNY plan refuses a pull dropping a mapped class.
    const droppedUk = new Uint8Array(
      bnyFile({
        modified: "2026-03-01T12:00:00Z",
        rows: [
          {
            arithmetic: 0.08,
            geometric: 0.07,
            index: "MSCI ACWI",
            name: "Global Equity",
            section: "Equity",
            volatility: 0.15,
          },
        ],
      }),
    );
    await keepAfter(
      db,
      { scenario: "", version: 2 },
      {
        ...kept,
        bny: { latest: bny2026, previous: null },
        bnyMappings,
        cmaMode: "bny",
        rateSet: "cma",
      },
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(droppedUk)),
    );
    expect(await pullCma("bny")).toStrictEqual(
      refused(
        "FTSE Global All Cap ex-UK, Global emerging markets, UK equity, Global bonds, hedged, Index-linked gilts and Short-dated gilts are mapped onto a class the 2026 BNY CMA does not price, so this vintage cannot be kept while the plan runs on the CMA's rates. Choose custom rates, pull it and map onto its classes, then choose From CMA again",
      ),
    );

    // Non-404 error stops immediately without probing older editions.
    const fetchServerError = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchServerError);
    expect(await pullCma("bny")).toStrictEqual(
      refused(
        "BNY Investments answered 503 rather than sending its capital market assumptions",
      ),
    );
    expect(fetchServerError).toHaveBeenCalledOnce();

    // All three editions returning 404 refuses naming all three years.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
    );
    expect(await pullCma("bny")).toStrictEqual(
      refused(
        "BNY Investments has no GBP capital market assumptions workbook for 2027, 2026 or 2025",
      ),
    );
  });

  // Overall 9-second BNY probe budget aborts hung fetches cleanly after
  // two slow 404 probes consume 7 seconds.
  it("aborts BNY edition probing when the overall time budget expires", async () => {
    vi.useFakeTimers({
      now: today,
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    const slow404 = async (): Promise<Response> =>
      new Promise<Response>((resolve) => {
        setTimeout(() => {
          resolve(new Response(null, { status: 404 }));
        }, 3500);
      });
    const fetch = vi
      .fn()
      .mockImplementationOnce(slow404)
      .mockImplementationOnce(slow404)
      .mockImplementationOnce(
        async (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          }),
      );
    vi.stubGlobal("fetch", fetch);
    const pending = pullCma("bny");
    await vi.advanceTimersByTimeAsync(9000);

    expect(await pending).toStrictEqual(
      refused("BNY Investments did not send its capital market assumptions"),
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
