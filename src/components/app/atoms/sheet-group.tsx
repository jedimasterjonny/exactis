import type { JSX, ReactNode } from "react";

import { cn } from "cn";
import { useId } from "react";

interface SheetEmptyProps {
  readonly children: string;
}

interface SheetGroupProps {
  readonly children: ReactNode;
  readonly figure: string;
  readonly title: string;
}

interface SheetHeadingProps {
  readonly children: string;
  readonly className?: string;
  readonly figure: string;
  readonly id?: string;
}

// An item saying a group holds nothing, faint, in the group's list as
// a row would be.
export function SheetEmpty({ children }: SheetEmptyProps): JSX.Element {
  return <li className="py-3 text-sm text-muted-foreground">{children}</li>;
}

// A group of rows under its name and its subtotal, named by the name
// alone.
export function SheetGroup({
  children,
  figure,
  title,
}: SheetGroupProps): JSX.Element {
  const id = useId();
  return (
    <div aria-labelledby={id} role="group">
      <SheetHeading figure={figure} id={id}>
        {title}
      </SheetHeading>
      <ul className="divide-y">{children}</ul>
    </div>
  );
}

// A group's name and its subtotal, on one line under a rule, the name
// carrying the id a group is labelled by.
export function SheetHeading({
  children,
  className,
  figure,
  id,
}: SheetHeadingProps): JSX.Element {
  return (
    <h3
      className={cn(
        "flex items-baseline justify-between gap-4 border-b pb-2 label text-muted-foreground",
        className,
      )}
    >
      <span id={id}>{children}</span>
      <span className="figure">{figure}</span>
    </h3>
  );
}
