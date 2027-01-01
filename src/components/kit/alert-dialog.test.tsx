import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./alert-dialog";

describe("AlertDialog", () => {
  it("draws AlertDialogCancel at least 44px each way on a touch screen, beside the caller's classes", () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete item?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="ml-1" size="sm">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction isBusy size="sm" variant="destructive">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );

    const dialog = screen.getByRole("alertdialog", { name: "Delete item?" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    const action = within(dialog).getByRole("button", { name: "Delete" });

    expect(cancel).toHaveAttribute("data-slot", "alert-dialog-cancel");
    expect(cancel).toHaveClass(
      "pointer-coarse:min-h-11",
      "pointer-coarse:min-w-11",
      "h-7",
      "ml-1",
    );
    expect(action).toHaveAttribute("data-slot", "alert-dialog-action");
    expect(action).toHaveAttribute("aria-busy", "true");
    expect(action).toHaveClass(
      "pointer-coarse:min-h-11",
      "pointer-coarse:min-w-11",
    );
  });
});
