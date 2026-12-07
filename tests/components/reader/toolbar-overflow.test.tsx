// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToolbarOverflow } from "@/components/reader/toolbar-overflow";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { LocaleContext } from "@/lib/i18n/client";

describe("ToolbarOverflow", () => {
  it("opens mobile overflow commands from an accessible non-submit trigger", () => {
    const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
    });

    render(
      <LocaleContext.Provider value="en">
        <form onSubmit={onSubmit}>
          <ToolbarOverflow
            menuItems={<DropdownMenuItem>Download</DropdownMenuItem>}
            menuFooter={<div>2 episodes offline</div>}
          >
            <button type="button">Desktop download</button>
          </ToolbarOverflow>
        </form>
      </LocaleContext.Provider>,
    );

    const trigger = screen.getByRole("button", { name: "More controls" });

    expect(trigger).toHaveAttribute("type", "button");

    fireEvent.pointerDown(trigger);

    const menu = screen.getByRole("menu");
    expect(menu).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    expect(within(menu).getByText("2 episodes offline")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("uses localized accessible copy for the mobile overflow trigger", () => {
    render(
      <LocaleContext.Provider value="ko">
        <ToolbarOverflow menuItems={<DropdownMenuItem>Download</DropdownMenuItem>}>
          <button type="button">Desktop download</button>
        </ToolbarOverflow>
      </LocaleContext.Provider>,
    );

    expect(screen.getByRole("button", { name: "더 보기" })).toBeInTheDocument();
  });
});
