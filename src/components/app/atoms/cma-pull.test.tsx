import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Cma } from "@/data/cma";
import type { Answer } from "@/lib/answer";

import { pullCma } from "@/actions/cma";
import { Toaster } from "@/components/kit/toast";
import { bnyCma, cma } from "@/data/cma.fixture";
import { refused, saved } from "@/lib/answer";

import { CmaPull } from "./cma-pull";

vi.mock("@/actions/cma", () => ({ pullCma: vi.fn() }));

describe("CmaPull", () => {
  it("pulls BlackRock's workbook, holding while it is on its way, and says what it pulled", async () => {
    const answer = Promise.withResolvers<Answer<Cma>>();
    vi.mocked(pullCma).mockReturnValue(answer.promise);
    render(<CmaPull house="blackrock" />, { wrapper: Toaster });
    const pull = screen.getByRole("button", { name: "Pull BlackRock CMA" });

    fireEvent.click(pull);

    await waitFor(() => {
      expect(pull).toHaveAttribute("aria-busy", "true");
    });
    expect(pullCma).toHaveBeenCalledWith("blackrock");

    answer.resolve(saved(cma));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BlackRock CMA pulled" }),
      ).toHaveAccessibleDescription("August 2026, data as of 30 Jun 2026");
    });
    await waitFor(() => {
      expect(pull).not.toHaveAttribute("aria-busy");
    });
  });

  it("pulls BNY's workbook and announces the edition and update day", async () => {
    vi.mocked(pullCma).mockResolvedValue(saved(bnyCma));
    render(<CmaPull house="bny" />, { wrapper: Toaster });

    fireEvent.click(screen.getByRole("button", { name: "Pull BNY CMA" }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BNY CMA pulled" }),
      ).toHaveAccessibleDescription("2026 edition, updated 27 Jan 2026");
    });
    expect(pullCma).toHaveBeenCalledWith("bny");
  });

  it("says why when a pull is refused, naming the house", async () => {
    vi.mocked(pullCma).mockResolvedValueOnce(
      refused("BlackRock did not send its capital market assumptions"),
    );
    const { rerender } = render(<CmaPull house="blackrock" />, {
      wrapper: Toaster,
    });

    fireEvent.click(screen.getByRole("button", { name: "Pull BlackRock CMA" }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BlackRock CMA not pulled" }),
      ).toHaveAccessibleDescription(
        "BlackRock did not send its capital market assumptions",
      );
    });

    vi.mocked(pullCma).mockResolvedValueOnce(
      refused("BNY Investments did not send its capital market assumptions"),
    );
    rerender(<CmaPull house="bny" />);
    fireEvent.click(screen.getByRole("button", { name: "Pull BNY CMA" }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BNY CMA not pulled" }),
      ).toHaveAccessibleDescription(
        "BNY Investments did not send its capital market assumptions",
      );
    });
  });
});
