import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SheetEmpty, SheetGroup, SheetHeading } from "./sheet-group";

describe("SheetGroup", () => {
  it("labels the group by its title alone and renders its subtotal heading over a divided list", () => {
    render(
      <SheetGroup figure="£24,500" title="Cash">
        <li>Current account</li>
        <li>Reserve account</li>
      </SheetGroup>,
    );

    const group = screen.getByRole("group", { name: "Cash" });
    const heading = within(group).getByRole("heading", { level: 3 });

    expect(heading).toHaveTextContent("Cash£24,500");
    expect(within(heading).getByText("£24,500")).toHaveClass("figure", {
      exact: true,
    });
    expect(within(group).getByRole("list")).toHaveClass("divide-y", {
      exact: true,
    });
    expect(
      within(group)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toStrictEqual(["Current account", "Reserve account"]);
  });

  it("renders a muted empty placeholder item inside a group list", () => {
    render(
      <SheetGroup figure="£0" title="Other debts">
        <SheetEmpty>None</SheetEmpty>
      </SheetGroup>,
    );

    const item = within(
      screen.getByRole("group", { name: "Other debts" }),
    ).getByRole("listitem");

    expect(item).toHaveTextContent("None");
    expect(item).toHaveClass("py-3 text-sm text-muted-foreground", {
      exact: true,
    });
  });

  it("renders a standalone heading with base classes, merged caller classes, and an optional id on the label", () => {
    render(
      <>
        <SheetHeading figure="£410,000" id="property-heading">
          Property & vehicles
        </SheetHeading>
        <SheetHeading className="folded:hidden" figure="−£180,000">
          Secured on them
        </SheetHeading>
      </>,
    );

    const [primary, secondary] = screen.getAllByRole("heading", { level: 3 });

    expect(primary).toHaveClass(
      "flex items-baseline justify-between gap-4 border-b pb-2 label text-muted-foreground",
      { exact: true },
    );
    expect(screen.getByText("Property & vehicles")).toHaveAttribute(
      "id",
      "property-heading",
    );
    expect(screen.getByText("£410,000")).toHaveClass("figure", { exact: true });

    expect(secondary).toHaveClass(
      "flex items-baseline justify-between gap-4 border-b pb-2 label text-muted-foreground folded:hidden",
      { exact: true },
    );
    expect(screen.getByText("Secured on them")).not.toHaveAttribute("id");
  });
});
