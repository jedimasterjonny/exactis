import type { JSX } from "react";

import { Field as FieldPrimitive } from "@base-ui/react/field";

import type { Option, OptionGroup } from "@/lib/options";

import { Field } from "@/components/app/atoms/field";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@/components/kit/native-select";
import { monthName } from "@/lib/months";

interface MonthFieldProps {
  readonly hint?: string | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly label: string;
  readonly onValueChange?: (month: number) => void;
  readonly value: null | number;
}

type SelectChoice<TValue extends string> =
  | { readonly defaultValue: TValue; readonly value?: undefined }
  | { readonly defaultValue?: undefined; readonly value: null | TValue };

type SelectFieldProps<TValue extends string> = SelectChoice<TValue> & {
  readonly groups?: readonly OptionGroup<TValue>[];
  readonly hint?: string | undefined;
  readonly isDisabled?: boolean | undefined;
  readonly label: string;
  readonly onValueChange?: (value: TValue) => void;
  readonly options?: readonly Option<TValue>[];
};

// The twelve months by name, January being nought as the date gives it,
// each carrying its number as the option's value.
const months: readonly Option<string>[] = Array.from(
  { length: 12 },
  (_, month) => ({ label: monthName(month, "long"), value: String(month) }),
);

// A choice of a month of the year, held by value, for a month worked out
// from other figures: it shows the month it is given and follows it as
// it changes, and reports a picked one as its number rather than the
// option's string. A value of null shows a disabled dash that cannot be
// picked back once a month has been, and a month worked out elsewhere is
// shown held, so it reads as an answer rather than a choice.
export function MonthField({
  onValueChange,
  value,
  ...field
}: MonthFieldProps): JSX.Element {
  return (
    <SelectField
      {...field}
      onValueChange={(month) => {
        onValueChange?.(Number(month));
      }}
      options={months}
      value={value === null ? null : String(value)}
    />
  );
}

// A choice from a short fixed list, flat or grouped under optgroup
// headings. The select is Base UI's field control rendered as the
// native select, which is what ties it to the label the field draws.
// The choice may be held uncontrolled via defaultValue or controlled
// via value for filters or derived choices steered from elsewhere on
// the screen. A controlled value of null shows a disabled dash that
// disappears once a real choice is held, so a value that could not be
// worked out cannot be picked back. The change is reported as the
// option's typed value rather than the element's string, so a caller
// never parses what it already gave. A disabled choice is shown as it
// stands and cannot be changed, for a caller whose hint says why.
export function SelectField<TValue extends string>({
  defaultValue,
  groups = [],
  hint,
  isDisabled = false,
  label,
  onValueChange,
  options = [],
  value,
}: SelectFieldProps<TValue>): JSX.Element {
  const allOptions = [...options, ...groups.flatMap((group) => group.options)];

  return (
    <Field hint={hint} label={label}>
      <FieldPrimitive.Control
        {...(value === undefined ? { defaultValue } : { value: value ?? "" })}
        onChange={(event) => {
          const chosen = allOptions.find(
            (option) => option.value === event.target.value,
          );
          if (chosen !== undefined) {
            onValueChange?.(chosen.value);
          }
        }}
        render={
          <NativeSelect className="w-full" disabled={isDisabled}>
            {value === null && (
              <NativeSelectOption disabled value="">
                —
              </NativeSelectOption>
            )}
            {options.map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
            {groups.map((group) => (
              <NativeSelectOptGroup key={group.label} label={group.label}>
                {group.options.map((option) => (
                  <NativeSelectOption key={option.value} value={option.value}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            ))}
          </NativeSelect>
        }
      />
    </Field>
  );
}
