// @vitest-environment node
import { cacheLife, cacheTag, refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { describe, expect, it, vi } from "vitest";

import type { DerivedSet } from "@/data/cma";
import type { Kept } from "@/data/household";
import type { Answer } from "@/lib/answer";

import { spreadOf } from "@/data/cma";
import { bnyCma, cma } from "@/data/cma.fixture";
import { soundKept } from "@/data/household";
import { blank, kept as reference, today } from "@/data/household.fixture";
import { statePension } from "@/data/income.fixture";
import { inflationOf } from "@/data/inflation";
import { curve } from "@/data/inflation.fixture";
import { sam } from "@/data/owners.fixture";
import { planOf } from "@/data/plan";
import { allInStocks, openingRates } from "@/data/rates";
import { currentShape, stamped } from "@/data/shapes";
import { getDb } from "@/db/client";
import { decideScenario, keepAfter, readLatest } from "@/db/household";
import { inMemory } from "@/db/memory.fixture";
import { householdVersions } from "@/db/schema";
import { standUp } from "@/db/store.fixture";
import { Refusal, refused, saved, Stale } from "@/lib/answer";
import { openedScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";

import { cacheTags } from "./cache";
import {
  amend,
  getBaseline,
  getClosesBack,
  getCompared,
  getHousehold,
  getOpened,
  getScenario,
  getScenarios,
  getSinceClose,
  getSourcesDaysAgo,
  isCloseDue,
  readClosesBefore,
  readHeld,
  readShown,
} from "./household";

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

// The rates and the split a kept household runs on while the rates
// typed are live, over which rebalancing earns nothing.
function typed({ allocation, rates }: Kept): DerivedSet {
  return { allocation, rates, rebalancing: 0 };
}

describe("the household store", () => {
  standUp(memory, { today });

  it("reads nothing without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(getHousehold()).rejects.toThrow("redirected");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("reads the household before anything is saved as its one owner and nothing else, to 91 retiring at 61", async () => {
    expect(await getHousehold()).toStrictEqual({
      accounts: [],
      allocation: allInStocks,
      bny: null,
      bnyMappings: [],
      children: [],
      cma: null,
      cmaMode: "blackrock",
      curve: null,
      deductions: { dividends: 0.02, fees: 0.002 },
      glide: [],
      housePrices: null,
      liveRates: openingRates,
      mappings: [],
      milestones: [],
      owners: blank.owners,
      plan: planOf(blank, typed(blank)),
      points: [],
      rates: openingRates,
      rateSet: "custom",
      schedule: { expenses: [], income: [] },
      split: allInStocks,
      spread: { short: "No BlackRock CMA is pulled" },
      targets: null,
    });
  });

  it("reads each part of the latest version, and the plan on the day it is read", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, blank);
    await keepAfter(db, { scenario: "", version: 1 }, reference);

    expect(await getHousehold()).toStrictEqual({
      accounts: reference.accounts,
      allocation: reference.allocation,
      bny: null,
      bnyMappings: [],
      children: [],
      cma: reference.cma,
      cmaMode: "blackrock",
      curve: reference.curve,
      deductions: reference.deductions,
      glide: reference.glide,
      housePrices: reference.housePrices,
      liveRates: reference.rates,
      mappings: reference.mappings,
      milestones: reference.milestones,
      owners: reference.owners,
      plan: {
        born: 1992,
        from: 2026,
        inflation: inflationOf(curve).rate,
        month: 8,
        owners: reference.owners,
        rate: 0.05,
        retires: 61,
        years: 57,
      },
      points: reference.points,
      rates: reference.rates,
      rateSet: reference.rateSet,
      schedule: {
        ...reference.schedule,
        income: [...reference.schedule.income, statePension],
      },
      split: reference.allocation,
      spread: spreadOf(reference, typed(reference)),
      targets: reference.targets,
    });
  });

  // The balances were read at the end of March; read in September, the
  // plan still opens on them in April, so a debt's payments and every
  // figure after it are counted from the month after the one the
  // balances are as of rather than sliding with the day the page is
  // read.
  it("runs the plan from the month after the one the balances are as of, whatever day it is read", async () => {
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...reference, asOf: { month: 2, year: 2026 } },
    );

    expect((await getHousehold()).plan).toMatchObject({ from: 2026, month: 3 });

    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));

    expect((await getHousehold()).plan).toMatchObject({ from: 2026, month: 3 });
  });

  // Read in September, the household opens as of the end of August, so
  // its plan runs from September; the first save keeps that month, so
  // the plan runs from September from then on.
  it("keeps the month before the one a household is first saved in as its balances' month", async () => {
    await amend(({ kept }) => ({ kept, result: null }));
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));

    expect(await readLatest(db, "")).toMatchObject({
      household: { asOf: { month: 7, year: 2026 } },
    });
    expect((await getHousehold()).plan).toMatchObject({ from: 2026, month: 8 });
  });

  // Written past the rules, as a version kept before they tightened.
  it("refuses a version that breaks a rule, in its words, rather than hand it on", async () => {
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      {
        ...reference,
        accounts: [...reference.accounts, ...reference.accounts],
      },
    );

    await expect(getHousehold()).rejects.toThrow(
      "A record's id is held by no other record",
    );
  });

  // Written raw, since a save stamps this app's shape: as a version a
  // newer app kept, read once that app is rolled back.
  it("carries the latest through the chain, refusing one a newer app kept in its words", async () => {
    await db
      .insert(householdVersions)
      .values({
        household: { ...reference, shape: currentShape + 1 },
        scenario: "",
        version: 1,
      });

    await expect(getHousehold()).rejects.toThrow(
      "This household was saved by a newer app than this one",
    );
    expect(await amend(({ kept }) => ({ kept, result: null }))).toStrictEqual(
      refused("This household was saved by a newer app than this one"),
    );
  });

  // A save held back a moment names the branch its page was drawn on,
  // and the scenario was left before it was sent.
  it("refuses a save naming a branch other than the one open, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    await expect(
      amend(({ kept }) => ({ kept, result: null }), "Retire early"),
    ).resolves.toStrictEqual(
      refused(
        "Another branch was opened before this was saved, so nothing was; make the change again",
      ),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();

    expect(
      await amend(({ kept }) => ({ kept, result: null }), null),
    ).toStrictEqual(saved(null));
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });
    expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.household);
  });

  // A scenario open: a save naming the household was drawn before it was
  // entered, and one naming the scenario is kept there.
  it("refuses a save naming the household while a scenario is open, and keeps one naming the scenario", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    await expect(
      amend(({ kept }) => ({ kept, result: null }), null),
    ).resolves.toStrictEqual(
      refused(
        "Another branch was opened before this was saved, so nothing was; make the change again",
      ),
    );
    expect(await readLatest(db, "Retire early")).toMatchObject({ version: 1 });

    expect(
      await amend(({ kept }) => ({ kept, result: null }), "Retire early"),
    ).toStrictEqual(saved(null));
    expect(await readLatest(db, "Retire early")).toMatchObject({ version: 2 });
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  // A dialog opened on a record another save changed since: refused in
  // its words, and the page drawn again from what is held now, so the
  // dialog opened again opens on that.
  it("answers a save from a stale dialog as refused, and draws the page again", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    await expect(
      amend(() => {
        throw new Stale("The owner changed since this was opened");
      }),
    ).resolves.toStrictEqual(
      refused("The owner changed since this was opened"),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.household);
  });

  it("keeps the household an edit makes as the next version, draws the page again and hands back what the edit says", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    const result = await amend(({ household, kept }) => {
      expect(household.plan).toStrictEqual(planOf(reference, typed(reference)));
      return {
        kept: {
          ...kept,
          next: 21,
          owners: [...kept.owners, { ...sam, id: 20, name: "Partner" }],
        },
        result: "added",
      };
    });

    expect(result).toStrictEqual(saved("added"));
    expect(await readLatest(db, "")).toMatchObject({
      household: {
        next: 21,
        owners: [...reference.owners, { ...sam, id: 20, name: "Partner" }],
      },
      version: 2,
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledExactlyOnceWith(cacheTags.household);
  });

  // An edit reading the store before it makes the household, as a close
  // reads the closes before it: what it read reaches what it keeps and
  // what it hands back, and a refusal it reaches after reading is
  // answered in its words, as one made at once is.
  it("keeps the household an edit makes after awaiting a read of the store", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    const result = await amend(async ({ kept }) => {
      const read = await readLatest(db, "");
      return {
        kept: { ...kept, next: kept.next + (read?.version ?? 0) },
        result: read?.version,
      };
    });

    expect(result).toStrictEqual(saved(1));
    expect(await readLatest(db, "")).toMatchObject({
      household: { next: reference.next + 1 },
      version: 2,
    });
    await expect(
      amend(async () => {
        await readLatest(db, "");
        throw new Refusal("A rule the read turned up");
      }),
    ).resolves.toStrictEqual(refused("A rule the read turned up"));
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });
  });

  it("keeps the first save as the first version", async () => {
    await amend(({ kept }) => ({ kept, result: null }));

    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });
  });

  it("refuses an edit that breaks a rule, in its words, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    await expect(
      amend(({ kept }) => ({ kept: { ...kept, owners: [] }, result: null })),
    ).resolves.toStrictEqual(refused("A plan is somebody's"));
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  // A bug in an edit, or a store that cannot answer, is no rule broken:
  // it stays a failure for the page to report as one.
  it("lets anything but a refusal through as the failure it is, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    await expect(
      amend(() => {
        throw new Error("The edit broke");
      }),
    ).rejects.toThrow("The edit broke");
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  // Two saves reading the one version: the store answers them in turn,
  // so both read before either writes, and the second to write is from
  // a household that is gone by then.
  it("refuses a save the household changed under after it was read", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    const renamed = async (name: string): Promise<Answer<string>> =>
      amend(({ kept }) => ({
        kept: {
          ...kept,
          owners: kept.owners.map((owner) => ({ ...owner, name })),
        },
        result: name,
      }));

    const saves = await Promise.allSettled([
      renamed("First"),
      renamed("Second"),
    ]);

    expect(saves).toStrictEqual([
      { status: "fulfilled", value: saved("First") },
      {
        status: "fulfilled",
        value: refused(
          "The household changed while this was being saved, so nothing was",
        ),
      },
    ]);
    expect(await readLatest(db, "")).toMatchObject({
      household: { owners: [{ ...reference.owners[0], name: "First" }] },
      version: 2,
    });
  });

  it("saves nothing without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(amend(({ kept }) => ({ kept, result: null }))).rejects.toThrow(
      "redirected",
    );
    expect(await readLatest(db, "")).toBeNull();
  });

  // Saved half an hour into the sixth of September by the UK's clock,
  // which UTC still dates the fifth, and read ten days after midday on
  // the fifteenth, which is midday on the fifth.
  it("reads the sources as they stood so many days ago, with the day the version was saved on as the UK names it", async () => {
    await db
      .insert(householdVersions)
      .values([
        {
          household: { ...reference, rateSet: "cma" },
          savedAt: new Date("2026-09-05T23:30:00Z"),
          scenario: "",
          version: 1,
        },
      ]);

    expect(await getSourcesDaysAgo(0)).toMatchObject({ savedOn: "2026-09-06" });
    expect(await getSourcesDaysAgo(10)).toMatchObject({
      savedOn: "2026-09-06",
    });
    expect(await getSourcesDaysAgo(0)).toStrictEqual({
      savedOn: "2026-09-06",
      sources: {
        bny: null,
        bnyMappings: [],
        cma: reference.cma,
        cmaMode: "blackrock",
        curve: reference.curve,
        deductions: reference.deductions,
        mappings: reference.mappings,
        targets: reference.targets,
      },
    });
  });

  // August's vintage kept with May's before it, and BNY's 2026 vintage
  // kept with 2025's before it: neither previous vintage is read by a
  // comparison, so both are stripped before caching.
  it("leaves out the vintage before the latest one kept then", async () => {
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      {
        ...reference,
        bny: {
          latest: bnyCma,
          previous: { ...bnyCma, vintage: { month: 0, year: 2025 } },
        },
        cma: {
          latest: cma,
          previous: { ...cma, vintage: { month: 4, year: 2026 } },
        },
        rateSet: "cma",
      },
    );

    expect(await getSourcesDaysAgo(0)).toMatchObject({
      sources: {
        bny: { latest: bnyCma, previous: null },
        cma: { latest: cma, previous: null },
      },
    });
  });

  it("reads nothing before anything is kept, or where the sources kept then break a rule", async () => {
    expect(await getSourcesDaysAgo(30)).toBeNull();

    await keepAfter(
      db,
      { scenario: "", version: 0 },
      {
        ...reference,
        deductions: { dividends: -0.01, fees: 0.002 },
        rateSet: "cma",
      },
    );

    expect(await getSourcesDaysAgo(30)).toBeNull();
  });

  it("reads no sources as they stood without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(getSourcesDaysAgo(30)).rejects.toThrow("redirected");
    expect(getDb).not.toHaveBeenCalled();
  });

  // July 2025 closed, thirteen months before August 2026; August 2025
  // closed listing every account twice, as one kept before the rules
  // tightened; July 2026 closed; and the reference closed onto August.
  it("reads the closes kept in the year before the latest, oldest first, each held to the rules", async () => {
    const closedAt = (asOf: { month: number; year: number }): Kept => ({
      ...reference,
      asOf,
      points: [
        ...reference.points.filter(
          ({ month }) =>
            month.year * 12 + month.month < asOf.year * 12 + asOf.month,
        ),
        ...reference.points
          .slice(-1)
          .map((point) => ({ ...point, month: asOf })),
      ],
    });
    const lastAugust = { month: 7, year: 2025 };
    const july = closedAt({ month: 6, year: 2026 });
    const versions = [
      closedAt({ month: 6, year: 2025 }),
      {
        ...closedAt(lastAugust),
        accounts: [...reference.accounts, ...reference.accounts],
      },
      july,
      reference,
    ];
    for (const [at, household] of versions.entries()) {
      await keepAfter(db, { scenario: "", version: at }, household);
    }

    const readJuly = soundKept(july);

    expect(await getClosesBack()).toStrictEqual([
      {
        before: refused("A record's id is held by no other record"),
        month: lastAugust,
      },
      {
        before: saved({
          household: {
            accounts: readJuly.household.accounts,
            plan: readJuly.household.plan,
            schedule: readJuly.household.schedule,
            spread: readJuly.household.spread,
          },
          kept: { accounts: readJuly.kept.accounts, asOf: readJuly.kept.asOf },
        }),
        month: july.asOf,
      },
    ]);
  });

  it("reads no close in the year before the latest before anything is kept, nor without a session", async () => {
    expect(await getClosesBack()).toStrictEqual([]);

    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(getClosesBack()).rejects.toThrow("redirected");
  });

  // August 2025 closed, then the reference closed onto August 2026, with
  // a scenario open: a save reads the household's own closes in the year
  // before the month it names, and none before August 2025's.
  it("reads for a save the household's closes kept in the year before a month, whatever branch is open", async () => {
    const lastAugust = { month: 7, year: 2025 };
    const closed = {
      ...reference,
      asOf: lastAugust,
      points: reference.points
        .slice(-1)
        .map((point) => ({ ...point, month: lastAugust })),
    };
    await keepAfter(db, { scenario: "", version: 0 }, closed);
    await keepAfter(db, { scenario: "", version: 1 }, reference);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, reference);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");
    const readClosed = soundKept(closed);

    expect(await readClosesBefore(reference.asOf)).toStrictEqual([
      {
        before: saved({
          household: {
            accounts: readClosed.household.accounts,
            plan: readClosed.household.plan,
            schedule: readClosed.household.schedule,
            spread: readClosed.household.spread,
          },
          kept: {
            accounts: readClosed.kept.accounts,
            asOf: readClosed.kept.asOf,
          },
        }),
        month: lastAugust,
      },
    ]);
    expect(await readClosesBefore(lastAugust)).toStrictEqual([]);

    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(readClosesBefore(lastAugust)).rejects.toThrow("redirected");
  });

  // The reference closed onto July, a version with July's point its
  // latest, then onto August.
  it("reads the household as the close before the latest left it, beside the household now", async () => {
    const july = {
      ...reference,
      asOf: { month: 6, year: 2026 },
      points: reference.points.slice(0, -1),
    };
    await keepAfter(db, { scenario: "", version: 0 }, july);
    await keepAfter(db, { scenario: "", version: 1 }, reference);

    expect(await getSinceClose()).toStrictEqual({
      balances: null,
      before: saved(july),
      now: reference,
    });
  });

  // Written past the rules, as a close kept before they tightened, every
  // account listed twice: its balances are still read, each as listed.
  it("says why the close before the latest cannot be read now, beside the balances it set", async () => {
    const accounts = [...reference.accounts, ...reference.accounts];
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      {
        ...reference,
        accounts,
        asOf: { month: 6, year: 2026 },
        points: reference.points.slice(0, -1),
      },
    );
    await keepAfter(db, { scenario: "", version: 1 }, reference);

    expect(await getSinceClose()).toStrictEqual({
      balances: {
        accounts: accounts.map(({ balance, id }) => ({ balance, id })),
        asOf: { month: 6, year: 2026 },
      },
      before: refused("A record's id is held by no other record"),
      now: reference,
    });
  });

  // One point, kept or imported; and six with no version of July's
  // close, as points imported from a sheet are.
  it("reads no close before the latest with fewer than two points, or none kept", async () => {
    expect(await getSinceClose()).toBeNull();

    await keepAfter(
      db,
      { scenario: "", version: 0 },
      { ...reference, points: reference.points.slice(-1) },
    );

    expect(await getSinceClose()).toBeNull();

    await keepAfter(db, { scenario: "", version: 1 }, reference);

    expect(await getSinceClose()).toBeNull();
  });

  it("reads no close before the latest without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(getSinceClose()).rejects.toThrow("redirected");
    expect(getDb).not.toHaveBeenCalled();
  });

  // Read on the fifteenth of September: before anything is kept no month
  // is closed, and the reference's latest point is August's, the month
  // cut last, until September is cut on Friday the 25th; a scenario
  // holding no point reads the household's.
  it("says whether the household's month cut last is still to be closed", async () => {
    expect(await isCloseDue()).toBe(true);

    await keepAfter(db, { scenario: "", version: 0 }, reference);

    expect(await isCloseDue()).toBe(false);

    vi.setSystemTime(new Date("2026-09-25T12:00:00Z"));

    expect(await isCloseDue()).toBe(true);

    vi.setSystemTime(new Date("2026-09-15T12:00:00Z"));

    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await isCloseDue()).toBe(false);
  });

  it("says nothing is due where the read fails", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("unreadable"));

    expect(await isCloseDue()).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
  });

  // The session's check redirecting to the login screen, as it does
  // without a session.
  it("throws on what Next throws to steer the render, a redirect among them", async () => {
    vi.mocked(requireSession).mockImplementation(() => redirect("/login"));

    await expect(isCloseDue()).rejects.toThrow("NEXT_REDIRECT");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("opens on the household without a scenario's cookie, and lists the scenarios kept", async () => {
    expect(await getScenario()).toBeNull();
    expect(await getOpened()).toBeNull();
    expect(await getScenarios()).toStrictEqual({
      adopted: [],
      open: [],
      rejected: [],
    });
    expect(await getBaseline()).toStrictEqual(await getHousehold());

    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    await keepAfter(db, { scenario: "Move house", version: 0 }, blank);

    expect(await getScenario()).toBeNull();
    expect(await getScenarios()).toStrictEqual({
      adopted: [],
      open: ["Move house", "Retire early"],
      rejected: [],
    });
  });

  // Two scenarios decided against, on the first and the fourth of
  // November, and two made the household, on the second and the third,
  // beside one still open.
  it("lists the scenarios decided apart from those open, each decision the latest first", async () => {
    const decidedOn = (
      scenario: string,
      decision: "adopted" | "rejected",
      day: string,
    ): readonly (typeof householdVersions.$inferInsert)[] => [
      { household: blank, scenario, version: 1 },
      {
        decision,
        household: blank,
        savedAt: new Date(`${day}T12:00:00Z`),
        scenario,
        version: 2,
      },
    ];
    await db
      .insert(householdVersions)
      .values([
        ...decidedOn("Bonds sooner", "rejected", "2026-11-01"),
        ...decidedOn("Four-day week", "adopted", "2026-11-02"),
        ...decidedOn("Move house", "adopted", "2026-11-03"),
        ...decidedOn("Sabbatical year", "rejected", "2026-11-04"),
        { household: blank, scenario: "Retire early", version: 1 },
      ]);

    expect(await getScenarios()).toStrictEqual({
      adopted: ["Move house", "Four-day week"],
      open: ["Retire early"],
      rejected: ["Sabbatical year", "Bonds sooner"],
    });
  });

  // The household kept as the reference, and a scenario beside it
  // holding the household before anything is saved.
  it("reads and saves the scenario the cookie names, and leaves the household as it was", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    await keepAfter(db, { scenario: "Retire early", version: 0 }, blank);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await getScenario()).toBe("Retire early");
    expect(await getOpened()).toStrictEqual({
      isKept: true,
      name: "Retire early",
    });
    expect(await getHousehold()).toMatchObject({
      accounts: [],
      owners: blank.owners,
    });

    await expect(
      amend(({ kept }) => ({
        kept: { ...kept, ages: { ends: 95 } },
        result: null,
      })),
    ).resolves.toStrictEqual(saved(null));

    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped({ ...blank, ages: { ends: 95 } }),
      version: 2,
    });
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(reference),
      version: 1,
    });
    expect(await getBaseline()).toMatchObject({
      accounts: reference.accounts,
      owners: reference.owners,
    });
  });

  // A cookie naming a scenario dropped since, as from another device: the
  // page reads the household, and its banner says the scenario is gone.
  it("reads the household where the cookie names no scenario kept, and says so", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    vi.mocked(openedScenario).mockResolvedValue("Dropped");

    expect(await getScenario()).toBeNull();
    expect(await getOpened()).toStrictEqual({ isKept: false, name: "Dropped" });
    expect(await getHousehold()).toMatchObject({
      accounts: reference.accounts,
    });
  });

  // An edit from a page drawn in that scenario before it was dropped was
  // meant for the scenario, so it is not kept in the household.
  it("refuses a save where the cookie names no scenario kept, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    vi.mocked(openedScenario).mockResolvedValue("Dropped");

    await expect(
      amend(({ kept }) => ({ kept, result: null })),
    ).resolves.toStrictEqual(refused("No scenario is kept under that name"));
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(await readLatest(db, "Dropped")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  // A scenario decided against, open in this browser, as one opened to
  // read back; then saved to from an old app, which knew no decisions.
  it("refuses a save to a scenario whose latest version carries a decision, and writes nothing", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, blank);
    await decideScenario(
      db,
      { scenario: "Four-day week", version: 1 },
      { decision: "rejected", reason: "Too tight in the early years" },
    );
    vi.mocked(openedScenario).mockResolvedValue("Four-day week");

    await expect(
      amend(({ kept }) => ({ kept, result: null })),
    ).resolves.toStrictEqual(
      refused(
        "This scenario is decided, so it takes no edits; make a new scenario from it to change it",
      ),
    );
    expect(await readLatest(db, "Four-day week")).toMatchObject({ version: 2 });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();

    await keepAfter(db, { scenario: "Four-day week", version: 2 }, blank);

    await expect(
      amend(({ kept }) => ({ kept, result: null })),
    ).resolves.toStrictEqual(saved(null));
  });

  // Written past the rules, as a version kept before they tightened.
  it("refuses a save from a version that breaks a rule, in its words, and writes nothing", async () => {
    await keepAfter(
      db,
      { scenario: "", version: 0 },
      {
        ...reference,
        accounts: [...reference.accounts, ...reference.accounts],
      },
    );

    expect(await amend(({ kept }) => ({ kept, result: null }))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(
        "A record's id is held by no other record",
      ) as unknown,
    });
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  // The household on the CMA's rates from the fifth of September, and a
  // scenario made from it on the fourteenth, its fees since raised to a
  // quarter of a point, read on the fifteenth: a day back the scenario
  // was there, and five days back only the household was.
  it("reads the sources as they stood on the scenario open, and the household's from before it was made", async () => {
    await db.insert(householdVersions).values([
      {
        household: { ...reference, rateSet: "cma" },
        savedAt: new Date("2026-09-05T12:00:00Z"),
        scenario: "",
        version: 1,
      },
      {
        household: {
          ...reference,
          deductions: { ...reference.deductions, fees: 0.0025 },
          rateSet: "cma",
        },
        savedAt: new Date("2026-09-14T12:00:00Z"),
        scenario: "Retire early",
        version: 1,
      },
    ]);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await getSourcesDaysAgo(1)).toMatchObject({
      savedOn: "2026-09-14",
      sources: { deductions: { fees: 0.0025 } },
    });
    expect(await getSourcesDaysAgo(5)).toMatchObject({
      savedOn: "2026-09-05",
      sources: { deductions: reference.deductions },
    });
  });

  // The household kept as the reference, a scenario made from it whose
  // plan runs to 95, and the household's pension since set to £420,000
  // on the tenth, read with another scenario open.
  it("reads a scenario laid over the household's bookkeeping, as making it the household would leave it", async () => {
    const recorded = {
      ...reference,
      accounts: reference.accounts.map((account) =>
        account.id === 6
          ? { ...account, balance: 420_000, setOn: "2026-09-10" }
          : account,
      ),
    };
    const planned = { ...reference, ages: { ends: 95 } };
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, reference);
    await keepAfter(db, { scenario: "Four-day week", version: 1 }, planned);
    await keepAfter(db, { scenario: "", version: 1 }, recorded);
    await keepAfter(db, { scenario: "Bonds sooner", version: 0 }, blank);
    vi.mocked(openedScenario).mockResolvedValue("Bonds sooner");

    expect(await getCompared(" Four-day week ")).toStrictEqual({
      decision: null,
      household: { ...soundKept(recorded), scenario: "", version: 2 },
      over: saved(soundKept({ ...recorded, ages: { ends: 95 } })),
      scenario: saved(soundKept(planned).kept),
      version: 2,
    });
  });

  // A cash ISA opened in the household since the scenario was made,
  // under the id the household's next stood at then.
  it("says why a scenario cannot be laid over a household that added an account since it was made, and still reads the scenario", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, reference);
    await keepAfter(
      db,
      { scenario: "", version: 1 },
      {
        ...reference,
        accounts: [
          ...reference.accounts,
          {
            balance: 12_000,
            growth: { kind: "fixed", rate: 0.04 },
            id: 20,
            kind: "cash",
            name: "Cash ISA",
          },
        ],
        next: 21,
      },
    );

    expect(await getCompared("Four-day week")).toMatchObject({
      household: { version: 2 },
      over: refused(
        "The household holds an account that was not in this scenario when it was made, so the scenario cannot be laid over the household; delete the account from the household first, and add it again after if it is still wanted; if this scenario holds it now, redo its changes in a new scenario made from the household instead",
      ),
      scenario: saved(soundKept(reference).kept),
      version: 1,
    });
  });

  it("reads the scenario itself as what making it the household would leave before anything is kept there", async () => {
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, blank);

    expect(await getCompared("Four-day week")).toMatchObject({
      household: { version: 0 },
      over: saved(soundKept(blank)),
      scenario: saved(soundKept(blank).kept),
    });
  });

  it("reads nothing for a name no scenario is kept under, or none could have", async () => {
    await keepAfter(db, { scenario: "", version: 0 }, reference);

    expect(await getCompared("Four-day week")).toBeNull();
    expect(await getCompared("")).toBeNull();
    expect(await getCompared("x".repeat(41))).toBeNull();
  });

  // Decided against late on the third of July, which is the fourth in
  // the UK's summer time; made the household on the fourth of November;
  // and one written past the rules, as a version kept before they
  // tightened, decided against with no reason.
  it("reads the decision a scenario carries, with its UK day, and lays one made the household over nothing", async () => {
    const twice = {
      ...reference,
      accounts: [...reference.accounts, ...reference.accounts],
    };
    await db.insert(householdVersions).values([
      { household: reference, scenario: "", version: 1 },
      { household: reference, scenario: "Four-day week", version: 1 },
      {
        decision: "rejected",
        household: reference,
        reason: "Too tight in the early years",
        savedAt: new Date("2026-07-03T23:30:00Z"),
        scenario: "Four-day week",
        version: 2,
      },
      { household: reference, scenario: "Sabbatical year", version: 1 },
      {
        decision: "adopted",
        household: reference,
        reason: null,
        savedAt: new Date("2026-11-04T12:00:00Z"),
        scenario: "Sabbatical year",
        version: 2,
      },
      { household: twice, scenario: "Bonds sooner", version: 1 },
      {
        decision: "rejected",
        household: twice,
        reason: null,
        savedAt: new Date("2026-11-04T12:00:00Z"),
        scenario: "Bonds sooner",
        version: 2,
      },
    ]);

    expect(await getCompared("Four-day week")).toMatchObject({
      decision: {
        kind: "rejected",
        on: "2026-07-04",
        reason: "Too tight in the early years",
      },
      over: { kind: "saved" },
      version: 2,
    });
    expect(await getCompared("Sabbatical year")).toMatchObject({
      decision: { kind: "adopted", on: "2026-11-04", reason: null },
      over: null,
    });

    const refusedWhole = await getCompared("Bonds sooner");

    expect(refusedWhole).toMatchObject({
      decision: { kind: "rejected", reason: null },
      scenario: {
        kind: "refused",
        reason: expect.stringContaining(
          "A record's id is held by no other record",
        ) as unknown,
      },
    });
    expect(refusedWhole?.over).toStrictEqual(refusedWhole?.scenario);
  });

  it("reads the open branch's household, version and decision status, refusing a dropped scenario", async () => {
    expect(await readHeld()).toStrictEqual({
      ...soundKept(blank),
      isDecided: false,
      scenario: "",
      version: 0,
    });

    await keepAfter(db, { scenario: "", version: 0 }, reference);

    expect(await readHeld()).toStrictEqual({
      ...soundKept(reference),
      isDecided: false,
      scenario: "",
      version: 1,
    });

    await keepAfter(db, { scenario: "Four-day week", version: 0 }, blank);
    vi.mocked(openedScenario).mockResolvedValue("Four-day week");

    expect(await readHeld()).toStrictEqual({
      ...soundKept(blank),
      isDecided: false,
      scenario: "Four-day week",
      version: 1,
    });

    await decideScenario(
      db,
      { scenario: "Four-day week", version: 1 },
      { decision: "rejected", reason: "Too tight in the early years" },
    );

    expect(await readHeld()).toStrictEqual({
      ...soundKept(blank),
      isDecided: true,
      scenario: "Four-day week",
      version: 2,
    });

    vi.mocked(openedScenario).mockResolvedValue("Dropped");

    await expect(readHeld()).rejects.toThrow(
      "No scenario is kept under that name",
    );
  });

  it("reads no scenario, no list of them and no baseline without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(getScenario()).rejects.toThrow("redirected");
    await expect(getOpened()).rejects.toThrow("redirected");
    await expect(getScenarios()).rejects.toThrow("redirected");
    await expect(getBaseline()).rejects.toThrow("redirected");
    await expect(getCompared("Four-day week")).rejects.toThrow("redirected");
    await expect(readHeld()).rejects.toThrow("redirected");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("caches page reads with hours lifetime and the right tags, while leaving action and export reads uncached", async () => {
    const july = {
      ...reference,
      asOf: { month: 6, year: 2026 },
      points: reference.points.slice(0, -1),
    };
    await keepAfter(db, { scenario: "", version: 0 }, july);
    await keepAfter(db, { scenario: "", version: 1 }, reference);
    await keepAfter(db, { scenario: "Four-day week", version: 0 }, blank);

    const householdReads: readonly (() => Promise<unknown>)[] = [
      getHousehold,
      getBaseline,
      getScenario,
      getOpened,
      isCloseDue,
      async (): Promise<unknown> => getCompared("Four-day week"),
      getSinceClose,
      getClosesBack,
      async (): Promise<unknown> => getSourcesDaysAgo(10),
    ];
    for (const read of householdReads) {
      vi.mocked(cacheLife).mockClear();
      vi.mocked(cacheTag).mockClear();
      await read();
      expect(cacheLife).toHaveBeenCalledWith("hours");
      expect(cacheTag).toHaveBeenCalledWith(cacheTags.household);
      expect(cacheTag).not.toHaveBeenCalledWith(cacheTags.scenarios);
    }

    vi.mocked(cacheLife).mockClear();
    vi.mocked(cacheTag).mockClear();
    await getScenarios();
    expect(cacheLife).toHaveBeenCalledExactlyOnceWith("hours");
    expect(cacheTag).toHaveBeenCalledExactlyOnceWith(cacheTags.scenarios);

    vi.mocked(cacheLife).mockClear();
    vi.mocked(cacheTag).mockClear();
    await readHeld();
    await readShown();
    await readClosesBefore(reference.asOf);
    expect(cacheLife).not.toHaveBeenCalled();
    expect(cacheTag).not.toHaveBeenCalled();
  });
});
