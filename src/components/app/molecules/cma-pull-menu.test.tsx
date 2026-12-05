import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Cma } from "@/data/cma";
import type { Answer } from "@/lib/answer";

import { pullCma } from "@/actions/cma";
import { Toaster } from "@/components/kit/toast";
import { bnyCma, cma } from "@/data/cma.fixture";
import { refused, saved } from "@/lib/answer";

import { CmaPullMenu } from "./cma-pull-menu";

vi.mock("@/actions/cma", () => ({ pullCma: vi.fn() }));

describe("CmaPullMenu", () => {
  it("lists both houses with their current vintage dates or not-pulled state", async () => {
    const { rerender } = render(<CmaPullMenu bny={null} cma={null} />, {
      wrapper: Toaster,
    });

    fireEvent.click(screen.getByRole("button", { name: "Pull CMA" }));
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toStrictEqual([
      "BlackRock (20y)Not pulled yet",
      "BNY (10y)Not pulled yet",
    ]);

    rerender(
      <CmaPullMenu
        bny={{ latest: bnyCma, previous: null }}
        cma={{ latest: cma, previous: null }}
      />,
    );
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toStrictEqual([
      "BlackRock (20y)Aug 2026, data 30 Jun 2026",
      "BNY (10y)2026 edition, updated 27 Jan 2026",
    ]);
  });

  it("pulls BlackRock with a busy trigger label and reports success via toast", async () => {
    const answer = Promise.withResolvers<Answer<Cma>>();
    vi.mocked(pullCma).mockReturnValue(answer.promise);
    render(<CmaPullMenu bny={null} cma={null} />, { wrapper: Toaster });

    fireEvent.click(screen.getByRole("button", { name: "Pull CMA" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^BlackRock \(20y\)/ }),
    );

    expect(pullCma).toHaveBeenCalledExactlyOnceWith("blackrock");
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Pulling BlackRock…" }),
      ).toHaveAttribute("aria-busy", "true");
    });
    const busyTrigger = screen.getByRole("button", {
      name: "Pulling BlackRock…",
    });
    expect(busyTrigger).toBeEnabled();
    expect(busyTrigger).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busyTrigger);
    fireEvent.keyDown(busyTrigger, { key: "ArrowDown" });
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();

    answer.resolve(saved(cma));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BlackRock CMA pulled" }),
      ).toHaveAccessibleDescription("August 2026, data as of 30 Jun 2026");
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Pull CMA" }),
      ).not.toHaveAttribute("aria-busy");
    });
  });

  it("pulls BNY with a busy trigger label and reports success and refusal via toast", async () => {
    const answer = Promise.withResolvers<Answer<Cma>>();
    vi.mocked(pullCma).mockReturnValueOnce(answer.promise);
    render(<CmaPullMenu bny={null} cma={null} />, { wrapper: Toaster });

    fireEvent.click(screen.getByRole("button", { name: "Pull CMA" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^BNY \(10y\)/ }),
    );

    expect(pullCma).toHaveBeenCalledExactlyOnceWith("bny");
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Pulling BNY…" }),
      ).toHaveAttribute("aria-busy", "true");
    });

    answer.resolve(saved(bnyCma));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BNY CMA pulled" }),
      ).toHaveAccessibleDescription("2026 edition, updated 27 Jan 2026");
    });

    vi.mocked(pullCma).mockResolvedValueOnce(
      refused("BNY Investments did not send its capital market assumptions"),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Pull CMA" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^BNY \(10y\)/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "BNY CMA not pulled" }),
      ).toHaveAccessibleDescription(
        "BNY Investments did not send its capital market assumptions",
      );
    });
  });
});
