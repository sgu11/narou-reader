// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { useQueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QueryProvider } from "@/components/query-provider";

function QueryClientProbe() {
  const client = useQueryClient();
  return <span>{client ? "query-ready" : "missing"}</span>;
}

describe("QueryProvider", () => {
  it("provides a TanStack Query client to child components", () => {
    render(
      <QueryProvider>
        <QueryClientProbe />
      </QueryProvider>,
    );

    expect(screen.getByText("query-ready")).toBeInTheDocument();
  });
});
