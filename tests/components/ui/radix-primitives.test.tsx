// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

describe("Radix-backed UI primitives", () => {
  it("renders a tab set with accessible tab roles", () => {
    render(
      <Tabs defaultValue="reading">
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="reading">Reading</TabsTrigger>
          <TabsTrigger value="translation">Translation</TabsTrigger>
        </TabsList>
        <TabsContent value="reading">Reader controls</TabsContent>
        <TabsContent value="translation">Model controls</TabsContent>
      </Tabs>,
    );

    expect(screen.getByRole("tab", { name: "Reading" })).toBeInTheDocument();
    expect(screen.getByText("Reader controls")).toBeInTheDocument();
  });

  it("renders an open tooltip", async () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>Sync</TooltipTrigger>
          <TooltipContent>Refresh metadata</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );

    expect(screen.getByRole("button", { name: "Sync" })).toBeInTheDocument();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Refresh metadata");
  });
});
