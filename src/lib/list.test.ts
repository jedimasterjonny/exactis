// @vitest-environment node
import { describe, expect, it } from "vitest";

import { listed } from "./list";

describe("listed", () => {
  it("formats one, two, and three or more names as an en-GB conjunction", () => {
    expect(listed.format(["Salary"])).toBe("Salary");
    expect(listed.format(["Salary", "Salary step-up"])).toBe(
      "Salary and Salary step-up",
    );
    expect(listed.format(["A", "B", "C"])).toBe("A, B and C");
  });
});
