// @vitest-environment node
import { refresh } from "next/cache";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import type { MilestoneValues } from "@/data/milestones";

import { expenseLines } from "@/data/expenses.fixture";
import { kept } from "@/data/household.fixture";
import { house, houseLoan, move } from "@/data/houses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { atAge } from "@/data/milestones";
import { milestones } from "@/data/milestones.fixture";
import { sam } from "@/data/owners.fixture";
import { keepAfter, readLatest } from "@/db/household";
import { inMemory } from "@/db/memory.fixture";
import { standUp } from "@/db/store.fixture";
import { refused, saved } from "@/lib/answer";
import { requireSession } from "@/lib/session";

import { removeMilestone, saveMilestone, saveRetirement } from "./milestones";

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

const [kidsLeave, downsize, firstMillion, independence] = milestones;

// A sabbatical at 52.
const sabbatical: MilestoneValues = {
  conditions: atAge(52),
  name: "Sabbatical",
};

// Owing nothing at all: a debt of nothing.
const debtFree: MilestoneValues = {
  conditions: [{ measure: "liquid", of: "debt", times: 1 }],
  name: "Debt free",
};

describe("the milestone actions", () => {
  standUp(memory, { seed: kept });

  describe("saveMilestone", () => {
    it("writes nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(saveMilestone(null, sabbatical, null)).rejects.toThrow(
        "redirected",
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });

    it("adds a new milestone with the name trimmed, given the next id, and draws the page again", async () => {
      expect(
        await saveMilestone(
          null,
          { ...sabbatical, name: "  Sabbatical  " },
          null,
        ),
      ).toStrictEqual(saved({ ...sabbatical, id: 20 }));
      expect(await readLatest(db, "")).toMatchObject({
        household: {
          milestones: [...kept.milestones, { ...sabbatical, id: 20 }],
          next: 21,
        },
        version: 2,
      });
      expect(refresh).toHaveBeenCalledOnce();
    });

    // Sam, given the next id, and a child, Ada.
    it("adds one reached at another owner's or a child's age, and refuses one measured on someone the household does not list, in its words", async () => {
      const ada = { born: { month: 2, year: 2015 }, id: 20, name: "Ada" };
      await keepAfter(
        db,
        { scenario: "", version: 1 },
        {
          ...kept,
          children: [ada],
          next: 22,
          owners: [...kept.owners, { ...sam, id: 21 }],
        },
      );
      const atTheirs = (whose: number): MilestoneValues => ({
        ...sabbatical,
        conditions: atAge(18, whose),
      });

      expect(await saveMilestone(null, atTheirs(21), null)).toStrictEqual(
        saved({ ...atTheirs(21), id: 22 }),
      );
      expect(await saveMilestone(null, atTheirs(20), null)).toStrictEqual(
        saved({ ...atTheirs(20), id: 23 }),
      );
      await expect(
        saveMilestone(null, atTheirs(99), null),
      ).resolves.toStrictEqual(
        refused("A milestone is measured on someone the household lists"),
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 4 });
    });

    it("adds one reached when conditions hold the same way", async () => {
      expect(await saveMilestone(null, debtFree, null)).toStrictEqual(
        saved({ ...debtFree, id: 20 }),
      );
      expect(await readLatest(db, "")).toMatchObject({
        household: {
          milestones: [...kept.milestones, { ...debtFree, id: 20 }],
        },
      });
    });

    it("writes over the milestone with the id, in its place, whichever way it is reached", async () => {
      const twoMillion: MilestoneValues = {
        conditions: [{ measure: "worth", of: "pounds", times: 2000000 }],
        name: "Second million",
      };

      expect(
        await saveMilestone(
          7,
          { conditions: atAge(51), name: "Kids leave home" },
          kidsLeave,
        ),
      ).toStrictEqual(
        saved({ conditions: atAge(51), id: 7, name: "Kids leave home" }),
      );
      expect(await saveMilestone(9, twoMillion, firstMillion)).toStrictEqual(
        saved({ ...twoMillion, id: 9 }),
      );
      expect(await readLatest(db, "")).toMatchObject({
        household: {
          milestones: [
            { ...kidsLeave, conditions: atAge(51) },
            downsize,
            { ...twoMillion, id: 9 },
            independence,
          ],
          next: 20,
        },
        version: 3,
      });
    });

    // The children leaving home is opened on one device at 48, and moved
    // to 51 on another. The name changed on the first would put 48 back,
    // and every line tied to it with it, so the save is refused and the
    // move stands; so is one naming the milestone and carrying no
    // milestone opened.
    it("refuses a save from a dialog opened on a milestone changed since, and writes nothing", async () => {
      await saveMilestone(
        7,
        { conditions: atAge(51), name: "Kids leave home" },
        kidsLeave,
      );
      const moved = await readLatest(db, "");

      for (const stale of [kidsLeave, null]) {
        await expect(
          saveMilestone(
            7,
            { conditions: atAge(48), name: "Children leave home" },
            stale,
          ),
        ).resolves.toStrictEqual(
          refused(
            "The milestone changed since this was opened, so nothing was saved; close it and open it again",
          ),
        );
      }
      expect(await readLatest(db, "")).toStrictEqual(moved);
    });

    it("refuses a name of nothing but space, no condition, a multiple below nothing, a sum held to years, an age of part of a year or beside a sum, an id the dialog could not have sent, and one no milestone has", async () => {
      await expect(
        saveMilestone(null, { ...sabbatical, name: "   " }, null),
      ).rejects.toThrow(z.ZodError);
      await expect(
        saveMilestone(null, { ...sabbatical, conditions: [] }, null),
      ).rejects.toThrow(z.ZodError);
      await expect(
        saveMilestone(
          null,
          {
            ...debtFree,
            conditions: [{ measure: "worth", of: "pounds", times: -1 }],
          },
          null,
        ),
      ).rejects.toThrow(z.ZodError);
      await expect(
        saveMilestone(
          null,
          {
            ...debtFree,
            conditions: [{ measure: "worth", of: "years", times: 1 }],
          },
          null,
        ),
      ).rejects.toThrow(z.ZodError);
      await expect(
        saveMilestone(null, { ...sabbatical, conditions: atAge(52.5) }, null),
      ).rejects.toThrow("An age is whole years");
      await expect(
        saveMilestone(
          null,
          { ...sabbatical, conditions: [...atAge(52), ...debtFree.conditions] },
          null,
        ),
      ).rejects.toThrow("An age is a milestone's only condition");
      await expect(saveMilestone(0, sabbatical, null)).rejects.toThrow(
        z.ZodError,
      );
      await expect(saveMilestone(99, sabbatical, null)).resolves.toStrictEqual(
        refused("No milestone has the id"),
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });
  });

  describe("removeMilestone", () => {
    it("deletes nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(removeMilestone(8)).rejects.toThrow("redirected");
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });

    // The childcare runs to 2039 and the step-up from 2040, each tied to
    // the children leaving home; the step-up also ends at retirement.
    it("fixes each line tied to the milestone where it falls, and keeps its other ties", async () => {
      const [, stepUp] = incomeLines;
      const [, childcare] = expenseLines;
      await keepAfter(
        db,
        { scenario: "", version: 1 },
        {
          ...kept,
          schedule: {
            expenses: kept.schedule.expenses.with(1, {
              ...childcare,
              endsAt: 7,
            }),
            income: kept.schedule.income.with(1, {
              ...stepUp,
              endsAt: "retirement",
              startsAt: 7,
            }),
          },
        },
      );

      await removeMilestone(7);

      expect(await readLatest(db, "")).toMatchObject({
        household: {
          milestones: [downsize, firstMillion, independence],
          schedule: {
            expenses: kept.schedule.expenses.with(1, {
              ...childcare,
              endsAt: null,
              lastYear: 2039,
            }),
            income: kept.schedule.income.with(1, {
              ...stepUp,
              endsAt: "retirement",
              firstYear: 2040,
              startsAt: null,
            }),
          },
        },
        version: 3,
      });
    });

    it("deletes the milestone with the id and draws the page again", async () => {
      expect(await removeMilestone(8)).toStrictEqual(saved(undefined));
      expect(await readLatest(db, "")).toMatchObject({
        household: { milestones: [kidsLeave, firstMillion, independence] },
        version: 2,
      });
      expect(refresh).toHaveBeenCalledOnce();
    });

    it("deletes one reached when conditions hold, which no line is tied to, and leaves every line as it is", async () => {
      expect(await removeMilestone(9)).toStrictEqual(saved(undefined));
      expect(await readLatest(db, "")).toMatchObject({
        household: {
          milestones: [kidsLeave, downsize, independence],
          schedule: kept.schedule,
        },
        version: 2,
      });
    });

    it("refuses to delete a milestone a house moves at, and deletes nothing", async () => {
      await keepAfter(
        db,
        { scenario: "", version: 1 },
        {
          ...kept,
          accounts: [
            ...kept.accounts.slice(0, 3),
            { ...house, move },
            houseLoan,
          ],
        },
      );

      await expect(removeMilestone(7)).resolves.toStrictEqual(
        refused("A milestone a house moves at stays"),
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 2 });
    });

    it("refuses an id the row could not have sent, and one no milestone has", async () => {
      await expect(removeMilestone(1.5)).rejects.toThrow(z.ZodError);
      await expect(removeMilestone(99)).resolves.toStrictEqual(
        refused("No milestone has the id"),
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });
  });

  describe("saveRetirement", () => {
    // Twenty-five years of expenses, in liquid net worth.
    const onConditions = [
      { measure: "liquid", of: "expenses", times: 25 },
    ] as const;

    it("writes nothing without a session", async () => {
      vi.mocked(requireSession).mockRejectedValue(new Error("redirected"));

      await expect(saveRetirement(onConditions)).rejects.toThrow("redirected");
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });

    it("writes what the plan's owner retires on, and hands it back as retirement among the milestones", async () => {
      expect(await saveRetirement(onConditions)).toStrictEqual(
        saved({ conditions: onConditions, name: "Retirement" }),
      );
      expect(await readLatest(db, "")).toMatchObject({
        household: {
          owners: [{ ...kept.owners[0], retirement: onConditions }],
        },
        version: 2,
      });
      expect(refresh).toHaveBeenCalledOnce();

      expect(await saveRetirement(atAge(62))).toStrictEqual(
        saved({ conditions: atAge(62), name: "Retirement" }),
      );
    });

    // Sam is listed after the plan's owner, so retires as before.
    it("writes onto the plan's owner and nobody else", async () => {
      await keepAfter(
        db,
        { scenario: "", version: 1 },
        { ...kept, next: 21, owners: [...kept.owners, { ...sam, id: 20 }] },
      );

      await saveRetirement(onConditions);

      expect(await readLatest(db, "")).toMatchObject({
        household: {
          owners: [
            { ...kept.owners[0], retirement: onConditions },
            { ...sam, id: 20 },
          ],
        },
      });
    });

    // Twenty-five years of expenses, or by 60, in a plan to 91: an age
    // at 62 written over it stands alone, and the age it comes by is held
    // to before the plan's end, to one, and to its owner's own.
    it("writes a retirement on conditions or by an age, holding the age to before the plan's end, to one and to its owner's own", async () => {
      const retiringBy = [...onConditions, ...atAge(60)];

      expect(await saveRetirement(retiringBy)).toStrictEqual(
        saved({ conditions: retiringBy, name: "Retirement" }),
      );
      expect(await readLatest(db, "")).toMatchObject({
        household: { owners: [{ ...kept.owners[0], retirement: retiringBy }] },
        version: 2,
      });
      expect(await saveRetirement(atAge(62))).toStrictEqual(
        saved({ conditions: atAge(62), name: "Retirement" }),
      );
      await expect(
        saveRetirement([...onConditions, ...atAge(91)]),
      ).resolves.toStrictEqual(
        refused("A plan's owner retires by an age before it ends"),
      );
      await expect(
        saveRetirement([...retiringBy, ...atAge(61)]),
      ).rejects.toThrow(
        "A retirement holds one age at most, after its conditions",
      );
      await expect(
        saveRetirement([...onConditions, ...atAge(60, 1)]),
      ).resolves.toStrictEqual(
        refused("A retirement is at its owner's own age"),
      );
      expect(await readLatest(db, "")).toMatchObject({ version: 3 });
    });

    // The plan runs to 91, and its owner retires at their own age.
    it("holds a retirement at an age to the plan's end and to its owner's own age, in the household's words, and refuses no condition", async () => {
      await expect(saveRetirement(atAge(92))).resolves.toStrictEqual(
        refused("A plan's owner retires no later than it ends"),
      );
      await expect(saveRetirement(atAge(61, 1))).resolves.toStrictEqual(
        refused("A retirement is at its owner's own age"),
      );
      await expect(saveRetirement([])).rejects.toThrow(z.ZodError);
      expect(await readLatest(db, "")).toMatchObject({ version: 1 });
    });
  });
});
