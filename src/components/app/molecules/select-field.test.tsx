import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MonthField, SelectField } from "./select-field";

type Cadence = "month" | "year";

const options = [
  { label: "a year", value: "year" },
  { label: "a month", value: "month" },
] as const;

describe("SelectField", () => {
  it("labels a select that reports the chosen option's typed value", () => {
    const onValueChange = vi.fn<(value: Cadence) => void>();
    render(
      <SelectField
        defaultValue="year"
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Cadence" });

    expect(control).toHaveValue("year");
    expect(screen.getByText("Cadence")).toHaveClass("label");
    expect(screen.getAllByRole("option")).toHaveLength(2);

    fireEvent.change(control, { target: { value: "month" } });

    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("month");
    expect(control).toHaveValue("month");
  });

  it("holds a disabled choice as it stands", () => {
    render(
      <SelectField
        defaultValue="year"
        hint="Held while a line pays at it"
        isDisabled
        label="Cadence"
        options={options}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Cadence" });

    expect(control).toBeDisabled();
    expect(control).toHaveValue("year");
    expect(control).toHaveAccessibleDescription("Held while a line pays at it");
  });

  it("reports nothing for a value outside its options and shows a hint", () => {
    const onValueChange = vi.fn<(value: Cadence) => void>();
    render(
      <SelectField
        defaultValue="year"
        hint="How often the amount is paid in"
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), {
      target: { value: "week" },
    });

    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole("paragraph")).toHaveTextContent(
      "How often the amount is paid in",
    );
  });

  it("supports a controlled value steered by the caller", () => {
    const onValueChange = vi.fn<(value: Cadence) => void>();
    const { rerender } = render(
      <SelectField
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
        value="year"
      />,
    );

    const control = screen.getByRole("combobox", { name: "Cadence" });
    expect(control).toHaveValue("year");

    fireEvent.change(control, { target: { value: "month" } });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("month");

    rerender(
      <SelectField
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
        value="month"
      />,
    );
    expect(control).toHaveValue("month");
  });

  it("renders option groups after any flat options and resolves selections from groups", () => {
    const onValueChange = vi.fn<(value: string) => void>();
    render(
      <SelectField
        groups={[
          {
            label: "Securities",
            options: [{ label: "Northstar ISA", value: "port-isa" }],
          },
          {
            label: "Cash",
            options: [{ label: "Reserve Cash", value: "cash-reserve" }],
          },
        ]}
        label="Account"
        onValueChange={onValueChange}
        options={[{ label: "All accounts", value: "" }]}
        value=""
      />,
    );

    const control = screen.getByRole("combobox", { name: "Account" });
    expect(
      within(control)
        .getAllByRole("group")
        .map((group) => group.getAttribute("label")),
    ).toStrictEqual(["Securities", "Cash"]);

    fireEvent.change(control, { target: { value: "cash-reserve" } });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("cash-reserve");
  });

  it("renders option groups alone when no flat options are given", () => {
    const onValueChange = vi.fn<(value: Cadence) => void>();
    render(
      <SelectField
        defaultValue="year"
        groups={[{ label: "Intervals", options }]}
        label="Cadence"
        onValueChange={onValueChange}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Cadence" });
    fireEvent.change(control, { target: { value: "month" } });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("month");
  });

  it("shows a disabled dash for a null controlled value that disappears once a choice is held", () => {
    const onValueChange = vi.fn<(value: Cadence) => void>();
    const { rerender } = render(
      <SelectField
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
        value={null}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Cadence" });

    expect(control).toHaveValue("");
    expect(control).toHaveDisplayValue("—");
    expect(screen.getByRole("option", { name: "—" })).toBeDisabled();

    fireEvent.change(control, { target: { value: "" } });
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.change(control, { target: { value: "month" } });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("month");

    rerender(
      <SelectField
        label="Cadence"
        onValueChange={onValueChange}
        options={options}
        value="month"
      />,
    );

    expect(control).toHaveDisplayValue("a month");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
});

describe("MonthField", () => {
  it("labels a select of the twelve months showing the one it is given and reporting a picked one by number", () => {
    const onValueChange = vi.fn<(month: number) => void>();
    const { rerender } = render(
      <MonthField
        hint="One with the years left"
        label="Last payment"
        onValueChange={onValueChange}
        value={8}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Last payment" });

    expect(control).toHaveValue("8");
    expect(control).toHaveDisplayValue("September");
    expect(control).toHaveAccessibleDescription("One with the years left");
    expect(screen.getByText("Last payment")).toHaveClass("label");
    expect(screen.getAllByRole("option")).toHaveLength(12);

    fireEvent.change(control, { target: { value: "0" } });

    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(0);

    rerender(
      <MonthField
        label="Last payment"
        onValueChange={onValueChange}
        value={0}
      />,
    );

    expect(control).toHaveDisplayValue("January");
  });

  it("shows a dash for no month, which cannot be picked back once one is", () => {
    const onValueChange = vi.fn<(month: number) => void>();
    const { rerender } = render(
      <MonthField
        label="Last payment"
        onValueChange={onValueChange}
        value={null}
      />,
    );

    const control = screen.getByRole("combobox", { name: "Last payment" });

    expect(control).toHaveValue("");
    expect(control).toHaveDisplayValue("—");
    expect(screen.getByRole("option", { name: "—" })).toBeDisabled();

    fireEvent.change(control, { target: { value: "" } });

    expect(onValueChange).not.toHaveBeenCalled();

    rerender(<MonthField label="Last payment" value={11} />);

    expect(control).toHaveDisplayValue("December");
    expect(screen.getAllByRole("option")).toHaveLength(12);
  });
});
