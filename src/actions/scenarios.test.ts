// @vitest-environment node
import { sql } from "drizzle-orm";
import { refresh, updateTag } from "next/cache";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import type { Kept } from "@/data/household";
import type { Targets } from "@/data/targets";
import type { Answer } from "@/lib/answer";

import { cma } from "@/data/cma.fixture";
import { expenseLines } from "@/data/expenses.fixture";
import { soundKept } from "@/data/household";
import { blank, kept as reference, today } from "@/data/household.fixture";
import { homePart, homeValues } from "@/data/houses.fixture";
import { maxPortfolioBytes } from "@/data/portfolio";
import { noted } from "@/data/progress.fixture";
import { currentShape, stamped, upcast } from "@/data/shapes";
import { areTargetsEquivalent } from "@/data/targets";
import { portfolios, targets } from "@/data/targets.fixture";
import {
  decideScenario,
  keepAfter,
  listScenarios,
  readLatest,
} from "@/db/household";
import { inMemory } from "@/db/memory.fixture";
import { keepPortfolioAfter, readLatestPortfolio } from "@/db/portfolio";
import { householdVersions, portfolioFiles } from "@/db/schema";
import { standUp } from "@/db/store.fixture";
import { refused, saved } from "@/lib/answer";
import {
  appendAccount,
  readPortfolioSnapshot,
  readPortfolioTargets,
  readTargets,
  reweighted,
} from "@/lib/portfolio-file";
import {
  clientOf,
  portfolioFile,
  reference as portfolioReference,
  samplePortfolioFile,
} from "@/lib/portfolio-file.fixture";
import { found } from "@/lib/records";
import { closeScenario, openedScenario, openScenario } from "@/lib/scenario";
import { requireSession } from "@/lib/session";
import { cacheTags } from "@/store/cache";
import { getCompared } from "@/store/household";

import { takeConsoleOutput } from "../../vitest.setup";
import { closeBalances, saveAccount, saveHouse } from "./accounts";
import { importHousehold } from "./household";
import {
  adoptScenario,
  createScenario,
  deleteScenario,
  enterScenario,
  leaveScenario,
  rejectScenario,
} from "./scenarios";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  refresh: vi.fn(),
  updateTag: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: vi.fn() }));
vi.mock(import("@/lib/portfolio-file"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, reweighted: vi.fn(actual.reweighted) };
});
vi.mock("@/lib/scenario", () => ({
  closeScenario: vi.fn(),
  openedScenario: vi.fn(),
  openScenario: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));

const memory = inMemory();
const { db } = memory;

// The household before anything is saved, its plan run to 97.
const longer = { ...blank, ages: { ends: 97 } };

// Why a scenario cannot be laid over a household holding an account the
// scenario's own copy never held, as the merge says it.
const added =
  "The household holds an account that was not in this scenario when it was made, so the scenario cannot be laid over the household; delete the account from the household first, and add it again after if it is still wanted; if this scenario holds it now, redo its changes in a new scenario made from the household instead";

// The reference household's accounts, by name and balance.
const held = namedIn(reference);

standUp(memory, { today });

// What making a scenario the household would leave, as Compare reads it
// and as making it the household answers, and the household's accounts
// after.
interface Laid {
  readonly adopted: Awaited<ReturnType<typeof adoptScenario>>;
  readonly compared: Answer<readonly Named[]> | null | undefined;
  readonly held: readonly Named[];
}

// An account of the household's, or of what making a scenario the
// household would leave, by its name and balance.
type Named = readonly [string, number];

// The household with the account named deleted.
function closing(name: string): (kept: Kept) => Kept {
  return (kept) => ({
    ...kept,
    accounts: kept.accounts.filter((account) => account.name !== name),
  });
}

// What Compare reads making the scenario named the household would
// leave, by each account's name and balance, or why it cannot be laid
// over the household.
async function comparing(
  name: string,
): Promise<Answer<readonly Named[]> | null | undefined> {
  const over = (await getCompared(name))?.over;
  return over?.kind === "saved" ? saved(namedIn(over.value.kept)) : over;
}

// Keeps the household given as the first version of the branch named.
async function keepFirst(scenario: string, household: Kept): Promise<void> {
  await keepAfter(db, { scenario, version: 0 }, household);
}

// What Compare reads for the scenario named, then what making it the
// household answers on the same store, and the household's accounts
// after.
async function laidOver(name: string): Promise<Laid> {
  const compared = await comparing(name);
  const adopted = await adoptScenario(name, await shownNow(name));
  return { adopted, compared, held: namedIn(await latestOf("")) };
}

// The branch's latest version, as the rules read it.
async function latestOf(branch: string): Promise<Kept> {
  return soundKept(upcast((await readLatest(db, branch))?.household)).kept;
}

// Makes a scenario of the name given through New scenario…, from the
// scenario named open or from the household, and leaves the household
// open.
async function make(name: string, from: null | string = null): Promise<void> {
  vi.mocked(openedScenario).mockResolvedValue(from);
  expect(await createScenario(name)).toStrictEqual(saved(name));
  vi.mocked(openedScenario).mockResolvedValue(null);
}

// Each account the household given holds, by its name and balance.
function namedIn({ accounts }: Kept): readonly Named[] {
  return accounts.map(({ balance, name }) => [name, balance]);
}

// The names of the scenarios kept, in order.
async function namesIn(): Promise<readonly string[]> {
  return (await listScenarios(db)).map(({ name }) => name);
}

// The household with an invented account of the name, balance and kind
// given opened under its next id, as a save opens one.
function opening(
  name: string,
  balance: number,
  kind: "cash" | "debt" = "cash",
): (kept: Kept) => Kept {
  return (kept) => ({
    ...kept,
    accounts: [
      ...kept.accounts,
      {
        balance,
        growth: { kind: "fixed", rate: 0.04 },
        id: kept.next,
        kind,
        name,
      },
    ],
    next: kept.next + 1,
  });
}

// The household with the account named holding the balance given, set
// on the twelfth.
function recording(name: string, balance: number): (kept: Kept) => Kept {
  return (kept) => ({
    ...kept,
    accounts: kept.accounts.map((account) =>
      account.name === name
        ? { ...account, balance, setOn: "2026-09-12" }
        : account,
    ),
  });
}

// Keeps the edit given of the branch's latest version as the version
// after it, as a save from a page drawn in it does, so a record it adds
// takes the branch's own next id.
async function save(branch: string, edit: (kept: Kept) => Kept): Promise<void> {
  const latest = await readLatest(db, branch);
  await keepAfter(
    db,
    { scenario: branch, version: latest?.version ?? 0 },
    edit(await latestOf(branch)),
  );
}

// The versions of the household and of the scenario named as they stand,
// as a page drawn now sends them, the scenario's first where none is
// kept.
async function shownNow(
  scenario: string,
): Promise<{ readonly household: number; readonly scenario: number }> {
  const [household, latest] = await Promise.all([
    readLatest(db, ""),
    readLatest(db, scenario),
  ]);
  return { household: household?.version ?? 0, scenario: latest?.version ?? 1 };
}

// The household with an invented gym membership laid under its next id.
function spending(kept: Kept): Kept {
  return {
    ...kept,
    next: kept.next + 1,
    schedule: {
      ...kept.schedule,
      expenses: [
        ...kept.schedule.expenses,
        { ...expenseLines[0], amount: 45, id: kept.next, name: "Gym" },
      ],
    },
  };
}

describe("createScenario", () => {
  it("writes nothing without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(createScenario("Retire early")).rejects.toThrow("redirected");
    expect(await namesIn()).toStrictEqual([]);
    expect(openScenario).not.toHaveBeenCalled();
  });

  it("copies the household open as the first version of a scenario of the name trimmed, its next id 2,000 past the household's, opens it and draws the page again", async () => {
    await keepFirst("", reference);

    expect(await createScenario("  Retire early ")).toStrictEqual(
      saved("Retire early"),
    );
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped({ ...reference, next: 2020 }),
      version: 1,
    });
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(openScenario).toHaveBeenCalledExactlyOnceWith("Retire early");
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  it("copies the note and the year planned a point keeps", async () => {
    const noting = {
      ...reference,
      points: [noted, ...reference.points.slice(1)],
    };
    await keepFirst("", noting);
    await make("Retire early");

    expect((await latestOf("Retire early")).points).toStrictEqual(
      noting.points,
    );
  });

  it("copies the household before anything is saved, as it opens", async () => {
    expect(await createScenario("Retire early")).toStrictEqual(
      saved("Retire early"),
    );
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped({ ...blank, next: 2002 }),
      version: 1,
    });
    expect(await readLatest(db, "")).toBeNull();
  });

  // The household counted on to 20, past the scenario open.
  it("copies the scenario open, not the household, where one is, its next id 2,000 past the highest any branch keeps", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", blank);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, longer);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await createScenario("Retire earlier")).toStrictEqual(
      saved("Retire earlier"),
    );
    expect(await readLatest(db, "Retire earlier")).toStrictEqual({
      household: stamped({ ...longer, next: 2020 }),
      version: 1,
    });
  });

  // The household counted on to 20 and a scenario decided against to an
  // invented 3,000, and premium bonds then saved in a new scenario made
  // from the household.
  it("gives a record saved in a new scenario an id 2,000 past the highest next id any branch keeps, leaving the household's next where it was", async () => {
    await keepFirst("", reference);
    await keepFirst("Move house", { ...reference, next: 3000 });
    await decideScenario(
      db,
      { scenario: "Move house", version: 1 },
      { decision: "rejected", reason: null },
    );

    expect(await createScenario("Retire early")).toStrictEqual(
      saved("Retire early"),
    );

    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(
      await saveAccount(
        null,
        {
          balance: 2500,
          balloon: 0,
          cadence: "month",
          cap: 0,
          contribution: 0,
          funding: "fixed",
          growth: "fixed",
          isDroppable: false,
          kind: "cash",
          name: "Premium bonds",
          owner: null,
          portfolio: null,
          rate: 0.04,
          shares: [],
        },
        null,
      ),
    ).toMatchObject(saved({ id: 5000, name: "Premium bonds" }));
    expect(await latestOf("Retire early")).toMatchObject({ next: 5001 });
    expect(await latestOf("")).toMatchObject({ next: 20 });
  });

  // The household counted on to an invented 997,999, so the first
  // scenario made ends its range on the last id there is, and the next
  // would start past it.
  it("refuses, in the cap's words, a scenario whose ids would start past the cap on ids, and keeps and opens nothing", async () => {
    await keepFirst("", { ...reference, next: 997_999 });

    expect(await createScenario("Retire early")).toStrictEqual(
      saved("Retire early"),
    );
    expect(await latestOf("Retire early")).toMatchObject({ next: 999_999 });

    await expect(createScenario("Retire earlier")).resolves.toStrictEqual(
      refused("A record's id is below 1000000"),
    );
    expect(await namesIn()).toStrictEqual(["Retire early"]);
    expect(openScenario).toHaveBeenCalledExactlyOnceWith("Retire early");
  });

  it("refuses a name a scenario is kept under, decided or not, and writes nothing", async () => {
    await keepFirst("Retire early", blank);

    await expect(createScenario("Retire early")).resolves.toStrictEqual(
      refused("A scenario is kept under that name already, decided or not"),
    );
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped(blank),
      version: 1,
    });
    expect(openScenario).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  // A scenario decided against, open: a new one made from it is how it
  // is changed, so it copies the decided version and keeps no decision.
  it("copies a decided scenario open as a scenario taking edits", async () => {
    await keepFirst("Retire early", longer);
    await decideScenario(
      db,
      { scenario: "Retire early", version: 1 },
      { decision: "rejected", reason: "Too tight in the early years" },
    );
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await createScenario("Retire earlier")).toStrictEqual(
      saved("Retire earlier"),
    );
    expect(await readLatest(db, "Retire earlier")).toStrictEqual({
      household: stamped({ ...longer, next: 2002 }),
      version: 1,
    });
  });

  // Written past the rules, as a household kept before they tightened;
  // and a scenario open in this browser that another tab has dropped.
  it("refuses, in its own words, a household open that breaks a rule or a scenario open no longer kept", async () => {
    await keepFirst("", {
      ...reference,
      accounts: [...reference.accounts, ...reference.accounts],
    });

    expect(await createScenario("Retire early")).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(
        "A record's id is held by no other record",
      ) as unknown,
    });

    vi.mocked(openedScenario).mockResolvedValue("Dropped");

    await expect(createScenario("Retire early")).resolves.toStrictEqual(
      refused("No scenario is kept under that name"),
    );
    expect(await namesIn()).toStrictEqual([]);
    expect(openScenario).not.toHaveBeenCalled();
  });

  it("refuses a name of nothing but space, past forty characters, or holding a control character or line break", async () => {
    await expect(createScenario("   ")).rejects.toThrow(z.ZodError);
    await expect(createScenario("x".repeat(41))).rejects.toThrow(z.ZodError);
    await expect(createScenario("Retire\r\nearly")).rejects.toThrow(z.ZodError);
    await expect(createScenario("Retire\u2028early")).rejects.toThrow(
      z.ZodError,
    );
    expect(await namesIn()).toStrictEqual([]);

    expect(await createScenario("x".repeat(40))).toStrictEqual(
      saved("x".repeat(40)),
    );
  });

  // A store that cannot answer is no rule broken: it stays a failure for
  // the page to report as one.
  it("lets anything but a refusal through as the failure it is, and opens nothing", async () => {
    vi.spyOn(db, "insert").mockImplementation(() => {
      throw new Error("The store is down");
    });

    await expect(createScenario("Retire early")).rejects.toThrow(
      "The store is down",
    );
    expect(openScenario).not.toHaveBeenCalled();
  });
});

describe("enterScenario", () => {
  it("opens a scenario kept, and draws the page again", async () => {
    await keepFirst("Retire early", blank);

    expect(await enterScenario("Retire early")).toStrictEqual(
      saved("Retire early"),
    );
    expect(openScenario).toHaveBeenCalledExactlyOnceWith("Retire early");
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("refuses a name no scenario is kept under, and opens nothing", async () => {
    await keepFirst("", reference);

    await expect(enterScenario("Retire early")).resolves.toStrictEqual(
      refused("No scenario is kept under that name"),
    );
    expect(openScenario).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("opens nothing without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(enterScenario("Retire early")).rejects.toThrow("redirected");
    expect(openScenario).not.toHaveBeenCalled();
  });
});

describe("leaveScenario", () => {
  it("closes the scenario open, and draws the page again", async () => {
    await leaveScenario();

    expect(closeScenario).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("closes nothing without a session", async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(leaveScenario()).rejects.toThrow("redirected");
    expect(closeScenario).not.toHaveBeenCalled();
  });
});

describe("deleteScenario", () => {
  it("drops every version of the scenario, its decision with them, closes it where it is open, and leaves the household and the rest", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", blank);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, longer);
    await decideScenario(
      db,
      { scenario: "Retire early", version: 2 },
      { decision: "rejected", reason: null },
    );
    await keepFirst("Move house", blank);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(await deleteScenario("Retire early")).toStrictEqual(
      saved(undefined),
    );
    expect(await namesIn()).toStrictEqual(["Move house"]);
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(reference),
      version: 1,
    });
    expect(closeScenario).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  it("leaves another scenario open", async () => {
    await keepFirst("Retire early", blank);
    vi.mocked(openedScenario).mockResolvedValue("Move house");

    expect(await deleteScenario("Retire early")).toStrictEqual(
      saved(undefined),
    );
    expect(await namesIn()).toStrictEqual([]);
    expect(closeScenario).not.toHaveBeenCalled();
  });

  it("never drops the household", async () => {
    await keepFirst("", reference);

    await expect(deleteScenario("")).rejects.toThrow(z.ZodError);
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
  });

  it("drops nothing without a session", async () => {
    await keepFirst("Retire early", blank);
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(deleteScenario("Retire early")).rejects.toThrow("redirected");
    expect(await namesIn()).toStrictEqual(["Retire early"]);
  });
});

describe("adoptScenario", () => {
  // The household as it stood when the scenario was made from it, before
  // August's progress point was recorded; the household since, the point
  // recorded and the pension's balance set on the fifteenth; and the
  // scenario since, its plan run to 95 and premium bonds added.
  const branched = { ...reference, points: reference.points.slice(0, -1) };
  const recorded = {
    ...reference,
    accounts: reference.accounts.map((account) =>
      account.id === 6
        ? { ...account, balance: 420_000, setOn: "2026-09-15" }
        : account,
    ),
  };
  const bonds = {
    balance: 5000,
    growth: { kind: "fixed", rate: 0.04 },
    id: 20,
    kind: "cash",
    name: "Premium bonds",
  } as const;
  const planned = {
    ...branched,
    accounts: [...branched.accounts, bonds],
    ages: { ends: 97 },
    next: 21,
  };

  it("keeps the scenario's plan over the household's bookkeeping as the household's next version, keeps the scenario as made the household, closes it and draws the page again", async () => {
    await keepFirst("", branched);
    await keepAfter(db, { scenario: "", version: 1 }, recorded);
    await keepFirst("Retire early", branched);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, planned);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({
        ...planned,
        accounts: [...recorded.accounts, bonds],
        points: reference.points,
      }),
      version: 3,
    });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      decided: {
        decision: "adopted",
        reason: null,
        savedAt: expect.any(Date) as unknown,
      },
      household: stamped(planned),
      version: 3,
    });
    expect(closeScenario).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  // The household's allocation imported again on the 26th of September,
  // after the scenario was made, each category holding an invented £500
  // more, with every account's cash and paid in; and the scenario
  // retargeted from 48% in developed equity and 14% in global bonds to
  // 40% and 22%, on the copy of the file it was made with.
  it("keeps the holdings the household imported since the scenario was made, under the scenario's retargeted shares", async () => {
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    const retargeted = (from: Targets): Targets => ({
      ...from,
      categories: from.categories.map((category) => ({
        ...category,
        share: asked.get(category.id) ?? category.share,
      })),
    });
    const since = {
      categories: targets.categories.map((category) => ({
        ...category,
        value: category.value + 500,
      })),
      importedOn: "2026-09-26",
      portfolios,
    };
    const scenario = { ...reference, targets: retargeted(targets) };
    await keepFirst("", reference);
    await keepAfter(
      db,
      { scenario: "", version: 1 },
      { ...reference, targets: since },
    );
    await keepFirst("Four-day week", reference);
    await keepAfter(db, { scenario: "Four-day week", version: 1 }, scenario);

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({ ...scenario, targets: retargeted(since) }),
      version: 3,
    });
  });

  // One scenario pulling an invented November vintage and a curve the
  // Bank gave on the first of October after it was made, and another
  // made beside it running the plan to 95; the first made the household,
  // then the second.
  it("keeps the newer CMA and curve of the two, the scenario's where it pulled since and the household's where the household did", async () => {
    const pulling = (kept: Kept): Kept => ({
      ...kept,
      cma: {
        latest: {
          ...cma,
          asOf: "2026-10-30",
          vintage: { month: 10, year: 2026 },
        },
        previous: cma,
      },
      curve: {
        asOf: "2026-10-01",
        implied: { 5: 0.0331, 10: 0.0327, 20: 0.0322, 30: 0.0318 },
      },
    });
    await keepFirst("", reference);
    await keepFirst("Later pulls", reference);
    await save("Later pulls", pulling);
    await keepFirst("Plan to 95", reference);
    await save("Plan to 95", (kept) => ({ ...kept, ages: { ends: 95 } }));

    expect(
      await adoptScenario("Later pulls", await shownNow("Later pulls")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(pulling(reference)),
      version: 2,
    });
    expect(
      await adoptScenario("Plan to 95", await shownNow("Plan to 95")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({ ...pulling(reference), ages: { ends: 95 } }),
      version: 3,
    });
  });

  // Made the household once, then asked again, as from a tab drawn
  // before the first; and a scenario decided against, made the
  // household after all.
  it("refuses a scenario made the household already, and makes one decided against the household", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", { ...reference, ages: { ends: 97 } });
    await keepFirst("Move house", { ...reference, ages: { ends: 92 } });
    await decideScenario(
      db,
      { scenario: "Move house", version: 1 },
      { decision: "rejected", reason: "Too tight in the early years" },
    );

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).resolves.toStrictEqual(
      refused("This scenario was made the household already"),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });

    expect(
      await adoptScenario("Move house", await shownNow("Move house")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toMatchObject({
      household: { ages: { ends: 92 } },
      version: 3,
    });
    expect(await readLatest(db, "Move house")).toMatchObject({
      decided: { decision: "adopted", reason: null },
      version: 3,
    });
  });

  // A cash ISA opened in the household after the scenario was made, which
  // the household gave the id the scenario gave its premium bonds; then
  // closed again, the household's next id staying where the ISA moved it.
  it("refuses to adopt over an account the household added since the scenario was made, until it is taken out", async () => {
    await keepFirst("", branched);
    await keepAfter(
      db,
      { scenario: "", version: 1 },
      {
        ...recorded,
        accounts: [
          ...recorded.accounts,
          { ...bonds, balance: 40_000, name: "Cash ISA" },
        ],
        next: 21,
      },
    );
    await keepFirst("Retire early", branched);
    await keepAfter(db, { scenario: "Retire early", version: 1 }, planned);

    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).resolves.toStrictEqual(
      refused(
        "The household holds an account that was not in this scenario when it was made, so the scenario cannot be laid over the household; delete the account from the household first, and add it again after if it is still wanted; if this scenario holds it now, redo its changes in a new scenario made from the household instead",
      ),
    );
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });
    expect(await namesIn()).toStrictEqual(["Retire early"]);

    await keepAfter(
      db,
      { scenario: "", version: 2 },
      { ...recorded, next: 21 },
    );

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({
        ...planned,
        accounts: [...recorded.accounts, bonds],
        points: reference.points,
      }),
      version: 4,
    });
  });

  // An account opened in the household since the scenario was made and
  // closed again, while the scenario added nothing: an id is never given
  // out twice, so the household's next id is the one kept.
  it("gives the merged household's next record the higher of the two ids", async () => {
    await keepFirst("", reference);
    await keepAfter(
      db,
      { scenario: "", version: 1 },
      {
        ...reference,
        accounts: [
          ...reference.accounts,
          { ...bonds, balance: 40_000, name: "Cash ISA" },
        ],
        next: 21,
      },
    );
    await keepAfter(
      db,
      { scenario: "", version: 2 },
      { ...reference, next: 21 },
    );
    await keepFirst("Retire early", reference);

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({ ...reference, next: 21 }),
      version: 4,
    });
  });

  // The copy the scenario was made from lists an account twice, as a
  // version kept before a rule tightened would break it, while the
  // scenario since and the household are sound.
  it("reads the copy the scenario was made from for its accounts alone, so a rule it breaks refuses nothing", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", {
      ...reference,
      accounts: [...reference.accounts, ...reference.accounts.slice(0, 1)],
    });
    await keepAfter(db, { scenario: "Retire early", version: 1 }, planned);

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({
        ...planned,
        accounts: [...reference.accounts, bonds],
        points: reference.points,
      }),
      version: 2,
    });
  });

  // The home's mortgage in two sub-accounts, the first, 21, owing
  // £234,670 at 4.85% and the second, 23, £100,000 at 4.2%; the
  // scenario takes the first away, and the household then reads the
  // second at £99,460. The second is laid over by its own id, so it
  // carries the household's balance at its own rate, with its own
  // payments, and the first is gone with its payments.
  it("lays a sub-account the scenario kept over its own loan, and keeps none it took away", async () => {
    const second = { balance: 100000, loan: null, payment: 540, rate: 0.042 };
    await keepFirst("", reference);
    await saveHouse(
      null,
      { ...homeValues, parts: [{ ...homePart, balance: 234670 }, second] },
      null,
    );
    const { accounts } = soundKept(
      upcast((await readLatest(db, ""))?.household),
    ).household;
    await createScenario("Retire early");
    vi.mocked(openedScenario).mockResolvedValue("Retire early");
    await saveHouse(
      20,
      { ...homeValues, parts: [{ ...second, loan: 23 }] },
      {
        asset: found(accounts, 20, "account"),
        loans: accounts.filter(({ secures }) => secures === 20),
      },
    );
    vi.mocked(openedScenario).mockResolvedValue(null);
    await closeBalances({
      asOf: reference.asOf,
      balances: [{ balance: -99_460, id: 23 }],
    });

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toMatchObject({
      household: {
        accounts: [
          ...reference.accounts,
          { id: 20 },
          { balance: -99_460, growth: { rate: 0.042 }, id: 23 },
        ],
        schedule: {
          expenses: [
            ...reference.schedule.expenses,
            { amount: 540, id: 24, pays: 23 },
          ],
        },
      },
    });
  });

  // The scenario turned the current account into an overdraft owing a
  // thousand pounds, while the household still holds the account's
  // £16,900 in credit, which no debt can carry.
  it("refuses a merge that breaks a rule, in its words, and keeps both as they were", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", {
      ...reference,
      accounts: reference.accounts.map((account) =>
        account.id === 3
          ? { ...account, balance: -1000, kind: "debt" as const }
          : account,
      ),
    });

    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).resolves.toStrictEqual(refused("A debt's balance is nothing or less"));
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(await namesIn()).toStrictEqual(["Retire early"]);
  });

  // An edit saved to the scenario after the adoption read it, as from
  // another tab, lands while the adoption writes the household.
  it("stands when a save reached the scenario since it was read, which is left undecided and answered as saved", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", reference);
    vi.mocked(openedScenario).mockResolvedValue("Retire early");
    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert").mockImplementationOnce((table) => {
      void keepAfter(
        db,
        { scenario: "Retire early", version: 1 },
        { ...reference, ages: { ends: 97 } },
      );
      return insert(table);
    });

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: false, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(reference),
      version: 2,
    });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped({ ...reference, ages: { ends: 97 } }),
      version: 2,
    });
    expect(closeScenario).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // The store fails once the household is written, as a network failure
  // would, before the decision is kept: a fault rather than the race, so
  // it is logged.
  it("stands when the decision fails after the household is written, answers as saved and logs the failure", async () => {
    const later = { ...reference, ages: { ends: 97 } };
    await keepFirst("", reference);
    await keepFirst("Retire early", later);
    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce(() => {
        throw new Error("The store is down");
      });

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: false, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(later),
      version: 2,
    });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped(later),
      version: 1,
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([
      expect.stringMatching(
        /^console\.error: A scenario was made the household, but its decision could not be kept Error: The store is down/u,
      ),
    ]);
  });

  it("keeps it as the household's first version before anything is, and leaves the household open", async () => {
    await keepFirst("Retire early", longer);

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped(longer),
      version: 1,
    });
    expect(closeScenario).not.toHaveBeenCalled();
  });

  it("refuses a name no scenario is kept under, and writes nothing", async () => {
    await keepFirst("", reference);

    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).resolves.toStrictEqual(refused("No scenario is kept under that name"));
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  // Written past the rules, as a scenario kept before they tightened.
  it("refuses a scenario that breaks a rule, in its words, and keeps both as they were", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", {
      ...reference,
      accounts: [...reference.accounts, ...reference.accounts],
    });

    expect(
      await adoptScenario("Retire early", await shownNow("Retire early")),
    ).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(
        "A record's id is held by no other record",
      ) as unknown,
    });
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(await namesIn()).toStrictEqual(["Retire early"]);
  });

  // Written raw, since a save stamps this app's shape: each side as a
  // version a newer app kept, read once that app is rolled back.
  it("carries both sides through the chain, refusing either a newer app kept in its words", async () => {
    const newer = { ...reference, shape: currentShape + 1 };
    await db.insert(householdVersions).values([
      { household: newer, scenario: "Retire early", version: 1 },
      { household: reference, scenario: "Move house", version: 1 },
      { household: newer, scenario: "", version: 1 },
    ]);

    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).resolves.toStrictEqual(
      refused("This household was saved by a newer app than this one"),
    );
    await expect(
      adoptScenario("Move house", await shownNow("Move house")),
    ).resolves.toStrictEqual(
      refused("This household was saved by a newer app than this one"),
    );
    expect(await namesIn()).toStrictEqual(["Move house", "Retire early"]);
  });

  // Two scenarios adopted at once: both read the household's first
  // version before either writes, so the second to write is from a
  // household that is gone by then, and its scenario is kept.
  it("refuses an adoption the household changed under after it was read, and keeps the scenario", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", { ...reference, ages: { ends: 97 } });
    await keepFirst("Move house", { ...reference, ages: { ends: 92 } });

    const retiring = await shownNow("Retire early");
    const moving = await shownNow("Move house");
    const adoptions: PromiseSettledResult<
      Awaited<ReturnType<typeof adoptScenario>>
    >[] = await Promise.allSettled([
      adoptScenario("Retire early", retiring),
      adoptScenario("Move house", moving),
    ]);

    expect(adoptions).toStrictEqual([
      {
        status: "fulfilled",
        value: saved({ isDecided: true, isPortfolioSynced: true }),
      },
      {
        status: "fulfilled",
        value: refused(
          "The household changed while this was being saved, so nothing was",
        ),
      },
    ]);
    expect(await readLatest(db, "")).toStrictEqual({
      household: stamped({ ...reference, ages: { ends: 97 } }),
      version: 2,
    });
    expect(await readLatest(db, "Move house")).toStrictEqual({
      household: stamped({ ...reference, ages: { ends: 92 } }),
      version: 1,
    });
  });

  it("keeps the reason given with the decision, trimmed, and none for a blank one", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", { ...reference, ages: { ends: 97 } });
    await keepFirst("Move house", { ...reference, ages: { ends: 92 } });

    expect(
      await adoptScenario(
        "Retire early",
        await shownNow("Retire early"),
        "  Fridays are worth it ",
      ),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "Retire early")).toMatchObject({
      decided: { decision: "adopted", reason: "Fridays are worth it" },
    });

    expect(
      await adoptScenario("Move house", await shownNow("Move house"), "   "),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatest(db, "Move house")).toMatchObject({
      decided: { decision: "adopted", reason: null },
    });
  });

  // A reason past 200 characters, and one holding a line break, as a
  // post the field would never send.
  it("refuses a reason past its length or holding a line break, and writes nothing", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", { ...reference, ages: { ends: 97 } });
    const shown = await shownNow("Retire early");

    for (const reason of ["x".repeat(201), "Too tight\nearly on"]) {
      await expect(
        adoptScenario("Retire early", shown, reason),
      ).resolves.toStrictEqual(
        refused("A reason is one line of up to 200 characters"),
      );
    }
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });

    expect(
      await adoptScenario("Retire early", shown, "x".repeat(200)),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
  });

  // A page drawn before a month was closed on the household, and one
  // drawn before an edit was saved to the scenario.
  it("refuses as stale a decision from a page drawn before the household or the scenario moved, and draws the page again", async () => {
    await keepFirst("", reference);
    await keepFirst("Retire early", { ...reference, ages: { ends: 97 } });
    const shown = await shownNow("Retire early");
    await keepAfter(db, { scenario: "", version: 1 }, reference);

    await expect(
      adoptScenario("Retire early", shown, "Fridays are worth it"),
    ).resolves.toStrictEqual(
      refused(
        "The household changed while this was being decided, so nothing was",
      ),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    vi.mocked(updateTag).mockClear();

    await keepAfter(
      db,
      { scenario: "Retire early", version: 1 },
      { ...reference, ages: { ends: 96 } },
    );

    await expect(
      adoptScenario("Retire early", { ...shown, household: 2 }),
    ).resolves.toStrictEqual(
      refused(
        "The scenario changed while this was being decided, so nothing was",
      ),
    );
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });
    expect(await readLatest(db, "Retire early")).toStrictEqual({
      household: stamped({ ...reference, ages: { ends: 96 } }),
      version: 2,
    });
  });

  it("fails on versions no page could have been drawn from", async () => {
    await keepFirst("Retire early", blank);

    await expect(
      adoptScenario("Retire early", { household: -1, scenario: 1 }),
    ).rejects.toThrow(z.ZodError);
    await expect(
      adoptScenario("Retire early", { household: 0, scenario: 0 }),
    ).rejects.toThrow(z.ZodError);
  });

  it("writes nothing without a session", async () => {
    await keepFirst("Retire early", blank);
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(
      adoptScenario("Retire early", { household: 0, scenario: 1 }),
    ).rejects.toThrow("redirected");
    expect(await readLatest(db, "")).toBeNull();
    expect(await namesIn()).toStrictEqual(["Retire early"]);
  });

  it("lets anything but a refusal through as the failure it is, and keeps the scenario", async () => {
    await keepFirst("Retire early", blank);
    vi.spyOn(db, "insert").mockImplementation(() => {
      throw new Error("The store is down");
    });

    await expect(
      adoptScenario("Retire early", await shownNow("Retire early")),
    ).rejects.toThrow("The store is down");
    expect(await namesIn()).toStrictEqual(["Retire early"]);
  });

  // Shares reweighted in the scenario that do not divide cleanly into
  // hundredths of a per cent: a third split equally across the three
  // bond categories.
  it("reweights the stored portfolio file in place when adopting a retargeted scenario, aligning household shares to the rounded weights written", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 1 / 9],
      ["Asset Allocation/Bonds/Index-linked gilts", 1 / 9],
      ["Asset Allocation/Bonds/Short-dated gilts", 1 / 9],
      [
        "Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK",
        1 - 1 / 3 - 0.12 - 0.12 - 0.08,
      ],
    ]);
    const retargeted = {
      ...targets,
      categories: targets.categories.map((category) => ({
        ...category,
        share: asked.get(category.id) ?? category.share,
      })),
    };
    const since: Targets = {
      categories: targets.categories.map((category) => ({
        ...category,
        value: category.value + 250,
      })),
      importedOn: "2026-09-26",
      portfolios,
    };
    await keepFirst("", { ...reference, targets: since });
    await keepFirst("Third bonds", reference);
    await keepAfter(
      db,
      { scenario: "Third bonds", version: 1 },
      { ...reference, targets: retargeted },
    );

    expect(
      await adoptScenario("Third bonds", await shownNow("Third bonds")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));

    const stored = await readLatestPortfolio(db);
    expect(stored?.version).toBe(2);
    expect(stored?.fileName).toBe("plan.portfolio");
    const expectedWritten = reweighted(
      file,
      new Map(retargeted.categories.map(({ id, share }) => [id, share])),
    );
    const expectedTargets = readTargets(expectedWritten);
    const expectedShares = new Map(
      expectedTargets.map(({ id, share }) => [id, share]),
    );
    expect(readTargets(stored?.content ?? new Uint8Array())).toStrictEqual(
      expectedTargets,
    );
    expect(await latestOf("")).toMatchObject({
      targets: {
        ...since,
        categories: since.categories.map((category) => ({
          ...category,
          share: expectedShares.get(category.id) ?? category.share,
        })),
      },
    });
    expect(updateTag).toHaveBeenCalledTimes(3);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.portfolio);
    expect(updateTag).toHaveBeenNthCalledWith(3, cacheTags.scenarios);
  });

  // Adopted before any household is kept, with an extra 0% category
  // absent from the stored file and a 0% file category absent from the
  // scenario.
  it("reweights the stored portfolio file when adopting before any household exists, keeping extra 0% categories intact", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    const cashReserve = {
      accounts: [],
      classes: ["Bonds"],
      id: "Asset Allocation/Bonds/Cash reserve",
      isImplemented: false,
      name: "Cash reserve",
      share: 0,
      value: 0,
    };
    const scenarioTargets: Targets = {
      ...targets,
      categories: [
        ...targets.categories
          .filter(
            ({ id }) => id !== "Asset Allocation/Equity/Developed/FTSE USA",
          )
          .map((category) => ({
            ...category,
            share: asked.get(category.id) ?? category.share,
          })),
        cashReserve,
      ],
    };
    await keepFirst("Fresh plan", { ...reference, targets: scenarioTargets });

    expect(
      await adoptScenario("Fresh plan", { household: 0, scenario: 1 }),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));

    const stored = await readLatestPortfolio(db);
    expect(stored?.version).toBe(2);
    const expectedTargets = readTargets(
      reweighted(
        file,
        new Map(scenarioTargets.categories.map(({ id, share }) => [id, share])),
      ),
    );
    const expectedShares = new Map(
      expectedTargets.map(({ id, share }) => [id, share]),
    );
    expect(readTargets(stored?.content ?? new Uint8Array())).toStrictEqual(
      expectedTargets,
    );
    expect(await latestOf("")).toMatchObject({
      targets: {
        ...scenarioTargets,
        categories: scenarioTargets.categories.map((category) => ({
          ...category,
          share: expectedShares.get(category.id) ?? category.share,
        })),
      },
    });
    expect(updateTag).toHaveBeenCalledTimes(3);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.portfolio);
    expect(updateTag).toHaveBeenNthCalledWith(3, cacheTags.scenarios);
  });

  it("leaves the stored portfolio file untouched when the adopted scenario keeps the same target shares", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    const withoutZeroCategory: Kept = {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.filter(
          ({ id }) => id !== "Asset Allocation/Equity/Developed/FTSE USA",
        ),
      },
    };
    await keepFirst("", withoutZeroCategory);
    await keepFirst("Plan to 95", {
      ...withoutZeroCategory,
      ages: { ends: 95 },
    });

    expect(
      await adoptScenario("Plan to 95", await shownNow("Plan to 95")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: file,
      version: 1,
    });
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  it("aligns shares within 1e-9 of the stored portfolio file to exact stored floats without rewriting it so strict target equality stays true", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    const live = readPortfolioTargets(file);
    const liveTargets: Targets = {
      categories: live.categories,
      importedOn: "2026-09-26",
      portfolios: live.portfolios,
    };
    const [first, second, ...rest] = live.categories;
    const perturbedTargets: Targets = {
      ...liveTargets,
      categories:
        first !== undefined && second !== undefined
          ? [
              { ...first, share: first.share + 5e-10 },
              { ...second, share: second.share - 5e-10 },
              ...rest,
            ]
          : live.categories,
    };
    expect(areTargetsEquivalent(perturbedTargets, live)).toBe(false);

    await keepFirst("", { ...reference, targets: liveTargets });
    await keepFirst("Float close", { ...reference, targets: perturbedTargets });

    expect(
      await adoptScenario("Float close", await shownNow("Float close")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: file,
      version: 1,
    });
    expect(areTargetsEquivalent((await latestOf("")).targets, live)).toBe(true);
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  it("adopts without rewriting the portfolio file and reports isPortfolioSynced false when it has no Asset Allocation taxonomy or is missing a positive-share category", async () => {
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    const retargeted: Targets = {
      ...targets,
      categories: targets.categories.map((category) => ({
        ...category,
        share: asked.get(category.id) ?? category.share,
      })),
    };
    const withoutTaxonomy = portfolioFile(clientOf([]));
    await keepPortfolioAfter(db, 0, {
      content: withoutTaxonomy,
      fileName: "plain.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("No taxonomy", { ...reference, targets: retargeted });

    expect(
      await adoptScenario("No taxonomy", await shownNow("No taxonomy")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: withoutTaxonomy,
      version: 1,
    });
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    vi.mocked(updateTag).mockClear();

    const missingCategories = samplePortfolioFile();
    await keepPortfolioAfter(db, 1, {
      content: missingCategories,
      fileName: "northstar.portfolio",
    });
    await keepFirst("Missing category", { ...reference, targets: retargeted });

    expect(
      await adoptScenario(
        "Missing category",
        await shownNow("Missing category"),
      ),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: missingCategories,
      version: 2,
    });
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  // Reweighting crossing the 4 MB ceiling is skipped without blocking
  // adoption and reported as unsynced.
  it("adopts without rewriting the portfolio file and reports isPortfolioSynced false when the reweighted file would exceed 4 MB", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "large.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Large file", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });
    vi.mocked(reweighted).mockClear();
    vi.mocked(reweighted).mockReturnValueOnce(
      new Uint8Array(maxPortfolioBytes + 1),
    );

    expect(
      await adoptScenario("Large file", await shownNow("Large file")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(reweighted).toHaveBeenCalledOnce();
    expect((await readLatestPortfolio(db))?.version).toBe(1);
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  // Another portfolio edit adds a cash account before the adoption's
  // first portfolio write lands, so the stale write retries once over
  // the newer file and keeps both changes.
  it("retries once on a concurrent portfolio edit and applies the adopted weights to the latest file", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const concurrent = appendAccount(
      file,
      { currency: "GBP", kind: "cash", name: "Concurrent cash" },
      { uuid: () => "cash-concurrent" },
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce((table) => {
        void insert(portfolioFiles)
          .values({
            content: concurrent.content,
            fileName: "plan.portfolio",
            savedAt: today,
            version: 2,
          })
          .execute();
        return insert(table);
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));

    const stored = await readLatestPortfolio(db);
    expect(stored?.version).toBe(3);
    expect(
      readPortfolioSnapshot(
        stored?.content ?? new Uint8Array(),
        "plan.portfolio",
      ).cashAccounts.map(({ name }) => name),
    ).toContain("Concurrent cash");
    const expectedTargets = readTargets(
      reweighted(
        concurrent.content,
        new Map(
          targets.categories.map(({ id, share }) => [
            id,
            asked.get(id) ?? share,
          ]),
        ),
      ),
    );
    expect(readTargets(stored?.content ?? new Uint8Array())).toStrictEqual(
      expectedTargets,
    );
    expect(updateTag).toHaveBeenCalledTimes(3);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.portfolio);
    expect(updateTag).toHaveBeenNthCalledWith(3, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // A concurrent portfolio edit already wrote the exact adopted shares
  // before this adoption's write lands, so the stale retry recognises
  // convergence and answers isPortfolioSynced true without an extra
  // write.
  it("reports isPortfolioSynced true without an extra portfolio write when the retry finds the concurrent file already converged", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    const converged = reweighted(
      file,
      new Map(
        targets.categories.map(({ id, share }) => [id, asked.get(id) ?? share]),
      ),
    );
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce((table) => {
        void insert(portfolioFiles)
          .values({
            content: converged,
            fileName: "plan.portfolio",
            savedAt: today,
            version: 2,
          })
          .execute();
        return insert(table);
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: converged,
      version: 2,
    });
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // A concurrent portfolio edit replaces the file with a taxonomy-less
  // one before the adoption's write lands, so the single retry finds it
  // incompatible and answers isPortfolioSynced false without logging.
  it("reports isPortfolioSynced false without logging when the portfolio retry finds an incompatible file", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const incompatible = portfolioFile(clientOf([]));
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce((table) => {
        void insert(portfolioFiles)
          .values({
            content: incompatible,
            fileName: "plain.portfolio",
            savedAt: today,
            version: 2,
          })
          .execute();
        return insert(table);
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(await readLatestPortfolio(db)).toMatchObject({
      content: incompatible,
      version: 2,
    });
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // All portfolio rows vanish before the adoption's write lands, so the
  // stale write retries and sees no stored file.
  it("reports isPortfolioSynced false without logging when the portfolio file is gone on retry", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce((table) => {
        void db
          .execute(
            sql`DO $$ BEGIN SET LOCAL session_replication_role = replica; DELETE FROM portfolio_files; END $$`,
          )
          .then(() => undefined);
        return insert(table);
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(await readLatestPortfolio(db)).toBeNull();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // Two concurrent portfolio edits race both the first attempt and the
  // single retry.
  it("reports isPortfolioSynced false without logging when the portfolio retry also hits a stale write", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const firstRace = appendAccount(
      file,
      { currency: "GBP", kind: "cash", name: "Race one" },
      { uuid: () => "cash-race-1" },
    );
    const secondRace = appendAccount(
      firstRace.content,
      { currency: "GBP", kind: "cash", name: "Race two" },
      { uuid: () => "cash-race-2" },
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce((table) => {
        void insert(portfolioFiles)
          .values({
            content: firstRace.content,
            fileName: "plan.portfolio",
            savedAt: today,
            version: 2,
          })
          .execute();
        return insert(table);
      })
      .mockImplementationOnce((table) => {
        void insert(portfolioFiles)
          .values({
            content: secondRace.content,
            fileName: "plan.portfolio",
            savedAt: today,
            version: 3,
          })
          .execute();
        return insert(table);
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect((await readLatestPortfolio(db))?.version).toBe(3);
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([]);
  });

  // The store fails on the secondary portfolio write after the
  // household itself has committed: adoption stands, decision is kept,
  // and the unexpected error is logged.
  it("stands when updating the portfolio file fails unexpectedly after the household is written, logging the failure", async () => {
    const file = portfolioFile(
      clientOf([["Asset Allocation", portfolioReference]]),
    );
    const asked = new Map([
      ["Asset Allocation/Bonds/Global bonds, hedged", 0.22],
      ["Asset Allocation/Equity/Developed/FTSE Global All Cap ex-UK", 0.4],
    ]);
    await keepPortfolioAfter(db, 0, {
      content: file,
      fileName: "plan.portfolio",
    });
    await keepFirst("", reference);
    await keepFirst("Four-day week", {
      ...reference,
      targets: {
        ...targets,
        categories: targets.categories.map((category) => ({
          ...category,
          share: asked.get(category.id) ?? category.share,
        })),
      },
    });

    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce(() => {
        throw new Error("The portfolio store is down");
      });

    expect(
      await adoptScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: false }));
    expect(await readLatest(db, "")).toMatchObject({ version: 2 });
    expect(await readLatest(db, "Four-day week")).toMatchObject({
      decided: { decision: "adopted" },
      version: 2,
    });
    expect((await readLatestPortfolio(db))?.version).toBe(1);
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    expect(takeConsoleOutput()).toStrictEqual([
      expect.stringMatching(
        /^console\.error: A scenario was made the household, but the portfolio file's target weights could not be updated Error: The portfolio store is down/u,
      ),
    ]);
  });
});

describe("rejectScenario", () => {
  it("keeps the scenario as decided against, with the reason given, closes it where it is open and leaves the household", async () => {
    await keepFirst("", reference);
    await keepFirst("Four-day week", { ...reference, ages: { ends: 97 } });
    vi.mocked(openedScenario).mockResolvedValue("Four-day week");

    expect(
      await rejectScenario(
        "Four-day week",
        await shownNow("Four-day week"),
        " Too tight in the early years ",
      ),
    ).toStrictEqual(saved(undefined));
    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      decided: {
        decision: "rejected",
        reason: "Too tight in the early years",
        savedAt: expect.any(Date) as unknown,
      },
      household: stamped({ ...reference, ages: { ends: 97 } }),
      version: 2,
    });
    expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    expect(closeScenario).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
  });

  // Written past the rules, as a scenario kept before they tightened,
  // with no household kept, and decided against with no reason.
  it("decides against a scenario the rules refuse, and leaves another open", async () => {
    await keepFirst("Four-day week", {
      ...reference,
      accounts: [...reference.accounts, ...reference.accounts],
    });
    vi.mocked(openedScenario).mockResolvedValue("Bonds sooner");

    expect(
      await rejectScenario("Four-day week", await shownNow("Four-day week")),
    ).toStrictEqual(saved(undefined));
    expect(await readLatest(db, "Four-day week")).toMatchObject({
      decided: { decision: "rejected", reason: null },
      version: 2,
    });
    expect(closeScenario).not.toHaveBeenCalled();
  });

  it("refuses a scenario not kept, or decided already, and writes nothing", async () => {
    await keepFirst("Four-day week", blank);
    await decideScenario(
      db,
      { scenario: "Four-day week", version: 1 },
      { decision: "adopted", reason: null },
    );

    await expect(
      rejectScenario("Bonds sooner", { household: 0, scenario: 1 }),
    ).resolves.toStrictEqual(refused("No scenario is kept under that name"));
    await expect(
      rejectScenario("Four-day week", await shownNow("Four-day week")),
    ).resolves.toStrictEqual(refused("This scenario is decided already"));
    expect(await readLatest(db, "Four-day week")).toMatchObject({
      decided: { decision: "adopted" },
      version: 2,
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("refuses as stale, or a reason past its length, and writes nothing", async () => {
    await keepFirst("", reference);
    await keepFirst("Four-day week", reference);
    const shown = await shownNow("Four-day week");
    await keepAfter(db, { scenario: "Four-day week", version: 1 }, blank);

    await expect(rejectScenario("Four-day week", shown)).resolves.toStrictEqual(
      refused(
        "The scenario changed while this was being decided, so nothing was",
      ),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(updateTag).toHaveBeenCalledTimes(2);
    expect(updateTag).toHaveBeenNthCalledWith(1, cacheTags.household);
    expect(updateTag).toHaveBeenNthCalledWith(2, cacheTags.scenarios);
    vi.mocked(updateTag).mockClear();
    await expect(
      rejectScenario(
        "Four-day week",
        { ...shown, scenario: 2 },
        "x".repeat(201),
      ),
    ).resolves.toStrictEqual(
      refused("A reason is one line of up to 200 characters"),
    );
    expect(updateTag).not.toHaveBeenCalled();
    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      household: stamped(blank),
      version: 2,
    });
  });

  // An edit saved to the scenario after the decision read it, as from
  // another tab, lands first.
  it("refuses a decision a save reached the scenario before, and keeps the save", async () => {
    await keepFirst("Four-day week", reference);
    const shown = await shownNow("Four-day week");
    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert").mockImplementationOnce((table) => {
      void keepAfter(db, { scenario: "Four-day week", version: 1 }, blank);
      return insert(table);
    });

    await expect(rejectScenario("Four-day week", shown)).resolves.toStrictEqual(
      refused(
        "The scenario changed while this was being decided, so nothing was",
      ),
    );
    expect(await readLatest(db, "Four-day week")).toStrictEqual({
      household: stamped(blank),
      version: 2,
    });
  });

  it("lets anything but a refusal through as the failure it is", async () => {
    await keepFirst("Four-day week", blank);
    const shown = await shownNow("Four-day week");
    vi.spyOn(db, "insert").mockImplementation(() => {
      throw new Error("The store is down");
    });

    await expect(rejectScenario("Four-day week", shown)).rejects.toThrow(
      "The store is down",
    );
    expect(closeScenario).not.toHaveBeenCalled();
  });

  it("writes nothing without a session", async () => {
    await keepFirst("Four-day week", blank);
    vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

    await expect(
      rejectScenario("Four-day week", { household: 0, scenario: 1 }),
    ).rejects.toThrow("redirected");
    expect(await readLatest(db, "Four-day week")).toMatchObject({ version: 1 });
  });
});

describe("a scenario made from the household or another", () => {
  // A cash ISA opened in the household after a scenario was made from
  // it.
  it("refuses, in Compare and in making it the household, a scenario made from the household once the household opens an account", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("", opening("Cash ISA", 9000));

    expect(await laidOver("Parent")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Cash ISA", 9000]],
    });
  });

  // A gym membership added to one parent left open and to another then
  // decided against, a cash ISA opened in the household after, and a
  // child made from each parent: each child's copy is its parent's,
  // which never held the ISA.
  it("refuses a child of a scenario open or decided against once the household holds an account its parent never held", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await make("Rejected parent");
    await save("Parent", spending);
    await save("Rejected parent", spending);
    expect(
      await rejectScenario(
        "Rejected parent",
        await shownNow("Rejected parent"),
      ),
    ).toStrictEqual(saved(undefined));
    await save("", opening("Cash ISA", 9000));
    await make("Child", "Parent");
    await make("Rejected parent's child", "Rejected parent");

    for (const child of ["Child", "Rejected parent's child"]) {
      expect(await laidOver(child)).toStrictEqual({
        adopted: refused(added),
        compared: refused(added),
        held: [...held, ["Cash ISA", 9000]],
      });
    }
  });

  // Premium bonds opened in a parent, two variants made from it while
  // it is open, the first made the household, and the bonds' balance
  // then recorded in the household.
  it("lays a sibling over the household once the other is made the household, the parent's account at the household's balance", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    await make("Variant A", "Parent");
    await make("Variant B", "Parent");
    expect(
      await adoptScenario("Variant A", await shownNow("Variant A")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await save("", recording("Premium bonds", 4100));
    const after = [...held, ["Premium bonds", 4100]];

    expect(await laidOver("Variant B")).toStrictEqual({
      adopted: saved({ isDecided: true, isPortfolioSynced: true }),
      compared: saved(after),
      held: after,
    });
  });

  // Premium bonds opened in a parent, a child made from it, the parent
  // then made the household, and the bonds' balance recorded there.
  it("lays a child over the household once its parent is made the household after it", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    await make("Child", "Parent");
    expect(
      await adoptScenario("Parent", await shownNow("Parent")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await save("", recording("Premium bonds", 4100));
    const after = [...held, ["Premium bonds", 4100]];

    expect(await laidOver("Child")).toStrictEqual({
      adopted: saved({ isDecided: true, isPortfolioSynced: true }),
      compared: saved(after),
      held: after,
    });
  });

  // Premium bonds opened in a parent made the household as the store
  // fails before its decision is kept, so the parent reads as open; a
  // child made from it then; and a cash ISA opened in the household
  // after.
  it("lays a child over the household where its parent's decision failed to be kept, and refuses it once the household opens an account", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    const insert = db.insert.bind(db);
    vi.spyOn(db, "insert")
      .mockImplementationOnce((table) => insert(table))
      .mockImplementationOnce(() => {
        throw new Error("The store is down");
      });
    expect(
      await adoptScenario("Parent", await shownNow("Parent")),
    ).toStrictEqual(saved({ isDecided: false, isPortfolioSynced: true }));
    expect(takeConsoleOutput()).toStrictEqual([
      expect.stringMatching(
        /^console\.error: A scenario was made the household, but its decision could not be kept/u,
      ),
    ]);
    await make("Child", "Parent");

    expect(await comparing("Child")).toStrictEqual(
      saved([...held, ["Premium bonds", 4000]]),
    );

    await save("", opening("Cash ISA", 9000));

    expect(await laidOver("Child")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000], ["Cash ISA", 9000]],
    });
  });

  // Two scenarios made from the household with a gym membership added
  // there between them, and the first opening bonds and made the
  // household: the second's copy never held the bonds.
  it("refuses a scenario once another made the household brings in an account its copy never held", async () => {
    await keepFirst("", reference);
    await make("Bonds sooner");
    await save("", spending);
    await make("Four-day week");
    await save("Bonds sooner", opening("Bonds", 5000));
    expect(
      await adoptScenario("Bonds sooner", await shownNow("Bonds sooner")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));

    expect(await laidOver("Four-day week")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Bonds", 5000]],
    });
  });

  // Premium bonds opened in a parent made the household, a child made
  // from it after, and a cash ISA then opened in the household.
  it("lays a child of a scenario made the household over it, and refuses it once the household opens an account", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    expect(
      await adoptScenario("Parent", await shownNow("Parent")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await make("Child", "Parent");

    expect(await comparing("Child")).toStrictEqual(
      saved([...held, ["Premium bonds", 4000]]),
    );

    await save("", opening("Cash ISA", 9000));

    expect(await laidOver("Child")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000], ["Cash ISA", 9000]],
    });
  });

  // A gym membership added to one parent left open and to another then
  // decided against, a child made from each adding a line of its own, a
  // cash ISA opened in the household, and a grandchild made from each
  // child after.
  it("refuses a grandchild through a scenario open or decided against once the household holds an account the line never held", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await make("Rejected parent");
    await save("Parent", spending);
    await save("Rejected parent", spending);
    expect(
      await rejectScenario(
        "Rejected parent",
        await shownNow("Rejected parent"),
      ),
    ).toStrictEqual(saved(undefined));
    await make("Child", "Parent");
    await make("Rejected parent's child", "Rejected parent");
    await save("Child", spending);
    await save("Rejected parent's child", spending);
    await save("", opening("Cash ISA", 9000));
    await make("Grandchild", "Child");
    await make("Rejected parent's grandchild", "Rejected parent's child");

    for (const grandchild of ["Grandchild", "Rejected parent's grandchild"]) {
      expect(await laidOver(grandchild)).toStrictEqual({
        adopted: refused(added),
        compared: refused(added),
        held: [...held, ["Cash ISA", 9000]],
      });
    }
  });

  // Premium bonds opened in a parent made the household, a child made
  // from it adding a gym membership, a grandchild made from the child,
  // and a cash ISA then opened in the household.
  it("lays a grandchild through a scenario made the household over it, and refuses it once the household opens an account", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    expect(
      await adoptScenario("Parent", await shownNow("Parent")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await make("Child", "Parent");
    await save("Child", spending);
    await make("Grandchild", "Child");

    expect(await comparing("Grandchild")).toStrictEqual(
      saved([...held, ["Premium bonds", 4000]]),
    );

    await save("", opening("Cash ISA", 9000));

    expect(await laidOver("Grandchild")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000], ["Cash ISA", 9000]],
    });
  });

  // An old ISA the household held when it was saved to a file, deleted
  // before a scenario was made, and the file imported into the household
  // after.
  it("refuses a scenario once the household imports a file holding an account its copy never held", async () => {
    await keepFirst("", reference);
    await save("", opening("Old ISA", 3000));
    const file = JSON.stringify((await readLatest(db, ""))?.household);
    await save("", closing("Old ISA"));
    await make("Parent");
    expect(await importHousehold(file)).toStrictEqual(saved(undefined));

    expect(await laidOver("Parent")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Old ISA", 3000]],
    });
  });

  // A scenario whose copy is the household's then, its next among it,
  // kept straight to the store as an older build kept one, and adding a
  // gym membership; a cash ISA then opened in the household; and a child
  // made from the scenario after, through New scenario….
  it("refuses a scenario kept by an older build, and a child made from it since, once the household opens an account, reading the copy as it reads any", async () => {
    await keepFirst("", reference);
    await keepFirst("Parent", reference);
    await save("Parent", spending);
    await save("", opening("Cash ISA", 9000));
    await make("Child", "Parent");

    for (const scenario of ["Parent", "Child"]) {
      expect(await laidOver(scenario)).toStrictEqual({
        adopted: refused(added),
        compared: refused(added),
        held: [...held, ["Cash ISA", 9000]],
      });
    }
  });

  // A car loan the household holds, which a parent made from it pays off
  // and deletes, and a child made from the parent after: the child's
  // copy never held the loan, though the household held it before either
  // was made. The way out the refusal names is the plan's own result.
  it("refuses a child of a scenario that deleted an account the household still holds, where the scenario itself lays over it with the account gone", async () => {
    await keepFirst("", reference);
    await save("", opening("Car loan", -6000, "debt"));
    await make("Parent");
    await save("Parent", closing("Car loan"));
    await make("Child", "Parent");

    expect(await laidOver("Child")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Car loan", -6000]],
    });
    expect(await laidOver("Parent")).toStrictEqual({
      adopted: saved({ isDecided: true, isPortfolioSynced: true }),
      compared: saved(held),
      held,
    });
  });

  // Premium bonds opened in a parent after it was made, a child made from
  // the parent and made the household, and the parent compared after: it
  // holds the bonds, but its copy never did.
  it("refuses a scenario once a child made from it brings the scenario's own account into the household", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    await make("Child", "Parent");
    expect(await adoptScenario("Child", await shownNow("Child"))).toStrictEqual(
      saved({ isDecided: true, isPortfolioSynced: true }),
    );

    expect(await laidOver("Parent")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000]],
    });
  });

  // Premium bonds opened in a parent and a cash ISA in the household,
  // each the first record either adds after the parent was made; a
  // child made from the parent after, adding a gym membership; and a
  // grandchild made from the child.
  it("refuses a child, and a grandchild, of a scenario that opened an account as the household opened another", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    await save("", opening("Cash ISA", 9000));
    await make("Child", "Parent");
    await save("Child", spending);
    await make("Grandchild", "Child");

    for (const scenario of ["Child", "Grandchild"]) {
      expect(await laidOver(scenario)).toStrictEqual({
        adopted: refused(added),
        compared: refused(added),
        held: [...held, ["Cash ISA", 9000]],
      });
    }
  });

  // Premium bonds opened in a parent, a child made from it opening a
  // savings account, the parent then opening an ISA, a second child
  // made from the parent, and the first child made the household.
  it("refuses a child once a sibling made the household brings in an account the sibling opened after both were made", async () => {
    await keepFirst("", reference);
    await make("Parent");
    await save("Parent", opening("Premium bonds", 4000));
    await make("Child", "Parent");
    await save("Child", opening("Easy access saver", 2000));
    await save("Parent", opening("Stocks ISA", 3000));
    await make("Sibling", "Parent");
    expect(await adoptScenario("Child", await shownNow("Child"))).toStrictEqual(
      saved({ isDecided: true, isPortfolioSynced: true }),
    );

    expect(await laidOver("Sibling")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000], ["Easy access saver", 2000]],
    });
  });

  // Two scenarios made from the household with nothing saved there
  // between them, each opening an account, the first made the household,
  // and a child made from the second after.
  it("refuses a child of a scenario made beside another from the same household once the other is made the household", async () => {
    await keepFirst("", reference);
    await make("Variant A");
    await make("Variant B");
    await save("Variant A", opening("Premium bonds", 4000));
    await save("Variant B", opening("Cash ISA", 9000));
    expect(
      await adoptScenario("Variant A", await shownNow("Variant A")),
    ).toStrictEqual(saved({ isDecided: true, isPortfolioSynced: true }));
    await make("Child", "Variant B");

    expect(await laidOver("Child")).toStrictEqual({
      adopted: refused(added),
      compared: refused(added),
      held: [...held, ["Premium bonds", 4000]],
    });
  });
});
