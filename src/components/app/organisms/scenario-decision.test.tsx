import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Decision } from "@/store/household";

import {
  adoptScenario,
  enterScenario,
  rejectScenario,
} from "@/actions/scenarios";
import { Toaster } from "@/components/kit/toast";
import { refused, saved } from "@/lib/answer";
import { field, openDialog } from "@/test/dom";

import { ScenarioDecision } from "./scenario-decision";

const push = vi.fn<ReturnType<typeof useRouter>["push"]>();

// The versions the page deciding was drawn from, invented.
const shown = { household: 4, scenario: 2 };

// The buttons the decision offers, by what they say.
function offered(): (null | string)[] {
  return screen.getAllByRole("button").map(({ textContent }) => textContent);
}

// The decision on Four-day week, undecided and able to be made the
// household unless said otherwise, under a title that takes the focus
// as the screen's does. Each answer reports through the toast manager,
// which needs its Toaster mounted.
function renderDecision(
  decision: Decision["kind"] | null = null,
  isAdoptable = true,
): void {
  render(
    <>
      <h1 tabIndex={-1}>Four-day week beside the household</h1>
      <ScenarioDecision
        decision={decision}
        isAdoptable={isAdoptable}
        name="Four-day week"
        shown={shown}
      />
    </>,
    { wrapper: Toaster },
  );
}

// What a toast says: its title and the line beneath it.
async function toasted(title: string, description: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.getByRole("dialog", { name: title }),
    ).toHaveAccessibleDescription(description);
  });
}

describe("ScenarioDecision", () => {
  beforeEach(() => {
    vi.mocked(useRouter).mockReturnValue({
      back: vi.fn<() => void>(),
      bfcacheId: "",
      forward: vi.fn<() => void>(),
      prefetch: vi.fn<() => void>(),
      push,
      refresh: vi.fn<() => void>(),
      replace: vi.fn<() => void>(),
    });
  });

  it.each<[Decision["kind"] | null, boolean, readonly string[]]>([
    [null, true, ["Make this the household…", "Decide against…"]],
    [null, false, ["Decide against…"]],
    ["rejected", true, ["Make this the household…", "Open the scenario"]],
    ["rejected", false, ["Open the scenario"]],
    ["adopted", false, ["Open the scenario"]],
  ])(
    "offers what a scenario so decided can be, and never the same decision twice",
    (decision, isAdoptable, buttons) => {
      renderDecision(decision, isAdoptable);

      expect(offered()).toStrictEqual(buttons);
    },
  );

  // jsdom lays nothing out, so the class that lets them wrap is read.
  it("draws its buttons in a row of their own that wraps where they do not fit side by side", () => {
    renderDecision("rejected");

    const open = screen.getByRole("button", { name: "Open the scenario" });
    const make = screen.getByRole("button", {
      name: "Make this the household…",
    });
    // eslint-disable-next-line testing-library/no-node-access -- the row is a layout box with no role or text of its own to query by
    const row = open.parentElement;

    expect(row).toHaveClass("flex", "flex-wrap");
    // eslint-disable-next-line testing-library/no-node-access -- the same row, by the same box
    expect(make.parentElement).toBe(row);
  });

  it("makes the scenario the household once asked, with why, and hands the focus to the title", async () => {
    vi.mocked(adoptScenario).mockResolvedValue(
      saved({ isDecided: true, isPortfolioSynced: true }),
    );
    renderDecision();

    fireEvent.click(
      screen.getByRole("button", { name: "Make this the household…" }),
    );

    const dialog = screen.getByRole("dialog", {
      name: "Make Four-day week the household?",
    });

    // The dialog hands the focus to its first field a frame after it
    // opens. Deciding before that frame, as no one can, lets it land
    // after the title has the focus and before the dialog is gone, so it
    // takes the focus into a field about to be removed.
    await waitFor(() => {
      expect(field("Why", dialog)).toHaveFocus();
    });

    expect(within(dialog).getByText("Scenario")).toHaveClass("text-brand");
    expect(dialog).toHaveAccessibleDescription(
      "The scenario's plan, its target allocation included, replaces the household's. The household keeps its own balances, progress points and house prices, whatever the scenario holds. The BlackRock and BNY CMAs, the BoE curve and the portfolio holdings are each the newer of the two. The scenario is kept under Made the household.",
    );
    expect(field("Why", dialog)).toHaveAccessibleDescription(
      "Optional, up to 200 characters. Kept with the decision, to read back later.",
    );

    fireEvent.change(field("Why", dialog), {
      target: { value: "Fridays are worth it" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Make the household" }),
    );

    expect(adoptScenario).toHaveBeenCalledExactlyOnceWith(
      "Four-day week",
      shown,
      "Fridays are worth it",
    );
    await toasted(
      "Four-day week is the household",
      "Edits are saved to the household",
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: "Make Four-day week the household?",
        }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  // Making Four-day week the household moves a share of the target
  // allocation, which deciding against it does not touch.
  it("says adopting also updates the household's portfolio file where making the scenario the household moves a share", () => {
    render(
      <ScenarioDecision
        decision={null}
        isAdoptable
        isRetargeted
        name="Four-day week"
        shown={shown}
      />,
      { wrapper: Toaster },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Make this the household…" }),
    );

    expect(openDialog()).toHaveAccessibleDescription(
      "The scenario's plan, its target allocation included, replaces the household's. The household keeps its own balances, progress points and house prices, whatever the scenario holds. The BlackRock and BNY CMAs, the BoE curve and the portfolio holdings are each the newer of the two. The scenario is kept under Made the household. Adopting also updates the Asset Allocation target weights in the household's portfolio file to match this scenario.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));

    expect(openDialog()).toHaveAccessibleDescription(
      "The household is not touched. The scenario is kept under Decided against in the scenario menu, and can be opened again from there.",
    );
  });

  it.each([
    [
      false,
      true,
      "Edits are saved to the household; the scenario's decision could not be kept, so it is left undecided",
    ],
    [
      true,
      false,
      "Edits are saved to the household; the portfolio file's target weights could not be updated yet",
    ],
    [
      false,
      false,
      "Edits are saved to the household; the portfolio file's target weights could not be updated yet, and the scenario's decision could not be kept, so it is left undecided",
    ],
  ])(
    "reports secondary write caveats when the household was replaced (isDecided=%s, isPortfolioSynced=%s)",
    async (isDecided, isPortfolioSynced, description) => {
      vi.mocked(adoptScenario).mockResolvedValue(
        saved({ isDecided, isPortfolioSynced }),
      );
      renderDecision("rejected");

      fireEvent.click(
        screen.getByRole("button", { name: "Make this the household…" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Make the household" }),
      );

      expect(adoptScenario).toHaveBeenCalledExactlyOnceWith(
        "Four-day week",
        shown,
        "",
      );
      await toasted("Four-day week is the household", description);
    },
  );

  it("decides against the scenario once asked, a blank reason sent as typed", async () => {
    vi.mocked(rejectScenario).mockResolvedValue(saved(undefined));
    renderDecision();

    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));

    const dialog = screen.getByRole("dialog", {
      name: "Decide against Four-day week?",
    });

    expect(dialog).toHaveAccessibleDescription(
      "The household is not touched. The scenario is kept under Decided against in the scenario menu, and can be opened again from there.",
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Decide against" }),
    );

    expect(rejectScenario).toHaveBeenCalledExactlyOnceWith(
      "Four-day week",
      shown,
      "",
    );
    await toasted(
      "Decided against Four-day week",
      "Kept in the scenario menu, under Decided against",
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /\?$/u }),
      ).not.toBeInTheDocument();
    });
  });

  it("holds the confirm while the reason runs past 200 characters", () => {
    renderDecision();

    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));

    const dialog = openDialog();
    const confirm = within(dialog).getByRole("button", {
      name: "Decide against",
    });

    fireEvent.change(field("Why", dialog), {
      target: { value: "x".repeat(201) },
    });

    expect(confirm).toBeDisabled();

    fireEvent.change(field("Why", dialog), {
      target: { value: `  ${"x".repeat(200)} ` },
    });

    expect(confirm).toBeEnabled();
  });

  it("keeps the dialog open and says why when the store refuses the decision", async () => {
    vi.mocked(rejectScenario).mockResolvedValue(
      refused(
        "The scenario changed while this was being decided, so nothing was",
      ),
    );
    renderDecision();

    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));
    fireEvent.click(screen.getByRole("button", { name: "Decide against" }));

    await toasted(
      "Decision not kept",
      "The scenario changed while this was being decided, so nothing was",
    );
    expect(
      screen.getByRole("dialog", { name: "Decide against Four-day week?" }),
    ).toBeInTheDocument();
  });

  // The answer is settled before the test ends, since an action still
  // on its way holds every transition after it, the next test's too.
  it("holds every button while a decision is on its way to the store", async () => {
    const answer =
      Promise.withResolvers<Awaited<ReturnType<typeof adoptScenario>>>();
    vi.mocked(adoptScenario).mockReturnValue(answer.promise);
    renderDecision();

    fireEvent.click(
      screen.getByRole("button", { name: "Make this the household…" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Make the household" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Make the household" }),
      ).toHaveAttribute("aria-busy", "true");
    });
    expect(
      screen.getByRole("button", { hidden: true, name: "Decide against…" }),
    ).toBeDisabled();

    answer.resolve(saved({ isDecided: true, isPortfolioSynced: true }));

    await toasted(
      "Four-day week is the household",
      "Edits are saved to the household",
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Decide against…" }),
      ).toBeEnabled();
    });
  });

  it("opens a decided scenario on the dashboard, saying it takes no edits", async () => {
    vi.mocked(enterScenario).mockResolvedValue(saved("Four-day week"));
    renderDecision("adopted", false);

    fireEvent.click(screen.getByRole("button", { name: "Open the scenario" }));

    expect(enterScenario).toHaveBeenCalledExactlyOnceWith("Four-day week");
    await toasted(
      "Four-day week opened",
      "It is decided, so it takes no edits; make a new scenario from it to change it",
    );
    expect(push).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("stays put and says why when the scenario cannot be opened", async () => {
    vi.mocked(enterScenario).mockResolvedValue(
      refused("No scenario is kept under that name"),
    );
    renderDecision("rejected");

    fireEvent.click(screen.getByRole("button", { name: "Open the scenario" }));

    await toasted("Scenario not opened", "No scenario is kept under that name");
    expect(push).not.toHaveBeenCalled();
  });

  it("drops the question on cancel and sends nothing", () => {
    renderDecision();

    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rejectScenario).not.toHaveBeenCalled();
  });

  // Decided where the screen has no title to hand the focus to.
  it("hands the focus nowhere where there is no title", async () => {
    vi.mocked(rejectScenario).mockResolvedValue(saved(undefined));
    render(
      <ScenarioDecision
        decision={null}
        isAdoptable={false}
        name="Four-day week"
        shown={shown}
      />,
      { wrapper: Toaster },
    );

    fireEvent.click(screen.getByRole("button", { name: "Decide against…" }));

    // The dialog hands the focus to Why a frame after it opens, as the
    // title's test waits for, so the focus is in the dialog when it goes,
    // as it is for anyone deciding.
    await waitFor(() => {
      expect(field("Why")).toHaveFocus();
    });

    fireEvent.click(screen.getByRole("button", { name: "Decide against" }));

    await toasted(
      "Decided against Four-day week",
      "Kept in the scenario menu, under Decided against",
    );
    // The toast lands before the dialog closes, which is a transition of
    // its own, so the focus is read once the dialog has gone.
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /\?$/u }),
      ).not.toBeInTheDocument();
    });
    expect(document.body).toHaveFocus();
  });
});
