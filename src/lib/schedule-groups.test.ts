// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ExpenseLine } from "@/data/expenses";
import type { Plan } from "@/data/plan";

import { markersOf } from "@/data/milestones";
import { milestones } from "@/data/milestones.fixture";
import { working } from "@/data/owners.fixture";

import type {
  GroupedLine,
  NonEmptyGroupedLines,
  Summary,
} from "./schedule-groups";

import {
  describeGroup,
  groupNamesOf,
  groupScheduleLines,
  latestActiveOf,
  soloGroupOf,
  tiesLabel,
  withTrimmedGroup,
} from "./schedule-groups";

const plan: Plan = {
  born: 1990,
  from: 2026,
  inflation: 0,
  month: 0,
  owners: [working],
  rate: 0.05,
  retires: 60,
  years: 50,
};

const markers = markersOf(milestones, plan);

function line(id: number, overrides: Partial<ExpenseLine> = {}): ExpenseLine {
  return {
    amount: 1000,
    cadence: "year",
    endsAfter: 0,
    endsAt: null,
    firstYear: 2026,
    growth: "inflation",
    id,
    lastMonth: null,
    lastYear: 2030,
    name: `Line ${String(id)}`,
    startsAt: null,
    ...overrides,
  };
}

function member(
  expense: ExpenseLine,
  summary: Partial<Summary> = {},
): GroupedLine<ExpenseLine> {
  const full: Summary = { total: expense.amount, ...summary };
  return { line: expense, paid: full.paid ?? expense, summary: full };
}

describe("groupNamesOf", () => {
  it("deduplicates trimmed non-empty group names case-insensitively while preserving first casing", () => {
    expect(
      groupNamesOf([
        { group: "  " },
        {},
        { group: "Alex schooling" },
        { group: " alex schooling " },
        { group: "Sam schooling" },
      ]),
    ).toStrictEqual(["Alex schooling", "Sam schooling"]);
  });
});

describe("withTrimmedGroup", () => {
  it("trims non-empty groups and omits blank or absent groups", () => {
    const base = line(1);

    expect(withTrimmedGroup({ ...base, group: " Schooling " })).toStrictEqual({
      ...base,
      group: "Schooling",
    });
    expect("group" in withTrimmedGroup({ ...base, group: "   " })).toBe(false);
    expect("group" in withTrimmedGroup(base)).toBe(false);
  });
});

describe("soloGroupOf", () => {
  it("returns 'in {group}' when distinct from the name and null when blank or matching case-insensitively", () => {
    expect(soloGroupOf(line(1))).toBeNull();
    expect(soloGroupOf(line(1, { group: "   " }))).toBeNull();
    expect(
      soloGroupOf(line(1, { group: " schooling ", name: "Schooling" })),
    ).toBeNull();
    expect(
      soloGroupOf(line(1, { group: " Alex schooling ", name: "Nursery" })),
    ).toBe("in Alex schooling");
  });
});

describe("tiesLabel", () => {
  it("formats start, end, both, years-after, and missing ties", () => {
    expect(
      tiesLabel({ endsAfter: 0, endsAt: null, startsAt: null }, markers),
    ).toBeNull();
    expect(
      tiesLabel(
        { endsAfter: 0, endsAt: null, startsAt: "retirement" },
        markers,
      ),
    ).toBe("From Retirement");
    expect(
      tiesLabel({ endsAfter: 0, endsAt: 7, startsAt: null }, markers),
    ).toBe("Until Kids leave home");
    expect(
      tiesLabel({ endsAfter: 2, endsAt: 7, startsAt: null }, markers),
    ).toBe("Until 2 years after Kids leave home");
    expect(
      tiesLabel({ endsAfter: 1, endsAt: 8, startsAt: "retirement" }, markers),
    ).toBe("Retirement to 1 year after Downsize");
  });
});

describe("groupScheduleLines", () => {
  it("collapses case-insensitive groups of 2+ unlocked lines at the first member's position and sorts children chronologically", () => {
    const entries = groupScheduleLines(
      [
        line(1, { name: "Core" }),
        line(2, { firstYear: 2028, group: "Alex schooling", lastYear: null }),
        line(3, { firstYear: 2026, group: "Solo", lastYear: 2027 }),
        line(4, {
          firstYear: 2028,
          group: "ALEX SCHOOLING",
          lastMonth: 5,
          lastYear: 2030,
        }),
        line(5, {
          firstYear: 2028,
          group: "alex schooling",
          lastMonth: null,
          lastYear: 2030,
        }),
        line(6, { firstYear: 2028, group: "alex schooling", lastYear: null }),
        line(7, { firstYear: 2026, group: "alex schooling", lastYear: 2027 }),
        line(8, {
          firstYear: 2028,
          group: "alex schooling",
          lastMonth: null,
          lastYear: 2030,
        }),
        line(9, { group: "Alex schooling", name: "Locked loan", pays: 5 }),
      ],
      (item) =>
        item.pays === undefined
          ? { total: item.amount }
          : { lock: { at: "/accounts", reason: "Locked" }, total: item.amount },
    );

    expect(entries.map((entry) => entry.kind)).toStrictEqual([
      "line",
      "group",
      "line",
      "line",
    ]);
    const group = entries[1];
    expect(group).toMatchObject({ kind: "group", name: "Alex schooling" });
    expect(
      group?.kind === "group"
        ? group.lines.map(({ line: item }) => item.id)
        : [],
    ).toStrictEqual([7, 4, 5, 8, 2, 6]);
    expect(entries[2]?.kind === "line" && entries[2].item.line.id).toBe(3);
    expect(entries[3]?.kind === "line" && entries[3].item.line.id).toBe(9);
  });
});

describe("latestActiveOf", () => {
  it("picks the active member ending latest, preferring open-ended and whole-year, or undefined when none run", () => {
    expect(
      latestActiveOf([
        member(line(1, { firstYear: 2035, lastYear: 2030 })),
        member(line(2, { firstYear: 2040, lastYear: 2038 })),
      ]),
    ).toBeUndefined();

    expect(
      latestActiveOf([
        member(line(1, { firstYear: 2026, lastMonth: 11, lastYear: 2035 })),
        member(line(2, { firstYear: 2026, lastMonth: null, lastYear: 2035 })),
        member(line(3, { firstYear: 2026, lastYear: 2030 })),
      ])?.line.id,
    ).toBe(2);

    expect(
      latestActiveOf([
        member(line(1, { firstYear: 2026, lastYear: 2040 })),
        member(line(2, { firstYear: 2028, lastYear: null })),
      ])?.line.id,
    ).toBe(2);
  });
});

describe("describeGroup", () => {
  it("reports combined active peak and 'At peak' when active rates vary across phases, overlaps, or £0 phases", () => {
    const members: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { amount: 0, firstYear: 2026, lastYear: 2026 })),
      member(line(2, { amount: 1000, firstYear: 2027, lastYear: 2029 })),
      member(
        line(3, {
          amount: 500,
          cadence: "month",
          firstYear: 2028,
          lastMonth: 5,
          lastYear: 2029,
        }),
      ),
    ];

    expect(describeGroup(members, { milestones: markers, plan })).toStrictEqual(
      {
        ages: "Age 36–39",
        badge: undefined,
        cadence: "yr",
        count: "3 lines",
        growth: "At peak",
        ties: null,
        total: "£7,000",
        years: "2026–2029",
      },
    );
  });

  it("keeps shared monthly cadence, constant-rate growth label, and shared badge when all members agree", () => {
    const badge = { label: "Employment", variant: "secondary" as const };
    const members: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, {
          amount: 2000,
          cadence: "month",
          firstYear: 2026,
          growth: "inflation-plus-1",
          lastYear: 2027,
        }),
        { badge },
      ),
      member(
        line(2, {
          amount: 2000,
          cadence: "month",
          firstYear: 2030,
          growth: "inflation-plus-1",
          lastYear: 2032,
        }),
        { badge },
      ),
    ];

    expect(describeGroup(members, { milestones: markers, plan })).toStrictEqual(
      {
        ages: "Age 36–42",
        badge,
        cadence: "mo",
        count: "2 lines",
        growth: "Rises 1% over inflation",
        ties: null,
        total: "£2,000",
        years: "2026–2032",
      },
    );
  });

  it("reports 'Mixed growth' and drops badge when members differ on growth or badge", () => {
    const members: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, {
          amount: 5000,
          firstYear: 2026,
          growth: "inflation",
          lastYear: 2027,
        }),
        { badge: { label: "Employment", variant: "secondary" } },
      ),
      member(
        line(2, {
          amount: 5000,
          firstYear: 2028,
          growth: "nominal",
          lastYear: 2029,
        }),
        { badge: { label: "Pension", variant: "secondary" } },
      ),
    ];

    const described = describeGroup(members, { milestones: markers, plan });
    expect(described.growth).toBe("Mixed growth");
    expect(described.badge).toBeUndefined();
  });

  it("shows outer milestone ties only when earliest or latest active lines agree, and clears end tie on open-ended groups", () => {
    const agreed: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, {
          endsAfter: 1,
          endsAt: 8,
          firstYear: 2030,
          lastYear: 2035,
          startsAt: "retirement",
        }),
      ),
      member(
        line(2, {
          endsAfter: 1,
          endsAt: 8,
          firstYear: 2030,
          lastYear: 2035,
          startsAt: "retirement",
        }),
      ),
    ];
    expect(describeGroup(agreed, { milestones: markers, plan }).ties).toBe(
      "Retirement to 1 year after Downsize",
    );

    const disagreedStart: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { firstYear: 2032, lastYear: 2034, startsAt: 7 })),
      member(line(2, { firstYear: 2030, lastYear: 2035, startsAt: 7 })),
      member(line(3, { firstYear: 2030, lastYear: 2035, startsAt: null })),
    ];
    expect(
      describeGroup(disagreedStart, { milestones: markers, plan }).ties,
    ).toBeNull();

    const disagreedEnd: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, { endsAfter: 0, endsAt: 7, firstYear: 2028, lastYear: 2035 }),
      ),
      member(
        line(2, { endsAfter: 1, endsAt: 7, firstYear: 2026, lastYear: 2035 }),
      ),
    ];
    expect(
      describeGroup(disagreedEnd, { milestones: markers, plan }).ties,
    ).toBeNull();

    const openEnded: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { endsAt: 7, firstYear: 2026, lastYear: 2035 })),
      member(
        line(2, { firstYear: 2026, lastYear: null, startsAt: "retirement" }),
      ),
    ];
    const openDesc = describeGroup(openEnded, { milestones: markers, plan });
    expect(openDesc.years).toBe("2026 on");
    expect(openDesc.ages).toBe("Age 36–86");
    expect(openDesc.ties).toBeNull();

    const openFirst: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, { firstYear: 2028, lastYear: null, startsAt: "retirement" }),
      ),
      member(line(2, { endsAt: 7, firstYear: 2030, lastYear: 2035 })),
    ];
    const openFirstDesc = describeGroup(openFirst, {
      milestones: markers,
      plan,
    });
    expect(openFirstDesc.years).toBe("2028 on");
    expect(openFirstDesc.ties).toBe("From Retirement");
  });

  it("prefers whole-year lastMonth: null over explicit Dec lastMonth: 11 while requiring tie agreement across co-latest calendar months, and handles all-0-year and post-plan open-ended groups", () => {
    const wholeBeatsDec: NonEmptyGroupedLines<ExpenseLine> = [
      member(
        line(1, {
          endsAt: null,
          firstYear: 2026,
          lastMonth: 11,
          lastYear: 2035,
        }),
      ),
      member(
        line(2, {
          endsAt: 7,
          firstYear: 2026,
          lastMonth: null,
          lastYear: 2035,
        }),
      ),
      member(line(3, { firstYear: 2026, lastMonth: 5, lastYear: 2032 })),
    ];
    const wholeDesc = describeGroup(wholeBeatsDec, {
      milestones: markers,
      plan,
    });
    expect(wholeDesc.years).toBe("2026–2035");
    expect(wholeDesc.ties).toBeNull();

    const midYearEnd: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { firstYear: 2026, lastMonth: 5, lastYear: 2035 })),
      member(line(2, { firstYear: 2026, lastMonth: 5, lastYear: 2035 })),
    ];
    expect(describeGroup(midYearEnd, { milestones: markers, plan }).years).toBe(
      "2026–Jun 2035",
    );

    const allZero: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { firstYear: 2040, lastYear: 2035 })),
      member(line(2, { firstYear: 2045, lastYear: 2040 })),
    ];
    expect(describeGroup(allZero, { milestones: markers, plan })).toStrictEqual(
      {
        ages: "Runs no years",
        badge: undefined,
        cadence: "yr",
        count: "2 lines",
        growth: "Rises with inflation",
        ties: null,
        total: "£0",
        years: "—",
      },
    );

    // Open-ended active lines starting after endYear(plan) (2076) do not
    // invert the age range.
    const afterPlanEnd: NonEmptyGroupedLines<ExpenseLine> = [
      member(line(1, { firstYear: 2090, lastYear: null })),
      member(line(2, { firstYear: 2092, lastYear: null })),
    ];
    expect(
      describeGroup(afterPlanEnd, { milestones: markers, plan }).ages,
    ).toBe("Runs no years");
  });

  it("uses summary.paid when different from line, ignores 0-year members in active calculations, and requires matching badge variant", () => {
    const cappedLine = line(1, {
      amount: 4000,
      firstYear: 2026,
      group: "Capped",
      lastYear: 2060,
    });
    const zeroLine = line(2, {
      amount: 9000,
      endsAt: 8,
      firstYear: 2050,
      group: "Capped",
      lastYear: 2040,
      startsAt: 7,
    });
    const entries = groupScheduleLines([zeroLine, cappedLine], (item) =>
      item.id === 1
        ? {
            badge: { label: "Employment", variant: "secondary" },
            paid: { ...item, endsAt: "retirement", lastYear: 2049 },
            total: item.amount,
          }
        : {
            badge: { label: "Employment", variant: "caution" },
            total: item.amount,
          },
    );

    const group = entries[0];
    expect(group?.kind).toBe("group");
    const members: NonEmptyGroupedLines<ExpenseLine> =
      group?.kind === "group" ? group.lines : [member(cappedLine)];
    expect(members.map(({ line: item }) => item.id)).toStrictEqual([1, 2]);
    expect(latestActiveOf(members)?.line.id).toBe(1);
    expect(describeGroup(members, { milestones: markers, plan })).toStrictEqual(
      {
        ages: "Age 36–59",
        badge: undefined,
        cadence: "yr",
        count: "2 lines",
        growth: "Rises with inflation",
        ties: "Until Retirement",
        total: "£4,000",
        years: "2026–2049",
      },
    );
  });
});
