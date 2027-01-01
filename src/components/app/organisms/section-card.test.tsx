import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SectionCard } from "./section-card";

describe("SectionCard", () => {
  it("is a region named by its title, with the label above and the content beneath", () => {
    render(
      <SectionCard className="pb-0" label="Sect. II.i" title="Accounts">
        <p>Rows</p>
      </SectionCard>,
    );

    const region = screen.getByRole("region", { name: "Accounts" });

    expect(region).toHaveClass("pb-0");
    expect(region).not.toHaveAttribute("id");
    expect(region).not.toHaveClass("scroll-mt-4");
    expect(within(region).getByText("Sect. II.i")).toHaveClass("label");
    expect(
      within(region).getByRole("heading", { level: 2, name: "Accounts" }),
    ).toBeInTheDocument();
    expect(within(region).getByRole("paragraph")).toHaveTextContent("Rows");
    expect(within(region).queryByRole("button")).not.toBeInTheDocument();
  });

  it("writes the caption beneath the title when given one", () => {
    render(
      <SectionCard
        caption="Paid in this order."
        label="Sect. II.iii"
        title="Order of payment"
      >
        <p>Chain</p>
      </SectionCard>,
    );

    expect(
      within(
        screen.getByRole("region", { name: "Order of payment" }),
      ).getByText("Paid in this order."),
    ).toHaveClass("text-muted-foreground");
  });

  // Two cards on one screen are two regions, each named by its own
  // title rather than by the other's.
  it("names each card by its own title, and puts its actions in the header", () => {
    render(
      <>
        <SectionCard
          actions={<button type="button">Add account</button>}
          label="Sect. II.i"
          title="Accounts"
        >
          <p>Rows</p>
        </SectionCard>
        <SectionCard label="Sect. II.ii" title="Property and vehicles">
          <p>Assets</p>
        </SectionCard>
      </>,
    );

    expect(
      within(screen.getByRole("region", { name: "Accounts" })).getByRole(
        "button",
        { name: "Add account" },
      ),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("region", { name: "Property and vehicles" }),
      ).queryByRole("button"),
    ).not.toBeInTheDocument();
  });

  it("puts controls in the header, beneath the title and above the content", () => {
    render(
      <SectionCard
        controls={<input aria-label="Year" type="range" />}
        label="Sect. III.iii"
        title="Cash flow each month"
      >
        <p>Flow</p>
      </SectionCard>,
    );

    const region = screen.getByRole("region", { name: "Cash flow each month" });
    const header = within(region).getByText(
      (_content, element) =>
        element?.getAttribute("data-slot") === "card-header",
    );

    expect(header).toContainElement(
      within(region).getByRole("slider", { name: "Year" }),
    );
    expect(header).toHaveClass("gap-4");
    expect(header).not.toContainElement(within(region).getByRole("paragraph"));
  });

  it("forwards an optional anchor id with scroll margin without colliding with the heading id", () => {
    render(
      <SectionCard
        id="allowances"
        label="Sect. III.iii"
        title="Tax-year allowances"
      >
        <p>Summary</p>
      </SectionCard>,
    );

    const region = screen.getByRole("region", { name: "Tax-year allowances" });
    const heading = within(region).getByRole("heading", {
      level: 2,
      name: "Tax-year allowances",
    });

    expect(region).toHaveAttribute("id", "allowances");
    expect(region).toHaveClass("scroll-mt-4", "sm:scroll-mt-8");
    expect(heading.id).not.toBe("allowances");
    expect(region).toHaveAttribute("aria-labelledby", heading.id);
  });
});
