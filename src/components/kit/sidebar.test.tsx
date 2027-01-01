import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { stubViewport } from "@/test/dom";

import { SidebarMenuButton, SidebarProvider } from "./sidebar";

describe("SidebarMenuButton", () => {
  it("is 44px tall below the md breakpoint and on a touch screen, beside the caller's classes", () => {
    stubViewport(1024);
    render(
      <SidebarProvider>
        <SidebarMenuButton className="text-xs">Sign out</SidebarMenuButton>
      </SidebarProvider>,
    );

    expect(screen.getByRole("button", { name: "Sign out" })).toHaveClass(
      "h-8",
      "max-md:h-11",
      "pointer-coarse:h-11",
      "text-xs",
    );
  });

  // jsdom forces no colours, so the class that does is what is read.
  it("rests unboxed under forced colours, its rest box in the page's colour", () => {
    stubViewport(1024);
    render(
      <SidebarProvider>
        <SidebarMenuButton>Sign out</SidebarMenuButton>
      </SidebarProvider>,
    );

    expect(screen.getByRole("button", { name: "Sign out" })).toHaveClass(
      "forced-colors:outline-[Canvas]",
    );
  });
});
