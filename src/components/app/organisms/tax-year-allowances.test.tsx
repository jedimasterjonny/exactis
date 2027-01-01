import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type {
  TaxYearAllowances as TaxYearAllowancesData,
  WrapperAllowance,
} from "@/lib/allowances";

import { TaxYearAllowances } from "./tax-year-allowances";

const baseTaxYear = {
  daysLeft: 94,
  ends: "2027-04-05",
  label: "2026/27",
  starts: "2026-04-06",
  year: 2026,
};

function allowancesOf(
  overrides: Partial<TaxYearAllowancesData> = {},
): TaxYearAllowancesData {
  return {
    freshness: {
      latestQuoteDate: "2026-12-24",
      latestTransactionDate: "2026-12-24",
      savedOn: "2026-12-25",
    },
    hasPortfolio: true,
    isStale: false,
    taxYear: baseTaxYear,
    wrappers: [wrapperOf()],
    ...overrides,
  };
}

function paragraphsIn(container: HTMLElement): (null | string)[] {
  return within(container)
    .getAllByRole("paragraph")
    .map((paragraph) => paragraph.textContent);
}

function wrapperOf(
  overrides: Partial<WrapperAllowance> = {},
): WrapperAllowance {
  return {
    accounts: [
      {
        id: 1,
        name: "Stocks & shares ISA",
        planned: 4000,
        source: "portfolio",
        used: 12_000,
        warnings: [],
      },
    ],
    excessByEnd: 0,
    excessNow: 0,
    isTapered: false,
    kind: "tax-free",
    limit: 20_000,
    ownerId: 1,
    ownerName: "Alex",
    planned: 4000,
    remainingByEnd: 4000,
    remainingNow: 8000,
    source: "portfolio",
    total: 16_000,
    used: 12_000,
    ...overrides,
  };
}

describe("TaxYearAllowances", () => {
  it("renders nothing when the household holds no ISA or pension wrappers", () => {
    const { container } = render(
      <TaxYearAllowances
        allowances={allowancesOf({ wrappers: [] })}
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("renders single-owner ISA standing with self-proving breakdown, freshness note, and anchor id", () => {
    render(
      <TaxYearAllowances
        allowances={allowancesOf()}
        id="allowances"
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });

    expect(region).toHaveAttribute("id", "allowances");
    expect(within(region).getByText("Sect. III.iii")).toHaveClass("label");
    expect(
      within(region).getByText(
        "2026/27 tax year · 6 Apr 2026 to 5 Apr 2027 · 94 days left",
      ),
    ).toBeInTheDocument();
    expect(
      within(region).queryByRole("heading", { level: 3 }),
    ).not.toBeInTheDocument();
    expect(within(region).getByText("ISA")).toBeInTheDocument();
    expect(within(region).getByText("£4,000 left")).toHaveClass("figure");
    expect(paragraphsIn(region)).toStrictEqual([
      "£12,000 paid in · £4,000 planned to 5 Apr · £4,000 left of £20,000",
      "Stocks & shares ISA · Portfolio",
      "Counts gross deposits and external cash transfers from 6 April, ignoring withdrawals and transfers between your linked accounts of the same wrapper. Unlinked accounts and remaining months follow the plan.",
      "Portfolio transactions to 24 Dec 2026 · saved 25 Dec 2026.",
    ]);
    expect(
      within(region).queryByRole("link", { name: "Upload on Portfolio" }),
    ).not.toBeInTheDocument();
  });

  it("groups multi-owner households under owner headings and shows multi-account sub-rows, tapering, breach badges, warnings, and pension/scenario notes", () => {
    const allowances = allowancesOf({
      freshness: {
        latestQuoteDate: "2026-12-24",
        latestTransactionDate: null,
        savedOn: "2026-12-25",
      },
      taxYear: { ...baseTaxYear, daysLeft: 0 },
      wrappers: [
        wrapperOf({
          accounts: [
            {
              id: 1,
              name: "S&S ISA",
              planned: 0,
              source: "portfolio",
              used: 15_000,
              warnings: ["Includes cash transfer from retired account Old ISA"],
            },
            {
              id: 2,
              name: "Cash ISA",
              planned: 5000,
              source: "plan",
              used: 0,
              warnings: [],
            },
          ],
          ownerId: 1,
          ownerName: "Alex",
          planned: 5000,
          remainingByEnd: 0,
          remainingNow: 5000,
          source: "mixed",
          total: 20_000,
          used: 15_000,
        }),
        wrapperOf({
          accounts: [
            {
              id: 3,
              name: "Workplace Pension",
              planned: 4000,
              source: "plan",
              used: 48_000,
              warnings: ["Not found in Portfolio"],
            },
          ],
          excessByEnd: 2000,
          excessNow: 0,
          isTapered: true,
          kind: "tax-deferred",
          limit: 50_000,
          ownerId: 1,
          ownerName: "Alex",
          planned: 4000,
          remainingByEnd: 0,
          remainingNow: 2000,
          source: "plan",
          total: 52_000,
          used: 48_000,
        }),
        wrapperOf({
          accounts: [
            {
              id: 4,
              name: "Sam ISA",
              planned: 0,
              source: "portfolio",
              used: 21_500,
              warnings: [],
            },
          ],
          excessByEnd: 1500,
          excessNow: 1500,
          ownerId: 2,
          ownerName: "Sam",
          planned: 0,
          remainingByEnd: 0,
          remainingNow: 0,
          source: "portfolio",
          total: 21_500,
          used: 21_500,
        }),
        wrapperOf({
          accounts: [
            {
              id: 5,
              name: "Sam SIPP",
              planned: 0,
              source: "portfolio",
              used: 60_000,
              warnings: [],
            },
          ],
          kind: "tax-deferred",
          limit: 60_000,
          ownerId: 2,
          ownerName: "Sam",
          planned: 0,
          remainingByEnd: 0,
          remainingNow: 0,
          source: "portfolio",
          total: 60_000,
          used: 60_000,
        }),
      ],
    });

    render(
      <TaxYearAllowances
        allowances={allowances}
        isInScenario
        label="Sect. III.iii"
        ownerCount={2}
      />,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });

    expect(
      within(region).getByText(
        "2026/27 tax year · 6 Apr 2026 to 5 Apr 2027 · Last day",
      ),
    ).toBeInTheDocument();

    const alexGroup = within(region).getByRole("group", { name: "Alex" });
    expect(within(alexGroup).getByText("Filled by 5 Apr")).not.toHaveClass(
      "figure",
    );
    expect(within(alexGroup).getByText("Projected over")).toBeInTheDocument();
    expect(within(alexGroup).getByText("£2,000 over")).toHaveClass("figure");
    expect(within(alexGroup).getAllByRole("listitem")[1]).toHaveTextContent(
      "S&S ISA · Portfolio£15,000",
    );
    expect(
      within(alexGroup).getByText("£0 + £5,000 planned"),
    ).toBeInTheDocument();
    expect(paragraphsIn(alexGroup)).toStrictEqual([
      "£15,000 so far (part estimated) · £5,000 planned to 5 Apr · £20,000 allowance",
      "Caution: Includes cash transfer from retired account Old ISA",
      "Tapered to £50,000",
      "£48,000 estimated so far · £4,000 planned to 5 Apr · £52,000 of £50,000 allowance",
      "Workplace Pension · Estimated from the plan",
      "Caution: Not found in Portfolio",
    ]);

    const samGroup = within(region).getByRole("group", { name: "Sam" });
    expect(within(samGroup).getByText("Over allowance")).toBeInTheDocument();
    expect(within(samGroup).getByText("£1,500 over")).toBeInTheDocument();
    expect(within(samGroup).getByText("Filled")).toBeInTheDocument();
    expect(within(samGroup).getByText("£0 left")).toHaveClass("figure");

    expect(paragraphsIn(region)).toContain(
      "Pension figures are gross: salary sacrifice, employer contributions and basic-rate relief all count toward the allowance. Unused allowance carried forward from earlier tax years is not included.",
    );
    expect(paragraphsIn(region)).toContain("Portfolio saved 25 Dec 2026.");
    expect(paragraphsIn(region)).toContain(
      "Paid-in figures come from the household's portfolio file; what is planned to 5 April and any tapered limit follow this scenario.",
    );
  });

  it("shows a Caution when the portfolio file is stale for linked accounts, and calm upload CTA when no portfolio exists", () => {
    const { rerender } = render(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: {
            latestQuoteDate: "2026-10-01",
            latestTransactionDate: "2026-10-01",
            savedOn: "2026-10-02",
          },
          isStale: true,
        })}
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    const caution = screen.getByRole("note");
    expect(caution).toHaveTextContent(
      "Portfolio file is behind the latest month end",
    );
    expect(caution).toHaveTextContent(
      "Deposits since 1 Oct 2026 are not counted below. Update the file on Portfolio before acting on what is left.",
    );
    expect(
      within(caution).getByRole("link", { name: "Open Portfolio" }),
    ).toHaveAttribute("href", "/portfolio");
    expect(
      paragraphsIn(
        screen.getByRole("region", { name: "Tax-year allowances" }),
      ).some((line) => line?.startsWith("Portfolio transactions to") === true),
    ).toBe(false);

    rerender(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: {
            latestQuoteDate: "2026-10-01",
            latestTransactionDate: null,
            savedOn: "2026-10-02",
          },
          isStale: true,
        })}
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    expect(screen.getByRole("note")).toHaveTextContent(
      "Saved 2 Oct 2026. Update the file on Portfolio before acting on what is left.",
    );

    rerender(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: {
            latestQuoteDate: "2026-12-24",
            latestTransactionDate: "2026-12-24",
            savedOn: "2026-12-25",
          },
          hasPortfolio: true,
          isStale: false,
          wrappers: [
            wrapperOf({
              accounts: [
                {
                  id: 1,
                  name: "Stocks & shares ISA",
                  planned: 6000,
                  source: "plan",
                  used: 0,
                  warnings: [],
                },
              ],
              planned: 6000,
              remainingByEnd: 14_000,
              remainingNow: 20_000,
              source: "plan",
              total: 6000,
              used: 0,
            }),
            wrapperOf({
              accounts: [
                {
                  id: 2,
                  name: "Linked Pension",
                  planned: 0,
                  source: "portfolio",
                  used: 0,
                  warnings: [],
                },
              ],
              kind: "tax-deferred",
              limit: 60_000,
              planned: 0,
              remainingByEnd: 60_000,
              remainingNow: 60_000,
              source: "portfolio",
              total: 0,
              used: 0,
            }),
            wrapperOf({
              accounts: [
                {
                  id: 3,
                  name: "Mixed ISA A",
                  planned: 0,
                  source: "portfolio",
                  used: 0,
                  warnings: [],
                },
                {
                  id: 4,
                  name: "Mixed ISA B",
                  planned: 0,
                  source: "plan",
                  used: 0,
                  warnings: [],
                },
              ],
              ownerId: 2,
              ownerName: "Sam",
              planned: 0,
              remainingByEnd: 20_000,
              remainingNow: 20_000,
              source: "mixed",
              total: 0,
              used: 0,
            }),
          ],
        })}
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(paragraphsIn(region)).toContain(
      "Nothing estimated so far · £6,000 planned to 5 Apr · £14,000 left of £20,000",
    );
    expect(paragraphsIn(region)).toContain(
      "Nothing paid in yet · £60,000 left of £60,000",
    );
    expect(paragraphsIn(region)).toContain(
      "Nothing so far · £20,000 left of £20,000",
    );
  });

  it("shows tailored unlinked notes without stale Caution, freshness note, or portfolio scenario note when no wrapper is linked", () => {
    const unlinkedWrapper = wrapperOf({
      accounts: [
        {
          id: 1,
          name: "Cash ISA",
          planned: 4000,
          source: "plan",
          used: 2000,
          warnings: [],
        },
      ],
      planned: 4000,
      remainingByEnd: 14_000,
      remainingNow: 18_000,
      source: "plan",
      total: 6000,
      used: 2000,
    });

    const { rerender } = render(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: null,
          hasPortfolio: false,
          isStale: false,
          wrappers: [unlinkedWrapper],
        })}
        isInScenario
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(
      within(region).getByRole("link", { name: "Upload on Portfolio" }),
    ).toHaveAttribute("href", "/portfolio");
    expect(paragraphsIn(region)).toStrictEqual([
      "£2,000 estimated so far · £4,000 planned to 5 Apr · £14,000 left of £20,000",
      "Cash ISA · Estimated from the plan",
      "Estimated from the plan. Upload a portfolio file and link accounts to count actual deposits and transfers from 6 April.",
    ]);

    // Uploaded (even stale) portfolio with zero linked accounts suppresses Caution, freshness note,
    // Upload CTA, and portfolio scenario note, and prompts linking accounts above.
    rerender(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: {
            latestQuoteDate: "2026-10-01",
            latestTransactionDate: "2026-10-01",
            savedOn: "2026-10-02",
          },
          hasPortfolio: true,
          isStale: true,
          wrappers: [unlinkedWrapper],
        })}
        isInScenario
        label="Sect. III.iii"
        ownerCount={1}
      />,
    );

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      within(region).queryByRole("link", { name: "Upload on Portfolio" }),
    ).not.toBeInTheDocument();
    expect(paragraphsIn(region)).toStrictEqual([
      "£2,000 estimated so far · £4,000 planned to 5 Apr · £14,000 left of £20,000",
      "Cash ISA · Estimated from the plan",
      "Estimated from the plan. Link your ISA or pension accounts above to count actual deposits and transfers from 6 April.",
    ]);
  });

  it("formats sub-pound non-zero amounts cleanly and qualifies already-over rows when further contributions are planned", () => {
    render(
      <TaxYearAllowances
        allowances={allowancesOf({
          wrappers: [
            wrapperOf({
              accounts: [
                {
                  id: 1,
                  name: "Workplace Pension",
                  planned: 8000,
                  source: "portfolio",
                  used: 62_000,
                  warnings: [],
                },
              ],
              excessByEnd: 10_000,
              excessNow: 2000,
              kind: "tax-deferred",
              limit: 60_000,
              planned: 8000,
              remainingByEnd: 0,
              remainingNow: 0,
              source: "portfolio",
              total: 70_000,
              used: 62_000,
            }),
            wrapperOf({
              accounts: [
                {
                  id: 2,
                  name: "Stocks & shares ISA",
                  planned: 0.25,
                  source: "portfolio",
                  used: 20_000,
                  warnings: [],
                },
              ],
              excessByEnd: 0.25,
              excessNow: 0,
              ownerId: 2,
              ownerName: "Sam",
              planned: 0.25,
              remainingByEnd: 0,
              remainingNow: 0,
              source: "portfolio",
              total: 20_000.25,
              used: 20_000,
            }),
          ],
        })}
        label="Sect. III.iii"
        ownerCount={2}
      />,
    );

    const alexGroup = screen.getByRole("group", { name: "Alex" });
    expect(within(alexGroup).getByText("£2,000 over now")).toHaveClass(
      "figure",
    );

    const samGroup = screen.getByRole("group", { name: "Sam" });
    expect(within(samGroup).getByText("£0.25 over")).toHaveClass("figure");
    expect(paragraphsIn(samGroup)).toContain(
      "£20,000 paid in · £0.25 planned to 5 Apr · £20,000.25 of £20,000 allowance",
    );
  });

  it("renders compact mode with Full breakdown link, concise stale warning, and without account sub-rows or notes", () => {
    const staleLinked = allowancesOf({
      freshness: {
        latestQuoteDate: "2026-10-01",
        latestTransactionDate: "2026-10-01",
        savedOn: "2026-10-02",
      },
      isStale: true,
      wrappers: [
        wrapperOf({
          accounts: [
            {
              id: 1,
              name: "S&S ISA",
              planned: 4000,
              source: "portfolio",
              used: 12_000,
              warnings: ["Includes cash transfer from retired account Old ISA"],
            },
          ],
          ownerId: 1,
          ownerName: "Alex",
        }),
        wrapperOf({
          accounts: [
            {
              id: 2,
              name: "Sam SIPP",
              planned: 6000,
              source: "portfolio",
              used: 20_000,
              warnings: [],
            },
          ],
          kind: "tax-deferred",
          limit: 60_000,
          ownerId: 2,
          ownerName: "Sam",
          planned: 6000,
          remainingByEnd: 34_000,
          remainingNow: 40_000,
          source: "portfolio",
          total: 26_000,
          used: 20_000,
        }),
      ],
    });

    const { rerender } = render(
      <TaxYearAllowances
        allowances={staleLinked}
        isCompact
        isInScenario
        label="Sect. VII.v"
        ownerCount={2}
      />,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });
    expect(within(region).getByText("Sect. VII.v")).toHaveClass("label");
    expect(
      within(region).getByRole("link", { name: "Full breakdown" }),
    ).toHaveAttribute("href", "/accounts#allowances");
    expect(
      within(region).queryByRole("link", { name: "Upload on Portfolio" }),
    ).not.toBeInTheDocument();
    expect(
      within(region).queryByRole("link", { name: "Open Portfolio" }),
    ).not.toBeInTheDocument();
    expect(within(region).queryByRole("note")).not.toBeInTheDocument();
    expect(within(region).getByRole("group", { name: "Alex" })).toBeVisible();
    expect(within(region).getByRole("group", { name: "Sam" })).toBeVisible();
    expect(paragraphsIn(region)).toStrictEqual([
      "Caution: Portfolio file is behind the latest month end — deposits since 1 Oct 2026 are not counted.",
      "£12,000 paid in · £4,000 planned to 5 Apr · £4,000 left of £20,000",
      "£20,000 paid in · £6,000 planned to 5 Apr · £34,000 left of £60,000",
    ]);

    rerender(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: {
            latestQuoteDate: "2026-10-01",
            latestTransactionDate: null,
            savedOn: "2026-10-02",
          },
          hasPortfolio: true,
          isStale: true,
        })}
        isCompact
        label="Sect. VII.ii"
        ownerCount={1}
      />,
    );

    expect(
      within(region).getByRole("link", { name: "Full breakdown" }),
    ).toHaveAttribute("href", "/accounts#allowances");
    expect(paragraphsIn(region)).toStrictEqual([
      "Caution: Portfolio file is behind the latest month end (saved 2 Oct 2026).",
      "£12,000 paid in · £4,000 planned to 5 Apr · £4,000 left of £20,000",
    ]);

    rerender(
      <TaxYearAllowances
        allowances={allowancesOf({
          freshness: null,
          hasPortfolio: false,
          isStale: false,
          wrappers: [
            wrapperOf({
              accounts: [
                {
                  id: 1,
                  name: "Stocks & shares ISA",
                  planned: 4000,
                  source: "plan",
                  used: 12_000,
                  warnings: [],
                },
              ],
              source: "plan",
            }),
          ],
        })}
        isCompact
        label="Sect. VII.v"
        ownerCount={1}
      />,
    );

    expect(paragraphsIn(region)).toStrictEqual([
      "£12,000 estimated so far · £4,000 planned to 5 Apr · £4,000 left of £20,000",
    ]);
  });
});
