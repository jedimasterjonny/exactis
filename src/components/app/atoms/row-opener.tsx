import type { Route } from "next";
import type { JSX } from "react";

import { cn } from "cn";
import Link from "next/link";

// What the row opens: a handler, for a row edited here or a disclosure
// header toggling its panel, or the screen a row held here is set on.
// The class is the caller's, for how its line lays the name out, as the
// folded lines stretch it across theirs.
type RowOpenerProps = {
  readonly children: string;
  readonly className?: string;
  readonly weight?: "medium" | "normal";
} & (
  | {
      readonly controls: string;
      readonly href?: never;
      readonly isExpanded: boolean;
      readonly onOpen: () => void;
    }
  | {
      readonly controls?: never;
      readonly href: Route;
      readonly isExpanded?: never;
      readonly onOpen?: never;
    }
  | {
      readonly controls?: never;
      readonly href?: never;
      readonly isExpanded?: never;
      readonly onOpen: () => void;
    }
);

// What makes the name cover the row: the press reaches the nearest box
// the caller positions, which is the whole row, and the focus ring is
// drawn around what it covers. The name stays the name, left-aligned,
// so it reads as the row's title rather than as a control set into it;
// font weight is applied separately so subordinate child rows can take
// normal weight without conflicting utilities.
const covering =
  "text-left after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset";

// A row's name as what opens the row, for a row laid out in columns, as
// a folded row's name is on its lines: its press covers the whole row,
// so the row opens from anywhere on it, as an account's does. A row
// edited here opens with the handler; a disclosure row passes controls
// and isExpanded to announce its collapsible panel; a row held here,
// set on another screen, is a link to that screen, so a press on it
// goes where it can be changed rather than nowhere. The chevron or the
// lock that says which is the caller's, at the row's end.
export function RowOpener({
  children,
  className,
  controls,
  href,
  isExpanded,
  onOpen,
  weight = "medium",
}: RowOpenerProps): JSX.Element {
  const classes = cn(
    covering,
    weight === "normal" ? "font-normal" : "font-medium",
    className,
  );
  return href === undefined ? (
    <button
      {...(controls !== undefined && {
        "aria-controls": controls,
        "aria-expanded": isExpanded,
      })}
      className={classes}
      onClick={onOpen}
      type="button"
    >
      {children}
    </button>
  ) : (
    <Link className={classes} href={href}>
      {children}
    </Link>
  );
}
