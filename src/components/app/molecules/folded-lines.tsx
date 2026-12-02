import type { Route } from "next";
import type { JSX, ReactNode } from "react";

import { cn } from "cn";
import { ChevronDown, ChevronRight } from "lucide-react";

import { RowOpener } from "@/components/app/atoms/row-opener";

interface CommonFoldedLinesProps {
  readonly children?: ReactNode;
  readonly figure: string;
  readonly isFigureMuted?: boolean;
  readonly isSubordinate?: boolean;
  readonly name: string;
}

interface Disclosure {
  readonly controls: string;
  readonly isExpanded: boolean;
}

type FoldedLinesProps = CommonFoldedLinesProps &
  (
    | {
        readonly disclosure: Disclosure;
        readonly href?: never;
        readonly lock?: never;
        readonly onOpen: () => void;
      }
    | {
        readonly disclosure?: never;
        readonly href?: Route | undefined;
        readonly lock?: ReactNode;
        readonly onOpen?: (() => void) | undefined;
      }
  );

// A row of a ledger as a narrow width draws it: the name and the figure
// that matters most across the first line and the rest beneath, faint,
// a line apiece and wrapping where the line runs long. The lines are
// drawn into whatever box the caller folds a row into, a table's cell or
// a list's item, which is the box shown only while folded. Given
// something to open, the name is a button whose press covers the nearest
// box the caller positions, which is the whole row, with a chevron at
// the line's end saying so: a row folded has no room left for a pencil,
// so a tap anywhere on it opens it. A disclosure row passes its panel id
// and expanded state to render a rotating ChevronDown in place of the
// right chevron; a subordinate child row lowers its title and figure to
// normal weight. The focus ring is drawn around what the button covers
// for the same reason. A row that opens nothing, a total, keeps the
// chevron's place unseen, so its figure lines up with the figures above
// it. The figure is held to one line, as every figure is, so a narrow
// row wraps the name rather than breaking a minus from its pounds. The
// first line and the lines beneath it are boxes, so a screen reader
// reads a pause between them rather than running the figure into the
// line after it, and what goes beneath may be a box itself. A row locked
// against editing here draws the lock it is given in the chevron's place
// instead, the lock its caller draws in the row's actions too, so a row
// that will not open says why rather than seeming not to answer; its
// caller gives it nothing to open, or the screen it is set on, which its
// name then links to, covering the row as the button does, so a tap goes
// where it can be changed. A figure its caller mutes in the row's
// column, as a target of nothing is, is muted here too.
export function FoldedLines({
  children,
  disclosure,
  figure,
  href,
  isFigureMuted = false,
  isSubordinate = false,
  lock,
  name,
  onOpen,
}: FoldedLinesProps): JSX.Element {
  const weight = isSubordinate ? "normal" : "medium";
  const weightClass = isSubordinate ? "font-normal" : "font-medium";
  return (
    <>
      <div className="flex items-baseline gap-3">
        {onOpen === undefined && href !== undefined && (
          <RowOpener className="flex-1" href={href} weight={weight}>
            {name}
          </RowOpener>
        )}
        {onOpen === undefined && href === undefined && (
          <span className={cn("flex-1", weightClass)}>{name}</span>
        )}
        {onOpen !== undefined && (
          <RowOpener
            className="flex-1"
            onOpen={onOpen}
            weight={weight}
            {...(disclosure !== undefined && {
              controls: disclosure.controls,
              isExpanded: disclosure.isExpanded,
            })}
          >
            {name}
          </RowOpener>
        )}
        <span
          className={cn(
            "figure",
            weightClass,
            isFigureMuted && "text-muted-foreground",
          )}
        >
          {figure}
        </span>
        <Trailing
          disclosure={disclosure}
          hasOpener={onOpen !== undefined}
          lock={lock}
        />
      </div>
      {children !== undefined && (
        <div className="mt-1 grid gap-0.5 text-xs text-muted-foreground">
          {children}
        </div>
      )}
    </>
  );
}

// The trailing indicator on the first line: the caller's lock, a
// rotating disclosure chevron, or the row's right chevron (kept unseen
// when the row opens nothing so figures still align).
function Trailing({
  disclosure,
  hasOpener,
  lock,
}: {
  readonly disclosure: Disclosure | undefined;
  readonly hasOpener: boolean;
  readonly lock: ReactNode;
}): JSX.Element {
  if (lock !== undefined) {
    return <span className="self-center">{lock}</span>;
  }
  if (disclosure !== undefined) {
    return (
      <ChevronDown
        aria-hidden
        className={cn(
          "size-4 self-center text-muted-foreground transition-transform motion-reduce:transition-none",
          disclosure.isExpanded && "rotate-180",
        )}
      />
    );
  }
  return (
    <ChevronRight
      aria-hidden
      className={cn(
        "size-4 self-center text-muted-foreground",
        !hasOpener && "invisible",
      )}
    />
  );
}
