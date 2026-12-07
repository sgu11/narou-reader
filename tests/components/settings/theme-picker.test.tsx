// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThemePicker } from "@/components/settings/theme-picker";

describe("ThemePicker", () => {
  beforeEach(() => {
    document.documentElement.setAttribute("data-theme", "paper");
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
    document.cookie = "theme=;path=/;max-age=0;SameSite=Lax";
  });

  it("marks the active theme as pressed", () => {
    render(<ThemePicker />);

    expect(screen.getByRole("button", { name: /Paper/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: /Night/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("updates the active theme without submitting parent forms", async () => {
    const submissions: string[] = [];

    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submissions.push("submit");
        }}
      >
        <ThemePicker />
      </form>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Sepia/i }));

    expect(document.documentElement).toHaveAttribute("data-theme", "sepia");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Sepia/i })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });
    expect(submissions).toEqual([]);
  });
});
