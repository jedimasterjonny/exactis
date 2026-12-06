import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { KeptNote } from "./kept-note";

describe("KeptNote", () => {
  // The label is followed by a screen-reader colon and a regular space
  // so speech pauses cleanly and long first words wrap onto the next
  // line rather than breaking mid-word.
  it("reads the note back as one paragraph, after its label held whole", () => {
    render(
      <KeptNote className="border-t" note="Boiler replaced from savings" />,
    );

    expect(
      screen.getAllByRole("paragraph").map(({ textContent }) => textContent),
    ).toStrictEqual(["Your note: Boiler replaced from savings"]);
    expect(screen.getByRole("paragraph")).toHaveClass(
      "border-t",
      "wrap-anywhere",
    );
    expect(screen.getByText("Your note")).toHaveClass(
      "label",
      "whitespace-nowrap",
    );
  });
});
