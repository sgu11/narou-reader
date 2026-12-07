"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import { DataTable } from "@/components/ui/data-table";

interface WarningSummaryRow {
  code: string;
  count: number;
}

interface Props {
  rows: WarningSummaryRow[];
  labels: Record<string, string>;
}

export function QualityWarningSummaryTable({ rows, labels }: Props) {
  const columns = useMemo<Array<ColumnDef<WarningSummaryRow>>>(
    () => [
      {
        accessorKey: "code",
        header: "Warning",
        cell: ({ row }) => labels[row.original.code] ?? row.original.code,
      },
      {
        accessorKey: "count",
        header: "Count",
        meta: { className: "w-20 text-right" },
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.count}</span>
        ),
      },
    ],
    [labels],
  );

  return (
    <DataTable
      columns={columns}
      data={rows}
      emptyLabel="No quality warnings"
      defaultSorting={[{ id: "count", desc: true }]}
    />
  );
}
