// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import type { ColumnDef } from "@tanstack/react-table";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DataTable } from "@/components/ui/data-table";

interface Row {
  name: string;
  count: number;
}

const columns: Array<ColumnDef<Row>> = [
  {
    accessorKey: "name",
    header: "Name",
  },
  {
    accessorKey: "count",
    header: "Count",
  },
];

describe("DataTable", () => {
  it("renders an empty label", () => {
    render(<DataTable columns={columns} data={[]} emptyLabel="Nothing here" />);

    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("sorts and paginates rows", () => {
    render(
      <DataTable
        columns={columns}
        data={[
          { name: "Low", count: 1 },
          { name: "High", count: 5 },
          { name: "Mid", count: 3 },
        ]}
        emptyLabel="Nothing here"
        defaultSorting={[{ id: "count", desc: true }]}
        pageSize={2}
      />,
    );

    const bodyRows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(bodyRows[0]).toHaveTextContent("High");
    expect(bodyRows[1]).toHaveTextContent("Mid");
    expect(screen.getByText("1–2 of 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "→" }));

    expect(within(screen.getAllByRole("rowgroup")[1]).getByRole("row")).toHaveTextContent(
      "Low",
    );
  });

  it("announces sortable column state to assistive technology", () => {
    render(
      <DataTable
        columns={columns}
        data={[{ name: "High", count: 5 }]}
        emptyLabel="Nothing here"
        defaultSorting={[{ id: "count", desc: true }]}
      />,
    );

    expect(screen.getByRole("columnheader", { name: /Count/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(
      screen.getByRole("button", { name: "Sort by Count, currently descending" }),
    ).toBeInTheDocument();
  });
});
