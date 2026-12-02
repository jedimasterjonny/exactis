import type { JSX } from "react";

import { useId } from "react";

import { Field } from "@/components/app/atoms/field";
import { Input } from "@/components/kit/input";

interface TextFieldProps {
  readonly defaultValue?: string;
  readonly hint?: string;
  readonly label: string;
  readonly maxLength?: number | undefined;
  readonly onValueChange?: (value: string) => void;
  readonly placeholder?: string;
  readonly suggestions?: readonly string[];
}

// The text a form takes: a name or an optional group label, which
// reports as it is typed, so a save can wait for one; every figure goes
// through a number field instead. When non-empty suggestions are given,
// a native datalist offers existing values without constraining free
// text, and the list attribute is omitted when none are provided so the
// input keeps its plain textbox role.
export function TextField({
  defaultValue,
  hint,
  label,
  maxLength,
  onValueChange,
  placeholder,
  suggestions,
}: TextFieldProps): JSX.Element {
  const listId = useId();
  const hasSuggestions = suggestions !== undefined && suggestions.length > 0;
  return (
    <Field hint={hint} label={label}>
      <Input
        defaultValue={defaultValue}
        maxLength={maxLength}
        onChange={(event) => {
          onValueChange?.(event.target.value);
        }}
        placeholder={placeholder}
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
