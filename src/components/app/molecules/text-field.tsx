import type { JSX } from "react";

import { useId } from "react";

import { Field } from "@/components/app/atoms/field";
import { Input } from "@/components/kit/input";

type TextFieldProps = {
  readonly error?: string | undefined;
  readonly hint?: string;
  readonly label: string;
  readonly maxLength?: number | undefined;
  readonly onValueChange?: (value: string) => void;
  readonly placeholder?: string;
  readonly suggestions?: readonly string[];
} & (
  | { readonly defaultValue?: never; readonly value: string }
  | { readonly defaultValue?: string; readonly value?: never }
);

// A line of text, such as a name, optional group label or note, which
// reports as it is typed, so a save can wait for one; every figure goes
// through a number field instead. It holds what it opened on, or the
// controlled value given where the caller owns the text, as a draft
// restored after hydration needs, and shows any error beneath the hint.
// When non-empty suggestions are given, a native datalist offers
// existing values without constraining free text, and the list attribute
// is omitted when none are provided so the input keeps its plain textbox
// role.
export function TextField({
  defaultValue,
  error,
  hint,
  label,
  maxLength,
  onValueChange,
  placeholder,
  suggestions,
  value,
}: TextFieldProps): JSX.Element {
  const listId = useId();
  const hasSuggestions = suggestions !== undefined && suggestions.length > 0;
  return (
    <Field error={error} hint={hint} label={label}>
      <Input
        defaultValue={defaultValue}
        maxLength={maxLength}
        onChange={(event) => {
          onValueChange?.(event.target.value);
        }}
        placeholder={placeholder}
        value={value}
        {...(hasSuggestions && { list: listId })}
      />
      {hasSuggestions && (
        <datalist id={listId}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      )}
    </Field>
  );
}
