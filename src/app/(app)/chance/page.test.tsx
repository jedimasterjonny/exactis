import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accounts } from "@/data/accounts.fixture";
import { soundKept } from "@/data/household";
import { blank } from "@/data/household.fixture";
import { forget } from "@/hooks/use-futures";
import { getHousehold } from "@/store/household";
import { stubWorkers } from "@/test/futures-worker";

import Chance, { metadata } from "./page";

vi.mock("@/actions/milestones", () => ({
  removeMilestone: vi.fn(),
  saveMilestone: vi.fn(),
}));
vi.mock("@/store/household", () => ({ getHousehold: vi.fn() }));

// The household before anything is saved, as the store reads it, for
// each test to lay what the page reads over.
const { household } = soundKept(blank);

describe("Chance", () => {
  // jsdom has no Worker, and the chance of success draws its futures on two.
  beforeEach(() => {
    stubWorkers();
    // Each test opens a page of its own, with no run kept from the last.
    forget();
  });

  it("titles the page by its label in the navigation", () => {
    expect(metadata).toStrictEqual({ title: "Chance of success" });
  });

  it("hands the store's spread to the screen, which says why there is nothing to draw", async () => {
    vi.mocked(getHousehold).mockResolvedValue(household);

    render(await Chance());

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Chance of success",
    );
    expect(screen.getByText("Sect. II · Chance of success")).toHaveClass(
      "label",
    );
    expect(
      screen.getAllByText("No spread to draw the futures from"),
    ).not.toHaveLength(0);
    expect(
      screen.getByText(
        /^No BlackRock CMA is pulled\. Set it on Assumptions\.$/,
      ),
    ).toBeInTheDocument();
  });

  it("hands the store's accounts, lines and plan to the screen, which starts drawing the futures", async () => {
    vi.mocked(getHousehold).mockResolvedValue({
      ...household,
      accounts: [...accounts],
      spread: { inflation: 0.02, rate: 0.14 },
    });

    render(await Chance());

    expect(screen.getByText("Drawing 0 of 1,000 futures…")).toHaveClass(
      "text-muted-foreground",
    );
  });
});
