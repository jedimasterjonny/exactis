import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TextField } from "./text-field";

describe("TextField", () => {
  it("labels an input that reports as it is typed", () => {
    const onValueChange = vi.fn<(value: string) => void>();
    render(
      <TextField
        label="Name"
        onValueChange={onValueChange}
        placeholder="Workplace pension"
      />,
    );

    const input = screen.getByRole("textbox", { name: "Name" });

    expect(input).toHaveAttribute("placeholder", "Workplace pension");
    expect(screen.getByText("Name")).toHaveClass("label");

    fireEvent.change(input, { target: { value: "Lifetime ISA" } });

    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("Lifetime ISA");
    expect(input).toHaveValue("Lifetime ISA");
  });

  it("takes a default value, maxLength, and shows a hint when given one", () => {
    render(
      <TextField
        defaultValue="Home"
        hint="As it appears on the statement"
        label="Name"
        maxLength={200}
      />,
    );

    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveValue("Home");
    expect(input).toHaveAttribute("maxLength", "200");
    expect(screen.getByRole("paragraph")).toHaveTextContent(
      "As it appears on the statement",
    );
  });

  it("links a native datalist only when given non-empty suggestions", () => {
    const { rerender } = render(<TextField label="Group" suggestions={[]} />);

    const plain = screen.getByRole("textbox", { name: "Group" });
    expect(plain).not.toHaveAttribute("list");

    rerender(
      <TextField
        label="Group"
        suggestions={["Alex schooling", "Sam schooling"]}
      />,
    );

    const combo = screen.getByRole("combobox", { name: "Group" });
    const listId = combo.getAttribute("list");
    expect(listId).not.toBeNull();
    // eslint-disable-next-line testing-library/no-node-access -- datalist and its option elements have no accessible role query in jsdom
    const datalist = document.getElementById(listId ?? "");
    expect(datalist?.tagName).toBe("DATALIST");
    // eslint-disable-next-line testing-library/no-node-access -- option values inside a datalist are read off the datalist element
    const options = datalist?.querySelectorAll("option") ?? [];
    expect(Array.from(options, (option) => option.value)).toStrictEqual([
      "Alex schooling",
      "Sam schooling",
    ]);
  });
});
